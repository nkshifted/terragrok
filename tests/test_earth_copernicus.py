import sys
from pathlib import Path

import numpy as np
import pytest
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import earth_copernicus as ecp
import earth_dateline as edl

PX = 1.0 / 3600.0


def _transform(lat_floor: int, lon_floor: int) -> Affine:
    return Affine(PX, 0.0, lon_floor - PX / 2, 0.0, -PX, lat_floor + 1 + PX / 2)


def test_north_weight_ramps_from_59_5_to_60():
    w = ecp.area_weight(np.zeros(4), np.array([59.4, 59.75, 60.0, 80.0]), [])
    np.testing.assert_allclose(w, [0.0, 0.5, 1.0, 1.0], atol=1e-12)


def test_box_weight_is_one_inside_and_ramps_outside():
    box = [(10.0, 20.0, 11.0, 21.0)]
    lon = np.array([10.5, 11.025, 11.025, 11.06])
    lat = np.array([20.5, 20.5, 21.025, 20.5])
    np.testing.assert_allclose(ecp.area_weight(lon, lat, box), [1.0, 0.5, 0.5, 0.0], atol=1e-9)


def test_load_boxes_missing_file_is_empty(tmp_path):
    assert ecp.load_boxes(tmp_path / "nope.json") == []


def test_load_boxes_reads_rows(tmp_path):
    p = tmp_path / "d.json"
    p.write_text('[{"id": 1, "west": 1, "south": 2, "east": 3, "north": 4, "note": "x"}]')
    assert ecp.load_boxes(p) == [(1.0, 2.0, 3.0, 4.0)]


def test_touches_area():
    box = [(10.0, 20.0, 11.0, 21.0)]
    assert not ecp.touches_area(0, 1, 40, 41, [])
    assert ecp.touches_area(0, 1, 59.6, 61, [])
    assert ecp.touches_area(11.04, 12, 20.5, 20.6, box)
    assert not ecp.touches_area(11.06, 12, 20.5, 20.6, box)


def _tile_with(values):
    def reader(la, lo):
        return np.array(values, dtype=np.float32), _transform(la, lo)

    return reader


def test_quantised_rounds_to_quarter_metres():
    q = ecp.quantised(_tile_with([[1.12, -0.13], [8191.7, 0.0]]))
    got, _ = q(60, 10)
    assert got.dtype == np.float32
    np.testing.assert_array_equal(got, np.array([[1.0, -0.25], [8191.75, 0.0]], dtype=np.float32))
    assert not got.flags.writeable


def test_quantised_refuses_out_of_range():
    with pytest.raises(ValueError):
        ecp.quantised(_tile_with([[8192.2]]))(60, 10)


def _fake_terrarium(monkeypatch, own_world):
    monkeypatch.setattr(edl, "_terrarium_tile", lambda z, x, y: own_world(z, x % 2**z, y))


def test_area_sea_keeps_own_depth_and_replaces_fake_land(monkeypatch):
    def tile(z, x, y):
        t = np.full((256, 256), -40.0, dtype=np.float32)
        t[100:103, 100:103] = 3.0
        return t

    _fake_terrarium(monkeypatch, tile)
    monkeypatch.setattr(ecp, "copernicus90_tile", lambda la, lo: None)  # sea: but a 3 x 3 block leaves no rim
    # Zoom-6 pixel (100*?) : find the lon/lat of pixel (x=32*256+101, y=20*256+101)
    world = 256 * 2**edl.SEA_Z
    px, py = 32 * 256 + 101.5, 20 * 256 + 101.5
    lon = px / world * 360.0 - 180.0
    lat = float(np.degrees(2 * np.arctan(np.exp(np.pi * (1 - 2 * py / world))) - np.pi / 2))
    out = ecp.area_sea(np.array([lon, lon]), np.array([lat, lat]), np.array([-5.0, 3.0]))
    np.testing.assert_allclose(out, [-5.0, -40.0])


