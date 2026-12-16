import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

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


def test_bake_all_stops_on_incomplete_prepared_sets_before_baking(monkeypatch, tmp_path):
    monkeypatch.setattr(eb.earth_source, "ground", lambda which="90": SimpleNamespace(tiles={}, asked=[[36, 72, -2, 52]], folder=tmp_path))
    monkeypatch.setattr(eb.earth_source, "depth", lambda: SimpleNamespace(index={"rows": 43200, "bandRows": 2048, "bands": [0, 1]}, folder=tmp_path))
    monkeypatch.setattr(eb, "candidate_tiles", lambda tiles: (_ for _ in ()).throw(AssertionError("must not get this far")))
    with pytest.raises(SystemExit) as stopped:
        eb.bake_all(range(1), 15.0, False, worlds_dir=tmp_path)
    assert "ground set" in str(stopped.value) and "depth set" in str(stopped.value)


def test_sample_grid_never_hands_the_sampler_a_span_of_half_the_globe_and_assembles_by_position():
    size = 1024
    lons = (np.arange(size) + 0.5) / size * 360.0 - 180.0
    lats = np.linspace(80.0, -80.0, 300)
    foot = np.linspace(1000.0, 5000.0, 300)
    spans = []

    def fake(lon, lat, f):
        spans.append(float(lon.max() - lon.min()))
        return (lon * 2.0 + lat + f * 1e-3).astype(np.float32), (lon + lat * 0.5 > 0)

    elev, land = eb._sample_grid(lons, lats, foot, fake, rows_per_block=64, cols_per_block=128)
    assert max(spans) < 180.0 and len(spans) == 5 * 8
    lon2, lat2 = np.meshgrid(lons, lats)
    want_e, want_l = fake(lon2.ravel(), lat2.ravel(), np.broadcast_to(foot[:, None], lon2.shape).ravel())
    assert elev.shape == land.shape == (300, size)
    np.testing.assert_array_equal(elev, want_e.reshape(lon2.shape))
    np.testing.assert_array_equal(land, want_l.reshape(lon2.shape))


def test_upgrade_with_another_worlds_folder_is_refused(monkeypatch, tmp_path):
    monkeypatch.setattr(sys, "argv", ["earth_bake.py", "--upgrade", "--worlds", str(tmp_path)])
    monkeypatch.setattr(eb, "upgrade_touched", lambda *a: (_ for _ in ()).throw(AssertionError("must not run")))
    with pytest.raises(SystemExit) as stopped:
        eb.main()
    assert stopped.value.code == 2


def _bay(n=64):
    """All land at sea level; a lake whose bed (cut below 0) runs out to the tile's edge along a river bed."""
    carved = np.full((n, n), 0.01 * eb.V_SCALE, dtype=np.float32)
    lake = np.zeros((n, n), dtype=bool)
    lake[20:40, 20:40] = True
    carved[lake] = -1.44
    carved[30, 40:] = -0.5  # the river bed, below 0 all the way to the edge
    level = np.where(lake, 0.0, 0.0).astype(np.float32)
    return carved, lake, level


def test_a_lake_at_sea_level_on_land_is_kept_whole_though_its_bed_reaches_the_edge():
    carved, lake, level = _bay()
    land = np.ones(carved.shape, dtype=bool)
    elev_m = np.full(carved.shape, 0.01, dtype=np.float32)
    lak_u8, lakes, _ = eb.tile_lakes(carved, lake, level, land, elev_m)
    assert len(lakes) == 1 and lakes[0]["areaCells"] == 400
    assert (lak_u8[lake] == 255).all() and (lak_u8[~lake] == 0).all()


def test_a_lake_outline_over_the_sources_sea_is_not_a_lake():
    carved, lake, level = _bay()
    land = np.ones(carved.shape, dtype=bool)
    land[:, 30:] = False  # the east half is sea, by the source
    carved[:, 30:] = -2.0
    elev_m = np.where(land, 0.01, -40.0).astype(np.float32)
    lak_u8, lakes, _ = eb.tile_lakes(carved, lake, level, land, elev_m)
    assert len(lakes) == 1 and lakes[0]["areaCells"] == 200
    assert (lak_u8[:, 30:] == 0).all()


def test_only_land_truly_below_sea_level_carries_the_inland_mark():
    carved, lake, level = _bay()
    land = np.ones(carved.shape, dtype=bool)
    elev_m = np.full(carved.shape, 0.01, dtype=np.float32)
    elev_m[0:4, 0:4] = -3.0
    lak_u8, _, _ = eb.tile_lakes(carved, np.zeros_like(lake), level, land, elev_m)
    assert (lak_u8[0:4, 0:4] == eb.INLAND_MASK).all() and lak_u8[4:, 4:].max() == 0


def test_a_sliver_of_a_lake_that_crosses_the_tiles_edge_keeps_its_lake_mark():
    """The neighbour holds the rest of the lake and marks the shared edge row; so must this tile."""
    n = 64
    carved = np.full((n, n), 1.0, dtype=np.float32)
    lake = np.zeros((n, n), dtype=bool)
    lake[-1, 30:33] = True  # three cells on the south edge row: the lake's body is next door
    lake[10, 10:13] = True  # three cells in the open: too small to be a lake
    carved[lake] = -0.3
    level = np.zeros((n, n), dtype=np.float32)
    land = np.ones((n, n), dtype=bool)
    lak_u8, lakes, _ = eb.tile_lakes(carved, lake, level, land, np.full((n, n), 30.0, dtype=np.float32))
    assert (lak_u8[-1, 30:33] == 255).all()
    assert lak_u8[10, 10:13].max() == 0
    assert len(lakes) == 1 and lakes[0]["areaCells"] == 3
