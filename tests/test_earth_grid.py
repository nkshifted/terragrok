import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

from earth_grid import GRID, MAX_LAT_DEG, lonlat_to_merc, merc_to_lonlat, node_merc, tile_at, tile_centre_lonlat, tile_id


def test_mercator_round_trip():
    for lon, lat in [(0.0, 0.0), (7.66, 45.98), (-90.2, 29.9), (86.92, 27.99), (179.0, -60.0)]:
        lon2, lat2 = merc_to_lonlat(*lonlat_to_merc(lon, lat))
        assert math.isclose(lon, lon2, abs_tol=1e-9) and math.isclose(lat, lat2, abs_tol=1e-9)


def test_square_covers_the_mercator_latitudes():
    assert math.isclose(merc_to_lonlat(0.5, 0.0)[1], MAX_LAT_DEG, abs_tol=1e-9)
    assert math.isclose(merc_to_lonlat(0.5, 1.0)[1], -MAX_LAT_DEG, abs_tol=1e-9)
    assert merc_to_lonlat(0.5, 0.5) == (0.0, 0.0)


def test_tile_indices_run_east_and_south():
    gi, gj = tile_at(7.66, 45.98)  # the Matterhorn
    assert tile_at(12.0, 45.98)[0] == gi + 1
    assert tile_at(7.66, 41.0)[1] == gj + 1
    lon, lat = tile_centre_lonlat(gi, gj)
    assert abs(lon - 7.66) < 360.0 / GRID and abs(lat - 45.98) < 4.0


def test_neighbours_share_their_edge_samples():
    assert node_merc(41, 2047) == node_merc(42, 0)
    assert node_merc(41, -1) < node_merc(41, 0)


def test_tile_id_wraps_in_longitude():
    assert tile_id(80, 3) == tile_id(0, 3) == "earth_x00_y03"
    assert tile_id(-1, 3) == "earth_x79_y03"


def test_known_lakes_are_the_only_lakes():
    import numpy as np

    from export_viewer_worlds import solve_physical_hydrology

    n = 96
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    elev = 20.0 + 0.2 * xx  # a plain tilted down to the west
    elev[40:56, 60:76] -= 6.0  # a hollow the flood fill would turn into a lake
    seed = np.zeros((n, n), dtype=bool)
    seed[20:30, 20:34] = True  # the lake that is really there
    level = np.where(seed, 24.0, 0.0).astype(np.float32)
    elev[seed] = 22.0
    runoff = np.full((n, n), 0.5, dtype=np.float32)
    _, _, lake_u8, lakes, _ = solve_physical_hydrology(
        elev, world_span_m=480.0, runoff_map=runoff, max_lakes=0, lake_seed=(seed, level)
    )
    assert len(lakes) == 1 and lakes[0]["level"] == 24.0
    assert lake_u8[25, 27] > 0 and lake_u8[48, 68] == 0


def test_source_pits_are_filled_and_real_ground_is_left_alone():
    import numpy as np

    from earth_bake import fill_source_pits

    n = 80
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    ground = 900.0 + 3.0 * xx + 2.0 * yy
    ground[:, 60:62] -= 300.0  # a canyon two pixels wide: open along its length, so not a pit
    bad = ground.copy()
    bad[20, 20] = 197.0  # one bad pixel
    bad[40:43, 30:34] -= np.array([[250, 700, 600, 90], [400, 900, 800, 300], [60, 500, 450, 0]], dtype=np.float32)
    bad[10, 40] = -74.0  # below sea level in the middle of a continent
    out = fill_source_pits(bad)
    # What is left is under the second pass's limit plus the fall of the slope across the ring
    assert np.abs(out - ground).max() < 65.0
    untouched = np.ones((n, n), dtype=bool)
    for r, c in ((20, 20), (41, 31), (10, 40)):
        untouched[r - 4 : r + 5, c - 4 : c + 6] = False
    assert np.array_equal(out[untouched], bad[untouched])
    assert np.array_equal(fill_source_pits(ground), ground)


