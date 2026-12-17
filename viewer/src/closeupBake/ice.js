// The ice sheets in a close-up: earth_ice.ice_at and apply_ice, reading the BedMachine chunks
// experiments/closeup_pieces.py cuts (its docstring documents them). A read is a function of
// position alone: each point is projected to the grid's polar stereographic plane (PROJ's `stere`,
// as rasterio.warp.transform does it) and weights the 4 x 4 cells around it by the cubic B-spline
// (scipy's map_coordinates, order 3, no prefilter). No three.js or DOM here: this runs under node
// for the tests.
import { DEGREES_PER_RADIAN, RADIANS_PER_DEGREE } from './geo.js';
import { gunzip } from '../tilePack.js';

const f = Math.fround;
const READ_REACH = 2; // earth_ice.READ_REACH
const MASK_OCEAN = 0, MASK_GROUNDED = 2, MASK_FLOATING = 3, MASK_VOSTOK = 4;
const ICE_MIN_M = 1.0, OCEAN_MIN_DEPTH_M = 40.0;
const TINY = f(1e-6); // numpy 2 compares and clips a float32 array with the Python float 1e-6 as float32
const ONE = 1.0;

// WGS84, as PROJ's ellipsoid setup computes it
const A = 6378137.0;
const FLAT = 1 / 298.257223563;
const E = Math.sqrt(2 * FLAT - FLAT * FLAT);
const HALF_PI = Math.PI / 2;

/** PROJ's pj_tsfn (PROJ 9): exp(-isometric latitude). */
function tsfn(phi, sinphi) {
  const cosphi = Math.cos(phi);
  return Math.exp(E * Math.atanh(E * sinphi)) * (sinphi > 0 ? cosphi / (1 + sinphi) : (1 - sinphi) / cosphi);
}

/** PROJ's adjlon: a longitude in radians back into -pi..pi (it lets it overshoot by 1e-12). */
function adjlon(lam) {
  if (Math.abs(lam) < Math.PI + 1e-12) return lam;
  lam += Math.PI;
  lam -= 2 * Math.PI * Math.floor(lam / (2 * Math.PI));
  return lam - Math.PI;
}

/**
 * PROJ's ellipsoidal polar stereographic forward (stere, lat_0 = +-90, with lat_ts), operation for
 * operation, split into its per-latitude and per-longitude halves. A point's x is a * (k(lat) * sin
 * lam), its y a * (-k(lat) * cos lam), where k is `rowK` and (sin lam, cos lam) is `colSinCos`.
 * @param {{lat0: number, latTs: number, lon0: number}} proj
 */
export function polarStereographic({ lat0, latTs, lon0 }) {
  const south = lat0 < 0;
  const phits = Math.abs(latTs * RADIANS_PER_DEGREE);
  let t = Math.sin(phits);
  let akm1 = Math.cos(phits) / tsfn(phits, t);
  t *= E;
  akm1 /= Math.sqrt(1 - t * t);
  const lam0 = lon0 * RADIANS_PER_DEGREE;
  return {
    rowK(latDeg) {
      let phi = latDeg * RADIANS_PER_DEGREE;
      let sinphi = Math.sin(phi);
      if (south) {
        phi = -phi;
        sinphi = -sinphi;
      }
      return Math.abs(phi - HALF_PI) < 1e-15 ? 0 : akm1 * tsfn(phi, sinphi);
    },
    colSinCos(lonDeg) {
      const lam = adjlon(lonDeg * RADIANS_PER_DEGREE - lam0);
      const c = Math.cos(lam);
      return [Math.sin(lam), south ? -c : c];
    },
    /** [x, y] in metres, as rasterio.warp.transform('EPSG:4326', crs, ...) gives them. */
    forward(lonDeg, latDeg) {
      const k = this.rowK(latDeg);
      const [s, c] = this.colSinCos(lonDeg);
      return [A * (k * s), A * (-k * c)];
    },
  };
}

/** An IEEE half (as its 16 bits) to a number: every half is exact in a double. */
function halfToFloat(h) {
  const exp = (h >> 10) & 0x1f, frac = h & 0x3ff;
  const sign = h & 0x8000 ? -1 : 1;
  if (exp === 0) return sign * frac * 2 ** -24;
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * (1024 + frac) * 2 ** (exp - 25);
}

