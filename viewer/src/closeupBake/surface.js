// The surface steps of earth_closeup.bake_closeup, between the elevation and the hydrology:
// stage2_server._relax_angle_of_repose, stage2_server._apply_biome_surface_refinement (its
// nx > 1024 branch) and biome_profile.compute_biome_hydrology_profile. Ported operation by
// operation; where numpy works in float32 the arithmetic is rounded to float32 at each step
// (Math.fround), so the results agree with the Python ones to rounding. No three.js or DOM here:
// this runs under node for the tests.

import { gaussianFilter } from './ndimage.js';

/** @typedef {import('./ndimage.js').Grid} Grid */

const f = Math.fround;
const clip = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

/** Python's round(): halves go to the even neighbour. */
function pyRound(x) {
  const r = Math.round(x);
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/**
 * np.gradient(a, dx) on a float32 array: central differences inside, one-sided at the edges, in
 * float32. Returns the derivative along rows (gy) and along columns (gx).
 * @param {Grid} g
 * @param {number} dx
 */
export function gradient32(g, dx) {
  const { data, ny, nx } = g;
  const two = f(2 * dx), one = f(dx);
  const gy = new Float32Array(ny * nx), gx = new Float32Array(ny * nx);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const i = y * nx + x;
      gx[i] = x === 0 ? f(f(data[i + 1] - data[i]) / one)
        : x === nx - 1 ? f(f(data[i] - data[i - 1]) / one)
          : f(f(data[i + 1] - data[i - 1]) / two);
      gy[i] = y === 0 ? f(f(data[i + nx] - data[i]) / one)
        : y === ny - 1 ? f(f(data[i] - data[i - nx]) / one)
          : f(f(data[i + nx] - data[i - nx]) / two);
    }
  }
  return { gy, gx };
}

const RELAX_MIN_EXCESS = 0.25; // stage2_server.RELAX_MIN_EXCESS

/**
 * Talus relaxation of land pixels: slopes steeper than `maxSlopeDeg` over `cellSizeM` give up part
 * of their excess height, each pixel only while it is more than RELAX_MIN_EXCESS over.
 * @param {Grid} elev
 * @param {number} cellSizeM
 * @param {number} maxSlopeDeg
 * @param {number} iterations
 * @returns {Grid} Float32
 */
export function relaxAngleOfRepose(elev, cellSizeM, maxSlopeDeg, iterations) {
  const { ny, nx } = elev;
  let out = Float32Array.from(elev.data);
  const maxDiff = f(Math.tan(maxSlopeDeg * (Math.PI / 180)) * cellSizeM);
  const maxDiag = f(Math.tan(maxSlopeDeg * (Math.PI / 180)) * cellSizeM * 1.4142135);
  const k1 = f(0.42), k2 = f(0.28);
  const land = new Uint8Array(ny * nx);
  const excess = new Float32Array(ny * nx);
  for (let it = 0; it < iterations; it++) {
    let moved = false;
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = y * nx + x;
        const up = out[y > 0 ? i - nx : i], dn = out[y < ny - 1 ? i + nx : i];
        const lt = out[x > 0 ? i - 1 : i], rt = out[x < nx - 1 ? i + 1 : i];
        const cap = Math.max(f(Math.min(up, dn, lt, rt) + maxDiff), 0);
        const ex = Math.max(f(out[i] - cap), 0);
        excess[i] = ex > RELAX_MIN_EXCESS ? ex : 0;
        land[i] = out[i] > 0 ? 1 : 0;
        if (land[i] && excess[i] > 0) moved = true;
      }
    }
    const next = new Float32Array(out.length);
    for (let i = 0; i < out.length; i++) next[i] = land[i] ? f(out[i] - f(excess[i] * k1)) : out[i];
    out = next;

    // The diagonals too (np.roll wraps; the edge pixels are left out below)
    const wrap = (i, n) => (i + n) % n;
    const final = new Float32Array(out.length);
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = y * nx + x;
        const edge = y === 0 || y === ny - 1 || x === 0 || x === nx - 1;
        if (edge || !land[i]) { final[i] = out[i]; continue; }
        const ym = wrap(y - 1, ny) * nx, yp = wrap(y + 1, ny) * nx, xm = wrap(x - 1, nx), xp = wrap(x + 1, nx);
        const dMin = Math.min(out[ym + xm], out[ym + xp], out[yp + xm], out[yp + xp]);
        const dEx = Math.max(f(out[i] - Math.max(f(dMin + maxDiag), 0)), 0);
        if (dEx > RELAX_MIN_EXCESS) {
          final[i] = f(out[i] - f(dEx * k2));
          moved = true;
        } else final[i] = out[i];
      }
    }
    out = final;
    if (!moved) break; // nor would any later pass move anything
  }
  return { data: out, ny, nx };
}

