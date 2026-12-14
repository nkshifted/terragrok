import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import depth_pieces as dp


def test_land_takes_the_nearest_sea_within_reach():
    z = np.array([[-50, 10, 20, 30, 40, 50, -9]], dtype=np.int16)
    got = dp.fill_land(z, reach=2)
    assert got.tolist() == [[-50, -50, -50, -1, -9, -9, -9]]


def test_sea_is_left_alone_and_a_cell_at_zero_counts_as_land():
    z = np.array([[-1, -3000, 0]], dtype=np.int16)
    assert dp.fill_land(z, reach=4).tolist() == [[-1, -3000, -3000]]


def _world(rows=16, cols=32, seed=3):
    rng = np.random.default_rng(seed)
    return rng.integers(-40, 30, size=(rows, cols)).astype(np.int16)


def test_a_band_is_filled_as_the_whole_grid_would_be_with_the_wrap():
    """Each land cell takes the value of a nearest sea cell on the whole wrapped grid (any of them,
    where several are equally near), or -1 when none is within reach."""
    raw = _world()
    sea_r, sea_c = np.nonzero(raw <= -1)

    def read(a, b):
        return raw[a:b]

    for r0, r1 in ((0, 8), (8, 16), (4, 12)):
        got = dp.filled_band(read, r0, r1, rows=16, cols=32, reach=2)
        for r in range(r0, r1):
            for c in range(32):
                if raw[r, c] <= -1:
                    assert got[r - r0, c] == raw[r, c]
                    continue
                dc = np.abs(sea_c - c)
                d2 = (sea_r - r) ** 2 + np.minimum(dc, 32 - dc) ** 2
                near = d2 == d2.min()
                allowed = set(raw[sea_r[near], sea_c[near]].tolist()) if d2.min() <= 4 else {-1}
                assert int(got[r - r0, c]) in allowed


def test_cut_writes_only_chunks_with_depth_and_resumes(tmp_path):
    raw = np.full((16, 32), 500, dtype=np.int16)
    raw[2, 3] = -80

    def read(a, b):
        return raw[a:b]

    ix = dp.cut_depth(tmp_path, read=read, rows=16, cols=32, chunk=4, band_rows=8, reach=2)
    assert ix["bands"] == [0, 1] and ix["chunks"] == [0, 1, 8]  # the cell and the cells within 2 of it: (2, 5) and (4, 3) too
    block = dp.unpack_depth_chunk((tmp_path / "depth" / "0_0.binz").read_bytes(), 4, 4)
    assert block[2, 3] == -80 and block[2, 2] == -80 and block[0, 0] == -1

    def boom(a, b):
        raise AssertionError("read again")

    assert dp.cut_depth(tmp_path, read=boom, rows=16, cols=32, chunk=4, band_rows=8, reach=2) == ix


def test_a_recut_removes_the_chunks_it_no_longer_has(tmp_path):
    raw = np.full((16, 32), 500, dtype=np.int16)
    raw[2, 3] = -80

    def read(a, b):
        return raw[a:b]

    dp.cut_depth(tmp_path, read=read, rows=16, cols=32, chunk=4, band_rows=8, reach=2)
    assert (tmp_path / "depth" / "0_1.binz").exists()
    raw[2, 3] = 500  # the sea is gone, so chunks 0, 1 and 8 empty
    (tmp_path / "depth" / ".bands" / "0.json").unlink()
    ix = dp.cut_depth(tmp_path, read=read, rows=16, cols=32, chunk=4, band_rows=8, reach=2)
    assert ix["chunks"] == []
    assert not list((tmp_path / "depth").glob("*.binz"))
