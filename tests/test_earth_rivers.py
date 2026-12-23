"""Which HydroRIVERS reaches are drawn: the ice class where BedMachine covers, else the glaciers and summer warmth."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest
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
    monkeypatch.setattr(earth_hydro, "_MAP_RIVERS", net)
    k = np.arange(-margin, n + margin, dtype=np.float64)
    _, xx = np.meshgrid(k, k, indexing="ij")
    ground = (60.0 - 0.02 * xx).astype(np.float32)
    no_lake = np.zeros(ground.shape, dtype=bool)
    courses, rivers, _ = earth_hydro.network_rivers(ground, no_lake, np.zeros(ground.shape, np.float32), MercatorFrame(40, 40), n, margin, 2.34)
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
        monkeypatch.setattr(earth_hydro, "_MAP_RIVERS", net)
        courses, _, _ = earth_hydro.network_rivers(ground, no_lake, np.zeros(ground.shape, np.float32), MercatorFrame(40, 40), n, margin, 2.34)
        return ~np.isfinite(courses[0][1])

    exact = hidden(0.5)  # the reach's middle point sits at 0.5
    assert exact.any()
    assert np.array_equal(hidden(0.5 + 2e-7), exact) and np.array_equal(hidden(0.5 - 2e-7), exact)


def _frozen_one(head_c: float, tail_c: float, on_glacier: int, ice: float = np.nan, **kw) -> bool:
    """Whether one big reach is frozen, given the summer warmth at its two ends and how it meets glacier ice."""
    from earth_hydro import _frozen

    net = {
        "down": np.array([-1]),
        "off": np.array([0, 2]),
        "xy": np.zeros((2, 2), dtype=np.float32),
        "q": np.array([50.0], dtype=np.float32),
        "summer_c": np.array([head_c], dtype=np.float32),
        "ice": np.array([ice], dtype=np.float32),
        "on_glacier": np.array([on_glacier], dtype=np.uint8),
        "tail_summer_c": np.array([tail_c], dtype=np.float32),
    }
    frozen = bool(_frozen(net, **kw)[0])
    assert drawn_reaches(net, None, **kw).tolist() == [not frozen]
    return frozen


def test_reach_from_ice_to_warm_valley_is_kept():
    assert not _frozen_one(-3.0, 6.0, 1)


def test_reach_that_ends_on_ice_is_frozen():
    assert _frozen_one(-3.0, 6.0, 2)
    assert _frozen_one(5.0, 6.0, 2)


def test_reach_from_ice_to_cold_ground_stays_frozen():
    assert _frozen_one(-3.0, 0.0, 1)


def test_cold_reach_far_from_ice_stays_frozen():
    assert _frozen_one(-3.0, 6.0, 0)
    assert not _frozen_one(5.0, 6.0, 0)


def test_bedmachine_still_decides():
    assert not _frozen_one(-3.0, -3.0, 2, ice=0.0)
    assert _frozen_one(5.0, 6.0, 1, ice=0.9)


def test_glaciers_false_is_the_old_rule():
    assert _frozen_one(-3.0, 6.0, 1, glaciers=False)
    assert not _frozen_one(5.0, 6.0, 2, glaciers=False)


def test_water_starts_at_the_ice_edge(monkeypatch):
    import earth_hydro
    from earth_grid import GRID, merc_to_lonlat
    from river_carve import carve_channels

    n, margin, edge = 257, 96, 130
    x0 = y0 = 40 * (n - 1)
    line = np.array([merc_to_lonlat(x / (n - 1) / GRID, (y0 + 128) / (n - 1) / GRID) for x in (x0 + 20, x0 + 240)])
    net = earth_hydro.build_network([line], [80.0], [1], [0])
    net["summer_c"][:] = -3.0
    net["on_glacier"] = np.array([1], dtype=np.uint8)
    net["tail_summer_c"] = np.array([6.0], dtype=np.float32)
    monkeypatch.setattr(earth_hydro, "_MAP_RIVERS", net)
    k = np.arange(-margin, n + margin, dtype=np.float64)
    _, xx = np.meshgrid(k, k, indexing="ij")
    ground = (60.0 - 0.1 * xx).astype(np.float32)
    ice = (xx < edge).astype(np.float32)
    no_lake = np.zeros(ground.shape, dtype=bool)
    courses, rivers, _ = earth_hydro.network_rivers(ground, no_lake, np.zeros(ground.shape, np.float32), MercatorFrame(40, 40), n, margin, 2.34, ice=ice)
    assert len(rivers) == 1
    first = (rivers[0]["points"][0][0] / (2.34 * (n - 1)) + 0.5) * (n - 1)
    assert edge - 0.51 <= first <= edge + 3  # a point belongs to the pixel it rounds to
    carved, _ = carve_channels(ground, courses, 2.34, blocked=earth_hydro.carve_block(no_lake, ice))
    assert np.array_equal(carved[ice > 0], ground[ice > 0])
    assert (ground - carved)[margin + 128, margin + 200] > 0.3


def _sea_tile(gi: int, land_px, ice_px, n: int = 257, margin: int = 112):
    """A river running east along row 128 of tile (gi, 40), from pixel 20 of tile (40, 40) to pixel 480,
    over ground that is land where `land_px(x)` and glacier where `ice_px(x)`, x being pixels of tile
    (40, 40). Returns (ground, land, glacier, frame, n, margin, x of each padded column)."""
    x = np.arange(-margin, n + margin, dtype=np.float64) + (gi - 40) * (n - 1)
    xx = np.broadcast_to(x, (len(x), len(x)))
    land = land_px(xx)
    ground = np.where(land, 3.0 + 0.0 * xx, -4.0).astype(np.float32)
    return ground, land, (ice_px(xx) & land).astype(np.float32), MercatorFrame(gi, 40), n, margin, x


def _run_to_sea(monkeypatch, gi: int, land_px, ice_px, by_land: bool = True):
    """(cut depth of the padded tile, the x of every point drawn, rivers) for _sea_tile's river."""
    import earth_hydro
    from earth_grid import GRID, merc_to_lonlat
    from river_carve import carve_channels

    ground, land, glacier, frame, n, margin, x = _sea_tile(gi, land_px, ice_px)
    x0 = y0 = 40 * (n - 1)
    ends = [merc_to_lonlat(v / (n - 1) / GRID, (y0 + 128) / (n - 1) / GRID) for v in (x0 + 20, x0 + 250, x0 + 480)]
    net = earth_hydro.build_network([np.array(ends[:2]), np.array(ends[1:])], [80.0, 80.0], [1, 2], [2, 0])
    net["summer_c"][:] = 6.0
    monkeypatch.setattr(earth_hydro, "_MAP_RIVERS", net)
    no_lake = np.zeros(ground.shape, dtype=bool)
    courses, rivers, _ = earth_hydro.network_rivers(ground, no_lake, np.zeros(ground.shape, np.float32), frame, n, margin, 2.34, ice=glacier, land=land if by_land else None)
    carved, _ = carve_channels(ground, courses, 2.34, blocked=earth_hydro.carve_block(no_lake, glacier))
    span = 2.34 * (n - 1)
    xs = np.array([(p[0] / span + 0.5) * (n - 1) + (gi - 40) * (n - 1) for r in rivers for p in r["points"]])
    return ground - carved, xs, rivers