/**
 * Dunes on hot dry flats and smooth snowfields on cold ground, blended over `elev`. Only the
 * branch real bakes take (nx > 1024: Terrain Diffusion's own crags need no micro detail added);
 * smaller grids throw unless `allowSmall`, which then also skips the micro detail (tests only).
 * @param {Grid} elev
 * @param {Grid} tempC
 * @param {Grid} precipMm
 * @param {number} worldSpanM
 * @param {number} seed
 * @param {{allowSmall?: boolean}} [opts]
 * @returns {Grid} Float32
 */
export function biomeSurfaceRefinement(elev, tempC, precipMm, worldSpanM, seed, { allowSmall = false } = {}) {
  const { ny, nx } = elev;
  if (nx <= 1024 && !allowSmall) {
    throw new Error(`biomeSurfaceRefinement: only grids wider than 1024 px are ported (got ${nx}); the narrower ones add micro detail`);
  }
  const minWeight = 0.05;
  const count = ny * nx;
  const e = elev.data;
  const out = Float64Array.from(e); // craggy = elev.copy()
  let out32 = true; // still float32 values: numpy only leaves float32 when a float64 term joins the sum
  const land = new Float32Array(count);
  for (let i = 0; i < count; i++) land[i] = e[i] > 2 ? 1 : 0;
  const sigmaScale = Math.max(1, nx / 1024);

  const t = tempC.data, p = precipMm.data;
  const desertW = new Float32Array(count), glacierW = new Float32Array(count);
  let desertMax = 0, glacierMax = 0;
  for (let i = 0; i < count; i++) {
    desertW[i] = f(clip(f(f(t[i] - 12) / 8), 0, 1) * clip(f(f(340 - p[i]) / 180), 0, 1));
    glacierW[i] = clip(f(f(-2.5 - t[i]) / f(4.5)), 0, 1);
    if (desertW[i] > desertMax) desertMax = desertW[i];
    if (glacierW[i] > glacierMax) glacierMax = glacierW[i];
  }

  if (desertMax > minWeight) {
    // Wind-sculpted dune waves at two scales, only on gentle desert floors
    const ang = ((seed % 360) * Math.PI) / 180;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    const cellM = worldSpanM / Math.max(nx, 1);
    const waves = new Float64Array(count);
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const u = (x * cos + y * sin) * cellM;
        const v = (-x * sin + y * cos) * cellM;
        waves[y * nx + x] = Math.sin(u * 0.011 + Math.sin(v * 0.007) * 2.2) * 3.8 + Math.sin(u * 0.032 + Math.cos(v * 0.019) * 1.4) * 1.4;
      }
    }
    const warp = gaussianFilter({ data: waves, ny, nx }, 1.5 * sigmaScale, 'reflect', Float64Array).data;
    const { gy, gx } = gradient32(elev, worldSpanM / Math.max(nx - 1, 1));
    const smooth = gaussianFilter(elev, 2.2 * sigmaScale, 'nearest').data;
    const k42 = f(0.42), k85 = f(0.85);
    for (let i = 0; i < count; i++) {
      const flat = clip(f(1 - f(f(Math.hypot(gx[i], gy[i])) / k42)), 0, 1);
      const blend = f(f(f(desertW[i] * flat) * land[i]) * k85);
      out[i] = f(out[i] * f(1 - blend)) + (smooth[i] + warp[i] * flat) * blend;
    }
    out32 = false;
  }

  if (glacierMax > minWeight) {
    const ice = gaussianFilter(elev, 2.0 * sigmaScale, 'nearest').data;
    const k72 = f(0.72);
    for (let i = 0; i < count; i++) {
      const blend = f(f(glacierW[i] * land[i]) * k72);
      const mixed = f(ice[i] * blend);
      out[i] = out32 ? f(f(out[i] * f(1 - blend)) + mixed) : out[i] * f(1 - blend) + mixed;
    }
  }
  return { data: Float32Array.from(out), ny, nx };
}