def test_blend_reads_nothing_away_from_the_areas(monkeypatch):
    calls = []
    monkeypatch.setattr(ecp, "copernicus90_tile", lambda *a: calls.append(a))
    monkeypatch.setattr(edl, "copernicus_tile", lambda *a: calls.append(a))
    monkeypatch.setattr(edl, "_terrarium_tile", lambda *a: calls.append(a))
    terr = np.full((3, 3), 10.0, dtype=np.float32)
    out = ecp.blend_copernicus(terr, np.array([5.0, 5.1, 5.2]), np.array([40.0, 40.5, 41.0]), 100.0, False, [])
    assert out is terr
    assert calls == []


def test_blend_takes_copernicus_north_of_60_and_terrarium_south_of_59_5(monkeypatch):
    def reader(la, lo):
        return np.full((3600, 3600), 200.0, dtype=np.float32), _transform(la, lo)

    monkeypatch.setattr(ecp, "copernicus90_tile", reader)
    monkeypatch.setattr(edl, "_terrarium_tile", lambda z, x, y: np.full((256, 256), -30.0, dtype=np.float32))
    terr = np.full((3, 2), 10.0, dtype=np.float32)
    lat = np.array([59.0, 59.75, 60.5])
    out = ecp.blend_copernicus(terr, np.array([5.4, 5.5]), lat, 500.0, False, [])
    assert out is not terr
    np.testing.assert_array_equal(out[0], [10.0, 10.0])  # weight 0
    np.testing.assert_allclose(out[1], [105.0, 105.0], atol=1e-3)  # 0.5 * 200 + 0.5 * 10
    np.testing.assert_allclose(out[2], [200.0, 200.0], atol=1e-3)
    assert (terr == 10.0).all()


def test_blend_sea_keeps_own_depth_under_copernicus_sea(monkeypatch):
    monkeypatch.setattr(ecp, "copernicus90_tile", lambda la, lo: None)
    monkeypatch.setattr(edl, "_terrarium_tile", lambda z, x, y: np.full((256, 256), -30.0, dtype=np.float32))
    terr = np.array([[-7.0, 4.0]], dtype=np.float32)
    out = ecp.blend_copernicus(terr, np.array([5.0, 5.2]), np.array([61.0]), 500.0, False, [])
    np.testing.assert_allclose(out, [[-7.0, -30.0]])


def test_fine_selects_glo30_else_glo90(monkeypatch):
    n30, n90 = [], []

    def r30(la, lo):
        n30.append((la, lo))

    def r90(la, lo):
        n90.append((la, lo))

    monkeypatch.setattr(edl, "copernicus_tile", r30)
    monkeypatch.setattr(ecp, "copernicus90_tile", r90)
    monkeypatch.setattr(edl, "_terrarium_tile", lambda z, x, y: np.full((256, 256), -30.0, dtype=np.float32))
    terr = np.full((1, 1), 10.0, dtype=np.float32)
    args = (terr, np.array([5.5]), np.array([61.5]), 30.0)
    ecp.blend_copernicus(*args, True, [])
    assert n30 and not n90
    n30.clear()
    ecp.blend_copernicus(*args, False, [])
    assert n90 and not n30


def test_quantised_rounds_ties_to_even():
    got, _ = ecp.quantised(_tile_with([[0.125, 0.375, -0.125, 0.625]]))(60, 11)
    np.testing.assert_array_equal(got, np.array([[0.0, 0.5, 0.0, 0.5]], dtype=np.float32))


def _pixel_position(px, py):
    world = 256 * 2**edl.SEA_Z
    lon = (px + 0.5) / world * 360.0 - 180.0
    lat = float(np.degrees(2 * np.arctan(np.exp(np.pi * (1 - 2 * (py + 0.5) / world))) - np.pi / 2))
    return np.array([lon]), np.array([lat])


def _deep_at(monkeypatch, col, row):
    def tile(z, x, y):
        t = np.full((256, 256), -40.0, dtype=np.float32)
        if (x, y) == (32, 20):
            t[row, col] = -90.0
        return t

    _fake_terrarium(monkeypatch, tile)


@pytest.mark.parametrize("dcol,drow,reached", [(8, 0, True), (-8, 0, True), (0, 8, True), (0, -8, True), (8, 8, True),
                                               (9, 0, False), (-9, 0, False), (0, 9, False), (0, -9, False), (9, 9, False)])
