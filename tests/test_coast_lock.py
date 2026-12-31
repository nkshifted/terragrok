"""The coast lock's last step: the patch has land exactly where its reference has (terragrok-ixf)."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

from coast_lock import (  # noqa: E402
    LAND_CAP_M,
    LAND_STEP_M,
    RELIEF_CAP_M,
    RELIEF_STEP_M,
    SEA_CAP_M,
    SEA_STEP_M,
    keep_reference_coast,
)


def _ref(n=64):
    ref = np.full((n, n), -2860.0, dtype=np.float32)
    ref[:, :20] = 300.0  # a mainland on the west side
    yy, xx = np.mgrid[:n, :n]
    ref[(yy - 20) ** 2 + (xx - 44) ** 2 <= 9] = 20.0  # a low island, 6 px across
    ref[40:43, :20] = -80.0  # a strait 3 px wide through the mainland
    return ref


def test_a_drowned_island_and_a_filled_strait_come_back():
    ref = _ref()
    # What the blurred lock made of it: the island under water, the strait dry
    elev = np.where(np.arange(64)[None, :] < 20, 250.0, -40.0).astype(np.float32) * np.ones((64, 1), np.float32)
    assert not (elev[20, 44] > 0) and elev[41, 10] > 0
    out = keep_reference_coast(elev, ref)
    assert np.array_equal(out > 0, ref > 0)


def test_ground_already_on_the_right_side_is_left_alone():
    ref = _ref()
    elev = np.where(ref > 0, 400.0, -900.0).astype(np.float32)
    assert np.array_equal(keep_reference_coast(elev, ref), elev)


def test_a_restored_island_is_a_hill_not_a_slab():
    ref = _ref()
    out = keep_reference_coast(np.full_like(ref, -40.0), ref)
    island = out[14:27, 38:51]
    # higher than a beach, no higher than the planet says, and no steeper than its step
    assert LAND_CAP_M < island.max() <= min(20.0, RELIEF_CAP_M)
    rows = np.where((island[1:] > 0) & (island[:-1] > 0), np.abs(np.diff(island, axis=0)), 0.0)
    assert rows.max() <= RELIEF_STEP_M * 1.5
    # its middle stands above its shore
    assert out[20, 44] > out[20, 41] > 0
    flooded = keep_reference_coast(np.full_like(ref, 60.0), ref)
    assert -SEA_CAP_M <= flooded[ref <= 0].min() and flooded[ref <= 0].max() < 0


def test_a_tall_island_is_limited_by_its_slope_and_the_cap():
    ref = np.full((96, 96), -2860.0, dtype=np.float32)
    yy, xx = np.mgrid[:96, :96]
    ref[(yy - 48) ** 2 + (xx - 48) ** 2 <= 30**2] = 5000.0
    out = keep_reference_coast(np.full_like(ref, -40.0), ref)
    assert out.max() <= RELIEF_CAP_M
    assert out[48, 48] > out[48, 30] > out[48, 20] > 0


def test_land_the_lock_kept_does_not_grow_a_hill():
    ref = _ref()
    # the mainland came through low but dry: it is not what this step is for
    elev = np.where(ref > 0, 30.0, -900.0).astype(np.float32)
    elev[(ref > 0) & (np.arange(64)[None, :] > 30)] = -40.0  # only the island is drowned
    out = keep_reference_coast(elev, ref)
    assert np.array_equal(out[:, :12], elev[:, :12])
    assert out[20, 44] > LAND_CAP_M


def test_a_tile_and_its_neighbour_agree_where_they_overlap():
    rng = np.random.default_rng(3)
    ref = rng.normal(0, 200, (48, 192)).astype(np.float32)
    elev = rng.normal(0, 200, (48, 192)).astype(np.float32)
    whole = keep_reference_coast(elev, ref)
    left = keep_reference_coast(elev[:, :128], ref[:, :128])
    right = keep_reference_coast(elev[:, 64:], ref[:, 64:])
    # away from each window's own edge by more than the shore's reach
    reach = int(max(RELIEF_CAP_M / RELIEF_STEP_M, SEA_CAP_M / SEA_STEP_M)) + 12
    assert reach < 64  # the margin a tile is synthesized with
    assert np.allclose(left[:, : 128 - reach], whole[:, : 128 - reach], atol=1e-3)
    assert np.allclose(right[:, reach:], whole[:, 64 + reach :], atol=1e-3)
