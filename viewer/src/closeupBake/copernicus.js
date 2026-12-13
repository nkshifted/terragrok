// Ground from Copernicus DEM north of 60 degrees N and inside the source's bad boxes, for the
// browser's close-up bake: a port of experiments/earth_copernicus.py, operation for operation and in
// the same float64 arithmetic, so it agrees with Python to the bit. AWS Terrarium has stitching
// defects there; the land comes from Copernicus (GLO-30 where a pixel is under FINE_BELOW_M across,
// GLO-90 otherwise), averaged over the footprint by dateline.js's datelineElevation, and the sea from
// the caller's own Terrarium or the real-sea zoom-6 Terrarium pixels near by (areaSea). The chunks are closeup_pieces.py --copernicus's sets.
// No three.js or DOM here: this runs under node for the tests.
import {
  BOX_BLEND_DEG, FAKE_BLOCK_PX, FAKE_LAND_MAX_M, FAKE_RIM_PX, NORTH_BLEND_DEG, NORTH_LAT, OWN_SEA_M, QUANT_M, SEA_REACH_PX,
} from './constants.js';
import { M_PER_DEG, SEA_CEILING_M, SEA_Z, datelineElevation, fetchBytes, seaV } from './dateline.js';
import { mercLat } from './detMath.js';
import { mosaicOfTiles } from './elevation.js';

/** @typedef {import('./ndimage.js').Grid} Grid */
/** @typedef {[number, number, number, number]} Box west, south, east, north */

// earth_copernicus.QUANT_MAX_M: the largest height int16 * QUANT_M holds (8191.75 m)
const QUANT_MAX_M = 32767 * QUANT_M;

/**
 * numpy's round (np.round, np.rint): halves go to the even integer (0.5 -> 0, 1.5 -> 2, -2.5 -> -2),
 * where Math.round sends them up. The sign of zero is numpy's too (-0.5 -> -0).
 */