def test_area_sea_reach_is_eight_pixels(monkeypatch, dcol, drow, reached):
    assert ecp.SEA_REACH_PX == 8
    _deep_at(monkeypatch, 100 + dcol, 100 + drow)
    lon, lat = _pixel_position(32 * 256 + 100, 20 * 256 + 100)
    out = ecp.area_sea(lon, lat, np.array([3.0]))
    if reached:
        assert out[0] < -40.0 - 1e-6
    else:
        np.testing.assert_allclose(out, [-40.0], rtol=0, atol=1e-9)


def _fake_land_with(monkeypatch, real):
    """Zoom-6 tiles all fake land (3 m) but for the real-sea pixels `real` {(col, row): height} of tile (32, 20)."""
    def tile(z, x, y):
        t = np.full((256, 256), 3.0, dtype=np.float32)
        if (x, y) == (32, 20):
            for (c, r), v in real.items():
                t[r, c] = v
        return t

    _fake_terrarium(monkeypatch, tile)


def test_area_sea_weights_favour_nearer_pixels(monkeypatch):
    # Real sea one pixel east (weight 1/2) and four pixels east (weight 1/17); the rest fake land
    _fake_land_with(monkeypatch, {(101, 100): -10.0, (104, 100): -100.0})
    lon, lat = _pixel_position(32 * 256 + 100, 20 * 256 + 100)
    out = ecp.area_sea(lon, lat, np.array([3.0]))
    w1, w4 = 1.0 / 2.0, 1.0 / 17.0
    expected = (0.0 + w1 * -10.0 + w4 * -100.0) / (0.0 + w1 + w4)
    assert out[0] == expected
    assert -10.0 > out[0] > -55.0  # nearer than the plain mean


def test_area_sea_without_real_sea_in_reach_is_the_ceiling(monkeypatch):
    # Real sea nine pixels away only: out of reach
    _fake_land_with(monkeypatch, {(109, 100): -50.0})
    lon, lat = _pixel_position(32 * 256 + 100, 20 * 256 + 100)
    np.testing.assert_array_equal(ecp.area_sea(lon, lat, np.array([3.0])), [edl.SEA_CEILING_M])


def test_area_sea_wide_fake_land_block_takes_the_real_sea_round_it(monkeypatch):
    # A fake-land block 25 pixels wide (wider than 2R+1 = 17) in real sea that deepens eastward: the
    # 9 x 9 minimum used to give the -1 m ceiling over the whole middle of such a block (a wading
    # strip off Kanin); now only the pixels with no real sea within 8 do, and the rest average the
    # real sea in reach
    def tile(z, x, y):
        cols = np.arange(256, dtype=np.float32)
        t = np.broadcast_to(-20.0 - cols / 8.0, (256, 256)).astype(np.float32)
        if (x, y) == (32, 20):
            t[60:160, 88:113] = 3.0  # columns 88..112
        return t

    _fake_terrarium(monkeypatch, tile)
    cols = [89, 92, 96, 100, 104, 108, 111]
    lon = np.concatenate([_pixel_position(32 * 256 + c, 20 * 256 + 110)[0] for c in cols])
    lat = np.full(len(cols), _pixel_position(0, 20 * 256 + 110)[1][0])
    out = ecp.area_sea(lon, lat, np.full(len(cols), 3.0))
    # Columns 96..104 are more than 8 from the real sea on both sides (87 and 113)
    np.testing.assert_array_equal(out[2:5], [edl.SEA_CEILING_M] * 3)
    for k in (0, 1, 5, 6):
        assert out[k] < -20.0
    # Each side takes its own side's sea: deeper to the east
    assert out[6] < out[0] and out[5] < out[1]
    # West of the block the real sea in reach is columns 81..87 (-30.1..-30.9 m): the average lies within
    assert -20.0 - 87 / 8.0 < out[0] < -20.0 - 81 / 8.0 and -20.0 - 87 / 8.0 < out[1] < -20.0 - 84 / 8.0


