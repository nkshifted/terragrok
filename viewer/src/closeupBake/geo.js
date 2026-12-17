// Mercator and bounding-box helpers the close-up sources share (ground, lakes, rivers, climate). They are
// earth_grid.merc_to_lonlat and earth_hydro._hits, and the lon/lat -> window pixel step both
// earth_closeup.real_lakes and entering_rivers repeat. Latitudes and Mercator rows come from
// detMath.js (earth_closeup uses det_math.py): the C library's atan, sinh, log and tan are not V8's.
import { mercLat, mercV } from './detMath.js';

// Python's math.radians / math.degrees and numpy's np.radians multiply by these constants; (x * PI) / 180
// rounds differently, an ulp now and then, and that ulp moves a close-up's window.
export const RADIANS_PER_DEGREE = Math.PI / 180;
export const DEGREES_PER_RADIAN = 180 / Math.PI;

/** Python's x % 1.0 (the result takes the sign of the divisor). ((x % 1) + 1) % 1 rounds when x > 0. */
export function pyMod1(x) {
  const m = x % 1;
  return m < 0 ? m + 1 : m;
}

/** Mercator square position -> [lon, lat] in degrees: earth_closeup's _lonlat, det_math's latitude. */
export function mercToLonLat(u, v) {
  return [u * 360 - 180, mercLat(v)];
}

/**
 * The window's longitude of each column and latitude of each row, from its Mercator columns `u` and
 * rows `v`: earth_closeup.read_ground's `lons` and `lats` (det_math's latitude).
 * @param {Float64Array} u
 * @param {Float64Array} v
 * @returns {{lonCols: Float64Array, latRows: Float64Array}}
 */
export function windowLonLat(u, v) {
  return {
    lonCols: Float64Array.from(u, (a) => a * 360.0 - 180.0),
    latRows: Float64Array.from(v, (b) => mercLat(b)),
  };
}

/**
 * Indices of the shapes whose (west, south, east, north) bbox touches `bounds`, ascending: earth_hydro._hits,
 * including its handling of a window that reaches past the 180 degree join.
 * @param {Float64Array | Float32Array} bbox four numbers per shape
 * @param {[number, number, number, number]} bounds west, south, east, north
 */
export function hits(bbox, [west, south, east, north]) {
  const out = [];
  for (let i = 0; i < bbox.length / 4; i++) {
    const [w, s, e, n] = [bbox[4 * i], bbox[4 * i + 1], bbox[4 * i + 2], bbox[4 * i + 3]];
    let cols = e >= west && w <= east;
    if (west < -180) cols ||= e >= west + 360;
    if (east > 180) cols ||= w <= east - 360;
    if (n >= south && s <= north && cols) out.push(i);
  }
  return out;
}

/**
 * Points of shape `r` (lon/lat, from a ragged `off`/`xy`) as window pixels: x along u, y along v.
 * `du`, `dv` are the window's step per pixel.
 * @returns {{x: Float64Array, y: Float64Array}}
 */
export function shapeToPixels(off, xy, r, u0, du, v0, dv) {
  const n = off[r + 1] - off[r];
  const x = new Float64Array(n), y = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const p = off[r] + k;
    const mv = mercV(Math.min(Math.max(xy[2 * p + 1], -85), 85));
    x[k] = ((xy[2 * p] + 180) / 360 - u0) / du;
    y[k] = (mv - v0) / dv;
  }
  return { x, y };
}