def test_a_river_ends_a_short_way_out_to_sea(monkeypatch):
    from earth_hydro import SEA_MOUTH_PX

    shore, no_ice = (lambda x: x < 100), (lambda x: x < -1000)
    cut, xs, rivers = _run_to_sea(monkeypatch, 40, shore, no_ice)
    assert 100 + SEA_MOUTH_PX - 3 <= xs.max() <= 100 + SEA_MOUTH_PX
    assert [r["dest"] for r in rivers] == ["sea"], "its water fades out into the sea there"
    before = _run_to_sea(monkeypatch, 40, shore, no_ice, by_land=False)
    assert before[1].max() > 250 and np.array_equal(cut, before[0]), "only the water changes, not the bed"


def test_no_river_starts_in_the_sea_off_a_glaciers_front(monkeypatch):
    _, xs, _ = _run_to_sea(monkeypatch, 40, lambda x: x < 100, lambda x: x < 100)
    assert len(xs) == 0, "the glacier's edge is the shore: no open ground feeds the water off it, near or far"


def test_a_river_starts_again_at_the_next_shore(monkeypatch):
    from earth_hydro import SEA_GAP_PX, SEA_MOUTH_PX

    wide = SEA_MOUTH_PX + SEA_GAP_PX + 6
    _, xs, rivers = _run_to_sea(monkeypatch, 40, lambda x: (x < 100) | (x > 100 + wide), lambda x: x < -1000)
    assert len(rivers) == 2 and not ((xs > 101 + SEA_MOUTH_PX) & (xs < 99 + wide)).any()
    _, xs, rivers = _run_to_sea(monkeypatch, 40, lambda x: (x < 100) | (x > 90 + wide), lambda x: x < -1000)
    assert len(rivers) == 1, "a short crossing has no hole in it"


