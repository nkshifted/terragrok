// earth_closeup.entering_rivers, edge_dam, stream_starts, river_starts and real_starts: the real rivers and
// streams that flow into a close-up's window from outside, as the points the solver feeds their
// discharge in at, and where the real streams and drawn rivers begin inside it. No three.js or DOM here: this runs under node for the tests.

import { hits, mercToLonLat, shapeToPixels } from './geo.js';
import { leavesIce } from './glaciers.js';

/** @typedef {import('./ndimage.js').Grid} Grid */
/** @typedef {import('./glaciers.js').OnIce} OnIce */

export const RIVER_MIN_CMS = 8.0; // earth_hydro.RIVER_MIN_CMS: smaller rivers are not drawn
// earth_hydro.Q0_CMS: the least discharge kept at 45 km across. 0.5, chosen on real places: 0.1 drew
// 36 rivers at the Sea of Galilee and a carpet at Sognefjord; 0.5 keeps the main valleys (11 there)
export const Q0_CMS = 0.5;
export const STREAM_SNAP_M = 250; // a stream's start is moved to the lowest ground this near
const ENTRY_DEPTH_PX = 48; // how far inside the window an arriving river is fed in
const ENTRY_SNAP_PX = 28; // the river lines are about 500 m coarse: look this far for the valley floor
const DAM_PX = 192; // the window's edge is closed at least this far around where a river comes in (edgeDam),
const DAM_M = 4200; // and at least this far on the ground
const SECONDS_PER_YEAR = 3.156e7;
const MAX_STEPS = 400;

/** earth_hydro.q_min_cms: the least discharge a stream is kept at when `km` of ground is drawn across; 8 from 180 km. */
export function qMinCms(km) {
  return Math.min(RIVER_MIN_CMS, Q0_CMS * (km / 45.0) ** 2);
}

/** Python's round(): halves go to the even neighbour. */
function roundHalfEven(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/**
 * earth_closeup._snap_low: [row, column] of the lowest ground in the (2 reach + 1)-pixel square about
 * (round(y), round(x)), its centre clipped to [reach, n - 1 - reach]; scanned row by row, the first
 * lowest cell wins.
 * @param {Grid} elev
 */
function snapLow(elev, x, y, reach) {
  const n = elev.ny, { data } = elev;
  const r0 = Math.min(Math.max(roundHalfEven(y), reach), n - 1 - reach);
  const c0 = Math.min(Math.max(roundHalfEven(x), reach), n - 1 - reach);
  let best = Infinity, rr = r0, cc = c0;
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const e = data[(r0 + dy) * n + (c0 + dx)];
      if (e < best) { best = e; rr = r0 + dy; cc = c0 + dx; }
    }
  }
  return [rr, cc];
}

/** earth_closeup._depth: how many pixels inside an n-pixel window each vertex is; negative outside. */
const depthsIn = (n, x, y) => Float64Array.from(x, (xi, k) => Math.min(xi, n - 1 - xi, y[k], n - 1 - y[k]));

/** The window's bounds, and reach r's vertices as window pixels (x along u, y along v). */
function windowOf(u, v, net) {
  const [west, north] = mercToLonLat(u[0], v[0]);
  const [east, south] = mercToLonLat(u[u.length - 1], v[v.length - 1]);
  const du = u[1] - u[0], dv = v[1] - v[0];
  return { bounds: [west, south, east, north], px: (r) => shapeToPixels(net.off, net.xy, r, u[0], du, v[0], dv) };
}