/**
 * One chunk, unzipped, to the planes a read weights: per cell `flags` (bit 0 a surface, bit 1 ice,
 * bit 2 sea, bit 3 a bed), and `surface` and `bed` with 0 where there is none.
 * @param {Uint8Array} raw
 * @param {number} h
 * @param {number} w
 */
export function parseIceChunk(raw, h, w) {
  const n = h * w;
  if (raw.length !== 5 * n) throw new Error(`ice chunk: expected ${5 * n} bytes, got ${raw.length}`);
  const flags = new Uint8Array(n), surface = new Float32Array(n), bed = new Float32Array(n);
  const s0 = n, s1 = 2 * n, b0 = 3 * n, b1 = 4 * n;
  for (let i = 0; i < n; i++) {
    const m = raw[i];
    const s = halfToFloat(raw[s0 + i] | (raw[s1 + i] << 8));
    const b = halfToFloat(raw[b0 + i] | (raw[b1 + i] << 8));
    let fl = 0;
    if (s === s) {
      fl |= 1;
      surface[i] = s;
      if (m === MASK_GROUNDED || m === MASK_VOSTOK || m === MASK_FLOATING) fl |= 2;
      if (m === MASK_OCEAN) fl |= 4;
    }
    if (b === b) {
      fl |= 8;
      bed[i] = b;
    }
    flags[i] = fl;
  }
  return { flags, surface, bed };
}

/**
 * Where a region's grid puts the window's points (u columns by v rows, Mercator): sample_grid's
 * row r and column c of each point, which points are near enough to read, and the corner (r0, c0)
 * of the window of cells sample_grid reads. null when no point is near.
 */
function placePoints(u, v, region) {
  const ny = v.length, nx = u.length;
  const proj = polarStereographic(region.proj);
  const { x0, y0, dx, dy, rows, cols } = region;
  const k = new Float64Array(ny), sn = new Float64Array(nx), cs = new Float64Array(nx);
  // earth_ice (shared with the map tiles) takes the row's latitude from numpy's arctan / sinh, not det_math
  for (let j = 0; j < ny; j++) k[j] = proj.rowK(Math.atan(Math.sinh(Math.PI * (1 - 2 * v[j]))) * DEGREES_PER_RADIAN);
  for (let i = 0; i < nx; i++) [sn[i], cs[i]] = proj.colSinCos(u[i] * 360.0 - 180.0);
  const r = new Float64Array(ny * nx), c = new Float64Array(ny * nx), near = new Uint8Array(ny * nx);
  let rMin = Infinity, cMin = Infinity, any = false;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const p = j * nx + i;
      const x = A * (k[j] * sn[i]), y = A * (-k[j] * cs[i]);
      const rr = (y - y0) / dy, cc = (x - x0) / dx;
      r[p] = rr;
      c[p] = cc;
      if (rr > -READ_REACH && rr < rows - 1 + READ_REACH && cc > -READ_REACH && cc < cols - 1 + READ_REACH) {
        near[p] = 1;
        any = true;
        if (rr < rMin) rMin = rr;
        if (cc < cMin) cMin = cc;
      }
    }
  }
  if (!any) return null;
  return { r, c, near, r0: Math.floor(rMin) - (READ_REACH - 1), c0: Math.floor(cMin) - (READ_REACH - 1) };
}

/**
 * The chunks (keys as in index7.json: chunkRow * chunkCols + chunkCol) holding a cell some point of
 * the window weights, of those the region has. Sorted.
 * @param {Float64Array} u
 * @param {Float64Array} v
 * @param {object} region index7.json's ice[<region>]
 * @returns {number[]}
 */
export function iceChunksFor(u, v, region) {
  const placed = placePoints(u, v, region);
  if (!placed) return [];
  const { r, c, near, r0, c0 } = placed;
  const { rows, cols, chunk } = region;
  const chunkCols = Math.ceil(cols / chunk);
  const want = new Set();
  for (let p = 0; p < near.length; p++) {
    if (!near[p]) continue;
    const ra = r0 + Math.floor(r[p] - r0) - 1, ca = c0 + Math.floor(c[p] - c0) - 1;
    const rLo = Math.max(ra, 0), rHi = Math.min(ra + 3, rows - 1), cLo = Math.max(ca, 0), cHi = Math.min(ca + 3, cols - 1);
    for (let cr = Math.floor(rLo / chunk); cr <= Math.floor(rHi / chunk); cr++) {
      for (let cc = Math.floor(cLo / chunk); cc <= Math.floor(cHi / chunk); cc++) want.add(cr * chunkCols + cc);
    }
  }
  const have = new Set(region.chunks);
  return [...want].filter((key) => have.has(key)).sort((a, b) => a - b);
}