@pytest.mark.parametrize("shore", [215, 235, 240, 245, 256, 262, 290])
@pytest.mark.parametrize("wide", [28, 34, 500])
def test_neighbours_agree_where_a_river_ends_in_the_sea(monkeypatch, shore, wide):
    """The end of the river, or a crossing just short enough or just too wide, on or near the tiles'
    shared edge (x = 256)."""
    land, ice = (lambda x: (x < shore) | (x > shore + wide)), (lambda x: x < shore - 20)
    west, xw, _ = _run_to_sea(monkeypatch, 40, land, ice)
    east, xe, _ = _run_to_sea(monkeypatch, 41, land, ice)
    assert np.array_equal(west[:, 112 + 256], east[:, 112])
    both = lambda x: np.unique(np.round(x[(x > 255.5) & (x < 256.5)], 1))  # noqa: E731
    assert np.array_equal(both(xw), both(xe))


def _marks(course: str) -> str:
    """out_at_sea of a course written as # (open ground), . (sea) and I (ice, or another stop): x where hidden."""
    from earth_hydro import out_at_sea

    c = np.array(list(course))
    return "".join(np.where(out_at_sea(c == "#", c == "."), "x", c))


def test_what_of_a_course_the_sea_hides():
    from earth_hydro import SEA_GAP_PX, SEA_MOUTH_PX

    m, g = SEA_MOUTH_PX, SEA_GAP_PX
    assert _marks("#" * 3 + "." * (m + 5)) == "#" * 3 + "." * m + "x" * 5
    assert _marks("." * 5 + "#") == "x" * 5 + "#", "not drawn in the water before a shore"
    assert _marks("#" + "." * (m + g) + "#") == "#" + "." * (m + g) + "#"
    assert _marks("#" + "." * (m + g + 1) + "#") == "#" + "." * m + "x" * (g + 1) + "#"
    assert _marks("#II.." + "#") == "#IIxx#", "ice and the like stop it, however near the land behind"
    assert _marks("#" + "." * (m + 2) + "I#") == "#" + "." * m + "xxI#"


def test_only_a_course_so_far_up_and_down_decides():
    """A tile sees a stretch of a course: with SEA_MOUTH_PX + SEA_GAP_PX + 1 points either side it answers alike."""
    from earth_hydro import SEA_GAP_PX, SEA_MOUTH_PX, out_at_sea

    rng, reach = np.random.default_rng(5), SEA_MOUTH_PX + SEA_GAP_PX + 1
    kind = np.repeat(rng.choice([0, 1, 1, 2], 200), rng.integers(1, 40, 200))
    whole = out_at_sea(kind == 0, kind == 1)
    for k in range(reach, len(kind) - reach):
        part = kind[k - reach : k + reach + 1]
        assert out_at_sea(part == 0, part == 1)[reach] == whole[k]


def test_a_tributary_of_a_river_the_sea_hides_ends_in_the_sea(monkeypatch):
    import earth_hydro
    from earth_grid import GRID, merc_to_lonlat

    n, margin = 257, 112
    at = lambda x, y: merc_to_lonlat((40 * 256 + x) / 256 / GRID, (40 * 256 + y) / 256 / GRID)  # noqa: E731
    # The main river comes from the west and is out at sea by x = 200, where a stream joins it from an island
    main = [np.array([at(20, 128), at(200, 128)]), np.array([at(200, 128), at(250, 128)])]
    net = earth_hydro.build_network([*main, np.array([at(200, 60), at(200, 128)])], [80.0, 90.0, 10.0], [1, 2, 3], [2, 0, 2])
    monkeypatch.setattr(earth_hydro, "_MAP_RIVERS", net)
    k = np.arange(-margin, n + margin)
    yy, xx = np.meshgrid(k, k, indexing="ij")
    land = (xx < 100) | ((yy < 118) & (xx > 150))
    ground = np.where(land, 3.0, -4.0).astype(np.float32)
    zero = np.zeros(ground.shape, np.float32)
    _, rivers, _ = earth_hydro.network_rivers(ground, zero > 0, zero, MercatorFrame(40, 40), n, margin, 2.34, land=land)
    assert [r["dest"] for r in rivers] == ["sea", "sea"]
    stream = rivers[1]["points"]
    assert abs(stream[0][0] - stream[-1][0]) < 5.0 and stream[-1][1] - stream[0][1] > 150.0, "drawn down to where they meet"