/**
 * earth_closeup.entering_rivers: each river is followed from where it crosses the window's edge
 * until it is ENTRY_DEPTH_PX inside, then moved to the lowest ground within ENTRY_SNAP_PX.
 *
 * With `fedAtEnd` (the streams; Python's `net` given), one more rule: a stream whose next reach is
 * -1 (it joins a drawn river, or ends) before it is ENTRY_DEPTH_PX inside is fed in at the deepest
 * vertex of the reaches followed from the edge (the first on a tie, in downstream order), with that
 * vertex's reach's discharge, if that vertex is at least 1 px inside.
 *
 * With `onIce` (the mapped glaciers), vertices on ice are passed over as if they were not deep enough, and
 * a reach that ends on ice with no point found yet ends the walk: the one after it starts at the ice's edge.
 *
 * The discharge is compared with `minCms` in float32, as NumPy compares the stored float32 q with a
 * Python float: Math.fround(minCms).
 * @param {Grid} elev
 * @param {ArrayLike<number>} u Mercator column positions of the window
 * @param {ArrayLike<number>} v Mercator row positions
 * @param {number} realMPerUnit
 * @param {object} rivers the merged rivers (or streams) of pieces.js loadPieces
 * @param {number} [minCms]
 * @param {boolean} [fedAtEnd]
 * @param {OnIce | null} [onIce]
 * @returns {Array<{r: number, c: number, q: number, cms: number}>} r, c in 0..1; q in the solver's units
 */
export function enteringRivers(elev, u, v, realMPerUnit, rivers, minCms = RIVER_MIN_CMS, fedAtEnd = false, onIce = null) {
  const n = elev.ny;
  const { bounds, px } = windowOf(u, v, rivers);
  const min32 = Math.fround(minCms);
  const depths = ({ x, y }) => depthsIn(n, x, y);

  const found = new Map(); // by reach, in the order found
  const keep = (reach, x, y) => { if (!found.has(reach)) found.set(reach, { x, y, cms: rivers.q[reach] }); };
  for (const r of hits(rivers.bbox, bounds)) {
    if (rivers.q[r] < min32) continue;
    const d = depths(px(r));
    if (d[0] >= 0 || !d.some((x) => x > 0)) continue; // starts inside, or never comes in
    // Follow it downstream, through the reaches after it, until it is well inside
    let cur = r;
    let best = { depth: -Infinity, x: 0, y: 0, reach: -1 }; // the deepest vertex so far
    for (let guard = 0; guard < MAX_STEPS; guard++) {
      const p = px(cur);
      const dp = depths(p);
      if (onIce) for (let k = 0; k < dp.length; k++) if (onIce(p.x[k], p.y[k])) dp[k] = -Infinity;
      const deep = dp.findIndex((x) => x >= ENTRY_DEPTH_PX);
      if (deep >= 0) {
        keep(cur, p.x[deep], p.y[deep]);
        break;
      }
      if (onIce && onIce(p.x[p.x.length - 1], p.y[p.y.length - 1])) break;
      let i = 0; // np.argmax: the first deepest
      for (let k = 1; k < dp.length; k++) if (dp[k] > dp[i]) i = k;
      if (dp[i] > best.depth) best = { depth: dp[i], x: p.x[i], y: p.y[i], reach: cur };
      // `down` holds global reach indices, -1 at the end (Python's nxt < 0); a reach not in the
      // loaded pieces lies wholly outside the window, where Python's walk ends with nothing too
      if (rivers.down[cur] < 0 && fedAtEnd && best.depth >= 1.0) keep(best.reach, best.x, best.y); // joins a drawn river (or ends) before it is well inside
      cur = rivers.down[cur] < 0 ? -1 : rivers.indexOfReach(rivers.down[cur]);
      if (cur < 0 || !depths(px(cur)).some((x) => x >= 0)) break; // reached the sea (or beyond the loaded pieces), or clipped a corner and left again
    }
  }

  const out = [];
  for (const f of found.values()) {
    const [rr, cc] = snapLow(elev, f.x, f.y, ENTRY_SNAP_PX);
    out.push({
      r: rr / (n - 1),
      c: cc / (n - 1),
      // the solver counts discharge in world metres cubed a year
      q: (f.cms * SECONDS_PER_YEAR) / realMPerUnit ** 2,
      cms: f.cms,
    });
  }
  return out;
}

/**
 * earth_closeup.edge_crossings: where the rivers that carry `minCms` cross the window's edge, coming in
 * and going out, as window pixels. Each pair of neighbouring vertices of which one is inside (depth >= 0)
 * and the other outside is a crossing. With a the inside one, the point is a + (b - a) * t, t the least of
 * sa / (sa - sb) over the edges that b is beyond, where s is the distance inside that edge.
 * @param {number} n the window's pixels across
 * @param {ArrayLike<number>} u Mercator column positions of the window
 * @param {ArrayLike<number>} v Mercator row positions
 * @param {object} rivers the merged rivers (or streams) of pieces.js loadPieces
 * @param {number} minCms
 * @returns {{come: Array<[number, number, number]>, go: Array<[number, number, number]>}} (x, y, cms)
 */
