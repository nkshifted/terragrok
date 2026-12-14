import sys
from pathlib import Path

import numpy as np
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import earth_bake as eb
import earth_closeup as ec
import earth_dateline as edl
from earth_dateline import BLEND_DEG, STRIP_DEG, copernicus_name, dateline_elevation, dateline_weight, touches_strip
from earth_grid import equator_m_per_px, merc_to_lonlat, node_merc

PX = 1.0 / 3600.0


def _transform(lat_floor: int, lon_floor: int) -> Affine:
    # As GLO-30: pixel centres on whole arc-seconds, the first on the tile's corner degree
    return Affine(PX, 0.0, lon_floor - PX / 2, 0.0, -PX, lat_floor + 1 + PX / 2)


def _sea(lon, lat):
    return np.full(np.shape(lon), -200.0)


def _grid(lon0, lon1, lat0, lat1, n):
    lon = np.linspace(lon0, lon1, n)
    lat = np.linspace(lat0, lat1, n)
    return np.meshgrid(lon, lat)


def test_strip_constants():
    assert STRIP_DEG == 4 * 360 / 1024 == 1.40625
    assert BLEND_DEG == 0.1


def test_dateline_weight():
    lon = np.array([180.0, -180.0, 178.6, 178.54375, 178.49, 0.0])
    w = dateline_weight(lon)
    np.testing.assert_allclose(w, [1.0, 1.0, 1.0, 0.5, 0.0, 0.0], atol=1e-9)
    assert w.min() >= 0.0 and w.max() <= 1.0
    np.testing.assert_allclose(dateline_weight(np.array([-178.54375])), [0.5], atol=1e-9)


def test_copernicus_name():
    assert copernicus_name(-18, 178) == "Copernicus_DSM_COG_10_S18_00_E178_00_DEM"
    assert copernicus_name(-17, -180) == "Copernicus_DSM_COG_10_S17_00_W180_00_DEM"
    assert copernicus_name(51, -179) == "Copernicus_DSM_COG_10_N51_00_W179_00_DEM"


def _island_reader(lat_floor, lon_floor):
    if (lat_floor, lon_floor) != (-18, 178):
        return None
    a = np.zeros((3600, 3600), dtype=np.float32)
    # Centre on (-17.5, 178.5): row (lat_top - lat) * 3600 = 1800, column 1800
    a[1798:1803, 1798:1803] = 300.0
    return a, _transform(-18, 178)


def test_island_is_kept_and_sea_comes_from_the_sea_reader():
    lon, lat = _grid(178.45, 178.55, -17.55, -17.45, 101)
    out = dateline_elevation(lon, lat, 150.0, tile_reader=_island_reader, sea_reader=_sea)
    assert out.shape == lon.shape
    assert out[50, 50] > 0.0
    assert out[50, 0] < 0.0 and out[50, 100] < 0.0  # 0.05 degrees away
    assert out[0, 50] < 0.0 and out[100, 50] < 0.0
    assert out[50, 0] == -200.0


def test_missing_tile_is_all_sea():
    lon, lat = _grid(178.2, 178.8, -17.8, -17.2, 21)
    out = dateline_elevation(lon, lat, 150.0, tile_reader=lambda la, lo: None, sea_reader=_sea)
    np.testing.assert_array_equal(out, np.full(lon.shape, -200.0))


def _plane(lon_u):
    return 100.0 + (lon_u - 179.0) * 1000.0


def _plane_reader(calls):
    def reader(lat_floor, lon_floor):
        calls.add((lat_floor, lon_floor))
        if lon_floor not in (179, -180):
            return None
        tr = _transform(lat_floor, lon_floor)
        cols = (np.arange(3600) + 0.5) * PX + tr.c  # pixel-centre longitudes
        lon_u = np.where(cols < 0, cols + 360.0, cols)
        return np.tile(_plane(lon_u).astype(np.float32), (3600, 1)), tr

    return reader


def test_window_across_180_is_continuous():
    calls: set = set()
    lon = np.concatenate([np.linspace(179.9, 179.995, 20), np.linspace(-179.995, -179.9, 20)])
    lon2, lat2 = np.meshgrid(lon, np.array([-17.5, -17.4]))
    out = dateline_elevation(lon2, lat2, 150.0, tile_reader=_plane_reader(calls), sea_reader=_sea)
    assert (-18, 179) in calls and (-18, -180) in calls
    row = out[0]
    assert (row > 0).all()
    assert (np.diff(row) > 0).all()
    lon_u = np.where(lon < 0, lon + 360.0, lon)
    np.testing.assert_allclose(row, _plane(lon_u), atol=0.5)


def test_overlapping_windows_agree():
    step = 0.001
    a_lon, a_lat = np.meshgrid(178.40 + step * np.arange(120), -17.60 + step * np.arange(120))
    b_lon, b_lat = np.meshgrid(178.40 + step * np.arange(60, 180), -17.60 + step * np.arange(40, 160))
    a = dateline_elevation(a_lon, a_lat, 150.0, tile_reader=_island_reader, sea_reader=_sea)
    b = dateline_elevation(b_lon, b_lat, 150.0, tile_reader=_island_reader, sea_reader=_sea)
    np.testing.assert_allclose(a[40:, 60:], b[:80, :60], atol=1e-3)
    assert (a > 0).any()  # the shared area holds the island, so the check is not all sea
    assert (a[40:, 60:] > 0).any()


