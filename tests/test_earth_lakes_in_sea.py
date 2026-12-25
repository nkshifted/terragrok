"""Lakes of HydroLAKES that lie in our sea: which they are, that the bake leaves them out, and which tiles that changes."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import earth_bake as eb  # noqa: E402
import earth_hydro  # noqa: E402
from earth_frame import MercatorFrame  # noqa: E402

N, MARGIN, FRAME = 257, 96, MercatorFrame(40, 40)
COAST = float(FRAME.lonlat(N, MARGIN)[0][0, MARGIN + 128])  # land is west of it


def _lakes(*boxes: tuple[int, int, int, int], island: tuple[int, int, int, int] | None = None) -> dict[str, np.ndarray]:
    """Square lakes 100 m up, each (x0, y0, x1, y1) in pixels of the tile; the island is in the last."""
    lon2, lat2 = FRAME.lonlat(N, MARGIN)
    rings = []
    for x0, y0, x1, y1 in [*boxes, *([island] if island else [])]:
        rings.append(np.array([(lon2[y + MARGIN, x + MARGIN], lat2[y + MARGIN, x + MARGIN]) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0))]))
    owner = [*range(len(boxes)), *([len(boxes) - 1] if island else [])]
    return {
        "off": np.arange(len(rings) + 1) * 5,
        "xy": np.concatenate(rings),
        "bbox": np.array([[*r.min(axis=0), *r.max(axis=0)] for r in rings]),
        "ring_lake": np.array(owner, np.int32),
        "elev": np.full(len(boxes), 100.0, np.float32),
        "depth": np.full(len(boxes), 20.0, np.float32),
    }


@pytest.fixture
def coast(monkeypatch):
    """Lakes on land, a third in the sea, two thirds in it, and wholly in it, with an island."""
    lakes = _lakes((20, 20, 60, 60), (88, 100, 148, 140), (108, 160, 168, 200), (170, 20, 230, 80), island=(190, 40, 210, 60))
    monkeypatch.setattr(eb, "load_lakes", lambda: lakes)
    monkeypatch.setattr(earth_hydro, "load_lakes", lambda: lakes)
    monkeypatch.setattr(eb.earth_source, "ground", lambda *_: None)
    monkeypatch.setattr(eb.earth_source, "point_is_sea", lambda lon, lat, ground: lon >= COAST)
    monkeypatch.setattr(eb, "ice_at_lonlat", lambda *_: None)
    return lakes


def test_a_lake_lies_in_the_sea_when_half_of_it_does(coast, monkeypatch, tmp_path):
    cache = tmp_path / "in_sea.npz"
    assert eb.lakes_in_sea(cache).tolist() == [False, False, True, True]
    monkeypatch.setattr(eb, "_land_at", lambda *_: pytest.fail("it is kept"))
    assert eb.lakes_in_sea(cache).tolist() == [False, False, True, True]
    monkeypatch.setattr(eb, "_IN_SEA_RULES", np.array([-1.0, 0.5]))
    monkeypatch.setattr(eb, "_land_at", lambda p: np.ones(len(p), dtype=bool))
    assert not eb.lakes_in_sea(cache).any(), "other rules: worked out again"


def test_islands_are_not_the_lakes_water(coast, monkeypatch, tmp_path):
    """A lake half on land by its outline, whose land is an island: its water lies in the sea."""
    lakes = _lakes((60, 60, 200, 200), island=(62, 62, 128, 198))
    monkeypatch.setattr(eb, "load_lakes", lambda: lakes)
    assert eb.lakes_in_sea(tmp_path / "in_sea.npz").tolist() == [True]


def test_points_inside_an_outline():
    square = np.array([(0.0, 0.0), (4.0, 0.0), (4.0, 4.0), (2.0, 4.0), (2.0, 2.0), (0.0, 2.0), (0.0, 0.0)])  # an L
    got = eb._inside([square], 4)
    assert len(got) == 12 and not ((got[:, 0] < 2) & (got[:, 1] > 2)).any()
    island = np.array([(2.0, 0.0), (4.0, 0.0), (4.0, 2.0), (2.0, 2.0), (2.0, 0.0)])
    assert len(eb._inside([square, island], 4)) == 8
    line = np.array([(0.0, 0.0), (1.0, 0.0), (0.0, 0.0)])  # nothing is inside
    assert eb._inside([line], 5).tolist() == [[0.0, 0.0]]


def test_a_lake_in_the_sea_leaves_the_sea_as_it_was(coast):
    sea_bed = np.full((N + 2 * MARGIN,) * 2, -2.0, np.float32)

    def cut(in_sea):
        return earth_hydro.real_lakes(sea_bed, FRAME, N, MARGIN, v_scale=0.03, inland_lake=lambda lake: False, in_sea=in_sea)

    with_all, mask_all, _ = cut(None)
    out, mask, _ = cut(np.array([False, False, True, True]))
    east = np.s_[:, MARGIN + 160 :]
    assert (with_all[east] > 0.0).any(), "a shore raised out of the sea"
    np.testing.assert_array_equal(out[east], sea_bed[east])
    assert not mask[east].any()
    kept = np.s_[: MARGIN + 80, : MARGIN + 80]
    np.testing.assert_array_equal(out[kept], with_all[kept])
    assert mask[kept].any() and np.array_equal(mask[kept], mask_all[kept])


def test_only_the_tiles_such_a_lake_reaches_have_changed(coast, monkeypatch):
    def changed(frame, in_sea):
        monkeypatch.setattr(eb, "lakes_in_sea", lambda: np.array(in_sea))
        return eb.changed_since_18(frame, N, MARGIN)

    assert changed(FRAME, [False, False, False, True])
    assert not changed(FRAME, [False] * 4)
    assert changed(MercatorFrame(41, 40), [False, False, False, True]), "in the next tile's margin"
    assert not changed(MercatorFrame(39, 40), [False, False, False, True])
    assert not changed(MercatorFrame(43, 40), [False, False, False, True])
