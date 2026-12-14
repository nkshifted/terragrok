import json
import sys
from pathlib import Path

import numpy as np
import pytest
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import ground_pieces as gp


def test_chunk_round_trip_keeps_extremes_and_sea():
    h = np.array([[8848.75, -430.25, 0.0], [11191.75, -5191.75, 12.5]], dtype=np.float32)
    sea = np.array([[False, False, True], [False, False, False]])
    back_h, back_sea = gp.unpack_ground_chunk(gp.pack_ground_chunk(h, sea), 2, 3)
    assert np.array_equal(back_sea, sea)
    assert np.array_equal(back_h[~sea], h[~sea]) and back_h[0, 2] == 0.0


def test_all_sea_chunk_is_not_written_and_land_at_zero_is():
    z = np.zeros((2, 2), dtype=np.float32)
    assert gp.pack_ground_chunk(z, np.ones((2, 2), dtype=bool)) is None
    assert gp.pack_ground_chunk(z, np.zeros((2, 2), dtype=bool)) is not None


def test_refuses_a_height_off_the_grid_or_out_of_range():
    no = np.zeros((1, 1), dtype=bool)
    with pytest.raises(ValueError):
        gp.pack_ground_chunk(np.array([[0.1]], dtype=np.float32), no)
    with pytest.raises(ValueError):
        gp.pack_ground_chunk(np.array([[11192.0]], dtype=np.float32), no)


def _source(which, la, lo):
    """An 8 x 8 tile at 10N 20E: ocean in column 0, a low river in row 3 reaching it, land elsewhere."""
    if (la, lo) != (10, 20):
        return None
    h = np.full((8, 8), 100.0, dtype=np.float32)
    mask = np.zeros((8, 8), dtype=np.uint8)
    h[:, 0], mask[:, 0] = 0.0, 1
    h[3, 1:5], mask[3, 1:5] = 0.25, 3
    return h, mask, Affine(1 / 8, 0.0, 20.0, 0.0, -1 / 8, 11.0)


def test_cut_writes_chunks_an_entry_and_the_index(tmp_path):
    known = {(10, 20)}
    sub = gp.cut_ground(tmp_path, "90", floors=(10, 10, 19, 20), source=_source, known=known, chunk=4)
    name = "Copernicus_DSM_COG_30_N10_00_E020_00_DEM"
    assert set(sub["tiles"]) == {name}
    assert sub["asked"] == [[10, 10, 19, 20]]
    entry = sub["tiles"][name]
    assert entry["shape"] == [8, 8] and entry["chunks"] == [0, 1, 2, 3]
    blob = (tmp_path / "ground90" / name / "0_0.binz").read_bytes()
    h, sea = gp.unpack_ground_chunk(blob, 4, 4)
    assert sea[:, 0].all() and sea[3, 1:4].all() and not sea[0, 1]
    assert h[0, 1] == 100.0
    assert json.loads((tmp_path / "ground90" / "index.json").read_text()) == sub
    assert not (tmp_path / "index.json").exists()


def test_cut_resumes_without_reading_again(tmp_path):
    gp.cut_ground(tmp_path, "90", floors=(10, 10, 20, 20), source=_source, known={(10, 20)}, chunk=4)

    def boom(*a):
        raise AssertionError("read again")

    sub = gp.cut_ground(tmp_path, "90", floors=(10, 10, 20, 20), source=boom, known={(10, 20)}, chunk=4)
    assert len(sub["tiles"]) == 1


def test_sea_follows_a_bay_across_the_dateline():
    """A low river at the east edge of tile 179 E reaches ocean in the tile at -180 (the wrap), and no other low water does."""

    def src(which, la, lo):
        h = np.full((4, 4), 50.0, dtype=np.float32)
        mask = np.zeros((4, 4), dtype=np.uint8)
        if lo == 179:
            h[1, 2:], mask[1, 2:] = 0.0, 3
            h[3, :2], mask[3, :2] = 0.0, 3  # low water the ocean cannot reach
        if lo == -180:
            h[1, 0], mask[1, 0] = 0.0, 1
        return h, mask, Affine(0.25, 0.0, float(lo), 0.0, -0.25, la + 1.0)

    sea = gp.tile_sea("90", 10, 179, source=src)
    assert sea[1, 2:].all() and not sea[3].any() and sea.sum() == 2


def test_interrupted_forced_recut_leaves_no_entry(tmp_path):
    gp.cut_ground(tmp_path, "90", floors=(10, 10, 20, 20), source=_source, known={(10, 20)}, chunk=4)

    def fails(*a):
        raise RuntimeError("interrupted")

    with pytest.raises(RuntimeError):
        gp.cut_ground(tmp_path, "90", floors=(10, 10, 20, 20), force=True, source=fails, known={(10, 20)}, chunk=4)
    assert not list((tmp_path / "ground90" / ".entries").glob("*.json"))
