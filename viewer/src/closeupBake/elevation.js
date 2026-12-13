// Elevation for the browser's close-up bake: earth_closeup.read_elevation (with the north's and the
// bad boxes' Copernicus blend of copernicus.js, then the 180 degree dateline blend of dateline.js)
// and the earth_bake helpers under it, ported in the same order of operations and with float32
// where the Python is float32.
import { mercToLonLat } from './geo.js';
import { RAD, ceilLog2, cos as detCos } from './detMath.js';
import { decodeTerrariumPng } from './png.js';
import { gaussianFilter, mapCoordinates1 } from './ndimage.js';
import { blendDateline, touchesStrip, windowLonLat } from './dateline.js';
import { blendCopernicus } from './copernicus.js';
import { FINE_BELOW_M } from './constants.js';

/** @typedef {import('./ndimage.js').Grid} Grid */

const TILE = 256;
const EARTH_CIRCUMFERENCE_M = 40075017.0;
const TERRARIUM_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

export const COARSE_Z = 7; // the coarse source, 8x coarser than zoom 10: its sea has soundings
const SEA_SHELF_PX = 10; // the water deepens from the shore to its floor over this many source pixels
const SEA_SHELVE_M = 40.0; // ...and by at least this much a pixel
const FLAT_SEA_RANGE_M = [-5.0, 10.0]; // a flat sheet at these heights is sea where the coarse source has sea
const FLAT_SEA_UNSOUNDED_M = 20.0; // flat sea's floor is the coarse soundings, but at least this deep
const FLAT_SHEET_TOL_M = 0.25; // where the coarse sea is deeper than that, neighbours this close are one sheet
const SOUNDED_BLEND_PX = 40; // beside sea with soundings, flat sea eases from their depth to its own over this many pixels

const f32 = Math.fround;

/**
 * Terrarium RGBA pixels to metres: r*256 + g + b/256 - 32768.
 * @param {Uint8ClampedArray} rgba
 * @returns {Float32Array}
 */
export function decodeTerrarium(rgba) {
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = rgba[4 * i] * 256 + rgba[4 * i + 1] + rgba[4 * i + 2] / 256 - 32768;
  return out;
}

/**
 * One Terrarium tile from the public bucket. Three attempts in all. The PNG is decoded here
 * (png.js), not through a canvas, whose pixels Firefox may randomize. `x` must already be wrapped
 * into 0..2^z-1.
 * @returns {Promise<Float32Array>} 256 x 256 metres
 */
export async function fetchTerrariumTile(z, x, y) {
  const backoffMs = [250, 1000];
  let failure;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, backoffMs[attempt - 1]));
    try {
      const res = await fetch(TERRARIUM_URL(z, x, y));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await decodeTerrariumPng(new Uint8Array(await res.arrayBuffer()), TILE);
    } catch (err) {
      failure = err;
    }
  }
  throw new Error(`elevation tile ${z}/${x}/${y} could not be fetched`, { cause: failure });
}

/** Tiles of one zoom in raster order, glued into one grid. getTile gets x wrapped into the world. */
export async function mosaicOfTiles(z, tx0, tx1, ty0, ty1, clampY, getTile) {
  const n = 2 ** z;
  const jobs = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      jobs.push(getTile(z, ((tx % n) + n) % n, clampY ? Math.min(Math.max(ty, 0), n - 1) : ty));
    }
  }
  const tiles = await Promise.all(jobs);
  const w = tx1 - tx0 + 1, h = ty1 - ty0 + 1;
  const nx = w * TILE;
  const data = new Float32Array(h * TILE * nx);
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const t = tiles[r * w + c];
      for (let y = 0; y < TILE; y++) data.set(t.subarray(y * TILE, (y + 1) * TILE), (r * TILE + y) * nx + c * TILE);
    }
  }
  return { grid: { data, ny: h * TILE, nx }, count: jobs.length };
}

/**
 * The source at COARSE_Z, read at the pixels of a zoom-`z` mosaic whose first tile is (tx0, ty0).
 * By position alone, so every mosaic over a place reads the same values there.
 * @param {number} tx0
 * @param {number} ty0
 * @param {[number, number]} shape [rows, columns] of the mosaic
 * @param {number} z
 * @param {(z: number, x: number, y: number) => Promise<Float32Array>} getTile
 * @returns {Promise<Grid>} Float32
 */
export async function coarseOnMosaic(tx0, ty0, shape, z, getTile) {
  const [h, w] = shape;
  const f = 2.0 ** (z - COARSE_Z);
  const cy = new Float64Array(h), cx = new Float64Array(w);
  for (let i = 0; i < h; i++) cy[i] = (ty0 * TILE + i + 0.5) / f - 0.5;
  for (let j = 0; j < w; j++) cx[j] = (tx0 * TILE + j + 0.5) / f - 0.5;
  const cty0 = Math.floor((cy[0] - 1) / TILE), cty1 = Math.floor((cy[h - 1] + 1) / TILE);
  const ctx0 = Math.floor((cx[0] - 1) / TILE), ctx1 = Math.floor((cx[w - 1] + 1) / TILE);
  const { grid } = await mosaicOfTiles(COARSE_Z, ctx0, ctx1, cty0, cty1, true, getTile);
  const rows = new Float64Array(h * w), cols = new Float64Array(h * w);
  for (let i = 0; i < h; i++) {
    for (let j = 0; j < w; j++) {
      rows[i * w + j] = cy[i] - cty0 * TILE;
      cols[i * w + j] = cx[j] - ctx0 * TILE;
    }
  }
  return mapCoordinates1(grid, rows, cols, h, w);
}

