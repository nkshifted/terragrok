"""Deterministic transcendentals for the close-up's position arithmetic.

The C library's cos, tan, log, sinh and atan (behind Python's math and numpy) and V8's Math functions
round differently, an ulp now and then. The close-up's window and the latitude of its rows come
from these functions, and an ulp there moves the blend weights and sample positions enough to
turn a river. So earth_closeup and the browser port (viewer/src/closeupBake/detMath.js) both use
these, built from + - * / and sqrt alone, in one fixed operation order. They are accurate to a
few ulps, not correctly rounded: the point is the same bits on every platform and in every browser.

Every function takes float64 arrays (or scalars) and works elementwise. np.frexp and np.ldexp only
read or set a double's exponent, which is exact. Polynomials are evaluated by Horner's rule,
highest coefficient first, as detMath.js does: change one side and the other must follow, and the
pinned vectors (viewer/tests/fixtures/closeup/det_math.json, asserted by tests/test_det_math.py
and viewer/tests/closeupDetMath.test.mjs) say whether they still agree. Regenerate them with
`uv run python experiments/det_math.py` only for a deliberate change, on both sides.
"""
from __future__ import annotations

from pathlib import Path

import numpy as np

PI = np.pi
RAD = PI / 180.0  # math.radians' factor
DEG = 180.0 / PI  # math.degrees' factor
PIO2_HI = 1.57079632679489655800e00  # pi / 2, rounded
PIO2_LO = 6.12323399573676603587e-17  # pi / 2 - PIO2_HI
PIO4_HI = 7.85398163397448278999e-01
PIO4_LO = 3.06161699786838301793e-17
LN2_HI = 6.93147180369123816490e-01  # low 32 bits zero: k * LN2_HI is exact
LN2_LO = 1.90821492927058770002e-10
INV_LN2 = 1.44269504088896338700e00
SQRT1_2 = 0.7071067811865476
TAN_PI_8 = 0.41421356237309503


def _inverse_factorials(n: int) -> list[float]:
    out, fact = [], 1.0
    for k in range(n + 1):
        if k > 0:
            fact *= k
        out.append(1.0 / fact)
    return out


_IF = _inverse_factorials(26)
# sin(r) = r + r*z*SIN(z), cos(r) = 1 + z*COS(z), z = r*r; coefficients low order first
_SIN = [(-1.0) ** (k + 1) * _IF[2 * k + 3] for k in range(12)]  # -1/3! ... up to 1/25!
_COS = [(-1.0) ** (k + 1) * _IF[2 * k + 2] for k in range(12)]  # -1/2! ... up to 1/24!
_EXP = _IF[:21]  # 1/0! ... 1/20!
_ATANH = [1.0 / (2 * k + 3) for k in range(15)]  # 1/3 ... 1/31
_ATAN = [(-1.0) ** (k + 1) / (2 * k + 3) for k in range(20)]  # -1/3 ... +1/41


def _horner(coef: list[float], z: np.ndarray) -> np.ndarray:
    p = np.full_like(z, coef[-1])
    for c in reversed(coef[:-1]):
        p = p * z + c
    return p


def _f64(x) -> np.ndarray:
    return np.asarray(x, dtype=np.float64)


def _sin_k(r: np.ndarray) -> np.ndarray:  # |r| <= pi/4
    z = r * r
    return r + (r * z) * _horner(_SIN, z)


def _cos_k(r: np.ndarray) -> np.ndarray:  # |r| <= pi/4
    z = r * r
    return 1.0 + z * _horner(_COS, z)


def sincos(x) -> tuple[np.ndarray, np.ndarray]:
    """sin x and cos x. Accuracy is tuned for |x| <= 3 pi / 4 (a few ulps there); beyond it the
    reduction loses some."""
    x = _f64(x)
    a = np.abs(x)
    small = a <= PIO4_HI
    r = (PIO2_HI - a) + PIO2_LO  # exact subtraction for a in [pi/4, pi]
    s = np.where(small, _sin_k(a), _cos_k(r))
    c = np.where(small, _cos_k(a), _sin_k(r))
    return np.where(x < 0.0, -s, s), c


def cos(x) -> np.ndarray:
    return sincos(x)[1]


def log(x) -> np.ndarray:
    """Natural log of finite x > 0."""
    m, e = np.frexp(_f64(x))  # x = m * 2**e, m in [0.5, 1)
    low = m < SQRT1_2
    m = np.where(low, m * 2.0, m)
    e = np.where(low, e - 1, e).astype(np.float64)
    t = (m - 1.0) / (m + 1.0)
    z = t * t
    half = t + (t * z) * _horner(_ATANH, z)  # atanh(t) = log(m) / 2
    return e * LN2_HI + (2.0 * half + e * LN2_LO)


def exp(x) -> np.ndarray:
    """e**x for |x| < 700."""
    x = _f64(x)
    k = np.floor(x * INV_LN2 + 0.5)
    r = (x - k * LN2_HI) - k * LN2_LO
    return np.ldexp(_horner(_EXP, r), k.astype(np.int32))


def expm1(x) -> np.ndarray:
    x = _f64(x)
    small = np.abs(x) < 0.5
    tail = _horner(_EXP[2:], x)  # 1/2! + x/3! + ...
    return np.where(small, x + (x * x) * tail, exp(np.where(small, 0.0, x)) - 1.0)


