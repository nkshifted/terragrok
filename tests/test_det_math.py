import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import det_math  # noqa: E402


def test_pinned_bits_match_the_browser_port():
    """viewer/tests/closeupDetMath.test.mjs asserts the same file against detMath.js."""
    pinned = json.loads(det_math.VECTORS_FILE.read_text())
    assert pinned == det_math.vectors()
    assert set(pinned) == set(det_math.VECTORS)


def test_close_to_the_c_library():
    rng = np.random.default_rng(3)
    x = rng.uniform(-1.6, 1.6, 2000)
    assert np.all(np.abs(det_math.cos(x) - np.cos(x)) <= 4 * np.spacing(np.abs(np.cos(x))))
    y = np.exp(rng.uniform(-40, 40, 2000))
    assert np.all(np.abs(det_math.log(y) - np.log(y)) <= 4 * np.spacing(np.abs(np.log(y))) + 1e-300)
    t = rng.uniform(-1, 1, 2000)
    assert np.all(np.abs(det_math.atan(t) - np.arctan(t)) <= 4 * np.spacing(np.abs(np.arctan(t))))
    v = rng.uniform(0.01, 0.99, 2000)
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * v))))
    assert np.all(np.abs(det_math.merc_lat(v) - lat) <= 8 * np.spacing(np.abs(lat)))
    la = rng.uniform(-85, 85, 2000)
    mv = 0.5 - np.log(np.tan(np.pi / 4.0 + np.radians(la) / 2.0)) / (2.0 * np.pi)
    assert np.all(np.abs(det_math.merc_v(la) - mv) <= 1e-15)


def test_ceil_log2_is_exact():
    assert [det_math.ceil_log2(x) for x in (1.0, 2.0, 2.0000000000000004, 3.0, 4.0, 0.5, 0.75, 1e-3)] == [0, 1, 2, 2, 2, -1, 0, -9]
    assert det_math.ceil_log2(math.ldexp(1.0, 20)) == 20


LATS = [-89.0, -60.5, 0.0, 1e-7, 59.85, 66.57, 78.2, 85.0511287798066]


def test_box_widths_tiles_keep_numpy_closeups_use_det_math():
    import earth_dateline as edl

    lat = np.asarray(LATS)
    assert np.array_equal(edl.half_lon_deg(0.01, lat), 0.01 / np.maximum(np.cos(np.radians(lat)), 1e-6))
    assert np.array_equal(edl.half_lon_deg(0.01, lat, det=True), 0.01 / np.maximum(det_math.cos(lat * det_math.RAD), 1e-6))


def test_polar_stereographic_is_projs_to_a_micrometre():
    from rasterio.warp import transform

    import earth_ice

    rng = np.random.default_rng(5)
    for crs, sign in (("EPSG:3413", 1.0), ("EPSG:3031", -1.0)):
        lon, lat = rng.uniform(-180.0, 180.0, 4000), sign * rng.uniform(55.0, 90.0, 4000)
        lon[:4], lat[:4] = [180.0, -180.0, 0.0, -45.0], sign * np.array([70.0, 70.0, 90.0, 60.0])
        x, y = det_math.polar_stereographic(lon, lat, **earth_ice.STERE[crs])
        px, py = transform("EPSG:4326", crs, lon.tolist(), lat.tolist())
        assert max(np.abs(x - px).max(), np.abs(y - py).max()) < 1e-6
        assert np.isnan(det_math.polar_stereographic(np.array([10.0]), np.array([-sign * 60.0]), **earth_ice.STERE[crs])[0]).all()