/** For each pixel, how many of its eight neighbours are within tol of it (edges: nearest). */
function sameAsNeighbours(a, ny, nx, tol) {
  const out = new Uint8Array(ny * nx);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = y * nx + x;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dy && !dx) continue;
          const yy = Math.min(Math.max(y + dy, 0), ny - 1), xx = Math.min(Math.max(x + dx, 0), nx - 1);
          if (f32(Math.abs(f32(a[yy * nx + xx] - a[i]))) <= tol[i]) n++;
        }
      }
      out[i] = n;
    }
  }
  return out;
}

/** scipy binary_erosion with the default cross and border_value=1 (the edge counts as set). */
function erodeBorderSet(m, ny, nx) {
  const out = new Uint8Array(ny * nx);
  const on = (y, x) => y < 0 || y >= ny || x < 0 || x >= nx || m[y * nx + x] !== 0;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      out[y * nx + x] = on(y, x) && on(y - 1, x) && on(y + 1, x) && on(y, x - 1) && on(y, x + 1) ? 1 : 0;
    }
  }
  return out;
}

/**
 * earth_bake.sea_level_water: give depth to sea the source records as a flat sheet, so it bakes
 * as water rather than bare ground. `coarse` is the source at COARSE_Z on the same pixels, whose
 * sea has soundings. Returns `mosaic` itself when nothing changes.
 * @param {Grid} mosaic Float32
 * @param {Grid} coarse Float32, same shape
 * @returns {Grid} Float32
 */
export function seaLevelWater(mosaic, coarse) {
  const { data: m, ny, nx } = mosaic;
  const c = coarse.data;
  const size = ny * nx;
  const [lo, hi] = FLAT_SEA_RANGE_M;
  const candidate = new Uint8Array(size);
  let any = false;
  for (let i = 0; i < size; i++) {
    if (m[i] === 0 || (m[i] >= lo && m[i] <= hi && c[i] < 0)) { candidate[i] = 1; any = true; }
  }
  if (!any) return mosaic;
  const tol = new Float32Array(size);
  for (let i = 0; i < size; i++) tol[i] = c[i] < -FLAT_SEA_UNSOUNDED_M ? FLAT_SHEET_TOL_M : 0;
  const same = sameAsNeighbours(m, ny, nx, tol);
  const seed = new Uint8Array(size);
  any = false;
  for (let i = 0; i < size; i++) if (candidate[i] && same[i] >= 6) { seed[i] = 1; any = true; }
  if (!any) return mosaic;
  // And its rim, up to the shore: pixels of the same value beside the water
  const water = new Uint8Array(size);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = y * nx + x;
      if (!candidate[i]) continue;
      let w = seed[i] === 1;
      for (let dy = -1; dy <= 1 && !w; dy++) {
        for (let dx = -1; dx <= 1 && !w; dx++) {
          const sy = y + dy, sx = x + dx; // the neighbour whose value is read (edge: nearest)
          // rim |= seed shifted onto this pixel, and its value within tol of this one's
          if (sy < 0 || sy >= ny || sx < 0 || sx >= nx) continue; // seed is padded with False
          if (seed[sy * nx + sx] && f32(Math.abs(f32(m[sy * nx + sx] - m[i]))) <= tol[i]) w = true;
        }
      }
      water[i] = w ? 1 : 0;
    }
  }
  // Distance to the nearest land, capped, by repeated erosion: the same answer whatever part of
  // the world the mosaic covers. Sea with soundings beside the water is not a shore.
  const dist = new Float32Array(size);
  let inside = new Uint8Array(size);
  for (let i = 0; i < size; i++) inside[i] = water[i] || m[i] < 0 ? 1 : 0;
  for (let k = 0; k < SEA_SHELF_PX; k++) {
    for (let i = 0; i < size; i++) dist[i] += inside[i];
    inside = erodeBorderSet(inside, ny, nx);
  }
  const out = new Float32Array(m);
  for (let i = 0; i < size; i++) {
    if (!water[i]) continue;
    const floor = Math.min(c[i], -FLAT_SEA_UNSOUNDED_M);
    const a = f32(floor * f32(dist[i] / SEA_SHELF_PX));
    const b = Math.max(f32(-dist[i] * SEA_SHELVE_M), floor);
    out[i] = Math.min(a, b);
  }
  // The soundings beside the water spread into it a pixel a step (the four neighbours), the
  // shallowest reaching a pixel winning; the bed there eases from them to its own
  let reach = new Float32Array(size).fill(NaN);
  let anySounded = false;
  for (let i = 0; i < size; i++) if (m[i] < 0 && !water[i]) { reach[i] = m[i]; anySounded = true; }
  if (anySounded) {
    const steps = new Uint8Array(size);
    for (let k = 1; k < SOUNDED_BLEND_PX; k++) {
      const next = new Float32Array(reach);
      let grew = false;
      for (let y = 0; y < ny; y++) {
        for (let x = 0; x < nx; x++) {
          const i = y * nx + x;
          if (!water[i] || !Number.isNaN(reach[i])) continue;
          let near = NaN;
          const take = (j) => { const v = reach[j]; if (!Number.isNaN(v) && !(v <= near)) near = v; };
          if (y > 0) take(i - nx);
          if (y < ny - 1) take(i + nx);
          if (x > 0) take(i - 1);
          if (x < nx - 1) take(i + 1);
          if (!Number.isNaN(near)) { next[i] = near; steps[i] = k; grew = true; }
        }
      }
      reach = next;
      if (!grew) break;
    }
    for (let i = 0; i < size; i++) {
      if (!steps[i]) continue;
      const t = f32(steps[i] / SOUNDED_BLEND_PX);
      out[i] = f32(reach[i] + f32(f32(out[i] - reach[i]) * t));
    }
  }
  return { data: out, ny, nx };
}