def test_blend_per_row_footprints_reach_the_ground_reader(monkeypatch):
    seen = []

    def fake(lon, lat, fp, tile_reader=None, sea_reader=None, det=False):
        seen.append(np.array(fp))
        return np.full(lon.shape, 100.0, dtype=np.float32)

    monkeypatch.setattr(edl, "dateline_elevation", fake)
    terr = np.zeros((2, 3), dtype=np.float32)
    out = ecp.blend_copernicus(terr, np.array([5.0, 5.1, 5.2]), np.array([61.0, 62.0]), np.array([100.0, 200.0]), False, [])
    np.testing.assert_array_equal(seen[0], [100.0, 100.0, 100.0, 200.0, 200.0, 200.0])
    np.testing.assert_array_equal(out, np.full((2, 3), 100.0))


def test_blend_uses_boxes_south_of_60(monkeypatch):
    monkeypatch.setattr(ecp, "copernicus90_tile", lambda la, lo: (np.full((3600, 3600), 200.0, dtype=np.float32), _transform(la, lo)))
    monkeypatch.setattr(edl, "_terrarium_tile", lambda z, x, y: np.full((256, 256), -30.0, dtype=np.float32))
    box = [(5.0, 40.0, 6.0, 41.0)]
    terr = np.full((1, 4), 10.0, dtype=np.float32)
    out = ecp.blend_copernicus(terr, np.array([5.5, 6.025, 6.1, 4.0]), np.array([40.5]), 500.0, False, box)
    np.testing.assert_allclose(out, [[200.0, 105.0, 10.0, 10.0]], atol=1e-3)


def test_blend_mixes_own_sea_and_fake_land_in_one_window(monkeypatch):
    monkeypatch.setattr(ecp, "copernicus90_tile", lambda la, lo: None)
    monkeypatch.setattr(edl, "_terrarium_tile", lambda z, x, y: np.full((256, 256), -30.0, dtype=np.float32))
    terr = np.array([[-7.0, 4.0, -0.5, -12.0]], dtype=np.float32)
    out = ecp.blend_copernicus(terr, np.array([5.0, 5.2, 5.4, 5.6]), np.array([61.0]), 500.0, False, [])
    np.testing.assert_allclose(out, [[-7.0, -30.0, -30.0, -12.0]])


def _spy_blends(monkeypatch):
    calls = []

    def cop(terrarium, lons, lats, footprint, fine, boxes, det=False):
        calls.append(("cop", fine, boxes))
        return terrarium + 1.0

    def dateline(elev, lons, lats, footprint, det=False):
        calls.append(("dateline", float(elev.flat[0])))
        return elev

    monkeypatch.setattr(ecp, "blend_copernicus", cop)
    monkeypatch.setattr(edl, "blend_dateline", dateline)
    return calls


def _flat_source(monkeypatch, eb):
    monkeypatch.setattr(eb, "_terrarium_tile", lambda tx, ty, z=eb.TERRARIUM_Z: np.full((256, 256), 100.0, dtype=np.float32))
    monkeypatch.setattr(eb, "coarse_on_mosaic", lambda tx0, ty0, shape, z=eb.TERRARIUM_Z: np.full(shape, 100.0, dtype=np.float32))


def test_tile_read_blends_area_before_strip(monkeypatch):
    import earth_bake as eb

    _flat_source(monkeypatch, eb)
    calls = _spy_blends(monkeypatch)
    eb.read_elevation(40, 44, 64, 4)
    assert [c[0] for c in calls] == ["cop", "dateline"]
    assert calls[0][1] is False  # map tiles read GLO-90
    assert calls[0][2] == eb.area_boxes()
    assert calls[1][1] == 101.0  # the strip is blended on the area's result


def test_closeup_read_picks_fine_by_pixel(monkeypatch):
    import earth_closeup as ec
    from earth_grid import EARTH_CIRCUMFERENCE_M, lonlat_to_merc

    monkeypatch.setattr(ec, "_source_tile", lambda z, x, y: np.full((256, 256), 100.0, dtype=np.float32))
    monkeypatch.setattr(ec, "coarse_on_mosaic", lambda tx0, ty0, shape, z: np.full(shape, 100.0, dtype=np.float32))
    uc, vc = lonlat_to_merc(7.66, 45.98)
    for m, fine in ((22.0, True), (68.0, False)):
        calls = _spy_blends(monkeypatch)
        span = 63 * m / (EARTH_CIRCUMFERENCE_M * np.cos(np.radians(45.98)))
        a = np.linspace(-0.5, 0.5, 64) * span
        ec.read_elevation(uc + a, vc + a, m)
        assert [c[0] for c in calls] == ["cop", "dateline"]
        assert calls[0][1] is fine