export function roundHalfEven(x) {
  const r = Math.round(x); // halves up; exact for every double
  // a half that Math.round sent up to an odd integer goes back down to the even one
  return r - x === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/**
 * earth_copernicus.quantised on some of a tile's heights: float32(round(h / QUANT_M) * QUANT_M),
 * half to even, in float64 and then to float32 (Math.fround). A rounded height beyond
 * +-QUANT_MAX_M throws, as the Python raises ValueError. (Python checks the whole tile; this checks
 * the pixels read.)
 * @param {Float32Array} heights
 * @param {string} what the tile, for the message
 * @returns {Float32Array}
 */
export function quantise(heights, what) {
  const out = new Float32Array(heights.length);
  for (let i = 0; i < heights.length; i++) {
    const q = Math.fround(roundHalfEven(heights[i] / QUANT_M) * QUANT_M);
    if (q > QUANT_MAX_M || q < -QUANT_MAX_M) throw new Error(`tile ${what} has heights beyond +-${QUANT_MAX_M} m`);
    out[i] = q;
  }
  return out;
}

/**
 * earth_copernicus.quantised(reader): `source` (a dateline.js copernicusSource) with its heights
 * rounded to QUANT_M on read. i16 tiles are already multiples of QUANT_M (rounding them again changes
 * nothing); set "30"'s f32 tiles at the strip's longitudes are the raw GLO-30 and need it.
 * @param {ReturnType<import('./dateline.js').copernicusSource>} source
 */
export function quantisedSource(source) {
  return {
    ...source,
    async read(t, r0, r1, c0, c1) {
      const raw = await source.read(t, r0, r1, c0, c1);
      return t.entry?.dtype === 'i16' ? raw : quantise(raw, t.name);
    },
  };
}

/**
 * earth_copernicus.area_weight: the weight of Copernicus against Terrarium at each position
 * (float64). north = clip((lat - (NORTH_LAT - NORTH_BLEND_DEG)) / NORTH_BLEND_DEG, 0, 1); each box
 * clip(1 - d / BOX_BLEND_DEG, 0, 1) with d = max(dx, dy) its distance in degrees (0 inside); the
 * largest of them. Longitudes are not wrapped.
 * @param {ArrayLike<number>} lons
 * @param {ArrayLike<number>} lats same length
 * @param {Box[]} boxes
 * @returns {Float64Array}
 */
export function areaWeight(lons, lats, boxes) {
  const out = new Float64Array(lats.length);
  for (let p = 0; p < out.length; p++) {
    const lon = lons[p], lat = lats[p];
    let w = Math.min(Math.max((lat - (NORTH_LAT - NORTH_BLEND_DEG)) / NORTH_BLEND_DEG, 0.0), 1.0);
    for (const [west, south, east, north] of boxes) {
      const dx = Math.max(Math.max(west - lon, 0.0), lon - east);
      const dy = Math.max(Math.max(south - lat, 0.0), lat - north);
      const d = Math.max(dx, dy);
      w = Math.max(w, Math.min(Math.max(1.0 - d / BOX_BLEND_DEG, 0.0), 1.0));
    }
    out[p] = w;
  }
  return out;
}

/**
 * earth_copernicus.touches_area: whether any position in the rectangle can have a weight above 0
 * (a rectangle that wraps, lonMin > lonMax, touches only through the north test).
 * @param {Box[]} boxes
 */
export function touchesArea(lonMin, lonMax, latMin, latMax, boxes) {
  if (latMax > NORTH_LAT - NORTH_BLEND_DEG) return true;
  for (const [west, south, east, north] of boxes) {
    if (lonMin > lonMax) continue;
    if (lonMax > west - BOX_BLEND_DEG && lonMin < east + BOX_BLEND_DEG && latMax > south - BOX_BLEND_DEG && latMin < north + BOX_BLEND_DEG) {
      return true;
    }
  }
  return false;
}

/** Python's integer a % b for b > 0: the result is in [0, b). */
const pyModInt = (a, b) => ((a % b) + b) % b;

/**
 * scipy's binary_dilation (r > 0) or binary_erosion (r < 0) of an h x w 0/1 mask by a
 * (2|r|+1)-square, outside the mask counting as 0: one pass along the rows, then the columns.
 * @param {Uint8Array} mask
 * @returns {Uint8Array}
 */
function squareMorph(mask, h, w, r) {
  const k = Math.abs(r), grow = r > 0;
  const pass = (src, along) => {
    const out = new Uint8Array(h * w);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let v = grow ? 0 : 1;
        for (let d = -k; d <= k && v === (grow ? 0 : 1); d++) {
          const yy = along ? y : y + d, xx = along ? x + d : x;
          const inside = yy >= 0 && yy < h && xx >= 0 && xx < w;
          const m = inside ? src[yy * w + xx] : 0;
          if (grow ? m : !m) v = grow ? 1 : 0;
        }
        out[y * w + x] = v;
      }
    }
    return out;
  };
  return pass(pass(mask, true), false);
}

/**
 * earth_copernicus.fake_land_cores: the zoom-6 pixels of `mosaic` (tiles from column tx0, row ty0)
 * at the middle of a FAKE_BLOCK_PX square of fake land, decided where `need` is set and
 * FAKE_BLOCK_PX >> 1 around. Fake land: OWN_SEA_M < height <= FAKE_LAND_MAX_M, and GLO-90
 * (`cop90`, quantised) averaged over the pixel is sea by datelineElevation's test. The pixels are
 * read in row-major order, as numpy's nonzero.
 * @param {Grid} mosaic
 * @param {Uint8Array} need
 * @param {object | (() => Promise<object | null>) | null} cop90 a quantisedSource of set "90", or an
 *   async function giving one (called only if some pixel needs the test)
 * @returns {Promise<Uint8Array>}
 */
