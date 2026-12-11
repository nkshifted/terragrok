// The finishing steps of earth_closeup.bake_closeup, after the hydrology: basins.dry_landlocked_basins,
// export_viewer_worlds.compute_curvature_ao and find_landmarks, chart.pack_climate, and the packers
// of experiments/tile_pack.py (viewer/src/tilePack.js is their reader and they are its exact
// inverse). Ported operation by operation; where numpy works in float32 the arithmetic is rounded
// to float32 at each step (Math.fround). No three.js or DOM here: this runs under node for the tests.

import {
  CLIMATE_PRECIP_RANGE, CLIMATE_SEASON_MAX, CLIMATE_TEMP_RANGE, LAKE_MASK_MIN, PAN_LEVEL_M,
} from './constants.js';
import { binaryOpening, gaussianFilter, label, laplace, zoom1 } from './ndimage.js';
import { gradient32 } from './surface.js';

/** @typedef {import('./ndimage.js').Grid} Grid */

const f = Math.fround;
const clip = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

/** np.rint / np.round: halves go to the even neighbour. */
function rint(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/**
 * Ground below sea level that does not reach the grid's edge is a dry pan: raised to PAN_LEVEL_M,
 * and, unless a lake covers it, reported (opened twice, so specks drop out) as salt flat. Below-sea
 * ground is connected 8-ways; ground that touches an edge is ocean and left alone.
 * @param {Grid} elev
 * @param {Grid | null} [lakeU8]
 * @returns {{elev: Grid, salt: Grid}} salt is Uint8; elev is `elev` itself when no pan is found, else a Float32 copy
 */
export function dryLandlockedBasins(elev, lakeU8 = null) {
  const { ny, nx, data } = elev;
  const below = new Uint8Array(ny * nx);
  for (let i = 0; i < below.length; i++) below[i] = data[i] <= 0 ? 1 : 0;
  const { labels } = label({ data: below, ny, nx }, true);
  const ocean = new Set([0]);
  for (let x = 0; x < nx; x++) { ocean.add(labels[x]); ocean.add(labels[(ny - 1) * nx + x]); }
  for (let y = 0; y < ny; y++) { ocean.add(labels[y * nx]); ocean.add(labels[y * nx + nx - 1]); }
  const dry = new Uint8Array(ny * nx);
  let any = false;
  for (let i = 0; i < dry.length; i++) {
    if (below[i] && !ocean.has(labels[i]) && (!lakeU8 || lakeU8.data[i] < LAKE_MASK_MIN)) { dry[i] = 1; any = true; }
  }
  const mask = { data: dry, ny, nx };
  if (!any) return { elev, salt: mask };
  const out = Float32Array.from(data);
  for (let i = 0; i < dry.length; i++) if (dry[i]) out[i] = PAN_LEVEL_M;
  return { elev: { data: out, ny, nx }, salt: binaryOpening(mask, false, 2) };
}

/** np.percentile(values, q) with the default linear interpolation; `values` is sorted in place. */
function percentile(values, q) {
  values.sort();
  const virtual = (values.length - 1) * (q / 100);
  const lo = Math.floor(virtual), hi = Math.min(lo + 1, values.length - 1);
  const t = virtual - lo;
  const a = values[lo], b = values[hi], diff = b - a;
  return t >= 0.5 ? b - diff * (1 - t) : a + diff * t;
}

/**
 * Multi-scale cavity/ridge shading: the fine Laplacian and the height above a sigma-4 blur, scaled
 * so the 96th percentile of |curvature| is 0.45 either side of the mid grey 0.5. Float64 throughout.
 * @param {Grid} elev
 * @returns {Grid} Uint8
 */
export function curvatureAo(elev) {
  const { ny, nx } = elev;
  const e = { data: Float64Array.from(elev.data), ny, nx };
  const lap = laplace(e, Float64Array).data;
  const blur = gaussianFilter(e, 4.0, 'reflect', Float64Array).data;
  const curv = new Float64Array(ny * nx);
  for (let i = 0; i < curv.length; i++) curv[i] = 0.55 * -lap[i] + 0.45 * (e.data[i] - blur[i]);
  const scale = Math.max(percentile(Float64Array.from(curv, Math.abs), 96), 1.0);
  const out = new Uint8Array(curv.length);
  for (let i = 0; i < out.length; i++) out[i] = clip(0.5 + 0.45 * (curv[i] / scale), 0, 1) * 255.0;
  return { data: out, ny, nx };
}

/**
 * chart.pack_climate: RGBA8 climate raster (temperature, rainfall, seasonality, ice class) at
 * n x n, over the fixed ranges. Alpha is 255 where `cover` is under 0.5 (or absent), else
 * 254 - round(254 * ice / cover).
 * @param {Grid} temp
 * @param {Grid} precip
 * @param {Grid} season
 * @param {number} n
 * @param {Grid | null} [ice]
 * @param {Grid | null} [cover]
 * @returns {Uint8Array} n * n * 4, channels interleaved
 */
export function packClimate(temp, precip, season, n, ice = null, cover = null) {
  const fit = (g) => (g.ny === n ? Float32Array.from(g.data) : zoom1({ ...g, data: Float32Array.from(g.data) }, n / g.ny).data); // float32 like numpy's asarray(dtype=float32)
  const finite = (g) => ({ ...g, data: Float32Array.from(g.data, (v) => (v !== v ? 0 : v)) }); // nan_to_num
  const u8 = (g, lo, hi) => {
    const a = fit(g), out = new Uint8Array(a.length);
    const flo = f(lo), span = f(hi - lo), k = f(255);
    for (let i = 0; i < a.length; i++) out[i] = clip(f(f(f(a[i] - flo) / span) * k), 0, 255);
    return out;
  };
  const t = u8(temp, ...CLIMATE_TEMP_RANGE), p = u8(precip, ...CLIMATE_PRECIP_RANGE), s = u8(season, 0, CLIMATE_SEASON_MAX);
  const alpha = new Uint8Array(n * n).fill(255);
  if (ice && cover) {
    const c = fit(finite(cover)), i = fit(finite(ice));
    const floor = f(1e-6), k = f(254);
    for (let j = 0; j < alpha.length; j++) {
      const frac = clip(f(i[j] / Math.max(c[j], floor)), 0, 1);
      alpha[j] = c[j] >= 0.5 ? 254 - rint(f(k * frac)) : 255;
    }
  }
  const out = new Uint8Array(n * n * 4);
  for (let j = 0; j < n * n; j++) {
    out[4 * j] = t[j]; out[4 * j + 1] = p[j]; out[4 * j + 2] = s[j]; out[4 * j + 3] = alpha[j];
  }
  return out;
}

/**
 * The five scenic spots of a close-up as fractions of the grid (x across, y down), rounded to 4
 * places: spawn plains, highest peak, a lake shore, a river crossing and the coast. Same logic as
 * export_viewer_worlds.find_landmarks, including its float32 slope.
 * @param {Grid} elev
 * @param {Grid} rivU8
 * @param {Grid} lakU8
 * @param {Array<{id: number, areaCells: number, level: number, cx: number, cz: number}>} lakes
 * @param {Array<{startLake: number, dest: string, points: number[][]}>} rivers
 * @param {number} worldSpanM
 * @returns {{plains: number[], peak: number[], lake: number[], river: number[], coast: number[]}}
 */
export function findLandmarks(elev, rivU8, lakU8, lakes, rivers, worldSpanM) {
  const { ny, nx } = elev;
  const e = elev.data, riv = rivU8.data, lak = lakU8.data;
  const count = ny * nx;
  const { gy, gx } = gradient32(elev, worldSpanM / (nx - 1));
  const deg = f(180 / Math.PI);
  const slope = new Float32Array(count);
  for (let i = 0; i < count; i++) slope[i] = f(f(Math.atan(f(Math.hypot(gx[i], gy[i])))) * deg);
  const land = new Uint8Array(count);
  for (let i = 0; i < count; i++) land[i] = e[i] > 2.5 && lak[i] < 128 ? 1 : 0;

  const norm = (r, c) => [Number((c / (nx - 1)).toFixed(4)), Number((r / (ny - 1)).toFixed(4))];
  const toCol = (x, add) => Math.trunc(clip((x / worldSpanM + 0.5) * (nx - 1) + add, 2, nx - 3));
  const toRow = (z, add) => Math.trunc(clip((z / worldSpanM + 0.5) * (ny - 1) + add, 2, ny - 3));
  const first = (list, key) => list.reduce((best, x) => (key(x) > key(best) ? x : best));

  // 1. Highest peak
  let peak = 0;
  for (let i = 1; i < count; i++) if (e[i] > e[peak]) peak = i;
  const pr = Math.floor(peak / nx), pc = peak % nx;

  // 2. Alpine lake: the highest one of a decent size, on the shore by its spillway
  let lr, lc;
  if (lakes.length) {
    const scenic = lakes.filter((lk) => lk.areaCells >= 80);
    const best = first(scenic.length ? scenic : lakes, (lk) => lk.level);
    const out = rivers.find((rv) => rv.startLake === best.id);
    if (out && out.points.length > 3) {
      const pt = out.points[2];
      lc = toCol(pt[0], 2); lr = toRow(pt[1], 2);
    } else {
      lc = toCol(best.cx, 0); lr = toRow(best.cz, 0);
    }
  } else {
    lr = pr; lc = pc;
  }

  // 3. River crossing: the middle of the longest sea-bound river
  const seaRivers = rivers.filter((rv) => rv.dest === 'sea');
  const candidates = seaRivers.length ? seaRivers : rivers;
  const main = candidates.length ? first(candidates, (rv) => rv.points.length) : null;
  let rr, rc;
  if (main) {
    const mid = main.points[Math.floor(main.points.length / 2)];
    rc = toCol(mid[0], 2); rr = toRow(mid[1], 0);
  } else {
    rr = pr; rc = pc;
  }

  // 4. Spawn plains: open ground nearest the middle, well inside the rim
  let maxH = count ? e[0] : 1;
  for (let i = 1; i < count; i++) if (e[i] > maxH) maxH = e[i];
  const mountainCeil = f(Math.max(maxH * 0.42, 55));
  const highCeil = f(Math.max(maxH * 0.55, 80));
  const inland = (y, x) => Math.min(Math.min(y, ny - 1 - y) / Math.max(ny - 1, 1), Math.min(x, nx - 1 - x) / Math.max(nx - 1, 1)) >= 0.12;
  const softInland = (y, x) => Math.min(Math.min(y, ny - 1 - y) / Math.max(ny - 1, 1), Math.min(x, nx - 1 - x) / Math.max(nx - 1, 1)) >= 0.06;
  const tiers = [
    (i, y, x) => land[i] && inland(y, x) && riv[i] < 30 && e[i] > 6 && e[i] < mountainCeil && slope[i] < 12,
    (i, y, x) => land[i] && inland(y, x) && riv[i] < 40 && e[i] > 4 && e[i] < mountainCeil && slope[i] < 18,
    (i, y, x) => land[i] && softInland(y, x) && lak[i] < 128 && e[i] > 3 && e[i] < highCeil && slope[i] < 26,
    (i, y, x) => land[i] && softInland(y, x) && e[i] > 3 && slope[i] < 30,
  ];
  let plr = Math.floor(ny / 2), plc = Math.floor(nx / 2);
  const cy = ny * 0.5, cx = nx * 0.5;
  for (const ok of tiers) {
    let bestD = Infinity, bi = -1;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = y * nx + x;
        if (!ok(i, y, x)) continue;
        const d = (y - cy) ** 2 + (x - cx) ** 2;
        if (d < bestD) { bestD = d; bi = i; }
      }
    }
    if (bi >= 0) { plr = Math.floor(bi / nx); plc = bi % nx; break; }
  }

  // 5. Coast: where the main river meets the sea, or a gentle beach if there is none
  let cr, cc;
  if (main) {
    const mouth = main.points[Math.max(main.points.length - 6, 0)];
    cc = toCol(mouth[0], 3); cr = toRow(mouth[1], 0);
  } else {
    const beach = (i) => e[i] > f(1.2) && e[i] < 6.5 && slope[i] < 15;
    let total = 0;
    for (let i = 0; i < count; i++) if (beach(i)) total++;
    if (total > 0) {
      let want = Math.floor(total / 2), pick = -1;
      for (let i = 0; i < count; i++) if (beach(i) && want-- === 0) { pick = i; break; }
      cr = Math.floor(pick / nx); cc = pick % nx;
    } else {
      cr = plr; cc = plc;
    }
  }

  return { plains: norm(plr, plc), peak: norm(pr, pc), lake: norm(lr, lc), river: norm(rr, rc), coast: norm(cr, cc) };
}

