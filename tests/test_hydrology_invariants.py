"""Biome hydrology profile + physical hydrology invariants (no MPS required)."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "experiments"))

from biome_profile import compute_biome_hydrology_profile  # noqa: E402
from export_viewer_worlds import find_landmarks, solve_physical_hydrology  # noqa: E402


def _bowl_island(n: int = 96, span_m: float = 2400.0) -> np.ndarray:
    """Central island with a closed alpine depression that should become a lake."""
    yy, xx = np.mgrid[0:n, 0:n]
    cy = cz = (n - 1) * 0.5
    r = np.hypot(xx - cz, yy - cy) / (n * 0.42)
    elev = 90.0 * (1.0 - r)
    # Inland depression near center-left
    bowl = np.hypot(xx - (cz - n * 0.08), yy - cy) / (n * 0.08)
    elev = elev - 28.0 * np.clip(1.0 - bowl, 0.0, 1.0)
    elev = np.where(r > 1.05, -40.0, elev)
    return elev.astype(np.float32)


def test_arid_desert_profile_zero_hydro_budget():
    n = 64
    elev = np.full((n, n), 40.0, dtype=np.float32)
    elev[:4, :] = -20.0
    temp = np.full((n, n), 28.0, dtype=np.float32)
    precip = np.full((n, n), 180.0, dtype=np.float32)
    prof = compute_biome_hydrology_profile(elev, temp, precip, res_scale=1.0)
    assert prof["biome"] == "Arid Desert"
    assert prof["max_lakes"] == 0
    assert prof["max_spring_rivers"] == 0
    assert float(np.mean(prof["abs_moist"][elev > 0])) < 0.12


def test_polar_glacier_profile_zero_hydro_budget():
    n = 64
    elev = np.full((n, n), 50.0, dtype=np.float32)
    elev[:4, :] = -20.0
    temp = np.full((n, n), -12.0, dtype=np.float32)
    precip = np.full((n, n), 400.0, dtype=np.float32)
    prof = compute_biome_hydrology_profile(elev, temp, precip, res_scale=1.0)
    assert prof["biome"] == "Polar Glacier"
    assert prof["max_lakes"] == 0
    assert prof["max_spring_rivers"] == 0
    assert float(np.max(prof["abs_moist"])) < 0.05


def test_arid_fast_path_returns_zero_rivers_and_lakes():
    elev = _bowl_island()
    carved, riv, lak, lakes, rivers = solve_physical_hydrology(
        elev=elev,
        world_span_m=2400.0,
        max_spring_rivers=0,
        max_lakes=0,
    )
    assert lakes == []
    assert rivers == []
    assert int(riv.max()) == 0
    assert int(lak.max()) == 0
    assert carved.shape == elev.shape


def test_temperate_hydrology_has_zero_dead_end_rivers():
    elev = _bowl_island(n=128, span_m=3200.0)
    runoff = np.ones_like(elev, dtype=np.float32)
    carved, riv, lak, lakes, rivers = solve_physical_hydrology(
        elev=elev,
        world_span_m=3200.0,
        min_lake_cells=20,
        max_spring_rivers=10,
        max_lakes=6,
        runoff_map=runoff,
        min_lake_runoff=0.0,
    )
    assert len(rivers) >= 1
    for rv in rivers:
        assert rv.get("dest") != "dead_end"
        assert len(rv.get("points") or []) >= 2


def test_plains_landmark_prefers_map_center():
    n = 128
    elev = np.full((n, n), 25.0, dtype=np.float32)
    # Peak shoved into the corner (old spawn bug case)
    elev[2:8, n - 8 : n - 2] = 220.0
    elev[:3, :] = -30.0
    elev[-3:, :] = -30.0
    elev[:, :3] = -30.0
    elev[:, -3:] = -30.0
    rivers = np.zeros((n, n), dtype=np.uint8)
    lakes = np.zeros((n, n), dtype=np.uint8)
    lm = find_landmarks(elev, rivers, lakes, [], [], world_span_m=2400.0)
    px, pz = lm["plains"]
    # Should be near center, not near the corner peak
    assert 0.35 < px < 0.65
    assert 0.35 < pz < 0.65


def _valley_plain(n: int = 128) -> np.ndarray:
    """Landlocked plain tilting east with a shallow valley along the middle row."""
    yy, xx = np.mgrid[0:n, 0:n].astype(np.float32)
    return (120.0 - 0.6 * xx + 0.05 * np.abs(yy - n / 2) ** 1.5).astype(np.float32)


def test_inflow_from_a_neighbour_tile_continues_as_a_river_to_the_far_edge():
    n = 128
    elev = _valley_plain(n)
    runoff = np.full((n, n), 0.4, dtype=np.float32)
    _, riv, _, lakes, rivers = solve_physical_hydrology(
        elev=elev,
        world_span_m=4800.0,
        max_spring_rivers=0,  # arid tile: nothing of its own
        max_lakes=0,
        runoff_map=runoff,
        inflows=[(n // 2, 1, 5.0e6)],
    )
    assert lakes == []
    assert [r["source"] for r in rivers] == ["inflow"]
    river = rivers[0]
    assert river["dest"] == "edge"
    assert river["points"][0][0] < -2300.0, "starts where the neighbour's river enters (west edge)"
    assert river["points"][-1][0] > 2300.0, "runs out through the east edge"
    assert river["q"] >= 5.0e6
    assert riv.max() > 0


def test_without_inflow_the_same_arid_tile_stays_dry():
    n = 128
    _, _, _, lakes, rivers = solve_physical_hydrology(
        elev=_valley_plain(n),
        world_span_m=4800.0,
        max_spring_rivers=0,
        max_lakes=0,
        runoff_map=np.full((n, n), 0.4, dtype=np.float32),
    )
    assert lakes == [] and rivers == []


def test_dry_ground_below_sea_level_is_not_ocean():
    """The Jordan valley at the Sea of Galilee: the whole tile is below sea level and reaches
    its edges. Marked inland, a river crosses it to the far edge at its own height, instead of
    the tile being ocean."""
    n = 128
    elev = _valley_plain(n) - 300.0  # -180 m in the west to -256 m in the east
    runoff = np.full((n, n), 0.4, dtype=np.float32)
    args = dict(world_span_m=4800.0, max_spring_rivers=0, max_lakes=0, runoff_map=runoff, inflows=[(n // 2, 1, 5.0e6)])

    _, _, _, _, sea_rivers = solve_physical_hydrology(elev=elev, **args)
    assert sea_rivers == [], "without the mask the whole tile is ocean"

    _, _, _, _, rivers = solve_physical_hydrology(elev=elev, inland=np.ones((n, n), dtype=bool), **args)
    assert [r["dest"] for r in rivers] == ["edge"]
    assert rivers[0]["points"][-1][0] > 2300.0, "runs out through the east edge"
    assert rivers[0]["points"][-1][2] < -200.0, "and ends at the valley's height, not raised to the sea's"


def test_the_sea_cannot_reach_a_hollow_across_dry_ground():
    """A hollow below sea level ringed by dry ground that reaches the edge is not ocean."""
    n = 96
    elev = np.full((n, n), -100.0, dtype=np.float32)
    inland = np.ones((n, n), dtype=bool)
    inland[40:56, 40:56] = False  # a gap in the coarse dry-basin field
    seed = np.zeros((n, n), dtype=bool)
    seed[30:66, 30:66] = True
    level = np.where(seed, -60.0, 0.0).astype(np.float32)
    _, _, lake_u8, lakes, _ = solve_physical_hydrology(
        elev=elev, world_span_m=2400.0, runoff_map=np.full((n, n), 0.4, dtype=np.float32), lake_seed=(seed, level), inland=inland
    )
    assert len(lakes) == 1
    assert (lake_u8[42:54, 42:54] > 200).all(), "the lake fills the gap too"


def _temperate_kwargs(**extra):
    """The terrain and profile test_temperate_hydrology_has_zero_dead_end_rivers uses."""
    elev = _bowl_island(n=128, span_m=3200.0)
    return {
        "elev": elev,
        "world_span_m": 3200.0,
        "min_lake_cells": 20,
        "max_spring_rivers": 10,
        "max_lakes": 6,
        "runoff_map": np.ones_like(elev, dtype=np.float32),
        "min_lake_runoff": 0.0,
        **extra,
    }


def _cell_xz(r: int, c: int, n: int = 128, span_m: float = 3200.0) -> tuple[float, float]:
    return (c / (n - 1) - 0.5) * span_m, (r / (n - 1) - 0.5) * span_m


def _starts_at(river: dict, r: int, c: int) -> bool:
    x, z = _cell_xz(r, c)
    return abs(river["points"][0][0] - x) < 0.05 and abs(river["points"][0][1] - z) < 0.05


TEMPERATE_STARTS = [(30, 70), (100, 84)]  # high on the island's north and south-east flanks


def _ribbed_island(n: int = 128) -> np.ndarray:
    """_bowl_island with six radial valleys cut into its flanks: enough gathered water for invented springs."""
    elev = _bowl_island(n=n, span_m=3200.0)
    yy, xx = np.mgrid[0:n, 0:n]
    theta = np.arctan2(yy - (n - 1) * 0.5, xx - (n - 1) * 0.5)
    return np.where(elev > 0, elev - 12.0 * np.abs(np.sin(3 * theta)) * np.clip(elev / 40.0, 0, 1), elev).astype(np.float32)


def test_starts_empty_means_no_springs():
    *_, rivers = solve_physical_hydrology(**_temperate_kwargs(starts=[]))
    assert not any(r["source"] == "spring" for r in rivers)
    assert [r["source"] for r in rivers] == ["lake"], "the lake's outlet still runs"

    ribbed = _ribbed_island()
    *_, invented = solve_physical_hydrology(**_temperate_kwargs(elev=ribbed))
    assert any(r["source"] == "spring" for r in invented), "this terrain does grow invented springs"
    *_, rivers = solve_physical_hydrology(**_temperate_kwargs(elev=ribbed, starts=[]))
    assert not any(r["source"] == "spring" for r in rivers)
    assert len(rivers) == len(invented) - sum(r["source"] == "spring" for r in invented)


def test_starts_traced_and_no_dead_ends():
    *_, rivers = solve_physical_hydrology(**_temperate_kwargs(starts=TEMPERATE_STARTS))
    springs = [r for r in rivers if r["source"] == "spring"]
    assert len(springs) == 2
    for (r, c), river in zip(TEMPERATE_STARTS, springs):
        assert _starts_at(river, r, c), f"spring starts at its start cell {(r, c)}"
    assert all(r["dest"] != "dead_end" for r in rivers)


def test_start_in_lake_skipped():
    n = 128
    elev = _bowl_island(n=n, span_m=3200.0)
    yy, xx = np.mgrid[0:n, 0:n]
    seed = np.hypot(xx - (63.5 - n * 0.08), yy - 63.5) < 7.0
    level = np.where(seed, float(elev[seed].max()), 0.0).astype(np.float32)
    lake_r, lake_c = 64, 53
    assert seed[lake_r, lake_c]
    *_, lakes, rivers = solve_physical_hydrology(**_temperate_kwargs(lake_seed=(seed, level), starts=[(lake_r, lake_c), TEMPERATE_STARTS[0]]))
    assert len(lakes) == 1
    assert not any(_starts_at(rv, lake_r, lake_c) for rv in rivers)
    assert [r for r in rivers if r["source"] == "spring" and _starts_at(r, *TEMPERATE_STARTS[0])], "the other start still runs"


def test_starts_on_a_desert_profile():
    """starts=[] on an arid profile still takes the fast path; real starts do not."""
    kw = _temperate_kwargs(max_spring_rivers=0, max_lakes=0)
    assert solve_physical_hydrology(**kw, starts=[])[4] == []
    *_, lakes, rivers = solve_physical_hydrology(**kw, starts=TEMPERATE_STARTS[:1])
    assert lakes == []
    assert [r["source"] for r in rivers] == ["spring"]
    assert _starts_at(rivers[0], *TEMPERATE_STARTS[0])


def test_starts_none_unchanged():
    a = solve_physical_hydrology(**_temperate_kwargs())
    b = solve_physical_hydrology(**_temperate_kwargs(starts=None))
    assert a[3] == b[3] and a[4] == b[4]
    for x, y in zip(a[:3], b[:3]):
        assert np.array_equal(x, y)