async function fakeLandCores(mosaic, tx0, ty0, need, cop90) {
  const h = mosaic.ny, w = mosaic.nx;
  const half = Math.floor(FAKE_BLOCK_PX / 2);
  const world = 256 * 2 ** SEA_Z;
  const near = squareMorph(need, h, w, half);
  const cells = [];
  for (let k = 0; k < h * w; k++) {
    const v = mosaic.data[k];
    if (near[k] && v > OWN_SEA_M && v <= FAKE_LAND_MAX_M) cells.push(k);
  }
  const fake = new Uint8Array(h * w);
  if (cells.length) {
    const source = typeof cop90 === 'function' ? await cop90() : cop90;
    if (!source) throw new Error('the close-up data index has no Copernicus ground data here (GLO-90)');
    const lon = new Float64Array(cells.length), lat = new Float64Array(cells.length), fp = new Float64Array(cells.length);
    cells.forEach((k, i) => {
      const y = Math.floor(k / w) + ty0 * 256;
      const x = pyModInt((k % w) + tx0 * 256, world);
      lon[i] = ((x + 0.5) / world) * 360.0 - 180.0;
      lat[i] = mercLat((y + 0.5) / world);
      fp[i] = (mercLat(y / world) - mercLat((y + 1.0) / world)) * M_PER_DEG;
    });
    const sea = async (lo) => new Float64Array(lo.length).fill(-Infinity);
    const mean = await datelineElevation(lon, lat, fp, { copernicus: source, sea });
    cells.forEach((k, i) => { fake[k] = mean[i] === -Infinity ? 1 : 0; });
  }
  return squareMorph(fake, h, w, -half);
}

/**
 * earth_copernicus.area_sea: sea heights for positions Copernicus calls sea (float64, never above
 * SEA_CEILING_M). Where `own` (the caller's Terrarium height there) is below OWN_SEA_M it is kept,
 * but in the rim round fake land (a fakeLandCores pixel within +-(FAKE_BLOCK_PX >> 1) + FAKE_RIM_PX
 * of the position's pixel); elsewhere the distance-weighted average (weight 1 / (1 + dx^2 + dy^2)) of the real-sea zoom-6
 * Terrarium pixels (at or below SEA_CEILING_M) within +-SEA_REACH_PX pixels of the pixel holding the
 * position, SEA_CEILING_M if none, then min(that, SEA_CEILING_M). A function of position only.
 * @param {Float64Array} lonDeg
 * @param {Float64Array} latDeg
 * @param {ArrayLike<number>} own
 * @param {(z: number, x: number, y: number) => Promise<Float32Array>} getTile x already wrapped
 * @param {object | (() => Promise<object | null>) | null} [cop90] a quantisedSource of set "90" (or an async
 *   function giving one), for the rim: read only near fake-land candidates
 * @returns {Promise<Float64Array>}
 */