/**
 * Fetches and parses a region's chunks. `get(path)` resolves a path under closeup_pieces/ to an
 * ArrayBuffer (gzip) or null; a chunk the index lists must be there.
 * @param {object} region index7.json's ice[<region>]
 * @param {number[]} keys from iceChunksFor
 * @param {(path: string) => Promise<ArrayBuffer | null>} get
 * @returns {Promise<{region: object, chunks: Map<number, object>}>}
 */
export async function loadIceChunks(region, keys, get) {
  const { rows, cols, chunk } = region;
  const chunkCols = Math.ceil(cols / chunk);
  const chunks = new Map();
  await Promise.all(keys.map(async (key) => {
    const cr = Math.floor(key / chunkCols), cc = key % chunkCols;
    const buf = await get(`${region.path}/${cr}_${cc}.icez`);
    if (!buf) throw new Error('the ice sheet data could not be fetched');
    const h = Math.min(chunk, rows - cr * chunk), w = Math.min(chunk, cols - cc * chunk);
    chunks.set(key, { ...parseIceChunk(await gunzip(buf), h, w), w });
  }));
  return { region, chunks };
}

/** scipy's get_spline_interpolation_weights, order 3, for the fractional part of x. */
function splineWeights(x, out) {
  x -= Math.floor(x);
  const y = x, z = 1.0 - x;
  out[1] = (y * y * (y - 2.0) * 3.0 + 4.0) / 6.0;
  out[2] = (z * z * (z - 2.0) * 3.0 + 4.0) / 6.0;
  out[0] = (z * z * z) / 6.0;
  out[3] = 1.0 - out[0] - out[1] - out[2];
}

/** earth_ice.sample_grid for one region: {cover, ice, ocean, surface, bed} as Float32Arrays. */
function sampleRegion(u, v, { region, chunks }) {
  const n = u.length * v.length;
  const out = { cover: new Float32Array(n), ice: new Float32Array(n), ocean: new Float32Array(n), surface: new Float32Array(n), bed: new Float32Array(n) };
  const placed = placePoints(u, v, region);
  if (!placed) return out;
  const { r, c, near, r0, c0 } = placed;
  const { rows, cols, chunk } = region;
  const chunkCols = Math.ceil(cols / chunk);
  const wr = new Float64Array(4), wc = new Float64Array(4);
  const clip = (x) => (x < TINY ? 0 : Math.min(x, ONE));
  for (let p = 0; p < n; p++) {
    if (!near[p]) continue;
    // scipy reads the window at (r - r0, c - c0); the filter starts a cell before the floor
    const ar = r[p] - r0, ac = c[p] - c0;
    splineWeights(ar, wr);
    splineWeights(ac, wc);
    const rs = r0 + Math.floor(ar) - 1, cs = c0 + Math.floor(ac) - 1;
    let tCover = 0.0, tIce = 0.0, tOcean = 0.0, tSurf = 0.0, tBedOk = 0.0, tBed = 0.0;
    for (let a = 0; a < 4; a++) {
      const R = rs + a;
      if (R < 0 || R >= rows) continue; // zeros past the grid: adding 0 changes no sum
      const cr = Math.floor(R / chunk);
      for (let b = 0; b < 4; b++) {
        const C = cs + b;
        if (C < 0 || C >= cols) continue;
        const ch = chunks.get(cr * chunkCols + Math.floor(C / chunk));
        if (!ch) continue; // a chunk not written has no surface and no bed
        const i = (R - cr * chunk) * ch.w + (C % chunk);
        const fl = ch.flags[i];
        if (!fl) continue;
        const w = wr[a] * wc[b]; // (1 * row weight) * column weight
        if (fl & 1) {
          tCover += w;
          tSurf += ch.surface[i] * wr[a] * wc[b];
          if (fl & 2) tIce += w;
          if (fl & 4) tOcean += w;
        }
        if (fl & 8) {
          tBedOk += w;
          tBed += ch.bed[i] * wr[a] * wc[b];
        }
      }
    }
    const cover = f(tCover);
    const surf = f(f(tSurf) / Math.max(cover, TINY));
    const bedCover = f(tBedOk);
    const bedM = bedCover > TINY ? f(f(tBed) / Math.max(bedCover, TINY)) : surf;
    out.cover[p] = clip(cover);
    out.ice[p] = clip(f(tIce));
    out.ocean[p] = clip(f(tOcean));
    out.surface[p] = cover >= TINY ? surf : 0;
    out.bed[p] = cover >= TINY ? bedM : 0;
  }
  return out;
}

