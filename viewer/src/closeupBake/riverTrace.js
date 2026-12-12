// The river half of export_viewer_worlds.solve_physical_hydrology, step 5: one traced course (a
// list of cells down the receiver tree) becomes a smoothed spline with water heights, widths and
// slopes, and its bed is carved into the ground. Ported operation by operation, float32 where numpy
// works in float32 (Math.fround at each step, Python scalars cast to float32 as NumPy 2 does), and
// the small numpy / scipy / Python helpers it leans on are here too. hydrology.js drives it. No
// three.js or DOM here: this runs under node for the tests.

const f = Math.fround;

export const HOLLOW_FOLLOW_M = 1.5; // export_viewer_worlds.HOLLOW_FOLLOW_M

/** np.rint / Python round() to an integer: halves go to the even neighbour. */
export function rint(x) {
  const r = Math.round(x);
  return r - x === 0.5 && r % 2 !== 0 ? r - 1 : r;
}

/** Python's round(x, nd) on a float: the exact binary value rounded to nd decimals, exact halves to even. */
export function pyRound(x, nd) {
  const scaled = Math.abs(x) * 10 ** nd;
  if (Math.abs(scaled - Math.floor(scaled) - 0.5) > 1e-6) return Number(x.toFixed(nd));
  // Close to a half: decide from the exact decimal expansion
  const s = Math.abs(x).toFixed(100);
  const cut = s.indexOf('.') + 1 + nd;
  const tail = s.slice(cut);
  const kept = s.slice(0, cut).replace(/\.$/, '');
  if (!/^50*$/.test(tail)) return Number(x.toFixed(nd));
  const lastDigit = Number(kept.replace('.', '').at(-1));
  const down = Number(kept);
  const r = lastDigit % 2 === 0 ? down : down + 10 ** -nd;
  return Number((x < 0 ? -r : r).toFixed(nd));
}

/** numpy's pairwise sum of a float64 array (blocks of 128, eight accumulators). */
export function pairwiseSum64(a, start = 0, n = a.length) {
  if (n < 8) {
    let res = 0;
    for (let i = 0; i < n; i++) res += a[start + i];
    return res;
  }
  if (n <= 128) {
    const r = [0, 1, 2, 3, 4, 5, 6, 7].map((j) => a[start + j]);
    let i = 8;
    for (; i < n - (n % 8); i += 8) for (let j = 0; j < 8; j++) r[j] += a[start + i + j];
    let res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
    for (; i < n; i++) res += a[start + i];
    return res;
  }
  let n2 = Math.floor(n / 2);
  n2 -= n2 % 8;
  return pairwiseSum64(a, start, n2) + pairwiseSum64(a, start + n2, n - n2);
}

/** np.percentile(values, q) with the default 'linear' method. `values` is sorted in place. */
export function percentileLinear(values, q) {
  values.sort();
  const n = values.length;
  const quantile = q / 100;
  const vi = (n - 1) * quantile;
  if (vi >= n - 1) return values[n - 1];
  const prev = Math.floor(vi);
  const a = values[prev], b = values[prev + 1];
  const t = vi - prev;
  const diff = b - a;
  return t >= 0.5 ? b - diff * (1 - t) : a + diff * t;
}

/** np.linspace(start, stop, num). */
export function linspace(start, stop, num) {
  const out = new Float64Array(num);
  if (num === 1) { out[0] = start; return out; }
  const div = num - 1, delta = stop - start, step = delta / div;
  for (let i = 0; i < num; i++) out[i] = step === 0 ? (i / div) * delta + start : i * step + start;
  out[num - 1] = stop;
  return out;
}

/**
 * scipy.ndimage.gaussian_filter of a 1-D array, mode 'nearest' (truncate 4): scipy's kernel and
 * its symmetric correlate1d sum (the centre, then pairs from the outside in).
 * @param {Float64Array | Float32Array} a
 * @param {number} sigma
 * @param {boolean} [float32] round the result to float32 (the input was a float32 array)
 */
