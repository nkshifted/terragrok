// earth_closeup.real_lakes: cut the real lakes (HydroLAKES) inside a close-up's window into its
// elevation. No three.js or DOM here: this runs under node for the tests.

import { distanceTransformEdt } from './ndimage.js';
import { hits, mercToLonLat, shapeToPixels } from './geo.js';

/** @typedef {import('./ndimage.js').Grid} Grid */

// PIL's ImageDraw.polygon rounds half up at the left end of a span and half down at the right
const roundUp = (f) => (f >= 0 ? Math.floor(f + 0.5) : -Math.floor(Math.abs(f) + 0.5));
const roundDown = (f) => (f >= 0 ? Math.ceil(f - 0.5) : -Math.ceil(Math.abs(f) - 0.5));
const f32 = Math.fround;

/**
 * Pixels PIL's ImageDraw.polygon(xy, fill) covers, as spans handed to `hline(y, x0, x1)` (both ends
 * included, not clipped). Follows Pillow's Draw.c: vertices truncated to integers, edges sorted
 * into scanlines, even-odd within a row, a vertex where an edge ends counted twice so a corner
 * still draws, horizontal edges drawn whole. Matches PIL pixel for pixel on simple polygons;
 * on polygons that cross themselves, or have several vertices on one row, a pixel in a few
 * hundred next to such a vertex can differ.
 * @param {Float64Array} px x of each vertex
 * @param {Float64Array} py y of each vertex
 * @param {number} size rows of the image drawn on (rows outside 0..size-1 are skipped)
 * @param {(y: number, x0: number, x1: number) => void} hline
 */
export function fillPolygon(px, py, size, hline) {
  const n = px.length;
  const edges = [];
  let yTop = Infinity, yBottom = -Infinity;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    let [x0, y0, x1, y1] = [Math.trunc(px[i]), Math.trunc(py[i]), Math.trunc(px[j]), Math.trunc(py[j])];
    if (y0 > y1) [x0, y0, x1, y1] = [x1, y1, x0, y0];
    yTop = Math.min(yTop, y0);
    yBottom = Math.max(yBottom, y1);
    if (y0 === y1) hline(y0, Math.min(x0, x1), Math.max(x0, x1));
    else edges.push({ x0, y0, y1, dx: f32((x1 - x0) / (y1 - y0)) });
  }
  // Where two edges leave a vertex downwards, Pillow also draws the vertex's row from the vertex to one
  // pixel short of the nearer edge's position on the next row, so a sharp tip does not lose its point
  const tips = new Map();
  for (const e of edges) {
    const key = `${e.x0},${e.y0}`;
    if (!tips.has(key)) tips.set(key, []);
    tips.get(key).push(e);
  }
  for (const pair of tips.values()) {
    if (pair.length !== 2) continue;
    const [e0, e1] = pair;
    const [lo, hi] = [e0.x0 + e0.dx, e1.x0 + e1.dx].sort((p, q) => p - q);
    if (lo > e0.x0) hline(e0.y0, e0.x0, roundDown(lo - 1));
    else if (hi < e0.x0) hline(e0.y0, roundUp(hi + 1), e0.x0);
  }
  const xx = [];
  for (let y = Math.max(yTop, 0); y <= Math.min(yBottom, size - 1); y++) {
    xx.length = 0;
    for (const e of edges) {
      if (y < e.y0 || y > e.y1) continue;
      xx.push(f32(f32((y - e.y0) * e.dx) + e.x0));
      if (y === e.y1 && y < yBottom) xx.push(xx[xx.length - 1]);
    }
    xx.sort((a, b) => a - b);
    let next = 0; // PIL does not draw a span that ends before the last one did
    for (let i = 1; i < xx.length; i += 2) {
      const end = roundDown(xx[i]);
      if (end < next) continue;
      hline(y, roundUp(xx[i - 1]), end);
      next = end + 1;
    }
  }
}

/**
 * earth_closeup.real_lakes: the lakes in the window cut into `elev` as basins at their real
 * surface height, with a raised shore.
 * @param {Grid} elev world units; not changed
 * @param {Float64Array | number[]} u Mercator column positions of the window (only the ends and step are used)
 * @param {Float64Array | number[]} v Mercator row positions
 * @param {number} unitsPerM
 * @param {object} lakes the merged lakes of pieces.js loadPieces
 * @returns {{elev: Grid, mask: Grid, level: Grid}} elev Float32, mask Uint8 (1 = lake), level Float32 (0 off the lakes)
 */
export function realLakes(elev, u, v, unitsPerM, lakes) {
  const n = elev.ny;
  const [west, north] = mercToLonLat(u[0], v[0]);
  const [east, south] = mercToLonLat(u[u.length - 1], v[v.length - 1]);
  const mask = new Uint8Array(n * n), level = new Float32Array(n * n), depth = new Float32Array(n * n);
  const du = u[1] - u[0], dv = v[1] - v[0];
  const rows = hits(lakes.bbox, [west, south, east, north]);
  for (const r of rows) {
    const { x, y } = shapeToPixels(lakes.off, lakes.xy, r, u[0], du, v[0], dv);
    const lake = lakes.ringLake[r];
    const span = (y0, x0, x1, ...fills) => {
      if (y0 < 0 || y0 >= n) return;
      for (let c = Math.max(x0, 0); c <= Math.min(x1, n - 1); c++) for (const [grid, value] of fills) grid[y0 * n + c] = value;
    };
    if (r > 0 && lakes.ringLake[r - 1] === lake) { // an island
      fillPolygon(x, y, n, (yy, x0, x1) => span(yy, x0, x1, [mask, 0]));
      continue;
    }
    const surface = lakes.lakeElev[lake] * unitsPerM;
    const deep = Math.min(Math.max(lakes.lakeDepth[lake] * unitsPerM, 1.5), 40);
    fillPolygon(x, y, n, (yy, x0, x1) => span(yy, x0, x1, [mask, 1], [level, surface], [depth, deep]));
  }
  const out = Float32Array.from(elev.data);
  let any = false;
  for (let i = 0; i < mask.length; i++) if (mask[i]) { any = true; break; }
  const grid = (data) => ({ data, ny: n, nx: n });
  if (!any) return { elev: grid(out), mask: grid(mask), level: grid(level) };

  const inward = distanceTransformEdt(grid(mask)).dist.data;
  const outside = grid(Uint8Array.from(mask, (m) => 1 - m));
  const { dist: outward, nearestRow, nearestCol } = distanceTransformEdt(outside, { indices: true });
  const lift = f32(0.12); // numpy: a float32 level plus a Python float stays float32
  for (let i = 0; i < out.length; i++) {
    if (mask[i]) out[i] = level[i] - Math.min(Math.max(0.35 * inward[i], 0.3), depth[i]);
    else if (outward.data[i] <= 6) {
      out[i] = Math.max(out[i], f32(level[nearestRow[i] * n + nearestCol[i]] + lift));
    }
  }
  for (let i = 0; i < level.length; i++) if (!mask[i]) level[i] = 0;
  return { elev: grid(out), mask: grid(mask), level: grid(level) };
}
