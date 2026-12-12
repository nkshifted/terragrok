// Stand-ins for the scipy.ndimage functions the Earth close-up bake uses
// (experiments/earth_closeup.py), matching scipy's semantics so the browser bake agrees with the
// Python one. Fixtures from experiments/closeup_fixtures.py pin each function. No three.js or DOM
// here: this runs under node for the tests.
//
// A Grid is {data, ny, nx}: row-major, data a Float32Array, Float64Array or Uint8Array.

/** @typedef {{data: Float32Array | Float64Array | Uint8Array, ny: number, nx: number}} Grid */

import { pairwiseSum64 } from './riverTrace.js';

const clamp = (i, n) => (i < 0 ? 0 : i >= n ? n - 1 : i);

/** scipy mode='reflect' (half-sample symmetric: d c b a | a b c d | d c b a), however far out i is. */
function reflect(i, n) {
  const period = 2 * n;
  const m = ((i % period) + period) % period;
  return m < n ? m : period - m - 1;
}

/**
 * scipy's correlate1d with a symmetric kernel along one axis, as its C loop does it: the centre
 * tap first, then each pair of taps from the outermost in, (before + after) * weight, in doubles.
 * Each result is rounded into `out` (the output array's type, as scipy writes it).
 */
function blurAxis(src, out, ny, nx, kernel, radius, alongRows, index) {
  const centre = kernel[radius];
  if (alongRows) {
    // Each row padded at both ends as the edge mode says, then filtered along it
    const line = new Float64Array(nx + 2 * radius);
    for (let y = 0; y < ny; y++) {
      const row = y * nx;
      for (let j = -radius; j < nx + radius; j++) line[j + radius] = src[row + index(j, nx)];
      for (let x = 0; x < nx; x++) {
        const p = x + radius;
        let s = line[p] * centre;
        for (let k = radius; k > 0; k--) s += (line[p - k] + line[p + k]) * kernel[radius - k];
        out[row + x] = s;
      }
    }
    return out;
  }
  // Down the columns: a whole row of sums at once, each pixel's taps in the same order as above
  const acc = new Float64Array(nx);
  for (let y = 0; y < ny; y++) {
    const at = y * nx;
    for (let x = 0; x < nx; x++) acc[x] = src[at + x] * centre;
    for (let k = radius; k > 0; k--) {
      const w = kernel[radius - k], above = index(y - k, ny) * nx, below = index(y + k, ny) * nx;
      for (let x = 0; x < nx; x++) acc[x] += (src[above + x] + src[below + x]) * w;
    }
    out.set(acc, at);
  }
  return out;
}

/** scipy's _gaussian_kernel1d(sigma, 0, radius): exp(-0.5 / sigma^2 * x^2), over numpy's pairwise sum. */
function gaussianKernel(sigma, radius) {
  const kernel = new Float64Array(2 * radius + 1);
  const c = -0.5 / (sigma * sigma);
  for (let k = -radius; k <= radius; k++) kernel[k + radius] = Math.exp(c * (k * k));
  const sum = pairwiseSum64(kernel);
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  return kernel;
}

/**
 * scipy.ndimage.gaussian_filter(g, sigma, mode) with its default truncate of 4.0, to the bit:
 * axis 0 first (down the columns), then axis 1 (along the rows), the first pass stored in the
 * output's type before the second (scipy filters into its output array, then filters that).
 * 'reflect' (scipy's default, which the bake's calls get) and 'nearest' are implemented.
 * @param {Grid} g
 * @param {number} sigma
 * @param {'reflect' | 'nearest'} [mode]
 * @param {Float32ArrayConstructor | Float64ArrayConstructor} [Out] the result's type: scipy keeps the input's dtype, so a caller working on float64 passes Float64Array
 * @returns {Grid} Float32 (or Out)
 */
export function gaussianFilter(g, sigma, mode = 'reflect', Out = Float32Array) {
  if (mode !== 'nearest' && mode !== 'reflect') throw new Error(`gaussianFilter: mode ${mode} not supported`);
  const index = mode === 'nearest' ? clamp : reflect;
  const radius = Math.trunc(4 * sigma + 0.5);
  const kernel = gaussianKernel(sigma, radius);
  const { ny, nx } = g;
  const tmp = blurAxis(g.data, new Out(ny * nx), ny, nx, kernel, radius, false, index);
  const out = blurAxis(tmp, new Out(ny * nx), ny, nx, kernel, radius, true, index);
  return { data: out, ny, nx };
}

/**
 * Bilinear sample of g at (r, c), indices clamped to the grid (scipy mode='nearest'). Summed as
 * scipy's order-1 spline loop does, corner by corner in raster order, each value times its row
 * weight then its column weight: the same doubles, so the same float32 when rounded.
 */