def test_a_river_is_not_cut_to_the_floor_of_a_hollow_it_crosses():
    import numpy as np

    from export_viewer_worlds import solve_physical_hydrology

    n = 128
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    elev = 20.0 + 0.25 * xx + 0.05 * np.abs(yy - 64.0)  # a valley draining west along row 64
    seed = np.zeros((n, n), dtype=bool)
    seed[60:69, 100:112] = True  # a lake at the head of the valley; its outlet is the river
    level = np.where(seed, float(elev[64, 100]) + 0.1, 0.0).astype(np.float32)
    elev[seed] = level[seed] - 1.0
    hollow = np.zeros((n, n), dtype=bool)
    hollow[63:66, 70:73] = True
    elev[hollow] -= 25.0  # a deep hollow on the river's way that is no lake
    runoff = np.full((n, n), 0.5, dtype=np.float32)
    carved, _, _, _, rivers = solve_physical_hydrology(
        elev, world_span_m=640.0, runoff_map=runoff, max_lakes=0, lake_seed=(seed, level)
    )
    assert len(rivers) >= 1
    cut = np.where(hollow, 0.0, elev - carved)
    assert cut.max() < 3.0, f"river cut {cut.max():.1f} m below the ground downstream of the hollow"


def _toy_world(monkeypatch, reaches, ground_at=None):
    """A made-up river network and ground that is a function of global position, so any tile's
    padded ground can be produced (`ground_at(xx, yy)`, global pixels, or the winding valley
    below). Returns bake(gi, gj) -> (carved, wet, rivers), cropped."""
    import earth_hydro
    from earth_grid import GRID, merc_to_lonlat
    from river_carve import carve_channels

    n, margin = 257, 96

    def lonlat(pts):  # global pixels -> degrees
        return np.array([merc_to_lonlat(x / (n - 1) / GRID, y / (n - 1) / GRID) for x, y in pts])

    net = earth_hydro.build_network(
        [lonlat(r["px"]) for r in reaches], [r["q"] for r in reaches], [r["id"] for r in reaches], [r["down"] for r in reaches]
    )
    monkeypatch.setattr(earth_hydro, "_RIVERS", net)

    def ground(gi, gj):
        k = np.arange(-margin, n + margin, dtype=np.float64)
        yy, xx = np.meshgrid(gj * (n - 1) + k, gi * (n - 1) + k, indexing="ij")
        if ground_at is not None:
            return ground_at(xx, yy).astype(np.float32)
        x = xx - 40 * (n - 1)
        valley = 40 * (n - 1) + 128 + 14 * np.sin(x / 31.0)  # the river's valley, which winds
        g = 60.0 - 0.02 * x + 0.08 * np.abs(yy - valley) + 0.3 * np.cos(xx / 17.0)
        g += 6.0 * np.exp(-(((xx - 40 * (n - 1) - 200.0) / 5.0) ** 2))  # a low ridge across the course
        return g.astype(np.float32)

    def bake(gi, gj):
        g = ground(gi, gj)
        no_lake = np.zeros(g.shape, dtype=bool)
        courses, rivers = earth_hydro.network_rivers(g, no_lake, np.zeros(g.shape, np.float32), gi, gj, n, margin, 2.34)
        carved, wet = carve_channels(g, courses, 2.34)
        crop = slice(margin, margin + n)
        return carved[crop, crop], wet[crop, crop], rivers, g[crop, crop]

    return bake, n


def _toy_river(n):
    """A main river running east out of tile (40, 40) into (41, 40), and a tributary."""
    x0, y0 = 40 * (n - 1), 40 * (n - 1)
    # The line runs two pixels off the valley floor, as the real lines do
    main = [(x0 + x, y0 + 130 + 14 * np.sin(x / 31.0)) for x in range(40, 420, 6)]
    cut = [0, 20, 33, 45, len(main) - 1]
    reaches = [
        {"id": 10 + k, "down": 11 + k if k < len(cut) - 2 else 0, "q": 120.0 + 10 * k, "px": main[a : b + 1]}
        for k, (a, b) in enumerate(zip(cut[:-1], cut[1:]))
    ]
    join = main[cut[2]]
    trib = [(join[0] - 60 + 3 * i, join[1] - 80 + 4 * i) for i in range(20)] + [join]
    reaches.append({"id": 50, "down": 12, "q": 30.0, "px": trib})
    return reaches


