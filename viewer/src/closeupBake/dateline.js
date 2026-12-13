// Ground near the 180 degree line for the browser's close-up bake: a port of earth_dateline.py,
// operation for operation and in the same float64 arithmetic, so it agrees with Python to the bit.
// AWS Terrarium's zoom-10 columns within STRIP_DEG of 180 degrees are misplaced (terragrok-0cv);
// there the land comes from Copernicus DEM GLO-30 and the sea floor from Terrarium zoom 6. GLO-30's
// bucket sends no CORS header, so its tiles are read from the chunks closeup_pieces.py --copernicus
// and --dateline cut (format in that script's docstring). copernicus.js reuses datelineElevation for
// the north and the bad boxes. No three.js or DOM here: this runs under node for the tests.
import { gunzip } from '../tilePack.js';
import { QUANT_M } from './constants.js';
import { mercToLonLat } from './geo.js';
import { RAD, cos as detCos, mercV } from './detMath.js';
import { mapCoordinates1 } from './ndimage.js';
import { mosaicOfTiles } from './elevation.js';

/** @typedef {import('./ndimage.js').Grid} Grid */

export const STRIP_DEG = (4 * 360) / 1024; // the four bad zoom-10 columns on each side of 180 degrees
export const BLEND_DEG = 0.1; // beyond the strip, Copernicus ramps to Terrarium over this much longitude
export const SEA_Z = 6; // the finest Terrarium zoom placed correctly at 180 degrees
export const M_PER_DEG = 111_320.0;
const TILE_SLACK_DEG = 0.002; // GLO-30 tiles are offset from whole degrees by half a pixel
export const SEA_CEILING_M = -1.0; // sea under the strip is never at or above sea level
export const LAND_MIN_M = 0.01; // a footprint's mean must be above this to be land
// Above this many bytes of Copernicus chunks, a close-up near 180 degrees is refused (task 11, R21)
export const MAX_COPERNICUS_BYTES = 25e6;

/** Python's (and numpy's) float a % b: the result takes the sign of b. */
function pyMod(a, b) {
  const m = a % b;
  return m !== 0 && (m < 0) !== (b < 0) ? m + b : m === 0 ? 0 : m;
}

const wrap = (lon) => pyMod(lon + 180.0, 360.0) - 180.0;

/** earth_dateline._unwrap: longitudes made continuous around the array's middle element. */
export function unwrap(lon) {
  const ref = lon[lon.length >> 1];
  return Float64Array.from(lon, (x) => ref + pyMod(x - ref + 180.0, 360.0) - 180.0);
}

/**
 * 1 inside the strip, ramping linearly to 0 over BLEND_DEG outside it (float64, as numpy's).
 * @param {ArrayLike<number>} lonDeg
 * @returns {Float64Array}
 */
export function datelineWeight(lonDeg) {
  return Float64Array.from(lonDeg, (lon) => {
    const d = 180.0 - Math.abs(wrap(lon));
    return Math.min(Math.max((STRIP_DEG + BLEND_DEG - d) / BLEND_DEG, 0.0), 1.0);
  });
}

/** Whether any longitude in [lonMin, lonMax] has a weight above 0; lonMin > lonMax wraps. */
export function touchesStrip(lonMin, lonMax) {
  if (lonMin > lonMax) return true;
  const edge = 180.0 - STRIP_DEG - BLEND_DEG;
  return lonMax > edge || lonMin < -edge;
}

/** earth_dateline.copernicus_name (GLO-30); set "90" is closeup_pieces._tile_name's GLO-90 name */
export function copernicusName(latFloor, lonFloor, set = '30') {
  const ns = `${latFloor >= 0 ? 'N' : 'S'}${String(Math.abs(latFloor)).padStart(2, '0')}`;
  const ew = `${lonFloor >= 0 ? 'E' : 'W'}${String(Math.abs(lonFloor)).padStart(3, '0')}`;
  return `Copernicus_DSM_COG_${set === '90' ? 30 : 10}_${ns}_00_${ew}_00_DEM`;
}

const OUT_OF_DATE = 'the close-up data index is out of date: reload the page (if it persists, try again in a few minutes)';

/** Whether (latFloor, lonFloor) is in one of a sub-index's `asked` rectangles (lonFloor0 > lonFloor1 wraps). */
function isAsked(asked, la, lo) {
  return asked.some(([la0, la1, lo0, lo1]) => la >= la0 && la <= la1 && (lo0 <= lo1 ? lo >= lo0 && lo <= lo1 : lo >= lo0 || lo <= lo1));
}

