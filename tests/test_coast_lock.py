"""The coast lock's last step: the patch has land exactly where its reference has (terragrok-ixf)."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

from coast_lock import LAND_CAP_M, LAND_STEP_M, SEA_CAP_M, SEA_STEP_M, keep_reference_coast  # noqa: E402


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


def test_what_it_raises_is_a_gentle_shore_not_a_wall():
    ref = _ref()
    out = keep_reference_coast(np.full_like(ref, -40.0), ref)
    island = out[14:27, 38:51]
    assert 0 < island.max() <= LAND_CAP_M
    # across the island it climbs a step a pixel, no more (the sea beside it is left as it was)
    rows = np.where((island[1:] > 0) & (island[:-1] > 0), np.abs(np.diff(island, axis=0)), 0.0)
    assert rows.max() <= LAND_STEP_M * 1.5
    flooded = keep_reference_coast(np.full_like(ref, 60.0), ref)
    assert -SEA_CAP_M <= flooded[ref <= 0].min() and flooded[ref <= 0].max() < 0


def test_a_tile_and_its_neighbour_agree_where_they_overlap():
    rng = np.random.default_rng(3)
    ref = rng.normal(0, 200, (48, 96)).astype(np.float32)
    elev = rng.normal(0, 200, (48, 96)).astype(np.float32)
    whole = keep_reference_coast(elev, ref)
    left = keep_reference_coast(elev[:, :64], ref[:, :64])
    right = keep_reference_coast(elev[:, 32:], ref[:, 32:])
    # away from each window's own edge by more than the shore's reach
    reach = int(max(LAND_CAP_M / LAND_STEP_M, SEA_CAP_M / SEA_STEP_M)) + 1
    assert np.array_equal(left[:, : 64 - reach], whole[:, : 64 - reach])
    assert np.array_equal(right[:, reach:], whole[:, 32 + reach :])