def test_two_tiles_cut_a_shared_river_identically(monkeypatch):
    bake, n = _toy_world(monkeypatch, _toy_river(257))
    west, wet_w, rivers_w, ground_w = bake(40, 40)
    east, wet_e, rivers_e, _ = bake(41, 40)
    assert (wet_w[:, -1] > 0).sum() > 3, "the river should cross the shared edge"
    assert np.array_equal(west[:, -1], east[:, 0])
    assert np.array_equal(wet_w[:, -1], wet_e[:, 0])
    assert float((ground_w - west).max()) > 0.4, "a bed should be cut"
    # The drawn water reaches the edge from both sides, at the same height
    end_w = [r["points"][-1] for r in rivers_w if r["dest"] == "edge"]
    start_e = [r["points"][0] for r in rivers_e if r["source"] == "inflow"]
    assert end_w and start_e
    assert any(abs(a[1] - b[1]) < 12 and abs(a[2] - b[2]) < 0.5 for a in end_w for b in start_e)


def test_a_long_reach_is_as_wide_in_both_tiles_whatever_its_far_end_does(monkeypatch):
    # One reach crosses from tile (40, 40) into (41, 40) and runs on far past the west tile's
    # margin, into a steep drop only the east tile sees. A width taken from the whole reach's
    # fall differs between the tiles, and so does the channel cut at the shared edge.
    n = 257
    x0, y0 = 40 * (n - 1), 40 * (n - 1) + 128
    reach = [(x0 + x, y0 + 2.0) for x in range(140, 640, 5)]

    def ground_at(xx, yy):
        x = xx - x0
        fall = np.where(x < 420, 0.004 * x, 0.004 * 420 + 0.25 * (x - 420))
        return 60.0 - fall + 0.08 * np.abs(yy - y0)

    bake, _ = _toy_world(monkeypatch, [{"id": 7, "down": 0, "q": 400.0, "px": reach}], ground_at)
    west, wet_w, _, _ = bake(40, 40)
    east, wet_e, _, _ = bake(41, 40)
    assert (wet_w[:, -1] > 0).sum() > 3, "the river should cross the shared edge"
    assert np.array_equal(wet_w[:, -1], wet_e[:, 0])
    assert np.array_equal(west[:, -1], east[:, 0])


def test_a_river_cuts_through_a_low_ridge_and_never_climbs_far(monkeypatch):
    bake, n = _toy_world(monkeypatch, _toy_river(257))
    _carved, _wet, rivers, _ground = bake(40, 40)
    main = max(rivers, key=lambda r: len(r["points"]))
    y = np.array(main["points"])[:, 2]
    assert len(y) > 100
    assert float(np.maximum(np.diff(y), 0.0).sum()) < 1.5, "the ridge is 6 m high: the bed should pass through it"
    assert y[0] - y[-1] > 2.0


def test_carving_depends_only_on_the_nearest_river_point():
    from river_carve import carve_channels

    rng = np.random.default_rng(3)
    ground = (40.0 + rng.random((200, 300)) * 2.0).astype(np.float32)
    rc = np.stack([100.0 + 20.0 * np.sin(np.arange(300) / 25.0), np.arange(300.0)], axis=1)
    course = (rc, np.linspace(38.0, 36.0, 300), np.full(300, 14.0))
    whole, wet = carve_channels(ground, [course], 2.34)
    assert wet.max() == 1.0 and float((ground - whole).max()) > 1.5
    # A window onto the same ground and river is cut the same away from its own border
    part, _ = carve_channels(ground[:, 100:], [(rc - [0.0, 100.0], course[1], course[2])], 2.34)
    assert np.array_equal(whole[:, 120:], part[:, 20:])
    assert np.array_equal(whole[:60], ground[:60]), "ground far from the river is untouched"


def test_a_course_is_cut_alike_whatever_it_does_out_of_sight():
    # Each tile sees only part of a long river, and the parts it cannot see differ between
    # neighbours (snapped to ground in one, not in the other). Where both see it, it is cut alike.
    from river_carve import carve_channels

    rng = np.random.default_rng(4)
    ground = (40.0 + rng.random((200, 300)) * 2.0).astype(np.float32)
    rc = np.stack([100.0 + 20.0 * np.sin(np.arange(300) / 25.0), np.arange(300.0)], axis=1)
    water, width = np.linspace(38.0, 36.0, 300), np.full(300, 14.0)
    whole, _ = carve_channels(ground, [(rc, water, width)], 2.34)
    seen_differently = rc.copy()
    seen_differently[:60, 0] += 1.7  # far west of the window below, beyond any carving reach of it
    part, _ = carve_channels(ground[:, 100:], [(seen_differently - [0.0, 100.0], water, width)], 2.34)
    assert np.array_equal(whole[:, 120:], part[:, 20:])


