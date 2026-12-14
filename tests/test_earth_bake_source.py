import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import earth_bake as eb


def test_the_sea_floor_has_no_stop_and_starts_clear_of_the_surface():
    elev_m = np.array([[-10935.0, -1100.0, -1.0, 250.0]], dtype=np.float32)
    land = np.array([[False, False, False, True]])
    got = eb.to_world_heights(elev_m, land)
    np.testing.assert_allclose(got, [[-546.75, -55.0, -eb.SEA_MIN_DEPTH, 250.0 * eb.V_SCALE]], rtol=1e-6)


def test_land_below_sea_level_is_land_at_land_scale():
    elev_m = np.array([[-430.0, -430.0]], dtype=np.float32)
    got = eb.to_world_heights(elev_m, np.array([[True, False]]))
    assert np.isclose(got[0, 0], -430.0 * eb.V_SCALE) and np.isclose(got[0, 1], -21.5)


def test_a_tile_of_land_all_below_sea_level_has_land():
    land = np.ones((4, 4), dtype=bool)
    assert eb.final_land(land, None, None).all()


def test_bedmachine_ocean_overrules_source_land_and_its_land_is_added():
    land = np.array([[True, True, False]])
    ice = SimpleNamespace(ocean=np.array([[0.9, 0.1, 0.0]]))
    ice_land = np.array([[False, False, True]])
    assert eb.final_land(land, ice, ice_land).tolist() == [[False, True, True]]


def test_the_height_file_holds_the_deepest_trench_and_the_highest_ice():
    floor = eb.MAP_HEIGHT_OFFSET
    ceiling = eb.MAP_HEIGHT_OFFSET + 65535 * eb.MAP_HEIGHT_STEP
    assert -10935.0 * 0.05 > floor and ceiling > 447.9


def test_candidate_tiles_marks_the_tiles_over_a_ground_tile():
    got = eb.candidate_tiles(["Copernicus_DSM_COG_30_N44_00_E015_00_DEM"])
    assert got[29, 43] and got.sum() <= 4  # the Adriatic tile, and at most its neighbours across an edge