export function edgeCrossings(n, u, v, rivers, minCms) {
  const { bounds, px } = windowOf(u, v, rivers);
  const min32 = Math.fround(minCms);
  const come = [], go = [];
  for (const r of hits(rivers.bbox, bounds)) {
    if (rivers.q[r] < min32) continue;
    const { x, y } = px(r);
    const d = depthsIn(n, x, y);
    for (let i = 0; i + 1 < d.length; i++) {
      if (d[i] >= 0 === d[i + 1] >= 0) continue;
      const enters = d[i + 1] >= 0;
      const [a, b] = enters ? [i + 1, i] : [i, i + 1];
      const sides = [[x[a], x[b]], [n - 1 - x[a], n - 1 - x[b]], [y[a], y[b]], [n - 1 - y[a], n - 1 - y[b]]];
      let t = Infinity;
      for (const [sa, sb] of sides) if (sb < 0) t = Math.min(t, sa / (sa - sb));
      (enters ? come : go).push([x[a] + (x[b] - x[a]) * t, y[a] + (y[b] - y[a]) * t, rivers.q[r]]);
    }
  }
  return { come, go };
}

/**
 * earth_closeup.edge_dam: the cells [row, col] of the solver's hydroN grid's border that the water may
 * not leave by: those within `reach` pixels of a way in, but not where a way out is as near or nearer. A way
 * out within DAM_PX of the way in counts only if it carries at least half as much. Without it a river fed in near the edge runs straight back out where its way
 * on has to rise a little (the Colorado did, and left the Grand Canyon dry).
 * @param {Array<[number, number, number]>} come (x, y, cms)
 * @param {Array<[number, number, number]>} go
 * @param {number} n the window's pixels across
 * @param {number} hydroN
 * @param {number} reach
 * @returns {Array<[number, number]>}
 */
export function edgeDam(come, go, n, hydroN, reach) {
  const step = (n - 1) / (hydroN - 1);
  const away = ([px, py], x, y) => (x - px) * (x - px) + (y - py) * (y - py);
  const ways = come.map((p) => [p, go.filter((o) => 2.0 * o[2] >= p[2] || away(p, o[0], o[1]) > DAM_PX * DAM_PX)]);
  const out = [];
  for (let row = 0; row < hydroN; row++) {
    const across = row === 0 || row === hydroN - 1 ? 1 : hydroN - 1; // the whole row, or its two ends
    for (let col = 0; col < hydroN; col += across) {
      const x = col * step, y = row * step;
      const shut = ways.some(([p, open]) => {
        const d = away(p, x, y);
        return d <= reach * reach && !open.some((o) => away(o, x, y) <= d);
      });
      if (shut) out.push([row, col]);
    }
  }
  return out;
}

/**
 * earth_closeup.arrivals: what the solver is told of the rivers from outside: where each is fed in, the
 * map's rivers first and then `streams` (null from 180 km), and the edgeDam that keeps them in, laid about
 * where they cross the edge and about where they are fed in.
 * @param {Grid} elev
 * @param {ArrayLike<number>} u
 * @param {ArrayLike<number>} v
 * @param {number} realMPerUnit
 * @param {number} realMPerPx
 * @param {number} qm the least discharge drawn (qMinCms)
 * @param {object} rivers the merged rivers of pieces.js loadPieces
 * @param {object | null} streams
 * @param {number} hydroN
 * @param {OnIce | null} [onIce]
 * @returns {{arriving: Array<{r: number, c: number, q: number, cms: number}>, dam: Array<[number, number]>}}
 */
