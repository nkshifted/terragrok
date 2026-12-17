// earth_closeup.read_climate: CHELSA temperature, precipitation and seasonality at a close-up's
// pixels, bilinear from the climate pieces. No three.js or DOM here: this runs under node for the tests.

import { distanceTransformEdt, mapCoordinates1 } from './ndimage.js';
import { mercToLonLat } from './geo.js';

/** @typedef {import('./ndimage.js').Grid} Grid */

const MARGIN_DEG = 0.1; // read_climate reads its window plus this much
const KEYS = ['temp', 'precip', 'season'];

/**
 * The raster window rasterio's `from_bounds(...).round_offsets().round_lengths()` picks, in whole
 * cells of the pieces' grid, as offsets from the first piece's north-west corner.
 */
function windowOf(origin, { west, east, south, north }) {
  const colOff = (west - origin.west) / origin.dLon;
  const rowOff = (origin.north - north) / origin.dLat;
  const width = (east - origin.west) / origin.dLon - colOff;
  const height = (origin.north - south) / origin.dLat - rowOff;
  return { col: Math.floor(colOff + 0.1), row: Math.floor(rowOff + 0.1), w: Math.floor(width + 0.5), h: Math.floor(height + 0.5) };
}

/**
 * The window of one band cut out of the pieces that overlap it. Cells no piece covers (a tile
 * without climate between two with) take the value of the nearest covered cell.
 */
function assemble(pieces, origin, win, key) {
  const data = new Float32Array(win.w * win.h);
  const covered = new Uint8Array(data.length);
  for (const p of pieces) {
    const pc = Math.round((p.west - origin.west) / origin.dLon);
    const pr = Math.round((origin.north - p.north) / origin.dLat);
    const c0 = Math.max(win.col, pc), c1 = Math.min(win.col + win.w, pc + p.w);
    const r0 = Math.max(win.row, pr), r1 = Math.min(win.row + win.h, pr + p.h);
    for (let r = r0; r < r1; r++) {
      for (let c = c0; c < c1; c++) {
        data[(r - win.row) * win.w + (c - win.col)] = p[key][(r - pr) * p.w + (c - pc)];
        covered[(r - win.row) * win.w + (c - win.col)] = 1;
      }
    }
  }
  if (!covered.some((x) => x)) throw new Error('no climate piece covers the close-up');
  if (covered.some((x) => !x)) {
    const grid = { data: Uint8Array.from(covered, (x) => 1 - x), ny: win.h, nx: win.w };
    const { nearestRow, nearestCol } = distanceTransformEdt(grid, { indices: true });
    const filled = Float32Array.from(data);
    for (let i = 0; i < data.length; i++) if (!covered[i]) filled[i] = data[nearestRow[i] * win.w + nearestCol[i]];
    return filled;
  }
  return data;
}

/**
 * earth_closeup.read_climate: climate at the Mercator positions u (columns) x v (rows).
 * Bilinear, with each cell's value at its centre and the edge of the raster window held constant.
 * @param {ArrayLike<number>} u
 * @param {ArrayLike<number>} v
 * @param {Array<object>} climate pieces from loadPieces: {west, north, dLon, dLat, w, h, temp, precip, season}
 * @param {{west: number, north: number, cols: number, rows: number} | null} [grid] the CHELSA raster's
 *   grid (index7.json climateGrid). A bake must pass it: without it the window is not clipped to the raster.
 * @returns {{temp: Grid, precip: Grid, season: Grid}} Float32
 */
export function readClimate(u, v, climate, grid = null) {
  if (!climate.length) throw new Error('no climate pieces');
  const nx = u.length, ny = v.length;
  const lons = Array.from(u, (a) => mercToLonLat(a, 0.5)[0]);
  const lats = Array.from(v, (b) => mercToLonLat(0.5, b)[1]);
  const [origin] = climate;
  const win = windowOf(origin, {
    west: lons[0] - MARGIN_DEG, east: lons[nx - 1] + MARGIN_DEG, south: lats[ny - 1] - MARGIN_DEG, north: lats[0] + MARGIN_DEG,
  });
  // The window's transform: its north-west corner, and the (negative) row step
  const c = origin.west + win.col * origin.dLon, f = origin.north - win.row * origin.dLat;
  // A window past the raster's edge (the 180 degree join, or the top at 83.99986 N): rasterio reads
  // only the cells inside the raster, into the first rows and columns of the array, but
  // window_transform keeps the window's own corner. So past +180 the last column is held (mode
  // nearest), past -180 the climate is read shifted west by the columns cut off, and past the top
  // shifted south by the rows cut off. All as Python does: it is the reference.
  let read = win;
  if (grid) {
    const firstCol = Math.round((origin.west - grid.west) / origin.dLon); // the origin piece's column in the raster
    const firstRow = Math.round((grid.north - origin.north) / origin.dLat); // ...and its row
    const col0 = Math.max(win.col, -firstCol), col1 = Math.min(win.col + win.w, grid.cols - firstCol);
    const row0 = Math.max(win.row, -firstRow), row1 = Math.min(win.row + win.h, grid.rows - firstRow);
    read = { col: col0, row: row0, w: col1 - col0, h: row1 - row0 };
  }
  const rows = new Float64Array(ny * nx), cols = new Float64Array(ny * nx);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      rows[y * nx + x] = (lats[y] - f) / -origin.dLat - 0.5;
      cols[y * nx + x] = (lons[x] - c) / origin.dLon - 0.5;
    }
  }
  const out = {};
  for (const key of KEYS) out[key] = mapCoordinates1({ data: assemble(climate, origin, read, key), ny: read.h, nx: read.w }, rows, cols, ny, nx);
  return out;
}