export async function areaSea(lonDeg, latDeg, own, getTile, cop90 = null) {
  const n = latDeg.length;
  const world = 256 * 2 ** SEA_Z;
  const ix = new Float64Array(n), iy = new Float64Array(n);
  let ixMin = Infinity, ixMax = -Infinity, iyMin = Infinity, iyMax = -Infinity;
  // The pixel from the position's own longitude, then made continuous across 180 degrees around
  // the middle position in whole pixels (exact), as area_sea: unwrapping the longitude first moved
  // it by an ulp depending on the other positions, which flips floor() on a pixel edge
  const ref = Math.floor(((lonDeg[n >> 1] + 180.0) / 360.0) * world);
  for (let p = 0; p < n; p++) {
    const wx = ((lonDeg[p] + 180.0) / 360.0) * world;
    const wy = seaV(latDeg[p]) * world; // the same v as terrarium_sea's (clipped to the map)
    ix[p] = ref + pyModInt(Math.floor(wx) - ref + world / 2, world) - world / 2;
    iy[p] = Math.min(Math.max(Math.floor(wy), 0), world - 1);
    ixMin = Math.min(ixMin, ix[p]); ixMax = Math.max(ixMax, ix[p]);
    iyMin = Math.min(iyMin, iy[p]); iyMax = Math.max(iyMax, iy[p]);
  }
  const r = SEA_REACH_PX;
  const tx0 = Math.floor((ixMin - r) / 256), tx1 = Math.floor((ixMax + r) / 256);
  const ty0 = Math.max(Math.floor((iyMin - r) / 256), 0), ty1 = Math.min(Math.floor((iyMax + r) / 256), 2 ** SEA_Z - 1);
  const { grid: mosaic } = await mosaicOfTiles(SEA_Z, tx0, tx1, ty0, ty1, true, getTile);
  const h = mosaic.ny, w = mosaic.nx;
  const out = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    // Sums in area_sea's order (dy outer, dx inner) in float64, so the bits match
    let num = 0.0, den = 0.0;
    for (let dy = -r; dy <= r; dy++) {
      // Rows above or below the world repeat its edge row
      let yy = Math.min(Math.max(iy[p] + dy, 0), world - 1) - ty0 * 256;
      yy = Math.min(Math.max(yy, 0), h - 1);
      for (let dx = -r; dx <= r; dx++) {
        const xx = Math.min(Math.max(ix[p] + dx - tx0 * 256, 0), w - 1);
        const v = mosaic.data[yy * w + xx];
        if (v <= SEA_CEILING_M) {
          const wt = 1.0 / (1 + dx * dx + dy * dy);
          num += wt * v;
          den += wt;
        }
      }
    }
    const avg = den > 0.0 ? num / den : SEA_CEILING_M;
    out[p] = Math.min(avg, SEA_CEILING_M);
  }
  // Own sea is kept but in the rim: cores near the positions that would keep it
  const keep = [];
  for (let p = 0; p < n; p++) if (own[p] < OWN_SEA_M) keep.push(p);
  if (keep.length) {
    const at = (p) => (iy[p] - ty0 * 256) * w + (ix[p] - tx0 * 256);
    const reach = Math.floor(FAKE_BLOCK_PX / 2) + FAKE_RIM_PX;
    let need = new Uint8Array(h * w);
    for (const p of keep) need[at(p)] = 1;
    need = squareMorph(need, h, w, reach);
    const near = squareMorph(await fakeLandCores(mosaic, tx0, ty0, need, cop90), h, w, reach);
    for (const p of keep) if (!near[at(p)]) out[p] = own[p];
  }
  return out;
}

/** The positions blend_copernicus reads: the cells with a weight above 0, in C order. */
function selection(lonCols, latRows, footprintM, boxes) {
  let lonMin = Infinity, lonMax = -Infinity, latMin = Infinity, latMax = -Infinity;
  for (const x of lonCols) { lonMin = Math.min(lonMin, x); lonMax = Math.max(lonMax, x); }
  for (const y of latRows) { latMin = Math.min(latMin, y); latMax = Math.max(latMax, y); }
  if (!touchesArea(lonMin, lonMax, latMin, latMax, boxes)) return null;
  const nx = lonCols.length, ny = latRows.length;
  const lon2 = new Float64Array(ny * nx), lat2 = new Float64Array(ny * nx);
  for (let i = 0; i < ny; i++) {
    for (let j = 0; j < nx; j++) { lon2[i * nx + j] = lonCols[j]; lat2[i * nx + j] = latRows[i]; }
  }
  const weight = areaWeight(lon2, lat2, boxes);
  const cells = [];
  for (let k = 0; k < weight.length; k++) if (weight[k] > 0.0) cells.push(k);
  if (!cells.length) return null;
  const perRow = typeof footprintM !== 'number';
  return {
    cells,
    weight,
    lons: Float64Array.from(cells, (k) => lon2[k]),
    lats: Float64Array.from(cells, (k) => lat2[k]),
    footprint: perRow ? Float64Array.from(cells, (k) => footprintM[Math.floor(k / nx)]) : footprintM,
  };
}