export function arrivals(elev, u, v, realMPerUnit, realMPerPx, qm, rivers, streams, hydroN, onIce = null) {
  // The drawn rivers set also holds reaches under RIVER_MIN_CMS (lake-outlet chains, heads run on to a
  // lake): those arrive at qm too, or a drawn river they feed is neither fed in nor started
  const least = Math.min(qm, RIVER_MIN_CMS);
  const n = elev.ny;
  const arriving = enteringRivers(elev, u, v, realMPerUnit, rivers, least, false, onIce);
  const { come, go } = edgeCrossings(n, u, v, rivers, least);
  if (streams) {
    arriving.push(...enteringRivers(elev, u, v, realMPerUnit, streams, qm, true, onIce));
    const small = edgeCrossings(n, u, v, streams, qm);
    come.push(...small.come);
    go.push(...small.go);
  }
  for (const f of arriving) come.push([f.c * (n - 1), f.r * (n - 1), f.cms]);
  return { arriving, dam: edgeDam(come, go, n, hydroN, Math.max(DAM_PX, DAM_M / realMPerPx)) };
}

/**
 * earth_closeup._start_point: where a reach (its vertices `p`) starts a river in the n-pixel window, or null.
 * Off the ice that is its head, unless another reach has `fed` it. On a mapped glacier it is where the
 * reach comes off the ice, fed or not (what feeds it is under the ice too), and nowhere when it ends on it.
 * The head, and the point, must be in the window.
 */
function startPoint(p, n, fed, onIce) {
  const within = ([x, y]) => x >= 0 && x <= n - 1 && y >= 0 && y <= n - 1;
  let q = [p.x[0], p.y[0]];
  if (onIce && onIce(q[0], q[1])) {
    if (!within(q)) return null;
    q = leavesIce(p, onIce);
    if (!q) return null;
  } else if (fed) return null;
  return within(q) ? q : null;
}

/**
 * earth_closeup.stream_starts: where the real streams begin in the window, as {r, c (0..1), cms},
 * largest cms first (a stable sort: ties keep ascending reach order).
 *
 * A start is the head (first vertex) of a reach r with q[r] >= minCms that no reach s with
 * q[s] >= minCms flows into, of the reaches whose bbox meets the window, in ascending order. Python
 * asks this over the whole network (its up lists); here it is asked over the loaded reaches, through
 * `down`: no loaded s with q[s] >= minCms has indexOfReach(down[s]) === r. The two agree, because a
 * reach flowing into r ends at r's head, which is in the window, so its bbox meets the window and the
 * window's tiles hold it. A head outside the window (0 <= x, y <= n - 1 in window pixels) is not a
 * start; the head is moved to the lowest ground within ceil(STREAM_SNAP_M / realMPerPx) px. Starts
 * in lakes or the sea are left in: the solver skips them. On mapped glaciers (`onIce`), see startPoint. q is compared in float32, as NumPy does.
 * @param {Grid} elev
 * @param {ArrayLike<number>} u Mercator column positions of the window
 * @param {ArrayLike<number>} v Mercator row positions
 * @param {number} realMPerPx
 * @param {number} minCms
 * @param {object} streams the merged streams of pieces.js loadPieces
 * @param {OnIce | null} [onIce]
 * @returns {Array<{r: number, c: number, cms: number}>}
 */
export function streamStarts(elev, u, v, realMPerPx, minCms, streams, onIce = null) {
  const n = elev.ny;
  const { bounds, px } = windowOf(u, v, streams);
  const reach = Math.ceil(STREAM_SNAP_M / realMPerPx);
  const min32 = Math.fround(minCms);
  const fed = new Uint8Array(streams.q.length);
  for (let s = 0; s < streams.q.length; s++) {
    if (streams.q[s] < min32 || streams.down[s] < 0) continue;
    const r = streams.indexOfReach(streams.down[s]);
    if (r >= 0) fed[r] = 1;
  }
  const out = [];
  for (const r of hits(streams.bbox, bounds)) {
    if (streams.q[r] < min32) continue;
    const at = startPoint(px(r), n, fed[r], onIce);
    if (!at) continue;
    const [rr, cc] = snapLow(elev, at[0], at[1], reach);
    out.push({ r: rr / (n - 1), c: cc / (n - 1), cms: streams.q[r] });
  }
  return out.sort((a, b) => b.cms - a.cms);
}

