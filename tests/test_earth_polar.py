import math
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

from earth_grid import EARTH_CIRCUMFERENCE_M, GRID, WORLD_SPAN_M
from earth_polar import (
    POLAR_GRID,
    POLE_TILE,
    SWITCH_LAT_DEG,
    SWITCH_MARGIN_DEG,
    ground_m_per_unit,
    lonlat_to_xz,
    node_xz,
    north_angle,
    tile_at,
    tile_id,
    xz_to_lonlat,
)


def test_scale_matches_mercator_at_83():
    want = EARTH_CIRCUMFERENCE_M * math.cos(math.radians(83.0)) / (GRID * WORLD_SPAN_M)
    assert ground_m_per_unit(83.0) == pytest.approx(want, rel=1e-12)


def test_round_trip():
    for pole in ("n", "s"):
        sign = 1.0 if pole == "n" else -1.0
        for lat in (83.0, 85.0, 89.0, 89.999):
            for lon in (-180.0, -90.0, 0.0, 45.0, 179.999):
                x, z = lonlat_to_xz(pole, lon, sign * lat)
                lon2, lat2 = xz_to_lonlat(pole, x, z)
                assert lat2 == pytest.approx(sign * lat, abs=1e-9)
                d = (lon2 - lon + 180.0) % 360.0 - 180.0
                assert abs(d) < 1e-7


def test_round_trip_arrays():
    lon = np.array([-90.0, 0.0, 45.0])
    lat = np.array([85.0, 88.0, 89.5])
    x, z = lonlat_to_xz("n", lon, lat)
    lon2, lat2 = xz_to_lonlat("n", x, z)
    assert np.allclose(lat2, lat, atol=1e-9) and np.allclose(lon2, lon, atol=1e-7)


def test_pole_is_centre_of_middle_tile():
    assert (POLAR_GRID, POLE_TILE) == (35, 17)
    assert tile_at("n", 0, 90) == (17, 17)
    assert tile_at("s", 0, -90) == (17, 17)
    assert xz_to_lonlat("s", 0, 0) == (0.0, -90.0)
    assert xz_to_lonlat("n", 0, 0) == (0.0, 90.0)


def test_orientation_at_lon_0_matches_mercator():
    for pole, lat in (("n", 85.0), ("s", -85.0)):
        x0, z0 = lonlat_to_xz(pole, 0.0, lat)
        xe, _ = lonlat_to_xz(pole, 0.5, lat)
        assert xe > x0
        _, zn = lonlat_to_xz(pole, 0.0, lat + 0.5)
        assert zn < z0


def test_grid_reaches_past_the_switch_by_the_far_ring():
    x, z = lonlat_to_xz("n", 0.0, SWITCH_LAT_DEG - SWITCH_MARGIN_DEG)
    tiles = math.hypot(x, z) / WORLD_SPAN_M
    assert tiles == pytest.approx(12.82, abs=0.01)
    assert tiles + 3 + 0.5 <= POLE_TILE + 0.5


def test_tile_id():
    assert tile_id("s", 3, 17) == "earth_s_x03_y17"
    assert tile_id("n", 0, 0) == "earth_n_x00_y00"


def test_tile_at_unclamped_and_node_xz():
    assert tile_at("n", 0, 83.0)[1] == 30  # lon 0 lies along +z from the north pole
    assert node_xz(17, 0, 2048) == pytest.approx(-0.5 * WORLD_SPAN_M)
    assert node_xz(17, 2047, 2048) == pytest.approx(0.5 * WORLD_SPAN_M)
    assert node_xz(18, 0) == node_xz(17, 2047)
    i, _ = tile_at("n", 90.0, 60.0)
    assert i > 34


def test_north_angle():
    for pole in ("n", "s"):
        sign = 1.0 if pole == "n" else -1.0
        angles = {}
        for lon in (0.0, 90.0, -90.0):
            x, z = lonlat_to_xz(pole, lon, sign * 85.0)
            angles[lon] = north_angle(pole, x, z)
        assert angles[0.0] == pytest.approx(0.0, abs=1e-12)
        assert abs(angles[90.0]) == pytest.approx(math.pi / 2)
        assert angles[90.0] == pytest.approx(-angles[-90.0])
        assert math.isfinite(north_angle(pole, 0.0, 0.0))
