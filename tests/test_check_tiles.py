import json
import sys
from pathlib import Path

import numpy as np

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