export function gaussian1d(a, sigma, float32 = false) {
  const radius = Math.trunc(4 * sigma + 0.5);
  const size = 2 * radius + 1;
  const w = new Float64Array(size);
  const c = -0.5 / (sigma * sigma);
  for (let k = -radius; k <= radius; k++) w[k + radius] = Math.exp(c * (k * k));
  const sum = pairwiseSum64(w);
  for (let k = 0; k < size; k++) w[k] /= sum;
  const n = a.length;
  const out = float32 ? new Float32Array(n) : new Float64Array(n);
  const at = (i) => a[i < 0 ? 0 : i >= n ? n - 1 : i];
  for (let i = 0; i < n; i++) {
    let s = a[i] * w[radius];
    for (let j = -radius; j < 0; j++) s += (at(i + j) + at(i - j)) * w[j + radius];
    out[i] = s;
  }
  return out;
}

const minAccumulate = (a) => {
  for (let i = 1; i < a.length; i++) if (a[i - 1] < a[i]) a[i] = a[i - 1];
  return a;
};
const clip = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

const F052 = f(0.52), F095 = f(0.95), F045 = f(0.45), F0025 = f(0.025), F070 = f(0.70), F05 = f(0.5);
const F035 = f(0.35), F065 = f(0.65), F025 = f(0.25), F072 = f(0.72);

/**
 * Scratch rasters for the carve: each river's nearest-sample distance, water height and width per
 * cell (Python allocates them per river; here they are reset over the box the last river touched).
 */
export function carveScratch(n) {
  return { d: new Float32Array(n).fill(Infinity), wy: new Float32Array(n), w: new Float32Array(n) };
}

/**
 * One river of step 5: profile, widths, spline points and the carve (applied to `carved` and
 * `channel` in place). Returns the river's entry for rivers_data.
 * @param {object} s the solve's state: {ny, nx, cellM, worldSpanM, elev (Float32Array), filled
 *   (Float64Array), lakeId (Int32Array), lakeLevels (Map), seeded, daMax, nodeWaterY (Map),
 *   carved (Float32Array), channel (Float32Array), scratch}
 * @param {{path: {r: Int32Array, c: Int32Array, da: Float64Array}, source: string, startLake: number, dest: string, destLake: number}} t
 */
