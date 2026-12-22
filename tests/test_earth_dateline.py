import sys
from pathlib import Path

import numpy as np
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import earth_dateline as edl
from earth_dateline import copernicus_name

PX = 1.0 / 3600.0


def _transform(lat_floor: int, lon_floor: int) -> Affine:
    # As GLO-30: pixel centres on whole arc-seconds, the first on the tile's corner degree
    return Affine(PX, 0.0, lon_floor - PX / 2, 0.0, -PX, lat_floor + 1 + PX / 2)


def _grid(lon0, lon1, lat0, lat1, n):
    lon = np.linspace(lon0, lon1, n)
    lat = np.linspace(lat0, lat1, n)
    return np.meshgrid(lon, lat)


def test_copernicus_name():
    assert copernicus_name(-18, 178) == "Copernicus_DSM_COG_10_S18_00_E178_00_DEM"
    assert copernicus_name(-17, -180) == "Copernicus_DSM_COG_10_S17_00_W180_00_DEM"
    assert copernicus_name(51, -179) == "Copernicus_DSM_COG_10_N51_00_W179_00_DEM"


def _random_reader(seed):
    rng = np.random.default_rng(seed)
    tiles = {}

    def reader(lat_floor, lon_floor):
        if (lat_floor, lon_floor) not in tiles:
            tiles[(lat_floor, lon_floor)] = rng.uniform(-50.0, 800.0, (3600, 3600)).astype(np.float32)
        return tiles[(lat_floor, lon_floor)], _transform(lat_floor, lon_floor)

    return reader


def _brute_mean(heights, tr, lon, lat, footprint_m):
    """The mean over a point's footprint box, pixel by pixel with fractional cover."""
    half_lat = footprint_m / 2.0 / 111_320.0
    half_lon = half_lat / np.cos(np.radians(lat))
    x0, x1 = (lon - half_lon - tr.c) / tr.a, (lon + half_lon - tr.c) / tr.a
    y0, y1 = (lat + half_lat - tr.f) / tr.e, (lat - half_lat - tr.f) / tr.e
    total = 0.0
    for r in range(int(np.floor(y0)), int(np.ceil(y1))):
        cy = min(y1, r + 1) - max(y0, r)
        for c in range(int(np.floor(x0)), int(np.ceil(x1))):
            cx = min(x1, c + 1) - max(x0, c)
            total += float(heights[r, c]) * cy * cx
    return total / ((y1 - y0) * (x1 - x0))


def test_area_mean_matches_a_pixel_by_pixel_sum():
    reader = _random_reader(1)
    rng = np.random.default_rng(2)
    lon = rng.uniform(178.1, 178.9, (4, 5))
    lat = rng.uniform(-17.9, -17.1, (4, 5))
    out = edl.box_mean(lon, lat, 400.0, reader)
    heights, tr = reader(-18, 178)
    want = np.array([_brute_mean(heights, tr, a, b, 400.0) for a, b in zip(lon.ravel(), lat.ravel())]).reshape(lon.shape)
    np.testing.assert_allclose(out, want, rtol=0, atol=1e-3)


def test_footprint_may_vary_per_position():
    reader = _random_reader(3)
    lon, lat = _grid(178.3, 178.7, -17.7, -17.3, 9)
    fp = np.linspace(100.0, 300.0, 9)[:, None] * np.ones((1, 9))
    out = edl.box_mean(lon, lat, fp, reader)
    for r in (0, 4, 8):
        row = edl.box_mean(lon[r : r + 1], lat[r : r + 1], float(fp[r, 0]), reader)
        np.testing.assert_allclose(out[r], row[0], rtol=0, atol=1e-6)