/** numpy's pairwise_sum for float32: 8 running sums in blocks up to 128, halving above that. */
function pairwiseSum32(a, start, n) {
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res = f(res + a[start + i]);
    return res;
  }
  if (n <= 128) {
    const r = Array.from({ length: 8 }, (_, j) => a[start + j]);
    let i = 8;
    for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j] = f(r[j] + a[start + i + j]);
    let res = f(f(f(r[0] + r[1]) + f(r[2] + r[3])) + f(f(r[4] + r[5]) + f(r[6] + r[7])));
    for (; i < n; i++) res = f(res + a[start + i]);
    return res;
  }
  let n2 = Math.floor(n / 2);
  n2 -= n2 % 8;
  return f(pairwiseSum32(a, start, n2) + pairwiseSum32(a, start + n2, n - n2));
}

/** np.mean of a 1-D float32 array: the pairwise sum of all of it in float32, divided by the count (checked against numpy at lengths 5 to 5000). */
export function meanFloat32(a) {
  const n = a.length;
  return f(pairwiseSum32(a, 0, n) / n);
}

/**
 * Biome, liquid runoff and the lake and river budgets, from temperature (deg C) and precipitation
 * (mm/yr). Same keys as the Python dict; the two rasters are Grids (Float32).
 * @param {Grid} elev
 * @param {Grid} tempC
 * @param {Grid} precipMm
 * @param {number} resScale
 */
export function biomeHydrologyProfile(elev, tempC, precipMm, resScale) {
  const { ny, nx } = elev;
  const count = ny * nx;
  const e = elev.data, t = tempC.data, p = precipMm.data;
  let landCount = 0;
  for (let i = 0; i < count; i++) if (e[i] > 0.5) landCount++;
  const useAll = landCount === 0;

  const runoff = new Float32Array(count), moist = new Float32Array(count);
  const sel = [];
  for (let i = 0; i < count; i++) {
    const freeze = clip(f(f(t[i] + 3) / f(5.5)), 0, 1);
    const evapFloor = f(180 + clip(f(f(t[i] - 10) * 8), 0, 130));
    const aridity = clip(f(f(p[i] - evapFloor) / 560), 0, f(1.65));
    runoff[i] = f(freeze * aridity);
    moist[i] = f(clip(f(f(p[i] - 140) / 920), f(0.02), f(0.96)) * clip(f(f(t[i] + f(3.5)) / 7), 0, 1));
    if (useAll || e[i] > 0.5) sel.push(i);
  }
  const meanOf = (a) => meanFloat32(Float32Array.from(sel, (i) => a[i]));
  const meanT = meanOf(t), meanP = meanOf(p), wetness = meanOf(runoff);

  let biome, maxLakes, maxRivers, minLakeRunoff;
  if (meanT < -3.5) {
    biome = 'Polar Glacier'; maxLakes = 0; maxRivers = 0; minLakeRunoff = 0.35;
  } else if (wetness < 0.14 || (meanP < 300 && meanT > 12)) {
    biome = 'Arid Desert'; maxLakes = 0; maxRivers = 0; minLakeRunoff = 0.35;
  } else if (meanT < 2.5 && wetness < 0.45) {
    biome = 'Arctic Tundra';
    maxLakes = Math.max(0, pyRound(wetness * 6));
    maxRivers = Math.max(1, pyRound(wetness * 10));
    minLakeRunoff = 0.16;
  } else if (wetness < 0.36) {
    biome = 'Dry Steppe';
    maxLakes = Math.max(0, pyRound((wetness - 0.14) * 5));
    maxRivers = Math.max(1, pyRound((wetness - 0.08) * 10));
    minLakeRunoff = 0.22;
  } else if (meanT > 18 && meanP > 1050) {
    biome = 'Tropical Rainforest'; maxLakes = 10; maxRivers = 22; minLakeRunoff = 0.15;
  } else {
    biome = 'Temperate Highlands';
    const tNorm = clip((wetness - 0.30) / 0.65, 0, 1);
    maxLakes = pyRound(3 + tNorm * 7);
    maxRivers = pyRound(6 + tNorm * 14);
    minLakeRunoff = 0.15;
  }

  return {
    biome,
    mean_t: meanT,
    mean_p: meanP,
    wetness,
    runoff_map: { data: runoff, ny, nx },
    abs_moist: { data: moist, ny, nx },
    max_lakes: maxLakes,
    max_spring_rivers: maxRivers,
    min_lake_runoff: minLakeRunoff,
    min_lake_cells: pyRound(28 * resScale),
  };
}