function sampleBilinear(g, r, c) {
  const { data, ny, nx } = g;
  r = r < 0 ? 0 : r > ny - 1 ? ny - 1 : r;
  c = c < 0 ? 0 : c > nx - 1 ? nx - 1 : c;
  const r0 = Math.floor(r), c0 = Math.floor(c);
  const r1 = Math.min(r0 + 1, ny - 1), c1 = Math.min(c0 + 1, nx - 1);
  const fr = r - r0, fc = c - c0;
  const wr0 = 1 - fr, wc0 = 1 - fc;
  return data[r0 * nx + c0] * wr0 * wc0 + data[r0 * nx + c1] * wr0 * fc + data[r1 * nx + c0] * fr * wc0 + data[r1 * nx + c1] * fr * fc;
}

/**
 * scipy.ndimage.map_coordinates(g, [rows, cols], order=1, mode='nearest'), the points laid out as
 * an ny x nx grid (rows.length must equal ny * nx).
 * @param {Grid} g
 * @param {Float64Array} rows fractional row of each point, in g's pixel units
 * @param {Float64Array} cols fractional column of each point
 * @param {number} ny output rows
 * @param {number} nx output columns
 * @returns {Grid} Float32
 */
export function mapCoordinates1(g, rows, cols, ny, nx) {
  if (rows.length !== ny * nx || cols.length !== ny * nx) throw new Error('mapCoordinates1: coordinates do not fill ny * nx');
  const out = new Float32Array(ny * nx);
  for (let i = 0; i < out.length; i++) out[i] = sampleBilinear(g, rows[i], cols[i]);
  return { data: out, ny, nx };
}

/**
 * scipy.ndimage.zoom(g, factor, order=1) with the default grid_mode=False: the output is
 * round(n * factor) pixels per axis, and the first and last pixel of each axis land on the
 * input's first and last pixel.
 *
 * mode 'constant' is scipy's default and what the bake's callers get: a coordinate past the last
 * sample reads as 0. Because the coordinates are computed in doubles exactly as scipy does, the
 * last row or column sometimes lands a hair past n-1 and comes out 0 (scipy's quirk, kept so the
 * port matches). mode 'nearest' clamps instead and has no such quirk.
 * @param {Grid} g
 * @param {number} factor
 * @param {'constant' | 'nearest'} [mode]
 * @returns {Grid} Float32
 */
export function zoom1(g, factor, mode = 'constant') {
  if (mode !== 'constant' && mode !== 'nearest') throw new Error(`zoom1: mode ${mode} not supported`);
  const ny = Math.round(g.ny * factor), nx = Math.round(g.nx * factor);
  const sr = ny > 1 ? (g.ny - 1) / (ny - 1) : 0;
  const sc = nx > 1 ? (g.nx - 1) / (nx - 1) : 0;
  const out = new Float32Array(ny * nx);
  for (let y = 0; y < ny; y++) {
    const r = y * sr;
    for (let x = 0; x < nx; x++) {
      const c = x * sc;
      const outside = r < 0 || r > g.ny - 1 || c < 0 || c > g.nx - 1;
      out[y * nx + x] = mode === 'constant' && outside ? 0 : sampleBilinear(g, r, c);
    }
  }
  return { data: out, ny, nx };
}

/**
 * Felzenszwalb-Huttenlocher lower envelope of parabolas along one line.
 * f: squared distances in; d: squared distances out; arg: the line position each output came from.
 */
function envelope1d(f, n, d, arg, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s;
    for (;;) {
      const p = v[k];
      s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
      if (s <= z[k] && k > 0) k--;
      else break;
    }
    if (s <= z[k]) { v[k] = q; z[k] = -Infinity; z[k + 1] = Infinity; continue; }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    d[q] = (q - p) * (q - p) + f[p];
    arg[q] = p;
  }
}

/**
 * scipy.ndimage.distance_transform_edt: for each nonzero pixel, the exact Euclidean distance to
 * the nearest zero pixel (zero pixels get 0). With indices, also that zero pixel's row and column
 * (when several are equally near, which one is returned may differ from scipy).
 * @param {Grid} mask
 * @param {{indices?: boolean}} [opts]
 * @returns {{dist: Grid, nearestRow?: Int32Array, nearestCol?: Int32Array}} dist Float64
 */
export function distanceTransformEdt(mask, { indices = false } = {}) {
  const { ny, nx } = mask;
  const big = 1e20;
  const m = Math.max(ny, nx);
  const f = new Float64Array(m), d = new Float64Array(m), arg = new Int32Array(m);
  const v = new Int32Array(m), z = new Float64Array(m + 1);
  const g = new Float64Array(ny * nx); // squared distance down each column
  const srcRow = new Int32Array(ny * nx); // row of the zero pixel each column pass found
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) f[y] = mask.data[y * nx + x] ? big : 0;
    envelope1d(f, ny, d, arg, v, z);
    for (let y = 0; y < ny; y++) { g[y * nx + x] = d[y]; srcRow[y * nx + x] = arg[y]; }
  }
  const dist = new Float64Array(ny * nx); // scipy returns float64: a float32 distance rounds what is built on it
  const nearestRow = indices ? new Int32Array(ny * nx) : undefined;
  const nearestCol = indices ? new Int32Array(ny * nx) : undefined;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) f[x] = g[y * nx + x];
    envelope1d(f, nx, d, arg, v, z);
    for (let x = 0; x < nx; x++) {
      const i = y * nx + x;
      dist[i] = Math.sqrt(d[x]);
      if (indices) {
        nearestCol[i] = arg[x];
        nearestRow[i] = srcRow[y * nx + arg[x]];
      }
    }
  }
  const out = { dist: { data: dist, ny, nx } };
  if (indices) { out.nearestRow = nearestRow; out.nearestCol = nearestCol; }
  return out;
}