def test_area_sea_on_a_pixel_edge_ignores_the_other_positions(monkeypatch):
    # 67.5 W is exactly the west edge of zoom-6 column 5120 (and of map tile column 25). Read
    # beside a position to its west, the longitude came out 1 ulp low through _unwrap, so the
    # pixel was 5119 and the 4-pixel reach took in column 5115: the two tiles sharing that edge
    # disagreed there (earth_x24_y06 / earth_x25_y06 by 58 m). With the 8-pixel reach the column
    # only 5119 reaches is 5111
    def tile(z, x, y):
        t = np.full((256, 256), -40.0, dtype=np.float32)
        if x == 19:
            t[:, 5111 - 19 * 256] = -90.0
        return t

    _fake_terrarium(monkeypatch, tile)
    lat = 81.5
    alone = ecp.area_sea(np.array([-67.5]), np.array([lat]), np.array([3.0]))
    beside = ecp.area_sea(np.array([-67.5, -67.74621397166585]), np.array([lat, lat]), np.array([3.0, 3.0]))
    np.testing.assert_allclose(alone, [-40.0], rtol=0, atol=1e-9)
    np.testing.assert_array_equal(beside[:1], alone)


def test_area_sea_across_180_matches_each_position_alone(monkeypatch):
    # A window across 180 degrees: pixels just east of -180 sit at index 0.., just west of 180 at
    # world-1..; read together they must give what each gives alone (the reach wraps)
    def tile(z, x, y):
        t = np.full((256, 256), -40.0, dtype=np.float32)
        if x == 0:
            t[:, 2] = -70.0  # within reach of 179.99 E only through the wrap
        return t

    _fake_terrarium(monkeypatch, tile)
    lon = np.array([179.99, -179.99, 179.9])
    lat = np.array([70.0, 70.0, 70.0])
    own = np.array([3.0, 3.0, 3.0])
    together = ecp.area_sea(lon, lat, own)
    alone = [ecp.area_sea(lon[i : i + 1], lat[i : i + 1], own[i : i + 1])[0] for i in range(3)]
    np.testing.assert_array_equal(together, alone)
    assert together[0] < -40.0 - 1e-6 and together[1] < -40.0 - 1e-6


# --- the rim round fake land (terragrok: the Kanin outline)


def _block_world(monkeypatch, height=3.0, size=7, cop=None):
    """Zoom-6 real sea at -40 m with a `size` x `size` block of `height` at columns/rows 100.. of
    tile (32, 20); Copernicus `cop` (default: no tile, open sea) for the fake-land test."""
    def tile(z, x, y):
        t = np.full((256, 256), -40.0, dtype=np.float32)
        if (x, y) == (32, 20):
            t[100 : 100 + size, 100 : 100 + size] = height
        return t

    _fake_terrarium(monkeypatch, tile)
    monkeypatch.setattr(ecp, "copernicus90_tile", cop or (lambda la, lo: None))


def _row_positions(cols, row=103):
    lon = np.concatenate([_pixel_position(32 * 256 + c, 20 * 256 + row)[0] for c in cols])
    return lon, np.full(len(cols), _pixel_position(0, 20 * 256 + row)[1][0])


def test_fake_rim_constants():
    assert (ecp.FAKE_LAND_MAX_M, ecp.FAKE_BLOCK_PX, ecp.FAKE_RIM_PX) == (10.0, 5, 1)


def test_area_sea_rim_beside_fake_land_takes_the_fill(monkeypatch):
    # A trench of own -20 m round a 7 x 7 block of fake land (columns 100..106): within FAKE_RIM_PX
    # of the block (99, 107) it takes the fill, as the block does; further out (98, 108) it is kept
    _block_world(monkeypatch)
    lon, lat = _row_positions([97, 98, 99, 103, 107, 108])
    out = ecp.area_sea(lon, lat, np.array([-20.0, -20.0, -20.0, -20.0, -20.0, -20.0]))
    fill = ecp.area_sea(lon[2:3], lat[2:3], np.array([3.0]))[0]
    assert fill < -30.0
    np.testing.assert_array_equal(out, [-20.0, -20.0, fill, ecp.area_sea(lon[3:4], lat[3:4], np.array([3.0]))[0],
                                        ecp.area_sea(lon[4:5], lat[4:5], np.array([3.0]))[0], -20.0])