/**
 * One set of Copernicus tiles as closeup_pieces cut them. `sub` is the set's sub-index
 * (copernicus/index.json for set "30", copernicus90/index.json for "90"); `get(path)` resolves a
 * path under the set's folder to the gzipped chunk (an ArrayBuffer).
 * - tile(latFloor, lonFloor): {name, h, w, a, c, e, f, entry}, or null where there is no tile (asked
 *   and not listed: open ocean, as earth_dateline's `.missing`). Throws for a tile outside `asked`.
 * - read(tile, r0, r1, c0, c1): the tile's rows r0:r1, columns c0:c1 as float32, row-major: f32
 *   chunks as they are, i16 chunks as int16 * QUANT_M. A chunk the tile does not list is +0.0 throughout.
 * - bytes(tile, r0, r1, c0, c1): the size of the chunk files that read fetches.
 */
export function copernicusSource(sub, get, set = '30') {
  // A sub-index cut before version 6 (a cached copy) has no `asked`: refuse it as out of date
  if (!Array.isArray(sub.asked)) throw new Error(OUT_OF_DATE);
  const { chunk } = sub;
  const chunkRange = (t, r0, r1, c0, c1) => {
    const out = [];
    const chunkCols = Math.ceil(t.w / chunk);
    for (let cr = Math.floor(r0 / chunk); cr <= Math.floor((r1 - 1) / chunk); cr++) {
      for (let cc = Math.floor(c0 / chunk); cc <= Math.floor((c1 - 1) / chunk); cc++) {
        const at = t.listed.get(cr * chunkCols + cc);
        if (at !== undefined) out.push({ cr, cc, size: t.entry.bytes[at] });
      }
    }
    return out;
  };
  return {
    tile(latFloor, lonFloor) {
      if (!isAsked(sub.asked, latFloor, lonFloor)) throw new Error(`no Copernicus data was cut for ${latFloor}, ${lonFloor}`);
      const name = copernicusName(latFloor, lonFloor, set);
      const entry = sub.tiles[name];
      if (!entry) return null;
      if (entry.dtype !== 'f32' && entry.dtype !== 'i16') throw new Error(`Copernicus tile ${name} has an unknown dtype ${entry.dtype}`);
      const [a, , c, , e, f] = entry.transform;
      const listed = new Map(entry.chunks.map((k, i) => [k, i]));
      return { name, h: entry.shape[0], w: entry.shape[1], a, c, e, f, entry, listed };
    },
    bytes(t, r0, r1, c0, c1) {
      return chunkRange(t, r0, r1, c0, c1).reduce((s, { size }) => s + size, 0);
    },
    async read(t, r0, r1, c0, c1) {
      const w = c1 - c0;
      const out = new Float32Array((r1 - r0) * w);
      await Promise.all(chunkRange(t, r0, r1, c0, c1).map(async ({ cr, cc }) => {
        const path = `${t.name}/${cr}_${cc}.binz`;
        const buf = await get(path);
        if (!buf) throw new Error(`the Copernicus ground data could not be fetched (${path})`);
        const raw = await gunzip(buf);
        const ch = Math.min(chunk, t.h - cr * chunk), cw = Math.min(chunk, t.w - cc * chunk);
        const n = ch * cw;
        const i16 = t.entry.dtype === 'i16';
        if (raw.length !== (i16 ? 2 : 4) * n) throw new Error(`Copernicus chunk ${path} is the wrong size`);
        let px;
        if (i16) {
          // byte planes back into int16 (low bytes, then high), times QUANT_M: exact in float32
          px = new Float32Array(n);
          for (let i = 0; i < n; i++) px[i] = (((raw[n + i] << 24) | (raw[i] << 16)) >> 16) * QUANT_M;
        } else {
          // byte planes back into little-endian float32
          const le = new Uint8Array(4 * n);
          for (let i = 0; i < n; i++) {
            le[4 * i] = raw[i]; le[4 * i + 1] = raw[n + i]; le[4 * i + 2] = raw[2 * n + i]; le[4 * i + 3] = raw[3 * n + i];
          }
          px = new Float32Array(le.buffer);
        }
        const y0 = cr * chunk, x0 = cc * chunk;
        for (let y = Math.max(r0, y0); y < Math.min(r1, y0 + ch); y++) {
          for (let x = Math.max(c0, x0); x < Math.min(c1, x0 + cw); x++) out[(y - r0) * w + (x - c0)] = px[(y - y0) * cw + (x - x0)];
        }
      }));
      return out;
    },
  };
}

