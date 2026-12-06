import sys
from pathlib import Path

import numpy as np
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

from earth_dateline import BLEND_DEG, STRIP_DEG, copernicus_name, dateline_elevation, dateline_weight, touches_strip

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
