import json
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import check_tiles as ct
import tile_pack
from earth_grid import GRID, tile_id

OFFSET, STEP = -576.0, 1.0 / 64.0


def test_inland_ground_below_zero_counts_as_land():
    h = np.array([[5.0, -3.0, -3.0]], dtype=np.float32)
    masks = np.zeros((1, 3, 4), dtype=np.uint8)
    masks[0, 2, 1] = 32
    assert ct.is_land(h, masks).tolist() == [[True, False, True]]


def test_is_land_mirrors_the_viewers_sea_test():
    # sea only where the height is below -0.1 and the lake mask is at most 12 (u8)
    h = np.array([[0.0, -0.05, -0.2, -0.2, -0.2]], dtype=np.float32)
    masks = np.zeros((1, 5, 4), dtype=np.uint8)
    masks[0, 3, 1] = 12
    masks[0, 4, 1] = 13
    assert ct.is_land(h, masks).tolist() == [[True, True, False, False, True]]


def test_a_land_disagreement_within_a_step_and_the_same_flag_is_not_a_flip():
    a_h, b_h = np.array([-0.09, 1.0]), np.array([-0.105, 1.0])
    a_land, b_land = np.array([True, True]), np.array([False, True])
    assert ct.edge_diff(a_h, a_land, b_h, b_land) == (pytest.approx(0.015), 0)
    # but a different not-sea flag at the same height is one
    assert ct.edge_diff(a_h, a_land, b_h, b_land, a_not_sea=np.array([True, False]), b_not_sea=np.array([False, False]))[1] == 1


def test_edge_diff_counts_flips_and_the_largest_step():
    a_h, b_h = np.array([1.0, -4.0, 2.0]), np.array([1.0, -4.5, -2.0])
    a_land, b_land = np.array([True, False, True]), np.array([True, False, False])
    assert ct.edge_diff(a_h, a_land, b_h, b_land) == (4.0, 1)


def _write(worlds: Path, gi: int, gj: int, h: np.ndarray, lake: np.ndarray | None = None) -> str:
    n = h.shape[0]
    masks = np.zeros((n, n, 4), dtype=np.uint8)
    if lake is not None:
        masks[..., 1] = lake
    tid = tile_id(gi, gj)
    (worlds / f"{tid}.json").write_text(json.dumps({"size": n, "packed": {"heightOffset": OFFSET, "heightStep": STEP}}))
    (worlds / f"{tid}.height.u16z").write_bytes(tile_pack.pack_heights(h, OFFSET, STEP))
    (worlds / f"{tid}.masks.u8z").write_bytes(tile_pack.pack_planes(masks))
    return tid


def _pair(worlds: Path, a_edge: np.ndarray, b_edge: np.ndarray) -> None:
    n = 4
    a = np.full((n, n), 10.0, dtype=np.float32)
    b = np.full((n, n), 10.0, dtype=np.float32)
    a[:, -1] = a_edge
    b[:, 0] = b_edge
    _write(worlds, 3, 5, a)
    _write(worlds, 4, 5, b)
    # a close-up and a lone tile whose neighbours are not baked must not disturb anything
    (worlds / "earth_closeup_x1.json").write_text("{}")
    _write(worlds, 20, 20, a)


def test_edges_reads_baked_tiles_and_finds_the_agreeing_pair(tmp_path):
    edge = np.array([5.0, 1.5, -2.0, 7.0], dtype=np.float32)
    _pair(tmp_path, edge, edge)
    got = ct.edges(tmp_path)
    assert [(p["a"], p["b"], p["flips"]) for p in got] == [(tile_id(3, 5), tile_id(4, 5), 0)]
    assert got[0]["maxDiff"] <= STEP
    assert ct.land_share(tmp_path, tile_id(3, 5)) == 15 / 16  # the one sea sample is on the shared edge


def test_edges_reports_a_flip_and_a_height_gap(tmp_path):
    _pair(tmp_path, np.array([5.0, 1.5, -2.0, 7.0], dtype=np.float32), np.array([5.0, 1.5, 2.0, 7.0], dtype=np.float32))
    (p,) = ct.edges(tmp_path)
    assert p["flips"] == 1 and abs(p["maxDiff"] - 4.0) <= STEP


def test_the_east_neighbour_wraps_and_the_south_one_does_not(tmp_path):
    h = np.full((3, 3), 1.0, dtype=np.float32)
    _write(tmp_path, GRID - 1, 0, h)
    _write(tmp_path, 0, 0, h)
    _write(tmp_path, 0, 1, h)
    pairs = {(p["a"], p["b"]) for p in ct.edges(tmp_path)}
    assert pairs == {(tile_id(GRID - 1, 0), tile_id(0, 0)), (tile_id(0, 0), tile_id(0, 1))}


def test_the_south_pair_compares_last_row_to_first_row_along_the_row(tmp_path):
    edge = np.array([5.0, 1.5, -2.0, 7.0], dtype=np.float32)

    def tiles(b_edge):
        a = np.full((4, 4), 30.0, dtype=np.float32)
        b = np.full((4, 4), -30.0, dtype=np.float32)
        a[:, -1] = 99.0  # the east edge must not be read for a south pair
        b[:, 0] = -99.0
        a[-1, :] = edge  # the south edge of a
        b[0, :] = b_edge  # the north edge of b
        _write(tmp_path, 7, 7, a)
        _write(tmp_path, 7, 8, b)

    tiles(edge)
    (p,) = ct.edges(tmp_path)
    assert (p["a"], p["b"]) == (tile_id(7, 7), tile_id(7, 8))
    assert p["flips"] == 0 and p["maxDiff"] <= STEP
    tiles(edge[::-1])  # same values, other order: a transposed or reversed comparison cannot pass
    (p,) = ct.edges(tmp_path)
    assert abs(p["maxDiff"] - 3.5) <= STEP and p["flips"] == 2


def test_edges_keeps_only_edge_vectors_and_loads_each_tile_once(tmp_path, monkeypatch):
    h = np.full((3, 3), 1.0, dtype=np.float32)
    for gi, gj in ((1, 1), (2, 1), (1, 2), (2, 2)):
        _write(tmp_path, gi, gj, h)
    calls = []
    real = ct.load
    monkeypatch.setattr(ct, "load", lambda w, t: calls.append(t) or real(w, t))
    assert len(ct.edges(tmp_path)) == 4
    assert len(calls) == 4 == len(set(calls))