/**
 * The strip's view of set "30": its tiles at the strip's longitudes are f32, the raw GLO-30
 * earth_dateline reads. An i16 tile there (already quantised) could not give Python's numbers, so it
 * is refused rather than read.
 * @param {ReturnType<typeof copernicusSource>} source
 */
export function stripSource(source) {
  return {
    ...source,
    tile(latFloor, lonFloor) {
      const t = source.tile(latFloor, lonFloor);
      if (t && t.entry.dtype !== 'f32') throw new Error(`the Copernicus tile ${t.name} near 180° is not raw (f32)`);
      return t;
    },
  };
}

/**
 * The tiles dateline_elevation reads for these positions, and per tile the boxes it sums: the
 * clipped column and row bounds (x0, x1, y0, y1) of each position it hits, and the rows r0:r1 and
 * columns c0:c1 of the tile its summed-area table covers. Nothing is fetched.
 */
function plan(lonIn, lat, footprintM, source) {
  const n = lat.length;
  const fpAt = typeof footprintM === 'number' ? () => footprintM : (p) => footprintM[p];
  const halfLat = new Float64Array(n), halfLon = new Float64Array(n), lat0 = new Float64Array(n), lat1 = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    const fp = fpAt(p);
    if (!(fp > 0)) throw new Error('footprint_m must be positive');
    halfLat[p] = fp / 2.0 / M_PER_DEG;
    halfLon[p] = halfLat[p] / Math.max(detCos(lat[p] * RAD), 1e-6); // earth_dateline.half_lon_deg, det=True
    lat0[p] = lat[p] - halfLat[p];
    lat1[p] = lat[p] + halfLat[p];
  }
  const lon = unwrap(lonIn); // only to choose the tiles: positions within them come from lonIn
  let minLat0 = Infinity, maxLat1 = -Infinity, minW = Infinity, maxE = -Infinity;
  for (let p = 0; p < n; p++) {
    minLat0 = Math.min(minLat0, lat0[p]); maxLat1 = Math.max(maxLat1, lat1[p]);
    minW = Math.min(minW, lon[p] - halfLon[p]); maxE = Math.max(maxE, lon[p] + halfLon[p]);
  }
  const laLo = Math.max(Math.floor(minLat0 - TILE_SLACK_DEG), -90), laHi = Math.min(Math.floor(maxLat1 + TILE_SLACK_DEG), 89);
  const loLo = Math.floor(minW - TILE_SLACK_DEG), loHi = Math.floor(maxE + TILE_SLACK_DEG);
  const reads = [];
  for (let la = laLo; la <= laHi; la++) {
    for (let lo = loLo; lo <= loHi; lo++) {
      const t = source.tile(la, pyMod(lo + 180, 360) - 180);
      if (!t) continue; // open ocean: adds nothing to the average
      const hit = [];
      const bx0 = [], bx1 = [], by0 = [], by1 = [];
      let mx0 = Infinity, Mx1 = -Infinity, my0 = Infinity, My1 = -Infinity;
      for (let p = 0; p < n; p++) {
        // Columns and rows within the tile, from the caller's own longitudes
        const eastOfWest = wrap(lonIn[p] - t.c);
        const x0 = (eastOfWest - halfLon[p]) / t.a, x1 = (eastOfWest + halfLon[p]) / t.a;
        const y0 = (lat1[p] - t.f) / t.e, y1 = (lat0[p] - t.f) / t.e; // t.e < 0: the north edge is the lower row
        if (!(x1 > 0 && x0 < t.w && y1 > 0 && y0 < t.h)) continue;
        const cx0 = Math.min(Math.max(x0, 0), t.w), cx1 = Math.min(Math.max(x1, 0), t.w);
        const cy0 = Math.min(Math.max(y0, 0), t.h), cy1 = Math.min(Math.max(y1, 0), t.h);
        hit.push(p); bx0.push(cx0); bx1.push(cx1); by0.push(cy0); by1.push(cy1);
        mx0 = Math.min(mx0, cx0); Mx1 = Math.max(Mx1, cx1); my0 = Math.min(my0, cy0); My1 = Math.max(My1, cy1);
      }
      if (!hit.length) continue;
      const c0 = Math.floor(mx0), r0 = Math.floor(my0);
      const c1 = Math.max(Math.min(Math.ceil(Mx1), t.w), c0 + 1), r1 = Math.max(Math.min(Math.ceil(My1), t.h), r0 + 1);
      reads.push({ t, hit, x0: bx0, x1: bx1, y0: by0, y1: by1, r0, r1, c0, c1 });
    }
  }
  return { reads, halfLat, halfLon };
}