def test_a_river_below_sea_level_on_dry_land_is_left_alone(monkeypatch):
    """What counts is the bake's land, not the height: the Jordan runs on down to the Dead Sea."""
    import earth_hydro
    from earth_grid import GRID, merc_to_lonlat

    n, margin = 257, 112
    line = np.array([merc_to_lonlat((40 * 256 + x) / 256 / GRID, (40 * 256 + 128) / 256 / GRID) for x in (20, 240)])
    monkeypatch.setattr(earth_hydro, "_MAP_RIVERS", earth_hydro.build_network([line], [80.0], [1], [0]))
    ground = np.full((n + 2 * margin,) * 2, -9.0, np.float32)
    zero = np.zeros(ground.shape, np.float32)
    args = (ground, zero > 0, zero, MercatorFrame(40, 40), n, margin, 2.34)
    old, new = earth_hydro.network_rivers(*args), earth_hydro.network_rivers(*args, land=np.ones(ground.shape, bool))
    assert old[1] == new[1] and len(new[1]) == 1 and new[2] is new[0]


def _shares(folder: Path, size: int = 1):
    """Built shares with ice from 10 to 10.5 E and 46 to 47 N; `size` stands for the outlines' file size."""
    import earth_glaciers

    folder.mkdir(exist_ok=True)
    share = np.zeros((1200, 1200), dtype=np.uint8)
    share[:, :600] = 255
    np.savez_compressed(folder / "block_136_190.npz", share=share)
    index = {"rules": earth_glaciers.RULES, "regions": list(range(1, 20)), "sources": {"RGI2000-v7.0-G-11_x.shp": size}}
    (folder / "index.json").write_text(json.dumps(index))
    return earth_glaciers.Shares(folder)


def test_only_reaches_that_can_meet_ice_are_looked_up(tmp_path, monkeypatch):
    from earth_hydro import _on_glacier, build_network

    lines = [
        [(10.2, 46.5), (10.7, 46.5)],  # off the ice
        [(10.7, 46.5), (10.2, 46.5)],  # onto it
        [(10.7, 46.5), (10.2, 46.5), (10.7, 46.6)],  # over it
        [(10.7, 46.5), (10.8, 46.5)],  # beside it, in its block
        [(7.5, 46.5), (10.2, 46.5), (13.5, 46.5)],  # over it, with both ends blocks away
        [(100.0, 20.0), (100.1, 20.0), (100.2, 20.0)],  # far from any
        [(179.9, -44.0), (180.0, -44.0)],  # on the date line
    ]
    net = build_network([np.array(p) for p in lines], [50.0] * 7, list(range(1, 8)), [0] * 7)
    shares = _shares(tmp_path / "shares")
    asked, at = [], shares.at
    monkeypatch.setattr(shares, "at", lambda lon, lat: asked.append(len(lon)) or at(lon, lat))
    assert _on_glacier(net, shares).tolist() == [1, 2, 1, 0, 1, 0, 0]
    assert asked == [12]


def test_half_a_share_is_on_ice():
    from earth_hydro import _on_glacier, build_network

    class Even:
        def any_in(self, bounds):
            return True

        def at(self, lon, lat):
            return np.where(lon < 10.0, np.float32(0.5), np.float32(0.49))

    net = build_network([np.array([(9.0, 46.0), (11.0, 46.0)]), np.array([(10.5, 46.0), (11.0, 46.0)])], [50.0] * 2, [1, 2], [0, 0])
    assert _on_glacier(net, Even()).tolist() == [1, 0]