def atan(t) -> np.ndarray:
    """atan t for |t| <= 1."""
    t = _f64(t)
    a = np.abs(t)
    big = a > TAN_PI_8
    z = np.where(big, (a - 1.0) / (a + 1.0), a)  # atan a = pi/4 + atan z
    w = z / (1.0 + np.sqrt(1.0 + z * z))  # atan z = 2 atan w, |w| <= 0.2
    ww = w * w
    small = 2.0 * (w + (w * ww) * _horner(_ATAN, ww))
    out = np.where(big, PIO4_HI + (small + PIO4_LO), small)
    return np.where(t < 0.0, -out, out)


def gudermannian(x) -> np.ndarray:
    """atan(sinh x), as 2 atan(tanh(x / 2)) with tanh(x / 2) = expm1(x) / (expm1(x) + 2); |x| <= pi."""
    x = _f64(x)
    e = expm1(np.abs(x))
    g = 2.0 * atan(e / (e + 2.0))
    return np.where(x < 0.0, -g, g)


def merc_lat(v) -> np.ndarray:
    """earth_grid.merc_to_lonlat's latitude (degrees) of Mercator row v."""
    return gudermannian(PI * (1.0 - 2.0 * _f64(v))) * DEG


def merc_v(lat_deg) -> np.ndarray:
    """earth_grid.lonlat_to_merc's v of a latitude (degrees, not clamped), 0.5 - psi / (2 pi), with
    psi = log(tan(pi/4 + lat/2)) taken as log((1 + sin lat) / cos lat)."""
    phi = _f64(lat_deg) * RAD
    s, c = sincos(np.abs(phi))
    psi = log((1.0 + s) / c)
    return 0.5 - np.where(phi < 0.0, -psi, psi) / (2.0 * PI)


# WGS84, as PROJ's ellipsoid setup computes it
WGS84_A = 6378137.0
_FLAT = 1.0 / 298.257223563
_E = float(np.sqrt(2.0 * _FLAT - _FLAT * _FLAT))


def _tsfn(phi: np.ndarray) -> np.ndarray:
    """exp(-isometric latitude) of phi in 0..pi/2 (radians): PROJ's pj_tsfn."""
    s, c = sincos(phi)
    es = _E * s
    atanh = 0.5 * log((1.0 + es) / (1.0 - es))
    return exp(_E * atanh) * (c / (1.0 + s))


def polar_stereographic(lon_deg, lat_deg, lat0: float, lat_ts: float, lon0: float) -> tuple[np.ndarray, np.ndarray]:
    """PROJ's ellipsoidal polar stereographic forward (stere on WGS84, lat_0 = +-90 with lat_ts), in
    metres, for points of the pole's own hemisphere (|lat| >= 0 on its side; others give NaN)."""
    south = lat0 < 0
    ts = _f64(abs(lat_ts * RAD))
    s_ts, c_ts = sincos(ts)
    akm1 = c_ts / _tsfn(ts)
    t = s_ts * _E
    akm1 = akm1 / np.sqrt(1.0 - t * t)
    phi = _f64(lat_deg) * RAD
    phi = -phi if south else phi
    k = np.where(phi >= 0.0, akm1 * _tsfn(np.maximum(phi, 0.0)), np.nan)
    lam = _f64(lon_deg) * RAD - lon0 * RAD
    wrapped = lam + PI
    wrapped = wrapped - 2.0 * PI * np.floor(wrapped / (2.0 * PI)) - PI
    lam = np.where(np.abs(lam) <= PI, lam, wrapped)
    sn, cs = sincos(lam)
    cs = -cs if south else cs
    return WGS84_A * (k * sn), WGS84_A * (-k * cs)


def ceil_log2(x: float) -> int:
    """ceil(log2 x) for finite x > 0, exactly: the smallest k with 2**k >= x."""
    m, e = np.frexp(float(x))
    return int(e) - 1 if m == 0.5 else int(e)


# Inputs for the pinned vectors both test suites assert
VECTORS = {
    "cos": [0.0, 1e-9, 0.3, -0.5, 0.7853981633974483, 0.8, 1.0, 1.0446, 1.364, 1.4844, 1.5707963267948966, 2.5],
    "log": [1e-300, 0.001, 0.5, 0.7071067811865476, 0.7071067811865475, 1.0, 1.0000001, 1.5, 2.0, 3.7126048224931028, 9.67679997212196, 1e300],
    "exp": [-30.0, -1.0, -0.3, 0.0, 1e-8, 0.34657359, 0.5, 1.0, 3.14159, 20.0],
    "expm1": [-0.49, -1e-10, 0.0, 1e-10, 0.25, 0.4999, 0.5, 1.0, 3.141592653589793],
    "atan": [-1.0, -0.5, 0.0, 1e-12, 0.2, 0.41421356237309503, 0.4142135623730951, 0.75, 0.9171523356672744, 1.0],
    "merc_lat": [0.0, 0.1387610496465056, 0.2912310914582894, 0.3004, 0.3558417372445668, 0.5, 0.5000001, 0.7, 1.0],
    "merc_v": [-85.0511287798066, -60.0, -1e-7, 0.0, 1e-7, 45.9766, 59.85, 78.2, 85.0, 85.0511287798066],
}


def vectors() -> dict[str, list[list[str]]]:
    """Each function's inputs and outputs as float.hex strings."""
    fns = {"cos": cos, "log": log, "exp": exp, "expm1": expm1, "atan": atan, "merc_lat": merc_lat, "merc_v": merc_v}
    return {k: [[float(x).hex(), float(fns[k](x)).hex()] for x in xs] for k, xs in VECTORS.items()}


VECTORS_FILE = Path(__file__).resolve().parent.parent / "viewer" / "tests" / "fixtures" / "closeup" / "det_math.json"

if __name__ == "__main__":
    import json

    VECTORS_FILE.write_text(json.dumps(vectors(), indent=1) + "\n")
    print(f"wrote {VECTORS_FILE}")
