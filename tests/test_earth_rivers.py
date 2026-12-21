"""Which HydroRIVERS reaches are drawn: the ice class where BedMachine covers, else summer warmth."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

from earth_frame import MercatorFrame  # noqa: E402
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
    out, mask, level = real_lakes(ground, MercatorFrame(40, 40), n, margin, v_scale=0.03 * 100, ice=ice, inland_lake=lambda lake: False)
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
        out, mask, _ = real_lakes(ground, MercatorFrame(gi, 40), n, margin, v_scale=3.0, ice=_ice_of(gi, 40, n, margin), inland_lake=lambda lake: False)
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
    _, _, plain_level = real_lakes(ground, MercatorFrame(40, 40), n, margin, v_scale=v_scale, inland_lake=lambda lake: False)
    seen = []

    def twice(lon: float, lat: float) -> float:
        seen.append((lon, lat))
        return 2.0

    out, mask, level = real_lakes(ground, MercatorFrame(40, 40), n, margin, v_scale=v_scale, relief_at=twice, inland_lake=lambda lake: False)
    assert mask.any()
    assert np.allclose(level[mask], 2.0 * plain_level[mask])
    # The first outer-ring vertex decides: the same point whichever tile reads the lake
    from earth_grid import GRID, merc_to_lonlat

    assert len(seen) == 1
    lon, lat = merc_to_lonlat((x0 + 60) / (n - 1) / GRID, (x0 + 60) / (n - 1) / GRID)
    assert abs(seen[0][0] - lon) < 1e-9 and abs(seen[0][1] - lat) < 1e-9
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

    _, mask, own = real_lakes(ground, MercatorFrame(40, 40), n, margin, v_scale=v_scale, inland_lake=inland)
    _, _, sea = real_lakes(ground, MercatorFrame(40, 40), n, margin, v_scale=v_scale, inland_lake=lambda lake: False)
    assert mask.any() and set(asked) == {0}
    assert np.allclose(own[mask], -400.0 * v_scale)  # the lake's own level
    assert np.allclose(sea[mask], -400.0 * 0.05)  # a lagoon: the sea's rule


def _island_lake() -> dict[str, np.ndarray]:
    """A square lake, 10..11 E and 50..51 N, with a square island in it (10.4..10.6, 50.4..50.6)."""

    def box(x0, y0, x1, y1):
        return np.array([(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)], dtype=np.float64)

    rings = [box(10.0, 50.0, 11.0, 51.0), box(10.4, 50.4, 10.6, 50.6)]
    return {
        "off": np.array([0, 5, 10], dtype=np.int64),
        "xy": np.concatenate(rings),
        "bbox": np.array([[r[:, 0].min(), r[:, 1].min(), r[:, 0].max(), r[:, 1].max()] for r in rings]),
        "ring_lake": np.array([0, 0], dtype=np.int32),
        "elev": np.array([100.0], dtype=np.float32),
        "depth": np.array([20.0], dtype=np.float32),
    }


def test_a_river_line_crossing_a_lakes_island_is_marked_from_water_to_water():
    from earth_hydro import build_network, lake_gaps

    net = build_network(
        [
            np.array([(9.5, 50.5), (10.2, 50.5)]),  # 1: into the lake
            np.array([(10.2, 50.5), (10.5, 50.5)]),  # 2: through the water and onto the island
            np.array([(10.5, 50.5), (11.5, 50.5)]),  # 3: off the island, through the water, out of the lake
            np.array([(10.5, 50.45), (10.5, 50.8)]),  # 4: a stream that rises on the island
        ],
        [50.0, 50.0, 50.0, 9.0],
        [1, 2, 3, 4],
        [2, 3, 0, 0],
    )
    gap_off, gap = lake_gaps(net, _island_lake())
    per = [gap[gap_off[r] : gap_off[r + 1]] for r in range(4)]
    assert len(per[0]) == 0, "the river above the lake is not between two visits to it"
    assert len(per[1]) == 1 and len(per[2]) == 1
    # Reach 2 runs 10.2..10.5: the island starts two thirds along. Reach 3 runs 10.5..11.5: it ends a tenth along
    assert abs(per[1][0][0] - 2 / 3) < 0.01 and per[1][0][1] == 1.0
    assert per[2][0][0] == 0.0 and abs(per[2][0][1] - 0.1) < 0.01
    assert len(per[3]) == 0, "a stream that rises on an island and runs to the lake is a real one"


def test_a_marked_stretch_of_a_river_is_neither_cut_nor_drawn(monkeypatch):
    import earth_hydro
    from earth_grid import GRID, merc_to_lonlat
    from river_carve import carve_channels

    n, margin = 257, 96
    x0 = y0 = 40 * (n - 1)
    line = np.array([merc_to_lonlat(x / (n - 1) / GRID, (y0 + 128) / (n - 1) / GRID) for x in (x0 + 20, x0 + 240)])
    net = earth_hydro.build_network([line], [80.0], [1], [0])
    net["gap_off"] = np.array([0, 1], dtype=np.int64)
    net["gap"] = np.array([[0.4, 0.6]], dtype=np.float32)  # pixels 108..152 of the tile's row 128
    monkeypatch.setattr(earth_hydro, "_RIVERS", net)
    k = np.arange(-margin, n + margin, dtype=np.float64)
    _, xx = np.meshgrid(k, k, indexing="ij")
    ground = (60.0 - 0.02 * xx).astype(np.float32)
    no_lake = np.zeros(ground.shape, dtype=bool)
    courses, rivers = earth_hydro.network_rivers(ground, no_lake, np.zeros(ground.shape, np.float32), MercatorFrame(40, 40), n, margin, 2.34)
    carved, wet = carve_channels(ground, courses, 2.34)
    crop = slice(margin, margin + n)
    cut = (ground - carved)[crop, crop]
    assert cut[128, 60] > 0.3 and cut[128, 200] > 0.3, "the river is cut either side of the stretch"
    assert cut[120:137, 114:147].max() == 0.0, "nothing is cut along the marked stretch"
    assert wet[crop, crop][120:137, 114:147].max() == 0.0
    span = 2.34 * (n - 1)
    xs = np.array([(p[0] / span + 0.5) * (n - 1) for r in rivers for p in r["points"]])
    assert len(rivers) == 2, "the drawn water is two runs, one either side"
    assert not ((xs > 112) & (xs < 148)).any()


def test_a_point_on_the_end_of_a_marked_stretch_is_hidden_whatever_the_rounding(monkeypatch):
    """Two tiles work out where a reach's points sit from their own pixel coordinates, so a point
    exactly on a stretch's end comes out a rounding error to either side. Both must hide it."""
    import earth_hydro
    from earth_grid import GRID, merc_to_lonlat

    n, margin = 257, 96
    x0 = y0 = 40 * (n - 1)
    line = np.array([merc_to_lonlat(x / (n - 1) / GRID, (y0 + 128) / (n - 1) / GRID) for x in (x0 + 20, x0 + 240)])
    k = np.arange(-margin, n + margin, dtype=np.float64)
    _, xx = np.meshgrid(k, k, indexing="ij")
    ground = (60.0 - 0.02 * xx).astype(np.float32)
    no_lake = np.zeros(ground.shape, dtype=bool)

    def hidden(start: float) -> np.ndarray:
        net = earth_hydro.build_network([line], [80.0], [1], [0])
        net["gap_off"] = np.array([0, 1], dtype=np.int64)
        net["gap"] = np.array([[start, 0.6]], dtype=np.float32)
        monkeypatch.setattr(earth_hydro, "_RIVERS", net)
        courses, _ = earth_hydro.network_rivers(ground, no_lake, np.zeros(ground.shape, np.float32), MercatorFrame(40, 40), n, margin, 2.34)
        return ~np.isfinite(courses[0][1])

    exact = hidden(0.5)  # the reach's middle point sits at 0.5
    assert exact.any()
    assert np.array_equal(hidden(0.5 + 2e-7), exact) and np.array_equal(hidden(0.5 - 2e-7), exact)
