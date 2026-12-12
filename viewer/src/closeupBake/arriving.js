// earth_closeup.entering_rivers: the real rivers that flow into a close-up's window from outside,
// as the points the solver feeds their discharge in at. No three.js or DOM here: this runs under
// node for the tests.

import { hits, mercToLonLat, shapeToPixels } from './geo.js';

/** @typedef {import('./ndimage.js').Grid} Grid */

export const RIVER_MIN_CMS = 8.0; // earth_hydro.RIVER_MIN_CMS: smaller rivers are not drawn
const ENTRY_DEPTH_PX = 48; // how far inside the window an arriving river is fed in
const ENTRY_SNAP_PX = 28; // the river lines are about 500 m coarse: look this far for the valley floor
const SECONDS_PER_YEAR = 3.156e7;
const MAX_STEPS = 400;

/** Python's round(): halves go to the even neighbour. */
function roundHalfEven(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/**
 * earth_closeup.entering_rivers: each river is followed from where it crosses the window's edge
 * until it is ENTRY_DEPTH_PX inside, then moved to the lowest ground within ENTRY_SNAP_PX.
 * @param {Grid} elev
 * @param {ArrayLike<number>} u Mercator column positions of the window
 * @param {ArrayLike<number>} v Mercator row positions
 * @param {number} realMPerUnit
 * @param {object} rivers the merged rivers of pieces.js loadPieces
 * @returns {Array<{r: number, c: number, q: number, cms: number}>} r, c in 0..1; q in the solver's units
 */
export function enteringRivers(elev, u, v, realMPerUnit, rivers) {
  const n = elev.ny;
  const [west, north] = mercToLonLat(u[0], v[0]);
  const [east, south] = mercToLonLat(u[u.length - 1], v[v.length - 1]);
  const du = u[1] - u[0], dv = v[1] - v[0];
  const px = (r) => shapeToPixels(rivers.off, rivers.xy, r, u[0], du, v[0], dv);
  const depths = ({ x, y }) => Float64Array.from(x, (xi, k) => Math.min(xi, n - 1 - xi, y[k], n - 1 - y[k])); // negative outside

  const found = new Map(); // by reach, in the order found
  for (const r of hits(rivers.bbox, [west, south, east, north])) {
    if (rivers.q[r] < RIVER_MIN_CMS) continue;
    const d = depths(px(r));
    if (d[0] >= 0 || !d.some((x) => x > 0)) continue; // starts inside, or never comes in
    // Follow it downstream, through the reaches after it, until it is well inside
    let cur = r;
    for (let guard = 0; guard < MAX_STEPS; guard++) {
      const p = px(cur);
      const deep = depths(p).findIndex((x) => x >= ENTRY_DEPTH_PX);
      if (deep >= 0) {
        if (!found.has(cur)) found.set(cur, { x: p.x[deep], y: p.y[deep], cms: rivers.q[cur] });
        break;
      }
      cur = rivers.indexOfReach(rivers.down[cur]);
      if (cur < 0 || !depths(px(cur)).some((x) => x >= 0)) break; // reached the sea (or beyond the loaded pieces), or clipped a corner and left again
    }
  }

  const out = [];
  const { data } = elev;
  for (const f of found.values()) {
    const r0 = Math.min(Math.max(roundHalfEven(f.y), ENTRY_SNAP_PX), n - 1 - ENTRY_SNAP_PX);
    const c0 = Math.min(Math.max(roundHalfEven(f.x), ENTRY_SNAP_PX), n - 1 - ENTRY_SNAP_PX);
    let best = Infinity, rr = r0, cc = c0;
    for (let dy = -ENTRY_SNAP_PX; dy <= ENTRY_SNAP_PX; dy++) {
      for (let dx = -ENTRY_SNAP_PX; dx <= ENTRY_SNAP_PX; dx++) {
        const e = data[(r0 + dy) * n + (c0 + dx)];
        if (e < best) { best = e; rr = r0 + dy; cc = c0 + dx; }
      }
    }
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