/** A vertex's float32 lon and lat (widened to doubles) as one key; -0 and 0 are one key, as == has it. */
const vertexKey = (xy, p) => `${xy[2 * p]},${xy[2 * p + 1]}`;

/**
 * earth_closeup.river_starts: where the map's drawn rivers begin in the window, as {r, c (0..1), cms},
 * in ascending reach order (not sorted: realStarts sorts).
 *
 * streamStarts' rule on the rivers set: the head of a reach r with q[r] >= minCms that no loaded rivers
 * reach s with q[s] >= minCms flows into (indexOfReach(down[s]) === r), the head in the window, snapped
 * the same way. With `streams` (loaded only when minCms < RIVER_MIN_CMS), one more rule: r is not a
 * start when a loaded stream t with q[t] >= minCms and down[t] < 0 ends (its last vertex) exactly at
 * r's head, as float32 lon and lat: that stream's own head upstream is the start already. Python asks
 * this over the whole streams network; a stream ending at a head in the window meets the window, so
 * the window's pieces hold it. A head on a mapped glacier (`onIce`) is not asked this: that stream ends
 * under the ice (startPoint).
 * @param {Grid} elev
 * @param {ArrayLike<number>} u
 * @param {ArrayLike<number>} v
 * @param {number} realMPerPx
 * @param {number} minCms
 * @param {object} rivers the merged rivers of pieces.js loadPieces
 * @param {object | null} [streams] the merged streams, or null when they are not loaded
 * @param {OnIce | null} [onIce]
 * @returns {Array<{r: number, c: number, cms: number}>}
 */
export function riverStarts(elev, u, v, realMPerPx, minCms, rivers, streams = null, onIce = null) {
  const n = elev.ny;
  const { bounds, px } = windowOf(u, v, rivers);
  const reach = Math.ceil(STREAM_SNAP_M / realMPerPx);
  const min32 = Math.fround(minCms);
  const fed = new Uint8Array(rivers.q.length);
  for (let s = 0; s < rivers.q.length; s++) {
    if (rivers.q[s] < min32 || rivers.down[s] < 0) continue;
    const r = rivers.indexOfReach(rivers.down[s]);
    if (r >= 0) fed[r] = 1;
  }
  const ends = new Set();
  if (streams) {
    for (let t = 0; t < streams.q.length; t++) {
      if (streams.q[t] >= min32 && streams.down[t] < 0) ends.add(vertexKey(streams.xy, streams.off[t + 1] - 1));
    }
  }
  const out = [];
  for (const r of hits(rivers.bbox, bounds)) {
    if (rivers.q[r] < min32) continue;
    const p = px(r);
    const at = startPoint(p, n, fed[r], onIce);
    if (!at) continue;
    if (ends.has(vertexKey(rivers.xy, rivers.off[r])) && !(onIce && onIce(p.x[0], p.y[0]))) continue;
    const [rr, cc] = snapLow(elev, at[0], at[1], reach);
    out.push({ r: rr / (n - 1), c: cc / (n - 1), cms: rivers.q[r] });
  }
  return out;
}

/**
 * earth_closeup.real_starts: every real start in the window, streamStarts (when `streams` is given)
 * then riverStarts, sorted by cms, largest first, with a stable sort. On a tie the stream starts come
 * first (in their own order, ascending reach), then the rivers starts (ascending reach). Never null:
 * Earth invents no streams, so with q_min 8 (no streams) these are the drawn rivers' heads alone.
 * @param {Grid} elev
 * @param {ArrayLike<number>} u
 * @param {ArrayLike<number>} v
 * @param {number} realMPerPx
 * @param {number} minCms
 * @param {object} rivers
 * @param {object | null} [streams]
 * @param {OnIce | null} [onIce]
 * @returns {Array<{r: number, c: number, cms: number}>}
 */
export function realStarts(elev, u, v, realMPerPx, minCms, rivers, streams = null, onIce = null) {
  const out = streams ? streamStarts(elev, u, v, realMPerPx, minCms, streams, onIce) : [];
  out.push(...riverStarts(elev, u, v, realMPerPx, minCms, rivers, streams, onIce));
  return out.sort((a, b) => b.cms - a.cms); // Array.prototype.sort is stable
}
