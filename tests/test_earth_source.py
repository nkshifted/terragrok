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


def _depth_world(tmp_path):
    rng = np.random.default_rng(3)
    raw = rng.integers(-2000, -1, size=(180 * 4, 360 * 4)).astype(np.int16)  # all sea, so nothing is filled
    dp.cut_depth(tmp_path, read=lambda a, b: raw[a:b], rows=180 * 4, cols=360 * 4, chunk=16, band_rows=64, reach=2)
    return raw, src.DepthSet(tmp_path / "depth")


def _reference_depth(raw, lon, lat):
    step = 0.25
    out = []
    for lo, la in zip(lon, lat, strict=True):
        x, y = (lo + 180) / step - 0.5, (90 - la) / step - 0.5
        x0, y0 = int(np.floor(x)), int(np.floor(y))
        fx, fy = x - x0, y - y0
        r0, r1 = min(max(y0, 0), 719), min(max(y0 + 1, 0), 719)
        c0, c1 = x0 % 1440, (x0 + 1) % 1440
        top = float(raw[r0, c0]) * (1 - fx) + float(raw[r0, c1]) * fx
        bot = float(raw[r1, c0]) * (1 - fx) + float(raw[r1, c1]) * fx
        out.append(top * (1 - fy) + bot * fy)
    return np.array(out)


def test_depth_at_matches_a_per_position_reference(tmp_path):
    raw, d = _depth_world(tmp_path)
    rng = np.random.default_rng(4)
    lon = np.concatenate([rng.uniform(-180, 180, 3000), [180.0, -180.0, 0.0, 179.99]])
    lat = np.concatenate([rng.uniform(-90, 90, 3000), [90.0, -90.0, 90.0, -90.0]])
    assert np.array_equal(d.at(lon, lat), _reference_depth(raw, lon, lat))


def test_depth_at_decodes_each_chunk_once_even_past_the_cache(tmp_path, monkeypatch):
    _raw, d = _depth_world(tmp_path)
    rng = np.random.default_rng(5)
    lon, lat = rng.uniform(-180, 180, 6000), rng.uniform(-90, 90, 6000)
    calls = []
    real = dp.unpack_depth_chunk
    monkeypatch.setattr(dp, "unpack_depth_chunk", lambda blob, h, w: calls.append(blob) or real(blob, h, w))
    d.at(lon, lat)
    assert len(calls) > 300  # more chunks than the cache holds
    assert len(calls) == len(set(calls))  # the grid is random, so no two chunk files are alike


def test_point_is_sea_reads_the_one_pixel(tmp_path):
    g, _ = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 4))}, (10, 10, 19, 20))
    assert src.point_is_sea(20.1, 10.5, g) and not src.point_is_sea(20.9, 10.5, g)
    assert src.point_is_sea(19.5, 10.5, g)  # no tile there


def test_floor_counting_minds_wrapping_rectangles():
    whole = 180 * 360
    assert src.floors_covered([[-90, 89, -180, 179]]) == whole
    assert src.floors_covered([[36, 72, -2, 52]]) == 37 * 55
    # two rectangles that together cover everything, one of them wrapping the 180 line
    assert src.floors_covered([[-90, 89, 0, 179], [-90, 89, -180, -1]]) == whole
    assert src.floors_covered([[-90, 0, 100, -100], [1, 89, -180, 179], [-90, 0, -99, 99]]) == whole
    assert src.floors_covered([[-90, 89, 170, -171]]) == 180 * 20  # a wrap alone: 170..179 and -180..-171
    assert src.floors_covered([]) == 0


def test_a_partly_cut_ground_set_is_reported(tmp_path):
    g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 0))}, (10, 10, 20, 20))
    problems = src.prepared_sets_complete(g, d)
    assert len(problems) == 1 and "ground" in problems[0]


def test_a_partly_cut_depth_set_is_reported(tmp_path):
    raw = np.full((180 * 4, 360 * 4), -50, dtype=np.int16)
    dp.cut_depth(tmp_path, read=lambda a, b: raw[a:b], rows=180 * 4, cols=360 * 4, chunk=16, band_rows=64, reach=2, bands=range(3))
    d = src.DepthSet(tmp_path / "depth")
    full = src.GroundSet(tmp_path / "nowhere")
    problems = src.prepared_sets_complete(full, d)
    assert any(p.startswith("depth set") and "first 3" in p for p in problems)  # the first missing band is named


def test_a_complete_depth_set_reports_no_depth_problem(tmp_path):
    _g, d = _sets(tmp_path, {(10, 20): _tile(100.0, slice(0, 0))}, (10, 10, 20, 20))
    assert d.index["bands"] == list(range(12))
    assert not [p for p in src.prepared_sets_complete(_g, d) if p.startswith("depth set")]


def test_sets_that_were_never_cut_are_reported_not_raised(tmp_path):
    problems = src.prepared_sets_complete(src.GroundSet(tmp_path / "g"), src.DepthSet(tmp_path / "d"))
    assert len(problems) == 2


def test_rounding_noise_under_zero_is_land_at_zero_not_land_below_the_sea():
    got = src.lifted(np.array([-1.6e-9, 0.0, 0.004, -0.25, 3.0]))
    np.testing.assert_allclose(got, [src.LAND_MIN_M, src.LAND_MIN_M, src.LAND_MIN_M, -0.25, 3.0])


def test_no_box_is_smaller_than_a_source_pixel(tmp_path):
    """Map tiles and close-ups alike (terragrok-xcc, terragrok-vvl)."""
    h, mask = _tile(100.0, slice(0, 0))
    h[:, N // 2 :] = 200.0  # a step at 20.5 E
    g, d = _sets(tmp_path, {(10, 20): (h, mask)}, (10, 10, 20, 20))
    lon, lat = np.array([20.5 + 1.0 / 3600.0]), np.array([10.5])  # a third of a 3 second pixel past it
    for det in (False, True):
        for footprint in (1.0, 20.0):
            elev, _ = src.sample(lon, lat, footprint, g, d, det)
            assert elev[0] == pytest.approx(100.0 + 100.0 * 2.5 / 3.0, abs=0.01)
            assert src.sample(lon, lat, footprint, g, d, det, min_px=False)[0][0] == pytest.approx(200.0)
