import math
import sys
from pathlib import Path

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


def test_edge_entry_finds_where_a_river_steps_into_the_tile():
    import numpy as np

    from earth_hydro import edge_entry

    lo, hi = 64.0, 64.0 + 2047.0
    hit = edge_entry(np.array([60.0, 1000.0]), np.array([70.0, 1010.0]), lo, hi)
    assert hit[0] == "W" and abs(hit[1] - (1004.0 - lo) / 2047.0) < 1e-6
    assert edge_entry(np.array([500.0, 60.0]), np.array([500.0, 80.0]), lo, hi)[0] == "N"
    # Leaving the tile, or staying inside or outside it, is not an entry
    assert edge_entry(np.array([70.0, 1000.0]), np.array([60.0, 1000.0]), lo, hi) is None
    assert edge_entry(np.array([70.0, 1000.0]), np.array([80.0, 1000.0]), lo, hi) is None
    assert edge_entry(np.array([10.0, 10.0]), np.array([20.0, 20.0]), lo, hi) is None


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