def test_touches_strip():
    assert touches_strip(170, 175) is False
    assert touches_strip(178, 179) is True
    assert touches_strip(179.5, -179.5) is True
    assert touches_strip(-175, -170) is False
    assert touches_strip(-179, -178) is True


# --- Task 2 review items: windows agree, the cropped/cached reader, the fetch ------------------


def test_island_at_a_window_edge_reads_as_in_a_wider_window():
    # The island's centre (178.5, -17.5) lies within one footprint of A's east and north edges
    step = 0.0005
    a_lon, a_lat = np.meshgrid(178.47 + step * np.arange(61), -17.53 + step * np.arange(61))
    assert abs(a_lon[0, -1] - 178.5) < 150.0 / 111_320.0
    b_lon, b_lat = np.meshgrid(178.47 + step * np.arange(121), -17.53 + step * np.arange(121))
    a = dateline_elevation(a_lon, a_lat, 150.0, tile_reader=_island_reader, sea_reader=_sea)
    b = dateline_elevation(b_lon, b_lat, 150.0, tile_reader=_island_reader, sea_reader=_sea)
    assert (a > 0).any() and a[-1, -1] > 0.0
    np.testing.assert_array_equal(a, b[:61, :61])


def test_windows_across_180_with_different_middles_agree():
    # Same positions, given as the same longitudes, in two windows whose middles lie either side
    lon = np.concatenate([np.linspace(179.80, 179.995, 40), np.linspace(-179.995, -179.80, 40)])
    lat = np.linspace(-17.6, -17.4, 30)
    a_lon, a_lat = np.meshgrid(lon[:60], lat)  # middle east of 180
    b_lon, b_lat = np.meshgrid(lon[20:], lat)  # middle west of 180
    assert a_lon[0, 30] > 0 and b_lon[0, 30] < 0
    a = dateline_elevation(a_lon, a_lat, 150.0, tile_reader=_plane_reader(set()), sea_reader=_sea)
    b = dateline_elevation(b_lon, b_lat, 150.0, tile_reader=_plane_reader(set()), sea_reader=_sea)
    np.testing.assert_array_equal(a[:, 20:], b[:, :40])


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
    out = dateline_elevation(lon, lat, 400.0, tile_reader=reader, sea_reader=_sea)
    heights, tr = reader(-18, 178)
    want = np.array([_brute_mean(heights, tr, a, b, 400.0) for a, b in zip(lon.ravel(), lat.ravel())]).reshape(lon.shape)
    np.testing.assert_allclose(out, want, rtol=0, atol=1e-3)


def test_footprint_may_vary_per_position():
    reader = _random_reader(3)
    lon, lat = _grid(178.3, 178.7, -17.7, -17.3, 9)
    fp = np.linspace(100.0, 300.0, 9)[:, None] * np.ones((1, 9))
    out = dateline_elevation(lon, lat, fp, tile_reader=reader, sea_reader=_sea)
    for r in (0, 4, 8):
        row = dateline_elevation(lon[r : r + 1], lat[r : r + 1], float(fp[r, 0]), tile_reader=reader, sea_reader=_sea)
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


# --- Task 2: the elevation readers blend it in -------------------------------------------------

N, MARGIN = 256, 4


def _flat_terrarium(monkeypatch, value=100.0):
    monkeypatch.setattr(eb, "_terrarium_tile", lambda x, y, z=eb.TERRARIUM_Z: np.full((256, 256), value, dtype=np.float32))
    monkeypatch.setattr(ec, "_source_tile", lambda z, x, y: np.full((256, 256), value, dtype=np.float32))


def _never(*a, **k):
    raise AssertionError("the dateline reader must not be called away from 180 degrees")


def _flat_dateline(seen=None, value=200.0):
    def reader(lon, lat, footprint_m, tile_reader=None, sea_reader=None, det=False):
        if seen is not None:
            seen.append((np.array(lon), np.array(lat), np.broadcast_to(footprint_m, np.shape(lon)).copy()))
        return np.full(np.shape(lon), value, dtype=np.float32)

    return reader


def _tile_lons(gi):
    k = np.arange(-MARGIN, N + MARGIN, dtype=np.float64)
    return np.array([merc_to_lonlat(node_merc(gi, a, N), 0.5)[0] for a in k])


def test_bake_far_from_180_never_reads_the_dateline(monkeypatch):
    _flat_terrarium(monkeypatch)
    monkeypatch.setattr(edl, "dateline_elevation", _never)
    out = eb.read_elevation(40, 44, N, MARGIN)
    assert out.shape == (N + 2 * MARGIN, N + 2 * MARGIN)
    np.testing.assert_array_equal(out, np.full(out.shape, 100.0, dtype=np.float32))