/** The source blend_copernicus reads: quantised GLO-30 (`fine`) or GLO-90. */
function areaSource(fine, deps) {
  const source = fine ? deps.cop30 : deps.cop90;
  if (!source || typeof source === 'function') throw new Error(`the close-up data index has no Copernicus ground data here (GLO-${fine ? 30 : 90})`);
  return quantisedSource(source);
}

/**
 * earth_copernicus.blend_copernicus: Terrarium heights `elev` (rows at `latRows`, columns at
 * `lonCols`) with Copernicus blended in by areaWeight; `elev` itself, and nothing read, where
 * touchesArea is false or no cell has a weight. The result is w * ground + (1 - w) * terrarium
 * in float64, then float32.
 * @param {Grid} elev Float32
 * @param {Float64Array} lonCols
 * @param {Float64Array} latRows
 * @param {number | ArrayLike<number>} footprintM one value, or one per row
 * @param {boolean} fine GLO-30 (pixels under FINE_BELOW_M) or GLO-90
 * @param {{boxes: Box[], cop30?: object | null, cop90?: object | null,
 *   getTile: (z: number, x: number, y: number) => Promise<Float32Array>}} deps cop30 / cop90: dateline.js copernicusSource of set "30" / "90"
 * @returns {Promise<Grid>}
 */
export async function blendCopernicus(elev, lonCols, latRows, footprintM, fine, deps) {
  const s = selection(lonCols, latRows, footprintM, deps.boxes);
  if (!s) return elev;
  const source = areaSource(fine, deps);
  // The rim's fake-land test reads GLO-90 whatever `fine` is, and rarely: deps.cop90 may be an async
  // function that loads the set's sub-index only then
  let cop90 = null;
  if (typeof deps.cop90 === 'function') {
    let loaded = null;
    cop90 = () => (loaded ??= deps.cop90().then((src) => (src ? quantisedSource(src) : null)));
  } else if (deps.cop90) {
    cop90 = quantisedSource(deps.cop90);
  }
  const own = elev.data;
  const nx = elev.nx;
  // The first column and row holding each longitude and latitude (np.unique's return_index), to
  // find a position's own height
  const colFirst = new Map(), rowFirst = new Map();
  lonCols.forEach((x, j) => { if (!colFirst.has(x)) colFirst.set(x, j); });
  latRows.forEach((y, i) => { if (!rowFirst.has(y)) rowFirst.set(y, i); });
  const sea = (lons, lats) => {
    const ownHere = Float64Array.from(lons, (x, p) => own[rowFirst.get(lats[p]) * nx + colFirst.get(x)]);
    return areaSea(lons, lats, ownHere, deps.getTile, cop90);
  };
  const ground = await datelineElevation(s.lons, s.lats, s.footprint, { copernicus: source, getTile: deps.getTile, sea });
  const out = Float32Array.from(own);
  s.cells.forEach((k, p) => {
    const w = s.weight[k];
    out[k] = w * ground[p] + (1.0 - w) * own[k];
  });
  return { data: out, ny: elev.ny, nx };
}

/**
 * The bytes of Copernicus chunks blendCopernicus fetches for a window (0 where it reads nothing),
 * from the set's sub-index alone.
 * @param {Float64Array} lonCols
 * @param {Float64Array} latRows
 * @param {number} footprintM
 * @param {boolean} fine
 * @param {Box[]} boxes
 * @param {ReturnType<import('./dateline.js').copernicusSource>} source the set `fine` picks
 */
export function areaFetchBytes(lonCols, latRows, footprintM, fine, boxes, source) {
  const s = selection(lonCols, latRows, footprintM, boxes);
  return s ? fetchBytes(s.lons, s.lats, s.footprint, source) : 0;
}