def test_decoded_tiles_are_cached(monkeypatch, tmp_path):
    import earth_dateline as ed

    opened = []

    class FakeSrc:
        transform = _transform(-18, 178)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def read(self, band, masked=False):
            return np.ma.masked_array(np.full((3600, 3600), 5.0, dtype=np.float32), mask=False)

    import rasterio

    monkeypatch.setattr(ed, "COPERNICUS_DIR", tmp_path)
    monkeypatch.setattr(rasterio, "open", lambda p: opened.append(p) or FakeSrc())
    name = copernicus_name(-18, 178)
    (tmp_path / f"{name}.tif").write_bytes(b"x")
    ed._read_tile.cache_clear()
    first = ed.copernicus_tile(-18, 178)
    second = ed.copernicus_tile(-18, 178)
    assert len(opened) == 1
    np.testing.assert_array_equal(first[0], second[0])
    assert not first[0].flags.writeable  # shared between callers: nobody may change it
    ed._read_tile.cache_clear()


def test_fetch_404_writes_the_marker_and_returns_none(monkeypatch, tmp_path):
    import urllib.error

    import earth_dateline as ed

    calls = []

    def urlopen(req, timeout=None):
        calls.append(req.full_url)
        raise urllib.error.HTTPError(req.full_url, 404, "Not Found", {}, None)

    monkeypatch.setattr(ed, "COPERNICUS_DIR", tmp_path)
    monkeypatch.setattr(ed.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(ed.time, "sleep", lambda s: None)
    assert ed.copernicus_tile(-30, -170) is None
    assert (tmp_path / f"{copernicus_name(-30, -170)}.tif.missing").exists()
    assert len(calls) == 1
    assert ed.copernicus_tile(-30, -170) is None  # remembered: no second request
    assert len(calls) == 1


def test_fetch_other_errors_retry_then_raise_without_a_marker(monkeypatch, tmp_path):
    import urllib.error

    import pytest

    import earth_dateline as ed

    calls = []

    def urlopen(req, timeout=None):
        calls.append(req.full_url)
        raise urllib.error.HTTPError(req.full_url, 503, "Slow Down", {}, None)

    monkeypatch.setattr(ed, "COPERNICUS_DIR", tmp_path)
    monkeypatch.setattr(ed.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(ed.time, "sleep", lambda s: None)
    with pytest.raises(urllib.error.HTTPError):
        ed.copernicus_tile(-17, 178)
    assert len(calls) == 4
    assert list(tmp_path.iterdir()) == []

    calls.clear()

    def timeout(req, timeout=None):
        calls.append(req.full_url)
        raise TimeoutError("timed out")

    monkeypatch.setattr(ed.urllib.request, "urlopen", timeout)
    with pytest.raises(TimeoutError):
        ed.copernicus_tile(-17, 178)
    assert len(calls) == 4
    assert list(tmp_path.iterdir()) == []


def test_box_mean_of_ones_is_the_share_of_the_box_with_a_tile():
    def reader(la, lo):
        return (np.ones((3600, 3600), dtype=np.float32), _transform(la, lo)) if (la, lo) == (10, 20) else None

    lon = np.array([20.5, 20.0 - 0.5 / 3600, 25.0])
    lat = np.array([10.5, 10.5, 10.5])
    got = edl.box_mean(lon, lat, 900.0, reader)
    np.testing.assert_allclose(got, [1.0, 0.5, 0.0], atol=1e-6)


# --- the polar end of box_mean ---------------------------------------------------------------

def _old_half_lon_deg(half_lat, lat_deg, det=False):
    """box_mean's box half-width before the pole was handled (reference for parity below 85.1)."""
    lat = np.asarray(lat_deg, dtype=np.float64)
    c = edl.det_math.cos(lat * edl.det_math.RAD) if det else np.cos(np.radians(lat))
    return half_lat / np.maximum(c, 1e-6)


def _old_box_floors(lon_deg, lat_deg, footprint_m, det=False):
    import math

    lat = np.asarray(lat_deg, dtype=np.float64)
    footprint = np.broadcast_to(np.asarray(footprint_m, dtype=np.float64), lat.shape)
    half_lat = footprint / 2.0 / edl.M_PER_DEG
    half_lon = _old_half_lon_deg(half_lat, lat, det)
    lon = edl._unwrap(lon_deg)
    la_lo = max(int(math.floor((lat - half_lat).min() - edl.TILE_SLACK_DEG)), -90)
    la_hi = min(int(math.floor((lat + half_lat).max() + edl.TILE_SLACK_DEG)), 89)
    lo_lo = int(math.floor((lon - half_lon).min() - edl.TILE_SLACK_DEG))
    lo_hi = int(math.floor((lon + half_lon).max() + edl.TILE_SLACK_DEG))
    return la_lo, la_hi, lo_lo, lo_hi


def _old_box_mean(lon_deg, lat_deg, footprint_m, tile_reader, det=False):
    import math

    lon_in = np.asarray(lon_deg, dtype=np.float64)
    lat = np.asarray(lat_deg, dtype=np.float64)
    footprint = np.broadcast_to(np.asarray(footprint_m, dtype=np.float64), lat.shape)
    half_lat = footprint / 2.0 / edl.M_PER_DEG
    half_lon = _old_half_lon_deg(half_lat, lat, det)
    lat0, lat1 = lat - half_lat, lat + half_lat
    total = np.zeros(lon_in.shape, dtype=np.float64)
    la_lo, la_hi, lo_lo, lo_hi = _old_box_floors(lon_in, lat, footprint_m, det)
    for la in range(la_lo, la_hi + 1):
        for lo in range(lo_lo, lo_hi + 1):
            got = tile_reader(la, (lo + 180) % 360 - 180)
            if got is None:
                continue
            heights, tr = got
            h, w = heights.shape
            east_of_west = edl._wrap(lon_in - tr.c)
            x0, x1 = (east_of_west - half_lon) / tr.a, (east_of_west + half_lon) / tr.a
            y0, y1 = (lat1 - tr.f) / tr.e, (lat0 - tr.f) / tr.e
            hit = (x1 > 0) & (x0 < w) & (y1 > 0) & (y0 < h)
            if not hit.any():
                continue
            x0, x1 = np.clip(x0[hit], 0, w), np.clip(x1[hit], 0, w)
            y0, y1 = np.clip(y0[hit], 0, h), np.clip(y1[hit], 0, h)
            c0, c1 = math.floor(x0.min()), min(math.ceil(x1.max()), w)
            r0, r1 = math.floor(y0.min()), min(math.ceil(y1.max()), h)
            c1, r1 = max(c1, c0 + 1), max(r1, r0 + 1)
            sat = np.zeros((r1 - r0 + 1, c1 - c0 + 1), dtype=np.float64)
            np.cumsum(np.cumsum(heights[r0:r1, c0:c1], axis=0, dtype=np.float64), axis=1, out=sat[1:, 1:])
            x0, x1, y0, y1 = x0 - c0, x1 - c0, y0 - r0, y1 - r0
            area_px = edl._sat_at(sat, y1, x1) - edl._sat_at(sat, y0, x1) - edl._sat_at(sat, y1, x0) + edl._sat_at(sat, y0, x0)
            total[hit] += area_px * abs(tr.a * tr.e)
    return total / (4.0 * half_lat * half_lon)


def _coarse_tile(lat_floor, lon_floor, value):
    n = 8
    tr = Affine(1.0 / n, 0.0, float(lon_floor), 0.0, -1.0 / n, lat_floor + 1.0)
    return np.full((n, n), value, dtype=np.float32), tr


def test_box_mean_unchanged_below_85_1():
    rng = np.random.default_rng(11)
    tiles = {}

    def reader(la, lo):
        if (la, lo) not in tiles:
            r = np.random.default_rng((la + 90) * 1000 + lo + 180)
            tiles[(la, lo)] = (r.uniform(0, 3000, (24, 24)).astype(np.float32), Affine(1 / 24, 0.0, float(lo), 0.0, -1 / 24, la + 1.0))
        return tiles[(la, lo)]

    lon = rng.uniform(-180, 180, 2000)
    lat = rng.uniform(-85.1, 85.1, 2000)
    fp = rng.uniform(20, 2000, 2000)
    # batches of nearby positions, as the close-ups call it
    blon = rng.uniform(-180, 180, (12, 1)) + rng.uniform(-0.05, 0.05, (12, 6))
    blat = rng.uniform(-80, 80, (12, 1)) + rng.uniform(-0.05, 0.05, (12, 6))
    bfp = rng.uniform(20, 2000, (12, 6))
    groups = [(lon[i : i + 1], lat[i : i + 1], fp[i : i + 1]) for i in range(2000)]
    groups += [(blon[k], blat[k], bfp[k]) for k in range(12)]
    groups += [(blon[k], blat[k], 700.0) for k in range(12)]
    for det in (True, False):
        for glon, glat, gfp in groups:
            want = _old_box_mean(glon, glat, gfp, reader, det)
            got = edl.box_mean(glon, glat, gfp, reader, det)
            assert got.tobytes() == want.tobytes()
            assert edl.box_floors(glon, glat, gfp, det) == _old_box_floors(glon, glat, gfp, det)
        want = _old_half_lon_deg(fp / 2.0 / edl.M_PER_DEG, lat, det)
        assert edl.half_lon_deg(fp / 2.0 / edl.M_PER_DEG, lat, det).tobytes() == want.tobytes()


def test_box_mean_at_the_pole():
    asked = []

    def reader(la, lo):
        asked.append((la, lo))
        return _coarse_tile(la, lo, 7.0)

    for det in (True, False):
        for lat in (90.0, -90.0, 89.9999, -89.9999, 89.99, -89.99):
            for lon in (0.0, 179.9, -135.0):
                asked.clear()
                got = edl.box_mean(np.array([lon]), np.array([lat]), 30.0, reader, det)
                assert np.isfinite(got).all()
                np.testing.assert_allclose(got, 7.0, rtol=1e-9)
                assert all(-90 <= la <= 89 for la, _ in asked)
                assert len(asked) == len(set(asked))
                la_lo, la_hi, lo_lo, lo_hi = edl.box_floors(np.array([lon]), np.array([lat]), 30.0, det)
                assert -90 <= la_lo and la_hi <= 89 and lo_hi - lo_lo + 1 <= 360


def test_box_mean_near_pole_averages_the_cap():
    def reader(la, lo):
        return _coarse_tile(la, lo, float(lo))

    for det in (True, False):
        got = edl.box_mean(np.array([37.0, -120.0]), np.array([89.99999, -89.99999]), 30.0, reader, det)
        assert np.isfinite(got).all()
        assert (np.abs(got) < 10).all()


def test_box_floors_at_the_pole_ask_for_360_longitudes():
    lon = np.array([-180.0, -90.0, 0.0, 90.0, 179.9])
    lat = np.full(5, 89.9)
    assert edl.box_floors(lon, lat, 22.0, det=True) == (89, 89, -181, 178)


def test_a_box_under_a_pixel_reads_a_slope_as_a_slope():
    """Boxes smaller than a source pixel read it as flat steps, so an even slope came out as a
    staircase (terragrok-xcc). With px_deg the box is at least a pixel, and the slope is even."""
    side = 1200
    for lat0, cols in ((10, side), (55, side * 2 // 3)):  # pixels are 1.5 times wider from 50 degrees
        tr = Affine(1.0 / cols, 0.0, 20.0 - 0.5 / cols, 0.0, -1.0 / side, lat0 + 1 + 0.5 / side)
        rr, cc = np.mgrid[0:side, 0:cols]
        plane = (3.0 * rr + 2.0 * cc).astype(np.float32)

        def reader(la, lo):
            return (plane, tr) if (la, lo) == (lat0, 20) else None

        k = np.arange(200) * 0.31  # in source pixels
        lon, lat = 20.4 + k / cols, lat0 + 0.6 - k / side
        want = 3.0 * ((lat - tr.f) / tr.e - 0.5) + 2.0 * ((lon - tr.c) / tr.a - 0.5)
        fp = 0.3 / side * edl.M_PER_DEG
        for det in (False, True):
            got = edl.box_mean(lon, lat, fp, reader, det, px_deg=1.0 / side)
            np.testing.assert_allclose(got, want, atol=1e-3)
            steps = edl.box_mean(lon, lat, fp, reader, det)
            assert np.abs(steps - want).max() > 0.5
    # A box already over a pixel across is left as it is
    lat = np.array([10.5, 55.5])
    for a, b in zip(edl.box_half(lat, 400.0, px_deg=1.0 / side), edl.box_half(lat, 400.0)):
        np.testing.assert_array_equal(a, b)