/** earth_dateline._sat_at: the summed-area table at a fractional corner position (bilinear, exact). */
function satAt(sat, h, w, y, x) {
  const iy = Math.min(Math.floor(y), h - 1), ix = Math.min(Math.floor(x), w - 1);
  const fy = y - iy, fx = x - ix;
  const W = w + 1;
  const top = sat[iy * W + ix] * (1 - fx) + sat[iy * W + ix + 1] * fx;
  const bot = sat[(iy + 1) * W + ix] * (1 - fx) + sat[(iy + 1) * W + ix + 1] * fx;
  return top * (1 - fy) + bot * fy;
}

/**
 * Web Mercator v of a latitude as earth_dateline.sea_v computes it for the close-ups (det=True):
 * clipped to the map, then det_math's merc_v, so terrariumSea and areaSea agree with Python to the
 * bit. (The map tiles' numpy log and tan are not V8's Math.log and Math.tan.)
 */
export function seaV(latDeg) {
  return mercV(Math.min(Math.max(latDeg, -85.05112878), 85.05112878));
}

/** earth_dateline.terrarium_sea: Terrarium zoom-6 heights (bilinear) at each position. */
async function terrariumSea(lonDeg, latDeg, getTile) {
  const n = lonDeg.length;
  const lon = unwrap(lonDeg);
  const world = 256.0 * 2 ** SEA_Z;
  const x = new Float64Array(n), y = new Float64Array(n);
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  for (let i = 0; i < n; i++) {
    x[i] = ((lon[i] + 180.0) / 360.0) * world - 0.5;
    y[i] = seaV(latDeg[i]) * world - 0.5;
    xMin = Math.min(xMin, x[i]); xMax = Math.max(xMax, x[i]); yMin = Math.min(yMin, y[i]); yMax = Math.max(yMax, y[i]);
  }
  const tx0 = Math.floor(xMin / 256), tx1 = Math.floor((xMax + 1) / 256);
  const ty0 = Math.floor(yMin / 256), ty1 = Math.floor((yMax + 1) / 256);
  const { grid } = await mosaicOfTiles(SEA_Z, tx0, tx1, ty0, ty1, true, getTile);
  const rows = Float64Array.from(y, (a) => a - ty0 * 256), cols = Float64Array.from(x, (a) => a - tx0 * 256);
  return mapCoordinates1(grid, rows, cols, 1, n).data;
}

/**
 * earth_dateline.dateline_elevation: real heights (metres, sea floor negative) for the strip at
 * each position, Copernicus averaged over a box `footprintM` across, Terrarium zoom 6 where that is
 * sea. Positions are flat arrays, in the order Python's arrays hold them (C order).
 * `deps.copernicus` is Python's tile_reader (a copernicusSource, or a wrapper of one) and
 * `deps.sea(lons, lats)` its sea_reader (default terrarium_sea through `deps.getTile`).
 * @param {Float64Array} lons
 * @param {Float64Array} lats
 * @param {number | ArrayLike<number>} footprintM one value, or one per position
 * @param {{copernicus: ReturnType<typeof copernicusSource>, getTile: (z: number, x: number, y: number) => Promise<Float32Array>,
 *   sea?: (lons: Float64Array, lats: Float64Array) => Promise<ArrayLike<number>>}} deps
 * @returns {Promise<Float32Array>}
 */
export async function datelineElevation(lons, lats, footprintM, deps) {
  const n = lats.length;
  const { reads, halfLat, halfLon } = plan(lons, lats, footprintM, deps.copernicus);
  const total = new Float64Array(n);
  // One tile at a time, in Python's order (a whole tile is 52 MB of float32, its table twice that)
  for (const r of reads) {
    const heights = await deps.copernicus.read(r.t, r.r0, r.r1, r.c0, r.c1);
    const h = r.r1 - r.r0, w = r.c1 - r.c0, W = w + 1;
    // The summed-area table: cumsum down the columns (float64), then along the rows
    const sat = new Float64Array((h + 1) * W);
    const colAcc = new Float64Array(w);
    for (let y = 0; y < h; y++) {
      let rowAcc = 0;
      for (let x = 0; x < w; x++) {
        colAcc[x] += heights[y * w + x];
        rowAcc += colAcc[x];
        sat[(y + 1) * W + x + 1] = rowAcc;
      }
    }
    const pixelArea = Math.abs(r.t.a * r.t.e);
    for (let i = 0; i < r.hit.length; i++) {
      const x0 = r.x0[i] - r.c0, x1 = r.x1[i] - r.c0, y0 = r.y0[i] - r.r0, y1 = r.y1[i] - r.r0;
      const areaPx = satAt(sat, h, w, y1, x1) - satAt(sat, h, w, y0, x1) - satAt(sat, h, w, y1, x0) + satAt(sat, h, w, y0, x0);
      total[r.hit[i]] += areaPx * pixelArea;
    }
  }
  const out = new Float32Array(n);
  const sea = [];
  for (let p = 0; p < n; p++) {
    const mean = total[p] / (4.0 * halfLat[p] * halfLon[p]);
    out[p] = mean;
    if (!(mean > LAND_MIN_M)) sea.push(p);
  }
  if (sea.length) {
    const seaLons = Float64Array.from(sea, (p) => lons[p]), seaLats = Float64Array.from(sea, (p) => lats[p]);
    const depth = await (deps.sea ? deps.sea(seaLons, seaLats) : terrariumSea(seaLons, seaLats, deps.getTile));
    sea.forEach((p, i) => { out[p] = Math.min(depth[i], SEA_CEILING_M); });
  }
  return out;
}