def test_bake_in_the_strip_takes_the_dateline_by_weight(monkeypatch):
    _flat_terrarium(monkeypatch)
    seen = []
    monkeypatch.setattr(edl, "dateline_elevation", _flat_dateline(seen))
    out = eb.read_elevation(79, 44, N, MARGIN)
    w = dateline_weight(_tile_lons(79))
    assert (w == 1).any() and (w == 0).any() and ((w > 0) & (w < 1)).any()
    assert (out[:, w == 1] == 200.0).all()
    assert (out[:, w == 0] == 100.0).all()
    # Read at each row's own footprint: the tile's metres per pixel at that latitude
    _lon, lat, fp = seen[0]
    np.testing.assert_allclose(fp, equator_m_per_px(N) * np.cos(np.radians(lat)), rtol=1e-12)


def test_bake_ramp_is_continuous(monkeypatch):
    _flat_terrarium(monkeypatch)
    monkeypatch.setattr(edl, "dateline_elevation", _flat_dateline())
    out = eb.read_elevation(79, 44, N, MARGIN)
    row = out[out.shape[0] // 2].astype(np.float64)
    w = dateline_weight(_tile_lons(79))
    ramp = (w > 0) & (w < 1)
    lo, hi = np.flatnonzero(ramp)[0] - 1, np.flatnonzero(ramp)[-1] + 1
    seg = row[lo : hi + 1]
    assert seg[0] == 100.0 and seg[-1] == 200.0
    share = (360.0 / (80 * (N - 1))) / BLEND_DEG  # of the ramp per pixel
    assert (np.diff(seg) >= 0).all()
    assert np.abs(np.diff(row)).max() <= 100.0 * share + 1e-4


def test_bake_west_of_180_also_reads_the_dateline(monkeypatch):
    _flat_terrarium(monkeypatch)
    monkeypatch.setattr(edl, "dateline_elevation", _flat_dateline())
    out = eb.read_elevation(0, 44, N, MARGIN)
    w = dateline_weight(_tile_lons(0))
    assert (out[:, w == 1] == 200.0).all() and (out[:, w == 0] == 100.0).all()


def _closeup_axes(lon_c, lat_c, n=64, km=20.0):
    from earth_grid import EARTH_CIRCUMFERENCE_M, lonlat_to_merc

    uc, vc = lonlat_to_merc(lon_c, lat_c)
    span = km * 1000.0 / (EARTH_CIRCUMFERENCE_M * np.cos(np.radians(lat_c)))
    a = np.linspace(-0.5, 0.5, n) * span
    return uc + a, vc + a, km * 1000.0 / (n - 1)


def test_closeup_far_from_180_never_reads_the_dateline(monkeypatch):
    _flat_terrarium(monkeypatch)
    monkeypatch.setattr(edl, "dateline_elevation", _never)
    u, v, m = _closeup_axes(7.66, 45.98)
    out = ec.read_elevation(u, v, m)
    np.testing.assert_array_equal(out, np.full((64, 64), 100.0, dtype=np.float32))


def test_closeup_at_180_reads_the_dateline(monkeypatch):
    _flat_terrarium(monkeypatch)
    seen = []
    monkeypatch.setattr(edl, "dateline_elevation", _flat_dateline(seen))
    u, v, m = _closeup_axes(179.95, -16.85)
    out = ec.read_elevation(u, v, m)
    np.testing.assert_array_equal(out, np.full((64, 64), 200.0, dtype=np.float32))
    np.testing.assert_allclose(seen[0][2], m)


def test_open_sea_beside_high_land_in_the_same_tile_is_sea():
    # Rounding in the summed-area table must not make open sea "land" by a hair above 0 m
    def reader(lat_floor, lon_floor):
        if (lat_floor, lon_floor) != (-18, 178):
            return None
        rng = np.random.default_rng(5)
        a = np.zeros((3600, 3600), dtype=np.float32)
        a[:1800] = rng.uniform(1.0, 1500.0, (1800, 3600)).astype(np.float32)  # the north half is land
        return a, _transform(-18, 178)

    # The window holds land too, so the table is built over it
    lon, lat = _grid(178.05, 178.95, -17.95, -17.05, 91)
    out = dateline_elevation(lon, lat, 157.3, tile_reader=reader, sea_reader=_sea)
    away = lat < -17.51  # boxes wholly in the empty south half
    assert (out[lat > -17.49] > 0).all()
    np.testing.assert_array_equal(out[away], np.full(away.sum(), -200.0, dtype=np.float32))


def test_box_mean_of_ones_is_the_share_of_the_box_with_a_tile():
    def reader(la, lo):
        return (np.ones((3600, 3600), dtype=np.float32), _transform(la, lo)) if (la, lo) == (10, 20) else None

    lon = np.array([20.5, 20.0 - 0.5 / 3600, 25.0])
    lat = np.array([10.5, 10.5, 10.5])
    got = edl.box_mean(lon, lat, 900.0, reader)
    np.testing.assert_allclose(got, [1.0, 0.5, 0.0], atol=1e-6)
