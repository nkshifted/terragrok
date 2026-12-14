import sys
from pathlib import Path

import numpy as np
import pytest
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import depth_pieces as dp
import earth_source as src
import ground_pieces as gp

N = 8  # pixels a degree in these tiles
M_PER_DEG = 111_320.0


def _tile(h_value, sea_cols):
    h = np.full((N, N), h_value, dtype=np.float32)
    mask = np.zeros((N, N), dtype=np.uint8)
    h[:, sea_cols], mask[:, sea_cols] = 0.0, 1
    return h, mask


def _sets(tmp_path, tiles, floors, depth_m=-200):
    def source(which, la, lo):
        if (la, lo) not in tiles:
            return None
        h, mask = tiles[(la, lo)]
        return h, mask, Affine(1 / N, 0.0, float(lo), 0.0, -1 / N, float(la + 1))

    gp.cut_ground(tmp_path, "90", floors=floors, source=source, known=set(tiles), chunk=4)
    raw = np.full((180 * 4, 360 * 4), depth_m, dtype=np.int16)  # a quarter-degree world
    dp.cut_depth(tmp_path, read=lambda a, b: raw[a:b], rows=180 * 4, cols=360 * 4, chunk=16, band_rows=64, reach=2)
    return src.GroundSet(tmp_path / "ground90"), src.DepthSet(tmp_path / "depth")


def test_land_keeps_its_height_and_sea_takes_the_depth(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 4))}, (10, 10, 20, 20))
    lon = np.array([20.75, 20.25])
    lat = np.array([10.5, 10.5])
    elev, land = src.sample(lon, lat, M_PER_DEG / N, g, d)
    assert land.tolist() == [True, False]
    assert elev[0] == pytest.approx(100.0) and elev[1] == pytest.approx(-200.0)


def test_a_pixel_is_sea_when_most_of_it_is(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 4))}, (10, 10, 20, 20))
    lon = np.array([20.49, 20.51])  # the box straddles the shore at 20.5, a little more on one side
    elev, land = src.sample(lon, np.array([10.5, 10.5]), M_PER_DEG / N, g, d)
    assert land.tolist() == [False, True]
    assert elev[0] == pytest.approx(-200.0) and 0.0 < elev[1] < 100.0  # the land pixel averages in the sea's 0 m


def test_no_tile_is_open_sea(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 0))}, (10, 10, 19, 20))
    elev, land = src.sample(np.array([19.5]), np.array([10.5]), M_PER_DEG / N, g, d)
    assert not land[0] and elev[0] == pytest.approx(-200.0)


def test_land_below_sea_level_stays_land(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(-430.25, slice(0, 0))}, (10, 10, 20, 20))
    elev, land = src.sample(np.array([20.5]), np.array([10.5]), M_PER_DEG / N, g, d)
    assert land[0] and elev[0] == pytest.approx(-430.25)


def test_land_at_zero_is_lifted_clear_of_the_water(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(0.0, slice(0, 0))}, (10, 10, 20, 20))
    elev, land = src.sample(np.array([20.5]), np.array([10.5]), M_PER_DEG / N, g, d)
    assert land[0] and elev[0] == pytest.approx(src.LAND_MIN_M)


def test_the_sea_is_never_shallower_than_the_ceiling(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 8))}, (10, 10, 20, 20), depth_m=500)
    elev, land = src.sample(np.array([20.5]), np.array([10.5]), M_PER_DEG / N, g, d)
    assert not land[0] and elev[0] == pytest.approx(src.SEA_CEILING_M)


def test_the_same_point_from_either_side_of_180(tmp_path):
    tiles = {(10, 179): _tile(50.0, slice(0, 0)), (10, -180): _tile(70.0, slice(4, 8))}
    g, d = _sets(tmp_path, tiles, (10, 10, 179, -180))
    lat = np.array([10.5])
    a = src.sample(np.array([180.0]), lat, 2 * M_PER_DEG / N, g, d)
    b = src.sample(np.array([-180.0]), lat, 2 * M_PER_DEG / N, g, d)
    assert a[1][0] and b[1][0] and a[0][0] == b[0][0] == pytest.approx(60.0)


def test_ground_that_was_never_cut_raises(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 0))}, (10, 10, 20, 20))
    with pytest.raises(src.MissingGround):
        src.sample(np.array([40.5]), np.array([10.5]), M_PER_DEG / N, g, d)
    with pytest.raises(src.MissingGround):
        src.GroundSet(tmp_path / "ground30").tile(10, 20)


def test_a_box_beside_the_cut_edge_raises_only_when_it_reaches_over(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 0))}, (10, 10, 20, 20))
    # A box that ends just inside the tile: fine, though box_mean's slack asks for the next floor over.
    _elev, land = src.sample(np.array([20.936]), np.array([10.5]), M_PER_DEG / N, g, d)
    assert land[0]
    # A box across the tile's east edge reaches the floor that was never cut.
    with pytest.raises(src.MissingGround):
        src.sample(np.array([20.99]), np.array([10.5]), M_PER_DEG / N, g, d)