/**
 * earth_ice.ice_at: what BedMachine says at the grid u (columns) by v (rows), Mercator 0..1, or null
 * when it gives no point any cover. `icePieces` holds the regions loadIceChunks loaded; Python reads
 * both grids and merges them (_combine), and a region not loaded reads as nothing there.
 * @param {Float64Array} u
 * @param {Float64Array} v
 * @param {Array<{region: object, chunks: Map<number, object>}>} icePieces
 * @returns {{cover: Grid, ice: Grid, ocean: Grid, surface: Grid, bed: Grid} | null}
 */
export function iceAt(u, v, icePieces) {
  const ny = v.length, nx = u.length, n = ny * nx;
  const parts = icePieces.map((pieces) => sampleRegion(u, v, pieces));
  // _combine over the two grids, in float32: sums of covers, fractions capped by the cover, heights
  // weighted by cover. A grid that reads nothing adds exact zeros.
  const cover = new Float32Array(n), ice = new Float32Array(n), ocean = new Float32Array(n);
  const surface = new Float32Array(n), bed = new Float32Array(n);
  let any = false;
  for (let p = 0; p < n; p++) {
    let total = 0, iceSum = 0, oceanSum = 0, surfSum = 0, bedSum = 0;
    for (const part of parts) {
      total = f(total + part.cover[p]);
      iceSum = f(iceSum + part.ice[p]);
      oceanSum = f(oceanSum + part.ocean[p]);
      surfSum = f(surfSum + f(part.surface[p] * part.cover[p]));
      bedSum = f(bedSum + f(part.bed[p] * part.cover[p]));
    }
    const cv = Math.min(total, ONE);
    cover[p] = cv;
    ice[p] = Math.min(iceSum, cv);
    ocean[p] = Math.min(oceanSum, cv);
    const safe = Math.max(total, TINY);
    surface[p] = f(surfSum / safe);
    bed[p] = f(bedSum / safe);
    if (cv > 0) any = true;
  }
  if (!any) return null;
  const grid = (data) => ({ data, ny, nx });
  return { cover: grid(cover), ice: grid(ice), ocean: grid(ocean), surface: grid(surface), bed: grid(bed) };
}

/**
 * earth_ice.apply_ice, in float32: heights corrected by what BedMachine says, per pixel.
 * @param {Grid} elevM metres
 * @param {{cover: Grid, ice: Grid, ocean: Grid, surface: Grid, bed: Grid} | null} s
 * @returns {{elev: Grid, iceLand: Uint8Array | null}}
 */
export function applyIce(elevM, s) {
  if (!s) return { elev: elevM, iceLand: null };
  const n = elevM.data.length;
  const out = new Float32Array(n), iceLand = new Uint8Array(n);
  const iceMin = f(ICE_MIN_M), deep = f(-OCEAN_MIN_DEPTH_M);
  for (let p = 0; p < n; p++) {
    const ice = s.ice.data[p], ocean = s.ocean.data[p], surf = s.surface.data[p], bedM = s.bed.data[p];
    const free = f(f(s.cover.data[p] - ice) - ocean);
    let e = f(elevM.data[p]);
    e = f(e + f(f(ice + free) * f(surf - e)));
    if (ice >= 0.5) e = Math.max(e, iceMin);
    if (free >= 0.5 && e <= 0) e = Math.max(surf, iceMin);
    const bed = Number.isFinite(bedM) ? Math.min(bedM, deep) : deep;
    if (ocean >= 0.5 && e > 0) e = bed;
    out[p] = e;
    iceLand[p] = ice >= 0.5 || free >= 0.5 ? 1 : 0;
  }
  return { elev: { data: out, ny: elevM.ny, nx: elevM.nx }, iceLand };
}