def test_a_course_on_half_pixels_is_cut_alike_by_tiles_an_odd_number_of_pixels_apart():
    # Neighbouring tiles are N - 1 = 2047 px apart. Stamps half way between whole-pixel points
    # fall on exact halves: rounded half to even, they went one way in one tile and the other
    # way in its neighbour, and the two cut the river a pixel apart at their shared edge.
    from river_carve import carve_channels

    rng = np.random.default_rng(6)
    ground = (40.0 + rng.random((120, 300)) * 2.0).astype(np.float32)
    cols = np.arange(0.0, 300.0, 3.0)
    rc = np.stack([60.0 + np.round(8.0 * np.sin(cols / 17.0)), cols], axis=1)  # whole-pixel points
    water, width = np.linspace(38.0, 36.0, len(rc)), np.full(len(rc), 9.0)
    for shift in (101, 47):
        whole, _ = carve_channels(ground, [(rc, water, width)], 2.34)
        part, _ = carve_channels(ground[:, shift:], [(rc - [0.0, shift], water, width)], 2.34)
        assert np.array_equal(whole[:, shift + 20 : 280], part[:, 20 : 280 - shift]), shift


def test_a_river_of_many_short_reaches_is_followed_without_deep_recursion(monkeypatch):
    # Real rivers are thousands of reaches a few points long
    n = 257
    x0, y0 = 40 * (n - 1), 40 * (n - 1)
    pts = [(x0 - 9000 + 3 * k, y0 + 130 + 14 * np.sin((3 * k - 9000) / 31.0)) for k in range(3140)]
    reaches = [{"id": 10 + k, "down": 11 + k if k < 3138 else 0, "q": 50.0 + k, "px": pts[k : k + 2]} for k in range(3139)]
    bake, _ = _toy_world(monkeypatch, reaches)
    _carved, wet, rivers, _ground = bake(40, 40)
    assert wet.max() > 0.9 and rivers


def test_flat_zero_water_gets_a_bed_and_real_ground_is_left_alone():
    from earth_bake import FLAT_SEA_UNSOUNDED_M, sea_level_water

    rng = np.random.default_rng(5)
    land = (50.0 + rng.random((80, 120)) * 30.0).astype(np.float32)
    land[30:50, :] = 0.0  # a fjord: the source's flat sheet of exactly 0
    land[10, 10] = 0.0  # one stray zero on land is not water
    land[60:, 100:] = -80.0  # open sea with soundings
    coarse = np.full(land.shape, 60.0, dtype=np.float32)  # the fjord is narrower than a coarse pixel
    out = sea_level_water(land, coarse)
    assert out[10, 10] == 0.0
    assert np.array_equal(out[60:, 100:], land[60:, 100:]) and np.array_equal(out[:29], land[:29])
    assert float(out[30:50].max()) < 0.0, "all of the fjord is under water"
    assert float(out[40, 60]) == -FLAT_SEA_UNSOUNDED_M and float(out[30, 60]) >= float(out[34, 60]), "shelving from the shore"
    # The same water seen through a different window is given the same bed
    part = sea_level_water(land[:, 20:], coarse[:, 20:])
    assert np.array_equal(part[:, 15:-1], out[:, 35:-1])