def test_area_sea_rim_also_above_and_below_the_block(monkeypatch):
    _block_world(monkeypatch)
    lon, lat = np.concatenate([_pixel_position(32 * 256 + 103, 20 * 256 + r)[0] for r in (98, 99, 107, 108)]), np.concatenate(
        [_pixel_position(32 * 256 + 103, 20 * 256 + r)[1] for r in (98, 99, 107, 108)])
    out = ecp.area_sea(lon, lat, np.full(4, -20.0))
    assert out[0] == -20.0 and out[3] == -20.0
    assert out[1] < -30.0 and out[2] < -30.0


def test_area_sea_keeps_own_beside_a_block_smaller_than_five(monkeypatch):
    # Real coasts a zoom-6 pixel off (islands, fjord sides) make thin or small fake patches
    _block_world(monkeypatch, size=4)
    lon, lat = _row_positions([99])
    np.testing.assert_array_equal(ecp.area_sea(lon, lat, np.array([-20.0])), [-20.0])


def test_area_sea_keeps_own_beside_fake_land_above_ten_metres(monkeypatch):
    # Misplaced real land (Alesund's islands are 100+ m at zoom 6) is not the flat fake sheet
    _block_world(monkeypatch, height=10.25)
    lon, lat = _row_positions([99])
    np.testing.assert_array_equal(ecp.area_sea(lon, lat, np.array([-20.0])), [-20.0])
    _block_world(monkeypatch, height=10.0)
    assert ecp.area_sea(lon, lat, np.array([-20.0]))[0] < -30.0


def test_area_sea_keeps_own_where_copernicus_has_land_under_the_block(monkeypatch):
    _block_world(monkeypatch, cop=lambda la, lo: (np.full((3600, 3600), 200.0, dtype=np.float32), _transform(la, lo)))
    lon, lat = _row_positions([99])
    np.testing.assert_array_equal(ecp.area_sea(lon, lat, np.array([-20.0])), [-20.0])


def test_area_sea_rim_is_the_same_alone_and_in_a_bigger_window(monkeypatch):
    _block_world(monkeypatch)
    cols = [96, 97, 98, 99, 100, 106, 107, 108, 109]
    lon, lat = _row_positions(cols)
    own = np.array([-20.0, -3.0, -20.0, -20.0, 3.0, 3.0, -20.0, -20.0, -7.0])
    # the same row inside a window reaching 40 pixels further west and 3 rows up
    far_lon, far_lat = _row_positions([60, 70], row=100)
    together = ecp.area_sea(np.concatenate([far_lon, lon]), np.concatenate([far_lat, lat]), np.concatenate([[-5.0, -6.0], own]))[2:]
    alone = np.array([ecp.area_sea(lon[i : i + 1], lat[i : i + 1], own[i : i + 1])[0] for i in range(len(cols))])
    np.testing.assert_array_equal(together, alone)
    assert alone[0] == -20.0 and alone[3] < -30.0 and alone[8] == -7.0


def test_blend_gives_the_rim_the_fill(monkeypatch):
    # Through blend_copernicus (north of 60, open-sea Copernicus): the trench beside the block is filled
    def tile(z, x, y):
        t = np.full((256, 256), -40.0, dtype=np.float32)
        if (x, y) == (32, 8):
            t[100:107, 100:107] = 3.0
        return t

    _fake_terrarium(monkeypatch, tile)
    monkeypatch.setattr(ecp, "copernicus90_tile", lambda la, lo: None)
    lon_rim, lat = _pixel_position(32 * 256 + 99, 8 * 256 + 103)
    lon_out, _ = _pixel_position(32 * 256 + 97, 8 * 256 + 103)
    assert lat[0] > 60.5
    terr = np.array([[-20.0, -20.0]], dtype=np.float32)
    out = ecp.blend_copernicus(terr, np.array([lon_out[0], lon_rim[0]]), lat, 500.0, False, [])
    assert out[0, 0] == -20.0 and out[0, 1] < -30.0