/** Gzip bytes. */
async function gzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * tile_pack.pack_heights: heights in steps of `step` from `offset` (clipped to 16 bits), differenced
 * down and then across, as a low-byte plane then a high-byte plane, gzipped. The inverse of
 * tilePack.js decodeHeights.
 * @param {Grid} h
 * @param {number} offset world metres
 * @param {number} step world metres
 * @returns {Promise<Uint8Array>}
 */
export async function packHeights(h, offset, step) {
  const { ny, nx } = h;
  const count = ny * nx;
  const d = new Uint16Array(count);
  for (let i = 0; i < count; i++) d[i] = clip(rint((h.data[i] - offset) / step), 0, 65535);
  // Uint16Array wraps like the reader's arithmetic; going backwards keeps the originals to subtract
  for (let i = count - 1; i >= nx; i--) d[i] -= d[i - nx];
  for (let y = 0; y < ny; y++) for (let x = nx - 1; x >= 1; x--) d[y * nx + x] -= d[y * nx + x - 1];
  const raw = new Uint8Array(count * 2);
  for (let i = 0; i < count; i++) { raw[i] = d[i] & 255; raw[count + i] = d[i] >> 8; }
  return gzip(raw);
}

/**
 * tile_pack.pack_planes: one plane per channel, each differenced across, concatenated, gzipped.
 * The inverse of tilePack.js decodePlanes.
 * @param {Uint8Array} rgba n * n * channels, channels interleaved
 * @param {number} n
 * @param {number} channels
 * @returns {Promise<Uint8Array>}
 */
export async function packPlanes(rgba, n, channels) {
  const count = n * n;
  if (rgba.length !== count * channels) throw new Error(`packPlanes: expected ${count * channels} bytes, got ${rgba.length}`);
  const raw = new Uint8Array(count * channels);
  for (let ch = 0; ch < channels; ch++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const v = rgba[(y * n + x) * channels + ch];
        raw[ch * count + y * n + x] = x === 0 ? v : (v - rgba[(y * n + x - 1) * channels + ch]) & 255;
      }
    }
  }
  return gzip(raw);
}