def test_flat_sea_takes_its_depth_from_the_coarse_soundings():
    # The source pastes in blocks whose sea is one flat value (0 m, +1 m, +6.2 m) beside sea with
    # soundings. Such water is as deep as the coarse source says, not a trench of made-up depth.
    from earth_bake import sea_level_water

    rng = np.random.default_rng(6)
    src = (50.0 + rng.random((80, 120)) * 30.0).astype(np.float32)
    coarse = np.full(src.shape, 30.0, dtype=np.float32)  # the coarse source: land on the left...
    coarse[:, 40:] = -82.0  # ...sea further out
    src[:, 40:] = 1.0  # a block of flat +1 m sea
    src[:, 70:] = 0.0  # and one of flat 0 m
    src[:, 100:] = -85.0 + rng.random((80, 20)).astype(np.float32)  # and real soundings
    out = sea_level_water(src, coarse)
    assert float(out[:, 41:].max()) < 0.0, "both flat blocks are under water"
    assert float(out[:, 60:].min()) >= -86.0, "never far deeper than the soundings beside them"
    assert abs(float(out[40, 55]) + 82.0) < 1.0
    assert -86.0 < float(out[40, 85]) < -81.0, "near the soundings, between their depth and the coarse floor"
    assert float(out[40, 41]) > float(out[40, 45]), "shelving from the shore"
    assert np.array_equal(out[:, :40], src[:, :40]) and np.array_equal(out[:, 100:], src[:, 100:])
    # The same water seen through another window gets the same bed
    part = sea_level_water(src[:, 20:], coarse[:, 20:])
    assert np.array_equal(part[:, 15:-1], out[:, 35:-1])


def test_flat_sea_shelves_from_the_land_only_not_from_the_real_sea_beside_it():
    # Where a flat block meets sea with soundings there is no shore: no shallow line along it
    from earth_bake import sea_level_water

    src = np.full((60, 80), 40.0, dtype=np.float32)
    src[:, 10:50] = 0.0  # the flat block
    src[:, 50:] = -82.0  # real soundings
    out = sea_level_water(src, np.full(src.shape, -82.0, dtype=np.float32))
    assert float(out[30, 49]) == -82.0 and float(out[30, 48]) == -82.0
    assert float(out[30, 10]) > -82.0, "but it still shelves up to the land"


def test_flat_sea_eases_from_the_soundings_beside_it_to_its_own_floor():
    # Off Pag (15.0 E): the source's soundings (-5 to -7 m) stop on a straight line, with flat 0 m
    # beyond. Its floor is FLAT_SEA_UNSOUNDED_M; a 15 m step along the line drew a straight edge.
    from earth_bake import FLAT_SEA_UNSOUNDED_M, SOUNDED_BLEND_PX, sea_level_water

    rng = np.random.default_rng(9)
    src = np.full((60, 40 + SOUNDED_BLEND_PX + 20), 40.0, dtype=np.float32)
    src[:, 10:40] = (-7.0 + 2.0 * rng.random((60, 30))).astype(np.float32)  # real soundings
    src[:, 40:] = 0.0  # the flat sheet beyond the line
    src[:30, 39] = 40.0  # a strip of land between them in the top half
    src[:30, 38] = 40.0
    coarse = np.full(src.shape, 5.0, dtype=np.float32)
    out = sea_level_water(src, coarse)
    assert np.array_equal(out[:, :40], src[:, :40]), "the soundings themselves are left alone"
    row = out[45, 40 : 40 + SOUNDED_BLEND_PX + 2]
    assert -7.0 - 2.0 < float(row[0]) < -4.0, "beside the soundings the sheet is about as deep as they are"
    assert all(float(a) >= float(b) for a, b in zip(row[:-1], row[1:])), "it deepens steadily away from them"
    assert float(out[45, 40 + SOUNDED_BLEND_PX]) == -FLAT_SEA_UNSOUNDED_M and float(out[45, -3]) == -FLAT_SEA_UNSOUNDED_M
    # Across land there is no line to hide: the sheet keeps its own bed beside the strip...
    assert float(out[5, 41]) < -10.0
    # ...but the soundings still reach round the end of the strip, through water only
    assert float(out[29, 41]) > float(out[5, 41])
    # The same water seen through another window gets the same bed
    part = sea_level_water(src[:, 20:], coarse[:, 20:])
    assert np.array_equal(part[:, 15:-1], out[:, 35:-1])


def test_flat_sea_over_a_deep_basin_is_as_deep_as_the_basin():
    # The South Adriatic: a flat block beside soundings of 1200 m has no shallower floor of its own
    from earth_bake import sea_level_water

    src = np.full((60, 80), 40.0, dtype=np.float32)
    src[:, 10:] = 0.0
    out = sea_level_water(src, np.full(src.shape, -1200.0, dtype=np.float32))
    assert float(out[30, 40]) == -1200.0
    assert -1200.0 < float(out[30, 10]) < 0.0 and float(out[30, 10]) > float(out[30, 14]), "shelving from the shore"