/** The positions blend_dateline reads: every row, at the columns with a weight. */
function strip(lonCols, latRows) {
  let lo = Infinity, hi = -Infinity;
  for (const x of lonCols) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
  if (!touchesStrip(lo, hi)) return null;
  const weight = datelineWeight(lonCols);
  const cols = [];
  for (let j = 0; j < weight.length; j++) if (weight[j] > 0.0) cols.push(j);
  if (!cols.length) return null;
  const nc = cols.length, nr = latRows.length;
  const lons = new Float64Array(nr * nc), lats = new Float64Array(nr * nc);
  for (let i = 0; i < nr; i++) {
    for (let k = 0; k < nc; k++) {
      lons[i * nc + k] = lonCols[cols[k]];
      lats[i * nc + k] = latRows[i];
    }
  }
  return { weight, cols, lons, lats };
}

/**
 * earth_dateline.blend_dateline: Terrarium heights `elev` (rows at `latRows`, columns at
 * `lonCols`) with the strip's ground blended in by datelineWeight; `elev` itself, and nothing read,
 * away from 180 degrees.
 * @param {Grid} elev Float32
 * @param {Float64Array} lonCols
 * @param {Float64Array} latRows
 * @param {number} footprintM
 * @param {Parameters<typeof datelineElevation>[3]} deps
 * @returns {Promise<Grid>}
 */
export async function blendDateline(elev, lonCols, latRows, footprintM, deps) {
  const s = strip(lonCols, latRows);
  if (!s) return elev;
  const ground = await datelineElevation(s.lons, s.lats, footprintM, { ...deps, copernicus: stripSource(deps.copernicus) });
  const out = Float32Array.from(elev.data);
  const nc = s.cols.length;
  for (let i = 0; i < elev.ny; i++) {
    for (let k = 0; k < nc; k++) {
      const j = s.cols[k], w = s.weight[j];
      out[i * elev.nx + j] = w * ground[i * nc + k] + (1.0 - w) * elev.data[i * elev.nx + j];
    }
  }
  return { data: out, ny: elev.ny, nx: elev.nx };
}

/**
 * The window's longitudes (columns) and latitudes (rows) as earth_closeup.read_elevation hands
 * them to blend_dateline.
 * @param {Float64Array} u
 * @param {Float64Array} v
 */
export function windowLonLat(u, v) {
  return {
    lonCols: Float64Array.from(u, (a) => a * 360.0 - 180.0),
    latRows: Float64Array.from(v, (b) => mercToLonLat(0.5, b)[1]),
  };
}

/**
 * The bytes of Copernicus chunks datelineElevation fetches for these positions from `source`
 * (nothing is fetched: only the sub-index is read).
 * @param {Float64Array} lons
 * @param {Float64Array} lats
 * @param {number | ArrayLike<number>} footprintM
 * @param {ReturnType<typeof copernicusSource>} source
 */
export function fetchBytes(lons, lats, footprintM, source) {
  return plan(lons, lats, footprintM, source).reads.reduce((sum, r) => sum + source.bytes(r.t, r.r0, r.r1, r.c0, r.c1), 0);
}

/**
 * The bytes of Copernicus chunks the strip's blend fetches for a window, from copernicus/index.json alone.
 * @param {Float64Array} lonCols
 * @param {Float64Array} latRows
 * @param {number} footprintM
 * @param {object} sub copernicus/index.json
 */
export function copernicusBytes(lonCols, latRows, footprintM, sub) {
  const s = strip(lonCols, latRows);
  if (!s) return 0;
  return fetchBytes(s.lons, s.lats, footprintM, stripSource(copernicusSource(sub, () => null, '30')));
}