const DIAGONALS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

/**
 * scipy.ndimage.label: connected components of the nonzero pixels, numbered 1..count in raster
 * order of their first pixel; background is 0. Connectivity is scipy's default cross (4-connected),
 * or with structure3x3 the full 3x3 square (8-connected, `structure=np.ones((3, 3))`).
 * @param {Grid} mask
 * @param {boolean} [structure3x3]
 * @returns {{labels: Int32Array, count: number}}
 */
export function label(mask, structure3x3 = false) {
  const { data, ny, nx } = mask;
  const labels = new Int32Array(ny * nx);
  const stack = new Int32Array(ny * nx);
  let count = 0;
  for (let start = 0; start < labels.length; start++) {
    if (!data[start] || labels[start]) continue;
    count++;
    labels[start] = count;
    let top = 0;
    stack[top++] = start;
    while (top > 0) {
      const i = stack[--top];
      const y = (i / nx) | 0, x = i - y * nx;
      if (y > 0 && data[i - nx] && !labels[i - nx]) { labels[i - nx] = count; stack[top++] = i - nx; }
      if (y < ny - 1 && data[i + nx] && !labels[i + nx]) { labels[i + nx] = count; stack[top++] = i + nx; }
      if (x > 0 && data[i - 1] && !labels[i - 1]) { labels[i - 1] = count; stack[top++] = i - 1; }
      if (x < nx - 1 && data[i + 1] && !labels[i + 1]) { labels[i + 1] = count; stack[top++] = i + 1; }
      if (structure3x3) {
        for (const [dy, dx] of DIAGONALS) {
          const yy = y + dy, xx = x + dx;
          if (yy < 0 || yy >= ny || xx < 0 || xx >= nx) continue;
          const j = yy * nx + xx;
          if (data[j] && !labels[j]) { labels[j] = count; stack[top++] = j; }
        }
      }
    }
  }
  return { labels, count };
}

/** Neighbour offsets of the structuring element: the full 3x3 square, or scipy's default cross. */
function offsets(structure3x3) {
  const o = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]];
  if (structure3x3) o.push([-1, -1], [-1, 1], [1, -1], [1, 1]);
  return o;
}

/** Dilation (any neighbour set) or erosion (all neighbours set), pixels beyond the edge counting as 0. */
function morph(mask, structure3x3, erode) {
  const { data, ny, nx } = mask;
  const offs = offsets(structure3x3);
  const out = new Uint8Array(ny * nx);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      let any = false, all = true;
      for (const [dy, dx] of offs) {
        const yy = y + dy, xx = x + dx;
        const on = yy >= 0 && yy < ny && xx >= 0 && xx < nx && data[yy * nx + xx] !== 0;
        if (on) any = true; else all = false;
      }
      out[y * nx + x] = (erode ? all : any) ? 1 : 0;
    }
  }
  return { data: out, ny, nx };
}

/**
 * scipy.ndimage.binary_dilation. Callers should pass structure3x3 explicitly: the default (false)
 * is only scipy's default cross, and the bake's calls name their structure. structure3x3 true is the full 3x3 square; false (or omitted) is
 * scipy's default 4-connected cross.
 * @param {Grid} mask
 * @param {boolean} [structure3x3]
 * @returns {Grid} Uint8
 */
export function binaryDilation(mask, structure3x3 = false) {
  return morph(mask, structure3x3, false);
}

/**
 * scipy.ndimage.binary_opening. Callers should pass structure3x3 explicitly (see binaryDilation).
 * `iterations` erosions and then `iterations` dilations with the same structure (not that many
 * openings), the edge counting as background.
 * @param {Grid} mask
 * @param {boolean} [structure3x3]
 * @param {number} [iterations]
 * @returns {Grid} Uint8
 */
export function binaryOpening(mask, structure3x3 = false, iterations = 1) {
  let g = mask;
  for (let i = 0; i < iterations; i++) g = morph(g, structure3x3, true);
  for (let i = 0; i < iterations; i++) g = morph(g, structure3x3, false);
  return g;
}

/**
 * scipy.ndimage.laplace(g, mode='reflect'): the sum of the second differences along both axes.
 * @param {Grid} g
 * @param {Float32ArrayConstructor | Float64ArrayConstructor} [Out] the result's type (scipy keeps the input's dtype)
 * @returns {Grid} Float32 (or Out)
 */
export function laplace(g, Out = Float32Array) {
  const { data, ny, nx } = g;
  const out = new Out(ny * nx);
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const c = data[y * nx + x];
      out[y * nx + x] = data[clamp(y - 1, ny) * nx + x] + data[clamp(y + 1, ny) * nx + x]
        + data[y * nx + clamp(x - 1, nx)] + data[y * nx + clamp(x + 1, nx)] - 4 * c;
    }
  }
  return { data: out, ny, nx };
}