def test_a_sheet_that_wavers_by_a_few_centimetres_is_still_flat_sea():
    # Kane Basin: the sheet is 6.2 and 6.3 m in patches, not one value
    from earth_bake import sea_level_water

    rng = np.random.default_rng(7)
    src = (6.2 + 0.1 * (rng.random((60, 60)) > 0.5)).astype(np.float32)
    out = sea_level_water(src, np.full(src.shape, -200.0, dtype=np.float32))
    assert float(out.max()) < 0.0, "no speck of the sheet is left standing as land"


def test_low_coastal_land_a_hair_above_the_sea_stays_land():
    # The Netherlands: land at 0.1-0.2 m beside water at exactly 0, where the coarse source sits
    # just below sea level along the shore. Only exactly 0 is the flat sea there.
    from earth_bake import sea_level_water

    rng = np.random.default_rng(8)
    src = (0.1 + 0.1 * rng.random((60, 60))).astype(np.float32)
    src[:, 40:] = 0.0
    out = sea_level_water(src, np.full(src.shape, -3.0, dtype=np.float32))
    assert np.array_equal(out[:, :39], src[:, :39])


def test_a_flat_sheet_the_coarse_source_calls_land_stays_land():
    # A lake or salt flat is flat too: it stays as it is unless the coarse source has sea there
    from earth_bake import sea_level_water

    src = np.full((40, 40), 3.0, dtype=np.float32)
    coarse = np.full(src.shape, 4.0, dtype=np.float32)
    assert np.array_equal(sea_level_water(src, coarse), src)


def test_flat_zero_water_the_coarse_source_calls_land_is_still_water():
    # A fjord narrower than a coarse pixel: water of a modest depth, not bare ground
    from earth_bake import FLAT_SEA_UNSOUNDED_M, sea_level_water

    src = np.full((60, 60), 200.0, dtype=np.float32)
    src[15:45, :] = 0.0
    out = sea_level_water(src, np.full(src.shape, 40.0, dtype=np.float32))
    assert float(out[15:45].max()) < 0.0 and float(out[30, 30]) == -FLAT_SEA_UNSOUNDED_M


def test_a_dry_basin_keeps_its_true_height():
    from earth_bake import V_SCALE, to_world_heights

    elev = np.array([-430.0, -133.0, -40.0, -1.0, 0.0, 30.0, 2000.0], dtype=np.float32)
    # Not in a basin: below zero is sea bed, squeezed and clear of the surface
    sea = to_world_heights(elev)
    assert (sea[:4] <= -0.2).all() and sea[4] == 0.0 and sea[0] > -55.5

    # In one: the same ground is land at its real height, below zero or not
    inside = to_world_heights(elev, np.ones_like(elev))
    assert np.allclose(inside, elev * V_SCALE)
    # The basin's fringe is one or the other, decided at the half-way mark
    assert np.array_equal(to_world_heights(elev, np.full_like(elev, 0.3)), sea)
    assert np.array_equal(to_world_heights(elev, np.full_like(elev, 0.6)), inside)


def test_a_river_just_across_the_180_degree_join_is_placed_beside_the_tile():
    import earth_hydro
    from earth_grid import GRID

    n, margin = 2048, 96
    pts = np.array([[179.95, 65.0], [-179.95, 65.0]], dtype=np.float32)
    gj = 20
    first = earth_hydro._to_px(pts, 0, gj, n, margin)  # the first column: its west edge is the join
    last = earth_hydro._to_px(pts, GRID - 1, gj, n, margin)  # the last column: its east edge is
    # 0.05 degrees is 23 px here: both tiles see both points, close on either side of their shared edge
    assert -30 < first[0, 0] - margin < 0 < first[1, 0] - margin < 30
    assert -30 < last[0, 0] - (margin + n - 1) < 0 < last[1, 0] - (margin + n - 1) < 30
    # and each finds a shape lying wholly on the far side
    bbox = np.array([[179.9, 64.9, 179.99, 65.1], [-179.99, 64.9, -179.9, 65.1], [10.0, 64.9, 11.0, 65.1]], dtype=np.float32)
    assert list(earth_hydro._hits(bbox, earth_hydro._tile_bounds(0, gj, n, margin))) == [0, 1]
    assert list(earth_hydro._hits(bbox, earth_hydro._tile_bounds(GRID - 1, gj, n, margin))) == [0, 1]
