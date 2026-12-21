"""The close-up bake reads the prepared ground and depth (earth_closeup.read_ground and what goes with it)."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import depth_pieces as dp  # noqa: E402
import det_math  # noqa: E402
import earth_closeup as ec  # noqa: E402
import earth_source  # noqa: E402
import ground_pieces as gp  # noqa: E402


def _source(which, la, lo):
    """One 100 x 100 tile at 50 N 10 E: land at 200 m in the western half, ocean in the eastern half."""
    if (la, lo) != (50, 10):
        return None
    h = np.full((100, 100), 200.0, dtype=np.float32)
    mask = np.zeros((100, 100), dtype=np.uint8)
    h[:, 50:], mask[:, 50:] = 0.0, 1
    return h, mask, Affine(0.01, 0.0, 10.0, 0.0, -0.01, 51.0)


@pytest.fixture
def sets(tmp_path, monkeypatch):
    """Both ground sets (floor 50, 10 only) and a depth set that is 900 m deep everywhere, under tmp_path."""
    for which in ("90", "30"):
        gp.cut_ground(tmp_path, which, floors=(50, 50, 10, 10), source=_source, known={(50, 10)}, chunk=50)
    raw = np.full((18, 36), -900, dtype=np.int16)
    dp.cut_depth(tmp_path, read=lambda a, b: raw[a:b], rows=18, cols=36, chunk=6, band_rows=6, reach=2)
    monkeypatch.setattr(earth_source, "PIECES_DIR", tmp_path)
    monkeypatch.setattr(earth_source, "_GROUND", {})
    monkeypatch.setattr(earth_source, "_DEPTH", [])
    return tmp_path


def _window():
    """Twelve columns from 10.45 E to 10.55 E (the coast is at 10.5 E) and three rows at 50.5 N."""
    u = (np.linspace(10.45, 10.55, 12) + 180.0) / 360.0
    v = np.full(3, float(det_math.merc_v(50.5)))
    return u, v


def test_closeup_heights_keep_the_whole_depth_at_half_scale():
    elev = np.array([[100.0, -4000.0, -0.5, -300.0]], dtype=np.float32)
    land = np.array([[True, False, False, True]])
    out = ec.closeup_heights(elev, land, 0.16)
    assert out.dtype == np.float32
    assert np.allclose(out, [[16.0, -320.0, -0.2, -48.0]])  # no -120 stop; land below the sea keeps its height


def test_read_ground_gives_land_from_the_set_and_sea_from_the_depth(sets):
    u, v = _window()
    elev, land = ec.read_ground(u, v, 22.0)
    assert elev.shape == land.shape == (3, 12) and elev.dtype == np.float32
    assert land[:, :5].all() and not land[:, -5:].any()
    assert np.allclose(elev[:, :5], 200.0) and np.allclose(elev[:, -5:], -900.0)


def test_a_pixel_of_50_m_or_more_reads_the_90_m_set(sets, monkeypatch):
    seen = []
    real_ground = earth_source.ground
    monkeypatch.setattr(earth_source, "ground", lambda which="90": seen.append(which) or real_ground(which))
    u, v = _window()
    ec.read_ground(u, v, 50.0)
    ec.read_ground(u, v, 49.9)
    assert seen == ["90", "30"]


def test_a_close_up_samples_with_the_deterministic_maths(sets, monkeypatch):
    seen = []
    real_sample = earth_source.sample
    monkeypatch.setattr(earth_source, "sample", lambda *a, **kw: seen.append(kw.get("det")) or real_sample(*a, **kw))
    ec.read_ground(*_window(), 22.0)
    assert seen == [True]


def test_ground_not_cut_yet_is_cut_on_demand(sets, monkeypatch):
    calls = []
    monkeypatch.setattr(gp, "cut_ground", lambda out, which, floors, **kw: calls.append((which, floors)))
    earth_source.ensure_cut("30", np.array([10.5]), np.array([50.5]), 30.0)  # floor 50, 10 is cut already
    assert calls == []
    earth_source.ensure_cut("30", np.array([11.5]), np.array([50.5]), 30.0)  # floor 50, 11 was never asked
    assert calls == [("30", (50, 50, 11, 11))]


def test_ensure_cut_cuts_a_set_that_has_no_index_yet(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(earth_source, "PIECES_DIR", tmp_path)
    monkeypatch.setattr(earth_source, "_GROUND", {})
    monkeypatch.setattr(gp, "cut_ground", lambda out, which, floors, **kw: calls.append((which, floors)))
    earth_source.ensure_cut("30", np.array([10.5, 10.6]), np.array([50.5, 51.5]), 30.0)
    assert calls == [("30", (50, 51, 10, 10))]


def test_ensure_cut_forgets_the_set_it_cut(sets, monkeypatch):
    before = earth_source.ground("30")
    monkeypatch.setattr(gp, "cut_ground", lambda out, which, floors, **kw: None)
    earth_source.ensure_cut("30", np.array([11.5]), np.array([50.5]), 30.0)
    assert earth_source.ground("30") is not before


def test_ensure_cut_passes_a_window_across_180_as_a_wrapping_rectangle(sets, monkeypatch):
    calls = []
    monkeypatch.setattr(gp, "cut_ground", lambda out, which, floors, **kw: calls.append((which, floors)))
    earth_source.ensure_cut("30", np.array([179.99, -179.99]), np.array([-16.5, -16.5]), 30.0)
    assert calls == [("30", (-17, -17, 179, -180))]


def test_ensure_cut_takes_the_slack_box_mean_reads_past_a_box(sets, monkeypatch):
    calls = []
    monkeypatch.setattr(gp, "cut_ground", lambda out, which, floors, **kw: calls.append((which, floors)))
    # The box ends 0.0009 degrees short of 51 N and 11 E: box_mean (and the browser) still read floors 51 and 11
    earth_source.ensure_cut("30", np.array([10.999]), np.array([50.999]), 30.0)
    assert calls == [("30", (50, 51, 10, 11))]


def _floors_read(lon, lat, footprint):
    """The floors earth_dateline.box_mean asks its reader for (det=True), as (la, lo) pairs."""
    import earth_dateline as edl

    seen = set()
    edl.box_mean(lon, lat, footprint, lambda la, lo: seen.add((la, lo)), det=True)
    return seen


@pytest.mark.parametrize(
    "lon, lat, footprint",
    [
        ([10.999, 10.2], [0.5, 50.999], 30.0),  # the slack, at two latitudes
        ([10.5, 10.95], [80.0, 1.0], 3000.0),  # each box as wide as its own latitude makes it, not the highest one's
        ([179.9995, -179.9995], [-16.5, -16.4], 70.0),  # across 180 degrees
        ([45.35, 45.0, 45.7], [40.35, 40.0, 40.7], 22.0),
    ],
)
def test_ensure_cut_cuts_every_floor_box_mean_reads_and_no_more(lon, lat, footprint, tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(earth_source, "PIECES_DIR", tmp_path)
    monkeypatch.setattr(earth_source, "_GROUND", {})
    monkeypatch.setattr(gp, "cut_ground", lambda out, which, floors, **kw: calls.append(floors))
    lon, lat = np.array(lon), np.array(lat)
    earth_source.ensure_cut("30", lon, lat, footprint)
    (la0, la1, lo0, lo1), = calls
    lons = range(lo0, lo1 + 1) if lo0 <= lo1 else [*range(lo0, 180), *range(-180, lo1 + 1)]
    assert {(la, lo) for la in range(la0, la1 + 1) for lo in lons} == _floors_read(lon, lat, footprint)


# The same cases and literal values as viewer/tests/closeupGround.test.mjs's boxFloors tests, so the
# floor range is checked against fixed numbers on both sides, not only against itself
FLOOR_CASES = [
    ([10.999], [50.999], 30.0, (50, 51, 10, 11)),  # the slack past a box
    ([10.5, 10.95], [80.0, 1.0], 3000.0, (0, 80, 10, 10)),  # each box as wide as its own latitude makes it
    ([179.9995, -179.9995], [-16.5, -16.4], 70.0, (-17, -17, -181, -180)),  # across 180, continuous around the middle position
    ([-3.2, -3.0], [85.0, 85.05], 3000.0, (84, 85, -4, -3)),  # near the 85 degree limit of the close-ups, boxes several floors wide
]
FLOOR_CUTS = [(50, 51, 10, 11), (0, 80, 10, 10), (-17, -17, 179, -180), (84, 85, -4, -3)]


@pytest.mark.parametrize("case", range(len(FLOOR_CASES)))
def test_box_floors_literal(case):
    import earth_dateline as edl

    lon, lat, footprint, want = FLOOR_CASES[case]
    assert edl.box_floors(np.array(lon), np.array(lat), footprint, det=True) == want


@pytest.mark.parametrize("case", range(len(FLOOR_CASES)))
def test_ensure_cut_literal(case, tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(earth_source, "PIECES_DIR", tmp_path)
    monkeypatch.setattr(earth_source, "_GROUND", {})
    monkeypatch.setattr(gp, "cut_ground", lambda out, which, floors, **kw: calls.append(floors))
    lon, lat, footprint, _ = FLOOR_CASES[case]
    earth_source.ensure_cut("30", np.array(lon), np.array(lat), footprint)
    assert calls == [FLOOR_CUTS[case]]


def test_relief_past_the_height_file_is_refused():
    with pytest.raises(ec.ReliefTooGreat, match="relief too great for the packed heights"):
        ec.check_relief(np.array([-1500.0, 600.0], dtype=np.float32))
    assert ec.check_relief(np.array([-3.5, 600.0], dtype=np.float32)) == -12.0


def test_relief_refused_over_deep_sea_says_try_a_larger_one():
    heights = np.array([[-1500.0, 600.0]], dtype=np.float32)
    with pytest.raises(ec.ReliefTooGreat, match=r"^the sea here is too deep for a close-up this small: try a larger one$"):
        ec.check_relief(heights, np.array([[False, True]]))
    # The lowest point on land: the plain wording
    with pytest.raises(ec.ReliefTooGreat, match=r"^relief too great for the packed heights$"):
        ec.check_relief(heights, np.array([[True, False]]))


@pytest.mark.parametrize("lat", [85.5, 86.0, -89.0, 90.0])
def test_closeup_request_beyond_85_degrees_is_refused(lat, tmp_path):
    with pytest.raises(ValueError, match="^close-ups stop at 85°$"):
        ec.create_closeup("Pole", lat, 0.0, 45.0, worlds_dir=tmp_path)