def _hydrorivers(folder: Path, reaches: list) -> None:
    """A HydroRIVERS shapefile under `folder` of (points, id, next id, discharge) reaches."""
    import shapefile

    (folder / "HydroRIVERS_x").mkdir(exist_ok=True)
    with shapefile.Writer(str(folder / "HydroRIVERS_x" / "rivers"), shapeType=shapefile.POLYLINE) as w:
        w.field("HYRIV_ID", "N")
        w.field("NEXT_DOWN", "N")
        w.field("DIS_AV_CMS", "N", decimal=3)
        for pts, i, down, q in reaches:
            w.line([pts])
            w.record(i, down, q)


@pytest.fixture
def hydro(tmp_path, monkeypatch):
    """earth_hydro on a small HydroRIVERS under tmp_path, cold west of 10.6 E, with one far lake and
    no glacier shares built. Reach 1 comes off the ice into the warm, 2 carries it on, 3 is warm and
    ends on the ice, 4 is a cold one far from any ice, 5 a warm stream."""
    import earth_glaciers
    import earth_hydro

    monkeypatch.setattr(earth_hydro, "HYDRO_DIR", tmp_path)
    for name in ("_RIVERS", "_STREAMS", "_MAP_RIVERS"):
        monkeypatch.setattr(earth_hydro, name, None)
    monkeypatch.setattr(earth_glaciers, "SHARES_DIR", tmp_path / "shares")
    earth_glaciers.load_shares.cache_clear()
    monkeypatch.setattr(earth_hydro, "_summer_temperature", lambda p: np.where(p[:, 0] < 10.6, -3.0, 6.0).astype(np.float32))
    monkeypatch.setattr(earth_hydro, "_ice_fraction", lambda p: np.full(len(p), np.nan, dtype=np.float32))
    lake = _island_lake()
    monkeypatch.setattr(earth_hydro, "load_lakes", lambda: {**lake, "xy": lake["xy"] + (50.0, 0.0), "bbox": lake["bbox"] + (50.0, 0.0, 50.0, 0.0)})
    reaches = [
        ([(10.2, 46.5), (10.7, 46.5)], 1, 2, 50.0),
        ([(10.7, 46.5), (10.9, 46.5)], 2, 0, 60.0),
        ([(10.7, 46.8), (10.4, 46.8)], 3, 0, 50.0),
        ([(5.0, 46.5), (5.2, 46.5)], 4, 0, 50.0),
        ([(12.0, 46.5), (12.2, 46.5)], 5, 0, 2.0),
    ]
    _hydrorivers(tmp_path, reaches)
    yield earth_hydro
    earth_glaciers.load_shares.cache_clear()


def test_the_maps_rivers_follow_the_glaciers(hydro, tmp_path):
    _shares(tmp_path / "shares")
    net = hydro.load_map_rivers()
    assert net["id"].tolist() == [1, 2] and net["down"].tolist() == [1, -1]
    assert np.allclose(net["changed_bbox"], [[10.2, 46.5, 10.7, 46.5], [10.4, 46.8, 10.7, 46.8]])
    assert net["gap_off"].tolist() == [0, 0, 0]
    assert {p.name for p in tmp_path.glob("*.npz")} == {"rivers_map.npz", "rivers_map_lake_gaps.npz"}


