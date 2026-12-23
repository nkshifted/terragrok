import json
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import check_tiles as ct
import tile_pack
from earth_grid import GRID, tile_id
from earth_polar import POLAR_GRID
from earth_polar import tile_id as polar_id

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


def _write(worlds: Path, gi: int, gj: int, h: np.ndarray, lake: np.ndarray | None = None, pole: str = "", ice: np.ndarray | None = None, bake: int = 17) -> str:
    n = h.shape[0]
    masks = np.zeros((n, n, 4), dtype=np.uint8)
    if lake is not None:
        masks[..., 1] = lake
    tid = polar_id(pole, gi, gj) if pole else tile_id(gi, gj)
    meta = {"size": n, "packed": {"heightOffset": OFFSET, "heightStep": STEP}, "earth": {"bake": bake}}
    if ice is not None:
        meta["iceSize"] = ice.shape[0]
        (worlds / f"{tid}.ice.u8z").write_bytes(tile_pack.pack_planes(ice[..., None]))
    (worlds / f"{tid}.json").write_text(json.dumps(meta))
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


def test_polar_tiles_meet_their_own_maps_neighbours_and_do_not_wrap(tmp_path):
    h = np.full((3, 3), 1.0, dtype=np.float32)
    last = POLAR_GRID - 1
    for pole, i, j in (("n", 16, 17), ("n", 17, 17), ("n", 17, 18), ("s", 18, 17), ("n", 0, 5), ("n", last, 5)):
        _write(tmp_path, i, j, h, pole=pole)
    _write(tmp_path, 18, 17, h)  # a Mercator tile at a polar neighbour's place
    pairs = [(p["a"], p["b"]) for p in ct.edges(tmp_path)]
    assert pairs == [("earth_n_x16_y17", "earth_n_x17_y17"), ("earth_n_x17_y17", "earth_n_x17_y18")]


def _run(worlds, monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["check_tiles.py", "--worlds", str(worlds), "--edges"])
    return ct.main(), capsys.readouterr().out.splitlines()


def test_a_polar_gap_fails_the_check(tmp_path, monkeypatch, capsys):
    _write(tmp_path, 4, 4, np.full((3, 3), 1.0, dtype=np.float32), pole="s")
    _write(tmp_path, 4, 5, np.full((3, 3), 3.0, dtype=np.float32), pole="s")
    code, out = _run(tmp_path, monkeypatch, capsys)
    assert code == 1 and out[-1] == "1 pairs checked, worst difference 2.0000 m, 0 flips, 1 failing"


def test_ice_is_compared_where_both_tiles_have_it(tmp_path, monkeypatch, capsys):
    h = np.full((4, 4), 1.0, dtype=np.float32)
    a, b, c = (np.full((2, 2), v, dtype=np.uint8) for v in (200, 100, 100))
    a[:, 0] = 7  # not the shared column
    b[0, 0] = 190
    b[1, 0] = 0  # not mapped
    c[0] = [170, 30]  # b's last row is 190, 100
    _write(tmp_path, 1, 1, h, ice=a)
    _write(tmp_path, 2, 1, h, ice=b)
    _write(tmp_path, 3, 1, h)  # no ice file
    assert [p["iceDiff"] for p in ct.edges(tmp_path)] == [10, None]
    _write(tmp_path, 2, 2, h, ice=c)
    b[1] = [190, 100]
    _write(tmp_path, 2, 1, h, ice=b)
    code, out = _run(tmp_path, monkeypatch, capsys)
    assert code == 0 and out == [
        "  earth_x02_y01 | earth_x02_y02: ice differs by up to 70 codes",
        "3 pairs checked, worst difference 0.0000 m, 0 flips, 0 failing",
        "ice: 2 pairs compared, worst difference 70 codes, 1 over 64, 0 failing",
    ]


def test_ice_files_that_differ_by_more_than_the_edge_allows_fail(tmp_path, monkeypatch, capsys):
    h = np.full((4, 4), 1.0, dtype=np.float32)
    _write(tmp_path, 1, 1, h, ice=np.full((2, 2), 1, dtype=np.uint8), bake=18)
    _write(tmp_path, 2, 1, h, ice=np.full((2, 2), 128, dtype=np.uint8), bake=18)
    assert _run(tmp_path, monkeypatch, capsys)[0] == 0  # 127: a sharp edge of ice along the join
    _write(tmp_path, 2, 1, h, ice=np.full((2, 2), 129, dtype=np.uint8), bake=18)
    assert _run(tmp_path, monkeypatch, capsys) == (1, [
        "  earth_x01_y01 | earth_x02_y01: ice differs by up to 128 codes",
        "1 pairs checked, worst difference 0.0000 m, 0 flips, 0 failing",
        "ice: 1 pairs compared, worst difference 128 codes, 1 over 64, 1 failing",
    ])  # fmt: skip


def test_a_missing_ice_file_counts_as_no_ice(tmp_path, monkeypatch, capsys):
    h = np.full((4, 4), 1.0, dtype=np.float32)
    ice = np.full((2, 2), 200, dtype=np.uint8)
    _write(tmp_path, 1, 1, h, ice=ice, bake=18)
    _write(tmp_path, 2, 1, h, bake=18)  # no glacier, or a lost file
    _write(tmp_path, 3, 1, h, bake=18)  # nor here: nothing to compare
    _write(tmp_path, 1, 2, h, bake=17)  # older: it never had one
    assert _run(tmp_path, monkeypatch, capsys) == (0, [
        "  earth_x01_y01 | earth_x02_y01: ice differs by up to 199 codes (no ice file: earth_x02_y01)",
        "3 pairs checked, worst difference 0.0000 m, 0 flips, 0 failing",
        "ice: 1 pairs compared, worst difference 199 codes, 1 over 64, 0 failing",
    ])  # fmt: skip


def test_an_ice_file_the_json_names_and_is_not_there_fails_whatever_the_neighbour(tmp_path, monkeypatch, capsys):
    h = np.full((4, 4), 1.0, dtype=np.float32)
    _write(tmp_path, 1, 1, h, ice=np.ones((2, 2), dtype=np.uint8), bake=18)
    _write(tmp_path, 2, 1, h, bake=18)
    (tmp_path / "earth_x01_y01.ice.u8z").unlink()
    code, out = _run(tmp_path, monkeypatch, capsys)
    assert code == 1 and out[0] == (
        "  earth_x01_y01 | earth_x02_y01: ice differs by up to 0 codes (no ice file: earth_x01_y01, though its JSON names one, earth_x02_y01)"
    )
    assert out[-1] == "ice files missing, though the tile's JSON names one: earth_x01_y01"


def test_a_missing_ice_file_fails_for_a_tile_with_no_neighbour_too(tmp_path, monkeypatch, capsys):
    _write(tmp_path, 1, 1, np.full((4, 4), 1.0, dtype=np.float32), ice=np.ones((2, 2), dtype=np.uint8), bake=18)
    (tmp_path / "earth_x01_y01.ice.u8z").unlink()
    code, out = _run(tmp_path, monkeypatch, capsys)
    assert code == 1 and out[-1] == "ice files missing, though the tile's JSON names one: earth_x01_y01"


def test_the_report_is_as_before_without_ice_files(tmp_path, monkeypatch, capsys):
    edge = np.array([5.0, 1.5, -2.0, 7.0], dtype=np.float32)
    _pair(tmp_path, edge, edge)
    assert _run(tmp_path, monkeypatch, capsys) == (0, ["1 pairs checked, worst difference 0.0000 m, 0 flips, 0 failing"])
