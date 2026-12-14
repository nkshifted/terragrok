"""Which HydroRIVERS reaches are drawn: the ice class where BedMachine covers, else summer warmth."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

from earth_hydro import drawn_reaches  # noqa: E402


def test_drawn_reaches_uses_ice_where_covered():
    nan = np.nan
    net = {
        "down": np.full(3, -1, dtype=np.int64),
        "off": np.arange(4, dtype=np.int64),
        "xy": np.zeros((3, 2), dtype=np.float32),
        "q": np.array([50.0, 50.0, 50.0], dtype=np.float32),
        "summer_c": np.array([5.0, -3.0, -3.0], dtype=np.float32),
        "ice": np.array([0.9, 0.0, nan], dtype=np.float32),
    }
    # A: on ice though warm (frozen); B: covered, ice-free though cold (drawn); C: uncovered and cold (frozen)
    assert drawn_reaches(net, None).tolist() == [False, True, False]


def _toy_lake(monkeypatch, n: int, corners: tuple[float, float, float, float], elev: float = 100.0) -> None:
    """One square lake, given in global pixels (x0, y0, x1, y1), `elev` m up (100 by default), 20 m deep."""
    import earth_hydro
    from earth_grid import GRID, merc_to_lonlat

    x0, y0, x1, y1 = corners
    ring = np.array(
        [merc_to_lonlat(x / (n - 1) / GRID, y / (n - 1) / GRID) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0))]
    )
    lakes = {
        "off": np.array([0, len(ring)], dtype=np.int64),
        "xy": ring.astype(np.float64),
        "bbox": np.array([[ring[:, 0].min(), ring[:, 1].min(), ring[:, 0].max(), ring[:, 1].max()]]),
        "ring_lake": np.array([0], dtype=np.int32),
        "elev": np.array([elev], dtype=np.float32),
        "depth": np.array([20.0], dtype=np.float32),
    }
    monkeypatch.setattr(earth_hydro, "load_lakes", lambda: lakes)


def _ice_of(gi: int, gj: int, n: int, margin: int) -> np.ndarray:
    """Ice that is a function of global position: 0.49 west of x = 40*(n-1)+280 (east of the edge
    of tile 40 at +256), exactly 0.5 for the next 20 pixels, 0.9 beyond."""
    k = np.arange(-margin, n + margin, dtype=np.float64)
    _, xx = np.meshgrid(gj * (n - 1) + k, gi * (n - 1) + k, indexing="ij")
    x = xx - 40 * (n - 1)
    return np.where(x < 280, 0.49, np.where(x < 300, 0.5, 0.9)).astype(np.float32)


def test_lakes_are_not_cut_or_drawn_on_ice(monkeypatch):
    from earth_hydro import real_lakes

    n, margin = 257, 96
    x0 = 40 * (n - 1)
    _toy_lake(monkeypatch, n, (x0 + 120, x0 + 60, x0 + 340, x0 + 200))  # crosses into tile (41, 40)
    ground = np.full((n + 2 * margin,) * 2, 500.0, dtype=np.float32)
    ice = _ice_of(40, 40, n, margin)
    out, mask, level = real_lakes(ground, 40, 40, n, margin, v_scale=0.03 * 100, ice=ice, inland_lake=lambda lake: False)
    frozen = ice >= 0.5
    assert mask[~frozen].any(), "the lake should be cut where the ice is below 0.5"
    assert not mask[frozen].any(), "no lake where ice >= 0.5 (0.5 included)"
    assert not mask[ice == 0.5].any()
    assert (level[frozen] == 0.0).all()
    assert (out[frozen] >= ground[frozen]).all(), "no basin cut into the ice"
    assert (out[mask] < ground[mask]).all()


def test_lakes_on_ice_agree_across_a_tile_edge(monkeypatch):
    from earth_hydro import real_lakes

    n, margin = 257, 96
    x0 = 40 * (n - 1)
    _toy_lake(monkeypatch, n, (x0 + 120, x0 + 60, x0 + 340, x0 + 200))
    crop = slice(margin, margin + n)
    got = []
    for gi in (40, 41):
        ground = np.full((n + 2 * margin,) * 2, 500.0, dtype=np.float32)
        out, mask, _ = real_lakes(ground, gi, 40, n, margin, v_scale=3.0, ice=_ice_of(gi, 40, n, margin), inland_lake=lambda lake: False)
        got.append((out[crop, crop], mask[crop, crop]))
    (w_out, w_mask), (e_out, e_mask) = got
    assert w_mask[:, -1].any(), "the open part of the lake should cross the shared edge"
    assert np.array_equal(w_mask[:, -1], e_mask[:, 0])
    assert np.array_equal(w_out[:, -1], e_out[:, 0])


def test_lake_levels_take_the_relief_factor(monkeypatch):
    """A lake on stretched ground sits at the stretched height: its shore is the ground around it, not a pit."""
    from earth_hydro import real_lakes

    n, margin, v_scale = 257, 96, 0.03
    x0 = 40 * (n - 1)
    _toy_lake(monkeypatch, n, (x0 + 60, x0 + 60, x0 + 160, x0 + 160))
    ground = np.full((n + 2 * margin,) * 2, 100.0 * v_scale * 2.0, dtype=np.float32)  # the lake's 100 m, stretched x2
    _, _, plain_level = real_lakes(ground, 40, 40, n, margin, v_scale=v_scale, inland_lake=lambda lake: False)
    seen = []

    def twice(u: float, v: float) -> float:
        seen.append((u, v))
        return 2.0

    out, mask, level = real_lakes(ground, 40, 40, n, margin, v_scale=v_scale, relief_at=twice, inland_lake=lambda lake: False)
    assert mask.any()
    assert np.allclose(level[mask], 2.0 * plain_level[mask])
    # The first outer-ring vertex decides: the same point whichever tile reads the lake
    from earth_grid import GRID

    assert len(seen) == 1
    assert abs(seen[0][0] - (x0 + 60) / (n - 1) / GRID) < 1e-9 and abs(seen[0][1] - (x0 + 60) / (n - 1) / GRID) < 1e-9
    shore = (~mask) & binary_dilation(mask, iterations=3)
    assert np.abs(out[shore] - ground[shore]).max() <= 0.12 + 1e-4, "the shore stands at the ground around it"
    assert (ground[mask] - out[mask]).max() <= 12.0, "no pit below the ground: the lake is no deeper than its depth"


def test_a_lake_below_sea_level_keeps_its_own_level_only_if_inland(monkeypatch):
    from earth_hydro import real_lakes

    n, margin, v_scale = 257, 96, 0.03
    x0 = 40 * (n - 1)
    _toy_lake(monkeypatch, n, (x0 + 60, x0 + 60, x0 + 160, x0 + 160), elev=-400.0)
    ground = np.full((n + 2 * margin,) * 2, -400.0 * v_scale, dtype=np.float32)
    asked = []

    def inland(lake: int) -> bool:
        asked.append(lake)
        return True

    _, mask, own = real_lakes(ground, 40, 40, n, margin, v_scale=v_scale, inland_lake=inland)
    _, _, sea = real_lakes(ground, 40, 40, n, margin, v_scale=v_scale, inland_lake=lambda lake: False)
    assert mask.any() and set(asked) == {0}
    assert np.allclose(own[mask], -400.0 * v_scale)  # the lake's own level
    assert np.allclose(sea[mask], -400.0 * 0.05)  # a lagoon: the sea's rule