/**
 * earth_closeup.read_elevation: real elevation (m) at Mercator positions u (columns) x v (rows),
 * from the coarsest Terrarium zoom whose pixels are no bigger than the close-up's, with Copernicus
 * blended in north of 60 degrees N and in the bad boxes (copernicus.js blendCopernicus: GLO-30 where
 * a pixel is under FINE_BELOW_M across), then the ground near 180 degrees (dateline.js blendDateline).
 * `sources.boxes` are index.json's "defects"; cop30 and cop90 are dateline.js copernicusSource of
 * sets "30" and "90", each needed only where it is read (a read without it throws; cop90 may be an
 * async function giving it, for the sea's fake-land rim, which reads it rarely). With no
 * `sources`, there are no boxes and no Copernicus data.
 * @param {Float64Array} u
 * @param {Float64Array} v
 * @param {number} realMPerPx
 * @param {(z: number, x: number, y: number) => Promise<Float32Array>} getTile 256 x 256 metres; x already wrapped
 * @param {{boxes: Array<[number, number, number, number]>, cop30?: object | null, cop90?: object | null} | null} [sources]
 * @returns {Promise<Grid>} Float32, v.length rows by u.length columns
 */
export async function readElevation(u, v, realMPerPx, getTile, sources = null) {
  const lat = mercToLonLat(0.5, v[Math.floor(v.length / 2)])[1];
  let z = ceilLog2((EARTH_CIRCUMFERENCE_M * detCos(lat * RAD)) / (TILE * realMPerPx));
  z = Math.min(Math.max(z, 0), 15);
  const worldPx = TILE * 2 ** z;
  const sx = u.map((a) => a * worldPx - 0.5), sy = v.map((a) => a * worldPx - 0.5);
  const tx0 = Math.floor(sx[0] / TILE) - 1, tx1 = Math.floor(sx[sx.length - 1] / TILE) + 1;
  const ty0 = Math.floor(sy[0] / TILE) - 1, ty1 = Math.floor(sy[sy.length - 1] / TILE) + 1;
  let { grid: mosaic } = await mosaicOfTiles(z, tx0, tx1, ty0, ty1, false, getTile);
  const coarse = await coarseOnMosaic(tx0, ty0, [mosaic.ny, mosaic.nx], z, getTile);
  mosaic = seaLevelWater(mosaic, coarse); // flat sea in the source
  const step = sx[1] - sx[0];
  // Python calls gaussian_filter without a mode: scipy's default, 'reflect'
  if (step > 1.0) mosaic = gaussianFilter(mosaic, 0.42 * step, 'reflect');
  const ny = v.length, nx = u.length;
  const rows = new Float64Array(ny * nx), cols = new Float64Array(ny * nx);
  for (let i = 0; i < ny; i++) {
    for (let j = 0; j < nx; j++) {
      rows[i * nx + j] = sy[i] - ty0 * TILE;
      cols[i * nx + j] = sx[j] - tx0 * TILE;
    }
  }
  let elev = mapCoordinates1(mosaic, rows, cols, ny, nx);
  const { lonCols, latRows } = windowLonLat(u, v);
  // North of 60 N and in the source's bad boxes the ground comes from Copernicus: GLO-30 where a
  // pixel is under FINE_BELOW_M across. Then the 180-degree strip, which wins.
  const cop30 = sources?.cop30 ?? null;
  elev = await blendCopernicus(elev, lonCols, latRows, realMPerPx, realMPerPx < FINE_BELOW_M, {
    boxes: sources?.boxes ?? [], cop30, cop90: sources?.cop90 ?? null, getTile,
  });
  // Near 180 degrees Terrarium is misplaced: the ground there comes from dateline.js
  if (!cop30 && touchesStrip(Math.min(...lonCols), Math.max(...lonCols))) {
    throw new Error('the close-up data index has no ground data near 180°');
  }
  return blendDateline(elev, lonCols, latRows, realMPerPx, { copernicus: cop30, getTile });
}
