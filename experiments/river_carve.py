"""Cut river channels into ground along courses that are already decided.

The hydrology solver (export_viewer_worlds.solve_physical_hydrology) decides where a tile's
rivers run and carves them in one go, from that tile's ground alone, so two tiles can disagree
about a river they share. Here the two jobs are apart: the caller brings each river's course,
water height and width, and this module only cuts the bed and banks. Everything is a function
of a pixel's nearest river point, so two overlapping windows onto the same ground and the same
rivers are cut identically where they overlap, as long as each sees the rivers within
`reach_px` of the overlap.

Pure numpy / scipy: no world-specific data in here.
"""

from __future__ import annotations

import numpy as np
from scipy.ndimage import distance_transform_edt

RASTER_STEP_PX = 0.5  # a course is stamped at this spacing, so no pixel along it is skipped


def bank_width_m(width_m: np.ndarray | float, cell_m: float) -> np.ndarray | float:
    """How far from the centre line the cut reaches: the bed and the graded bank beyond it."""
    return np.maximum(np.asarray(width_m) * 0.95, np.asarray(width_m) * 0.52 + cell_m * 1.4)


def reach_px(max_width_m: float, cell_m: float) -> int:
    """Pixels from a river's centre line beyond which the ground is untouched."""
    return int(np.ceil(float(bank_width_m(max_width_m, cell_m)) / cell_m)) + 1


def carve_channels(
    ground: np.ndarray,
    courses: list[tuple[np.ndarray, np.ndarray, np.ndarray]],
    cell_m: float,
    blocked: np.ndarray | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Cut `courses` into `ground`.

    A course is (rc, water_y, width_m): pixel (row, col) positions along it, the water surface
    there, and the channel's width in world metres. Where courses overlap the later one wins,
    so pass them smallest first. `blocked` pixels (lakes) are left alone.

    Returns (carved ground, wetness 0..1 for the river mask).
    """
    ny, nx = ground.shape
    on = np.zeros((ny, nx), dtype=bool)
    wy_r = np.zeros((ny, nx), dtype=np.float32)
    w_r = np.zeros((ny, nx), dtype=np.float32)
    for rc, water_y, width_m in courses:
        if len(rc) < 2:
            continue
        # Stamped segment by segment, each from its own two points: spacing the stamps along the
        # whole course would let a part a window cannot see (which differs between windows) move
        # every stamp, and so the cut, where both windows see the river
        seg = np.hypot(np.diff(rc[:, 0]), np.diff(rc[:, 1]))
        if seg.sum() <= 0.0:
            continue
        k = np.maximum(1, np.ceil(seg / RASTER_STEP_PX)).astype(np.int64)
        i = np.append(np.repeat(np.arange(len(seg)), k), len(seg) - 1)
        f = np.append((np.arange(int(k.sum())) - np.repeat(np.cumsum(k) - k, k)) / np.repeat(k, k), 1.0)

        def along(a: np.ndarray) -> np.ndarray:
            a = np.asarray(a, dtype=np.float64)
            with np.errstate(invalid="ignore"):
                return a[i] + f * (a[i + 1] - a[i])

        wy_s = along(water_y)
        # Halves round up, the same way in every tile. np.rint rounds them to even, and tiles
        # are N - 1 (odd) pixels apart, so a stamp on a half pixel went opposite ways in two
        # neighbours; the margin keeps float noise near a half from splitting them too
        ir = np.floor(along(rc[:, 0]) + (0.5 + 1e-6)).astype(np.int64)
        ic = np.floor(along(rc[:, 1]) + (0.5 + 1e-6)).astype(np.int64)
        ok = (ir >= 0) & (ir < ny) & (ic >= 0) & (ic < nx) & np.isfinite(wy_s)
        if not ok.any():
            continue
        on[ir[ok], ic[ok]] = True
        wy_r[ir[ok], ic[ok]] = wy_s[ok]
        w_r[ir[ok], ic[ok]] = along(width_m)[ok]

    carved = ground.astype(np.float32, copy=True)
    wet = np.zeros((ny, nx), dtype=np.float32)
    if not on.any():
        return carved, wet

    dist, (near_r, near_c) = distance_transform_edt(~on, return_indices=True)
    cd = (dist * cell_m).astype(np.float32)
    cwy = wy_r[near_r, near_c]
    cw = w_r[near_r, near_c]
    half_w = cw * 0.52
    bank_w = bank_width_m(cw, cell_m)
    valid = cd < bank_w
    if blocked is not None:
        valid &= ~blocked

    # The same shallow bed and graded bank the solver cuts (ankle to waist deep)
    bed_depth = 0.45 + np.minimum(cw * 0.025, 0.70)
    in_chan = cd <= half_w
    chan_prof = np.clip(1.0 - (cd / np.maximum(half_w, 0.5)) ** 2, 0.0, 1.0)
    floor_h = cwy - bed_depth * (0.35 + 0.65 * chan_prof)
    t_bank = np.clip((cd - half_w) / np.maximum(bank_w - half_w, 0.5), 0.0, 1.0)
    blend = t_bank * t_bank * (3.0 - 2.0 * t_bank)
    # The bank rises through the water surface at the channel's edge to meet solid ground
    bank_h = (cwy - bed_depth * 0.35) * (1.0 - blend) + np.maximum(carved, cwy + 0.25) * blend
    desired = np.where(in_chan, floor_h, bank_h)
    carved = np.where(valid, np.minimum(carved, desired), carved).astype(np.float32)
    wet = np.where(valid, np.clip(1.0 - cd / np.maximum(cw * 0.72, cell_m * 1.1), 0.0, 1.0), 0.0).astype(np.float32)
    return carved, wet
