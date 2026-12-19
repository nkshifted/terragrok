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