def test_a_reach_whose_lake_gaps_change_is_listed_as_changed(hydro, tmp_path, monkeypatch):
    """Reach 1 crosses a lake, 2 rises in the cold and comes off the ice, 3 takes the river back into
    the lake. Only with 2 drawn does the water come back to the lake, which hides 1 below it and 3 above it."""
    x0, y0, x1, y1 = 9.75, 46.45, 9.8, 46.65
    ring = np.array([(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)])
    lake = {**_island_lake(), "off": np.array([0, 5]), "xy": ring, "bbox": np.array([[x0, y0, x1, y1]]), "ring_lake": np.array([0])}
    monkeypatch.setattr(hydro, "load_lakes", lambda: lake)
    cold = lambda p: (p[:, 0] > 9.85) & (p[:, 1] < 46.55)  # noqa: E731
    monkeypatch.setattr(hydro, "_summer_temperature", lambda p: np.where(cold(p), -3.0, 6.0).astype(np.float32))
    reaches = [
        ([(9.7, 46.5), (9.9, 46.5)], 1, 2, 50.0),
        ([(9.9, 46.5), (10.02, 46.55), (9.9, 46.6)], 2, 3, 50.0),
        ([(9.9, 46.6), (9.7, 46.6)], 3, 0, 50.0),
        ([(5.0, 46.6), (5.2, 46.6)], 4, 0, 50.0),  # another river, the same by both rules
    ]
    _hydrorivers(tmp_path, reaches)
    _shares(tmp_path / "shares")
    net = hydro.load_map_rivers()
    assert net["id"].tolist() == [1, 2, 3, 4] and net["gap_off"].tolist() == [0, 1, 2, 3, 3]
    assert np.allclose(net["gap"], [[0.5, 1.0], [0.0, 2.0], [0.0, 0.5]], atol=0.01)
    assert np.allclose(net["changed_bbox"], [[9.7, 46.5, 9.9, 46.5], [9.9, 46.5, 10.02, 46.6], [9.7, 46.6, 9.9, 46.6]])
    assert not (tmp_path / "rivers_drawn.npz").exists() and not (tmp_path / "rivers_lake_gaps.npz").exists()


def test_the_closeups_rivers_need_no_glaciers(hydro, tmp_path):
    rivers, streams = hydro.load_rivers(), hydro.load_streams()
    assert rivers["id"].tolist() == [2, 3] and streams["id"].tolist() == [5]
    assert "changed_bbox" not in rivers and "on_glacier" not in rivers
    assert np.array_equal(rivers["drawn_rules"], hydro._DRAWN_RULES)
    assert {p.name for p in tmp_path.glob("*.npz")} == {"rivers_drawn.npz", "rivers_lake_gaps.npz", "rivers_streams.npz"}


def test_the_maps_rivers_are_rebuilt_for_new_outlines_only(hydro, tmp_path, monkeypatch):
    import earth_glaciers

    built, full, gaps, lake_gaps = [], hydro._full_network, [], hydro.lake_gaps
    monkeypatch.setattr(hydro, "_full_network", lambda: built.append(1) or full())
    monkeypatch.setattr(hydro, "lake_gaps", lambda *a: gaps.append(1) or lake_gaps(*a))

    def load(size: int) -> dict:
        """As a new process would, with outlines of this size."""
        _shares(tmp_path / "shares", size)
        earth_glaciers.load_shares.cache_clear()
        monkeypatch.setattr(hydro, "_MAP_RIVERS", None)
        return hydro.load_map_rivers()

    first, again = load(1), load(1)
    assert len(built) == 1 and len(gaps) == 2  # the gaps by each rule
    assert first.keys() == again.keys() and all(np.array_equal(first[k], again[k], equal_nan=True) for k in first)
    load(2)
    assert len(built) == 2
    # The gaps and the changed boxes are worked out together: neither is served without the other
    (tmp_path / "rivers_map_lake_gaps.npz").unlink()
    load(2)
    assert len(built) == 3
    monkeypatch.setattr(hydro, "_GAP_RULES", hydro._GAP_RULES + 1.0)
    load(2)
    load(2)
    assert len(built) == 4


@pytest.mark.parametrize("nth", [1, 2])
def test_an_interrupted_write_leaves_no_broken_cache(hydro, tmp_path, monkeypatch, nth):
    _shares(tmp_path / "shares")
    savez, calls = np.savez, []

    def interrupted(file, **arrays):
        calls.append(file)
        if len(calls) == nth:
            Path(file).write_bytes(b"PK half a file")
            raise KeyboardInterrupt
        savez(file, **arrays)

    with monkeypatch.context() as m:
        m.setattr(np, "savez", interrupted)
        with pytest.raises(KeyboardInterrupt):
            hydro.load_map_rivers()
    assert hydro.load_map_rivers()["id"].tolist() == [1, 2]
    monkeypatch.setattr(hydro, "_MAP_RIVERS", None)
    monkeypatch.setattr(hydro, "_full_network", lambda: pytest.fail("the caches were not written"))
    assert hydro.load_map_rivers()["id"].tolist() == [1, 2]


def test_the_maps_rivers_stop_without_glacier_shares(hydro):
    with pytest.raises(SystemExit, match="earth_glaciers.py --build"):
        hydro.load_map_rivers()