export function carveRiver(s, t) {
  const { ny, nx, cellM, worldSpanM, elev, filled, lakeId, lakeLevels, nodeWaterY, carved, channel, scratch } = s;
  const { path, source, startLake, dest, destLake } = t;
  const L = path.r.length;
  const ptsR = Float64Array.from(path.r), ptsC = Float64Array.from(path.c), ptsDa = path.da;

  let smR = ptsR, smC = ptsC;
  if (L > 6) {
    smR = gaussian1d(ptsR, 1.35);
    smC = gaussian1d(ptsC, 1.35);
    smR[0] = ptsR[0]; smR[L - 1] = ptsR[L - 1];
    smC[0] = ptsC[0]; smC[L - 1] = ptsC[L - 1];
  }

  const samp = new Float64Array(L);
  for (let i = 0; i < L; i++) {
    const j = clip(rint(smR[i]), 0, ny - 1) * nx + clip(rint(smC[i]), 0, nx - 1);
    const fillH = filled[j];
    samp[i] = Math.min(fillH, elev[j] + 0.25);
    if (s.seeded) samp[i] = Math.max(samp[i], fillH - HOLLOW_FOLLOW_M);
  }
  const fromLake = source === 'lake' && lakeLevels.has(startLake);
  const toLake = dest === 'lake' && lakeLevels.has(destLake);
  const endNode = path.r[L - 1] * nx + path.c[L - 1];
  if (fromLake) samp[0] = lakeLevels.get(startLake);
  if (dest === 'sea') samp[L - 1] = -0.25;
  else if (toLake) samp[L - 1] = lakeLevels.get(destLake);
  else if (dest === 'confluence' && nodeWaterY.has(endNode)) samp[L - 1] = nodeWaterY.get(endNode);

  const mono = minAccumulate(samp);
  const sm = gaussian1d(mono, 1.5);
  let waterY = new Float64Array(L);
  for (let i = 0; i < L; i++) waterY[i] = Math.min(sm[i], mono[i]);
  if (fromLake) {
    waterY[0] = lakeLevels.get(startLake);
    waterY = minAccumulate(waterY);
  }
  if (dest === 'sea') {
    waterY[L - 1] = -0.25;
    const nTail = Math.min(6, L);
    for (let k = 1; k < nTail; k++) {
      const frac = k / nTail;
      waterY[L - k] = Math.min(waterY[L - k], waterY[L - nTail] * (1.0 - frac) + -0.25 * frac);
    }
  } else if (toLake) waterY[L - 1] = lakeLevels.get(destLake);
  else if (dest === 'confluence' && nodeWaterY.has(endNode)) waterY[L - 1] = Math.min(waterY[L - 1], nodeWaterY.get(endNode));

  // Slope
  const slopeIn = new Float64Array(L);
  for (let i = 0; i < L; i++) {
    const dr = i ? smR[i] - smR[i - 1] : 0, dc = i ? smC[i] - smC[i - 1] : 0;
    const step = Math.max(Math.hypot(dr, dc) * cellM, cellM);
    const dh = Math.max(-(i ? waterY[i] - waterY[i - 1] : 0), 0.0);
    slopeIn[i] = clip(dh / step, 0.0, 1.0);
  }
  const slopes = gaussian1d(slopeIn, 1.6);

  // Valley-floor width either side (HAND ray cast)
  const qNorm = new Float64Array(L);
  for (let i = 0; i < L; i++) qNorm[i] = clip(ptsDa[i] / Math.max(s.daMax, 1.0), 1e-5, 1.0);
  const nSteps = Math.max(4, rint(72.0 / cellM));
  let valleyW = new Float32Array(L);
  for (const sign of [-1.0, 1.0]) {
    for (let i = 0; i < L; i++) {
      const i0 = Math.max(i - 1, 0), i1 = Math.min(i + 1, L - 1);
      const drT = smR[i1] - smR[i0], dcT = smC[i1] - smC[i0];
      const tLen = Math.max(Math.hypot(drT, dcT), 1e-6);
      const nrP = -dcT / tLen, ncP = drT / tLen;
      const handTol = 1.8 + 3.2 * qNorm[i] ** 0.35;
      let clear = nSteps;
      for (let k = 1; k <= nSteps; k++) {
        const r = rint(smR[i] + sign * nrP * k), c = rint(smC[i] + sign * ncP * k);
        const blocked = r < 0 || r >= ny || c < 0 || c >= nx
          || elev[clip(r, 0, ny - 1) * nx + clip(c, 0, nx - 1)] - waterY[i] > handTol;
        if (blocked) { clear = Math.max(k - 1, 1); break; }
      }
      valleyW[i] = f(valleyW[i] + f(clear * cellM));
    }
  }
  valleyW = gaussian1d(valleyW, 2.5, true);

  // Hydraulic geometry
  const wConf = new Float64Array(L);
  for (let i = 0; i < L; i++) {
    const wQ = 2.6 + 24.0 * qNorm[i] ** 0.45;
    const slopeEff = clip(slopes[i], 0.004, 0.38);
    const slopeFactor = clip((0.045 / slopeEff) ** 0.24, 0.62, 2.35);
    wConf[i] = Math.min(wQ * slopeFactor, Math.max(f(valleyW[i] * F072), wQ * 0.62));
  }
  const widths = gaussian1d(wConf, 2.2);
  for (let i = 0; i < L; i++) widths[i] = clip(widths[i], 1.6, 68.0);
  if (source === 'spring') {
    const taper = linspace(0.35, 1.0, Math.min(10, L));
    for (let i = 0; i < taper.length; i++) widths[i] *= taper[i];
  } else if (source === 'lake') widths[0] = Math.max(widths[0], 5.5);
  if (dest === 'sea') {
    const flare = linspace(1.0, 1.85, Math.min(8, L));
    for (let j = 0; j < flare.length; j++) widths[L - flare.length + j] *= flare[j];
  }

  // Spline, and each cell's nearest river sample within the bank zone
  const { d: closestD, wy: closestWy, w: closestW } = scratch;
  let tR0 = ny, tR1 = 0, tC0 = nx, tC1 = 0;
  const points = [];
  for (let i = 0; i < L; i++) {
    const rr = smR[i], cc = smC[i], wy = waterY[i], wM = widths[i], sl = slopes[i];
    const flush = (i === 0 && source === 'lake') || (i === L - 1 && (dest === 'lake' || dest === 'sea'));
    const ribbonY = flush ? wy : wy - 0.15;
    const node = path.r[i] * nx + path.c[i];
    if (!nodeWaterY.has(node)) nodeWaterY.set(node, ribbonY);
    const wx = (cc / (nx - 1) - 0.5) * worldSpanM, wz = (rr / (ny - 1) - 0.5) * worldSpanM;
    points.push([pyRound(wx, 2), pyRound(wz, 2), pyRound(ribbonY, 2), pyRound(wM, 2), pyRound(sl, 3)]);

    const ir = clip(rint(rr), 0, ny - 1), ic = clip(rint(cc), 0, nx - 1);
    if (lakeId[ir * nx + ic] > 0) continue;
    const halfW = wM * 0.52;
    const bankW = Math.max(wM * 0.95, halfW + cellM * 1.4);
    const rad = Math.ceil(bankW / cellM) + 1;
    const r0 = Math.max(0, ir - rad), r1 = Math.min(ny, ir + rad + 1);
    const c0 = Math.max(0, ic - rad), c1 = Math.min(nx, ic + rad + 1);
    let any = false;
    for (let y = r0; y < r1; y++) {
      for (let x = c0; x < c1; x++) {
        const dM = Math.hypot(y - rr, x - cc) * cellM;
        const j = y * nx + x;
        if (dM < bankW && dM < closestD[j]) {
          closestD[j] = dM; closestWy[j] = ribbonY; closestW[j] = wM;
          any = true;
        }
      }
    }
    if (any) {
      tR0 = Math.min(tR0, r0); tR1 = Math.max(tR1, r1);
      tC0 = Math.min(tC0, c0); tC1 = Math.max(tC1, c1);
    }
  }

  // Carve each cell once, from its nearest sample (float32, as numpy computes it)
  if (tR0 < tR1 && tC0 < tC1) {
    const cell14 = f(cellM * 1.4), cell11 = f(cellM * 1.1);
    for (let y = tR0; y < tR1; y++) {
      for (let x = tC0; x < tC1; x++) {
        const j = y * nx + x;
        const cd = closestD[j];
        if (!(cd < Infinity) || lakeId[j] !== 0) continue;
        const cwy = closestWy[j], cw = closestW[j], sub = carved[j];
        const halfWg = f(cw * F052);
        const bankWg = Math.max(f(cw * F095), f(halfWg + cell14));
        const bed = f(F045 + Math.min(f(cw * F0025), F070));
        const ratio = f(cd / Math.max(halfWg, F05));
        const chanProf = clip(f(1 - f(ratio * ratio)), 0, 1);
        const floorH = f(cwy - f(bed * f(F035 + f(F065 * chanProf))));
        const tBank = clip(f(f(cd - halfWg) / Math.max(f(bankWg - halfWg), F05)), 0, 1);
        const blend = f(f(tBank * tBank) * f(3 - f(2 * tBank)));
        const bankH = f(f(f(cwy - f(bed * F035)) * f(1 - blend)) + f(Math.max(sub, f(cwy + F025)) * blend));
        const desired = cd <= halfWg ? floorH : bankH;
        carved[j] = Math.min(sub, desired);
        const wet = clip(f(1 - f(cd / Math.max(f(cw * F072), cell11))), 0, 1);
        if (wet > channel[j]) channel[j] = wet;
      }
    }
    for (let y = tR0; y < tR1; y++) {
      closestD.fill(Infinity, y * nx + tC0, y * nx + tC1);
      closestWy.fill(0, y * nx + tC0, y * nx + tC1);
      closestW.fill(0, y * nx + tC0, y * nx + tC1);
    }
  }

  return {
    source, dest, startLake, destLake,
    q: pyRound(ptsDa[L - 1], 1),
    points,
  };
}
