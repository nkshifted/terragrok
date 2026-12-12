// earth_closeup.real_lakes: cut the real lakes (HydroLAKES) inside a close-up's window into its
// elevation. No three.js or DOM here: this runs under node for the tests.

import { distanceTransformEdt } from './ndimage.js';
import { hits, mercToLonLat, shapeToPixels } from './geo.js';

/** @typedef {import('./ndimage.js').Grid} Grid */

// Pillow's Draw.c macros: a span starts at the position rounded half up and ends at it rounded half down
const roundUp = (f) => (f >= 0 ? Math.floor(Math.fround(f + 0.5)) : -Math.floor(Math.abs(f) + 0.5));
const roundDown = (f) => (f >= 0 ? Math.ceil(Math.fround(f - 0.5)) : -Math.ceil(Math.abs(f) - 0.5));
const f32 = Math.fround;
const roundf = (x) => (x < 0 ? -Math.round(-x) : Math.round(x)); // C roundf: halves away from zero

/**
 * Pixels PIL's ImageDraw.polygon(xy, fill) covers on an 'L' or 'F' image, as spans handed to
 * `hline(y, x0, x1)` (both ends included, not clipped to the image; rows outside 0..size-1 are not
 * visited except horizontal edges). A literal port of Pillow 13's Draw.c: ImagingDrawPolygon builds
 * the edge list from vertices truncated to integers (merging consecutive horizontal edges that run
 * the same way), and polygon_generic scans it row by row in float32 arithmetic, with its rules for
 * vertices where edges end and for corners that do not touch.
 * @param {Float64Array} px x of each vertex
 * @param {Float64Array} py y of each vertex
 * @param {number} size rows of the image drawn on
 * @param {(y: number, x0: number, x1: number) => void} hline
 */
export function fillPolygon(px, py, size, hline) {
  const count = px.length;
  if (count <= 0) return;
  const xy = new Int32Array(count * 2);
  for (let i = 0; i < count; i++) { xy[2 * i] = Math.trunc(px[i]); xy[2 * i + 1] = Math.trunc(py[i]); }

  const edges = [];
  const addEdge = (x0, y0, x1, y1) => {
    edges.push({
      xmin: Math.min(x0, x1), xmax: Math.max(x0, x1), ymin: Math.min(y0, y1), ymax: Math.max(y0, y1),
      x0, y0, dx: y0 === y1 ? 0 : f32((x1 - x0) / (y1 - y0)),
    });
  };
  let i = 0;
  for (; i < count - 1; i++) {
    const [x0, y0, x1, y1] = [xy[2 * i], xy[2 * i + 1], xy[2 * i + 2], xy[2 * i + 3]];
    if (y0 === y1 && i !== 0 && y0 === xy[2 * i - 1]) { // a horizontal line right after another one
      const last = edges[edges.length - 1];
      if (x1 > x0 && x0 > xy[2 * i - 2]) { last.xmax = x1; continue; }
      if (x1 < x0 && x0 < xy[2 * i - 2]) { last.xmin = x1; continue; }
    }
    addEdge(x0, y0, x1, y1);
  }
  if (xy[2 * i] !== xy[0] || xy[2 * i + 1] !== xy[1]) addEdge(xy[2 * i], xy[2 * i + 1], xy[0], xy[1]);

  // polygon_generic
  const table = [];
  let yMin = size - 1, yMax = 0;
  for (const e of edges) {
    if (yMin > e.ymin) yMin = e.ymin;
    if (yMax < e.ymax) yMax = e.ymax;
    if (e.ymin === e.ymax) hline(e.ymin, e.xmin, e.xmax);
    else table.push(e);
  }
  if (yMin < 0) yMin = 0;
  if (yMax > size) yMax = size;

  const at = (e, y) => f32((y - e.y0) * e.dx + e.x0); // one rounding: the compiled code fuses the multiply and add
  const xx = [];
  for (let y = yMin; y <= yMax; y++) {
    xx.length = 0;
    for (let i2 = 0; i2 < table.length; i2++) {
      const cur = table[i2];
      if (y < cur.ymin || y > cur.ymax) continue;
      xx.push(at(cur, y));
      const last = xx.length - 1;
      if (y === cur.ymax && y < yMax) {
        xx.push(xx[last]); // needed to draw consistent polygons
      } else if ((y === cur.ymin || y === cur.ymax) && cur.dx !== 0) {
        // Connect discontiguous corners
        for (let k = 0; k < i2; k++) {
          const other = table[k];
          if ((y !== other.ymin && y !== other.ymax) || other.dx === 0) continue;
          if (roundf(xx[last]) !== roundf(at(other, y))) continue; // the two edges join to make a corner
          const offset = y === cur.ymax ? -1 : 1; // the next row, or the previous on the last
          const adjacent = at(cur, y + offset);
          if (y + offset >= other.ymin && y + offset <= other.ymax) {
            const adjacentOther = at(other, y + offset);
            if (xx[last] > f32(adjacent + 1) && xx[last] > f32(adjacentOther + 1)) {
              xx[last] = f32(roundf(Math.max(adjacent, adjacentOther)) + 1);
            } else if (xx[last] < f32(adjacent - 1) && xx[last] < f32(adjacentOther - 1)) {
              xx[last] = f32(roundf(Math.min(adjacent, adjacentOther)) - 1);
            }
            break;
          }
        }
      }
    }
    xx.sort((a, b) => a - b);
    for (let j = 1; j < xx.length; j += 2) hline(y, roundUp(xx[j - 1]), roundDown(xx[j]));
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
