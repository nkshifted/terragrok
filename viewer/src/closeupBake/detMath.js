// Deterministic transcendentals for the close-up's position arithmetic: experiments/det_math.py,
// operation for operation. V8's Math.cos / tan / log / sinh / atan and the C library behind Python
// round differently, an ulp now and then, and an ulp in the window or a row's latitude moves blend
// weights and sample positions enough to turn a river. These use + - * / and sqrt alone, in one
// fixed order (Horner, highest coefficient first), so Python and every browser get the same bits.
// Accurate to a few ulps, not correctly rounded. Change one side and the other must follow; the
// pinned vectors (viewer/tests/fixtures/closeup/det_math.json, asserted here by
// viewer/tests/closeupDetMath.test.mjs and in Python by tests/test_det_math.py) say whether they agree.

const PI = Math.PI;
export const RAD = PI / 180.0; // math.radians' factor
export const DEG = 180.0 / PI; // math.degrees' factor
const PIO2_HI = 1.57079632679489655800e00;
const PIO2_LO = 6.12323399573676603587e-17;
const PIO4_HI = 7.85398163397448278999e-01;
const PIO4_LO = 3.06161699786838301793e-17;
const LN2_HI = 6.93147180369123816490e-01; // low 32 bits zero: k * LN2_HI is exact
const LN2_LO = 1.90821492927058770002e-10;
const INV_LN2 = 1.44269504088896338700e00;
const SQRT1_2 = 0.7071067811865476;
const TAN_PI_8 = 0.41421356237309503;

const IF = [];
for (let k = 0, fact = 1.0; k <= 26; k++) {
  if (k > 0) fact *= k;
  IF.push(1.0 / fact);
}
// Coefficients low order first, as det_math.py builds them
const SIN = Array.from({ length: 12 }, (_, k) => (k % 2 === 0 ? -1 : 1) * IF[2 * k + 3]);
const COS = Array.from({ length: 12 }, (_, k) => (k % 2 === 0 ? -1 : 1) * IF[2 * k + 2]);
const EXP = IF.slice(0, 21);
const EXP_TAIL = EXP.slice(2);
const ATANH = Array.from({ length: 15 }, (_, k) => 1.0 / (2 * k + 3));
const ATAN = Array.from({ length: 20 }, (_, k) => (k % 2 === 0 ? -1 : 1) / (2 * k + 3));

function horner(coef, z) {
  let p = coef[coef.length - 1];
  for (let i = coef.length - 2; i >= 0; i--) p = p * z + coef[i];
  return p;
}

const view = new DataView(new ArrayBuffer(8));

/** np.frexp: [m, e] with x = m * 2**e, 0.5 <= |m| < 1; [x, 0] for 0, NaN and +-Infinity, as numpy. Exact. */
export function frexp(x) {
  if (x === 0 || !Number.isFinite(x)) return [x, 0];
  view.setFloat64(0, x);
  const hi = view.getUint32(0);
  const bits = (hi >>> 20) & 0x7ff;
  if (bits === 0) {
    const [m, e] = frexp(x * 2 ** 54);
    return [m, e - 54];
  }
  view.setUint32(0, (hi & 0x800fffff) | (1022 << 20));
  return [view.getFloat64(0), bits - 1022];
}

/** 2**k for an integer k with a normal result. Exact. */
function pow2(k) {
  view.setUint32(0, (k + 1023) << 20);
  view.setUint32(4, 0);
  return view.getFloat64(0);
}

const sinK = (r) => {
  const z = r * r;
  return r + (r * z) * horner(SIN, z);
};
const cosK = (r) => 1.0 + (r * r) * horner(COS, r * r);

/** [sin x, cos x]; accuracy is tuned for |x| <= 3 pi / 4 (a few ulps there), beyond it the reduction loses some. */
export function sincos(x) {
  const a = Math.abs(x);
  let s, c;
  if (a <= PIO4_HI) {
    s = sinK(a);
    c = cosK(a);
  } else {
    const r = (PIO2_HI - a) + PIO2_LO;
    s = cosK(r);
    c = sinK(r);
  }
  return [x < 0.0 ? -s : s, c];
}

export const cos = (x) => sincos(x)[1];

/** Natural log of finite x > 0. */
export function log(x) {
  let [m, e] = frexp(x);
  if (m < SQRT1_2) {
    m *= 2.0;
    e -= 1;
  }
  const t = (m - 1.0) / (m + 1.0);
  const z = t * t;
  const half = t + (t * z) * horner(ATANH, z);
  return e * LN2_HI + (2.0 * half + e * LN2_LO);
}

/** e**x for |x| < 700. */
export function exp(x) {
  const k = Math.floor(x * INV_LN2 + 0.5);
  const r = (x - k * LN2_HI) - k * LN2_LO;
  return horner(EXP, r) * pow2(k);
}

export function expm1(x) {
  if (Math.abs(x) < 0.5) return x + (x * x) * horner(EXP_TAIL, x);
  return exp(x) - 1.0;
}

/** atan t for |t| <= 1. */
export function atan(t) {
  const a = Math.abs(t);
  const big = a > TAN_PI_8;
  const z = big ? (a - 1.0) / (a + 1.0) : a;
  const w = z / (1.0 + Math.sqrt(1.0 + z * z));
  const ww = w * w;
  const small = 2.0 * (w + (w * ww) * horner(ATAN, ww));
  const out = big ? PIO4_HI + (small + PIO4_LO) : small;
  return t < 0.0 ? -out : out;
}

/** atan(sinh x) for |x| <= pi, as 2 atan(tanh(x / 2)). */
export function gudermannian(x) {
  const e = expm1(Math.abs(x));
  const g = 2.0 * atan(e / (e + 2.0));
  return x < 0.0 ? -g : g;
}

/** earth_grid.merc_to_lonlat's latitude (degrees) of Mercator row v. */
export const mercLat = (v) => gudermannian(PI * (1.0 - 2.0 * v)) * DEG;

/** earth_grid.lonlat_to_merc's v of a latitude (degrees, not clamped): 0.5 - log((1 + sin) / cos) / (2 pi). */
export function mercV(latDeg) {
  const phi = latDeg * RAD;
  const [s, c] = sincos(Math.abs(phi));
  const psi = log((1.0 + s) / c);
  return 0.5 - (phi < 0.0 ? -psi : psi) / (2.0 * PI);
}

/** ceil(log2 x) for finite x > 0, exactly. */
export function ceilLog2(x) {
  const [m, e] = frexp(x);
  return m === 0.5 ? e - 1 : e;
}
