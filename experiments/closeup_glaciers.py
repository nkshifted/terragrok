"""Mapped glaciers in a close-up (terragrok-9g0): the ice, and what it does to the rivers.

viewer/src/closeupBake/glaciers.js does the same, bit for bit: change both. The shares come from
earth_glaciers.Shares here and from the pieces closeup_pieces.cut_glaciers makes of them there.
"""

from __future__ import annotations

from collections.abc import Callable

import numpy as np

import det_math
from earth_glaciers import CELLS, COLS, Shares

ICE_PX = 1024  # the ice file's cells a side, as the map's tiles
ICY = 0.5  # a pixel at least this much ice has no river (earth_hydro.RIVER_MAX_ICE)
EDGE_STEPS = 16  # steps along a river's piece that leaves the ice, to find the edge


def window_share(u: np.ndarray, v: np.ndarray, shares: Shares) -> np.ndarray | None:
    """The glacier share (0..1, float32) at Mercator columns u by rows v, or None when no block with ice
    is near. Bilinear between the lattice's cell centres; where a pixel is wider than a cell, the mean
    of 3 x 3 such reads at the middles of its thirds.

    In full, for porting, all in float64: a column's cell is u * COLS - 0.5, a row's (merc_lat(v) + 90) *
    CELLS - 0.5; the reads of a pixel are added row offset by row offset, column offsets within; each is
    top * (1 - fy) + foot * fy, with top = a * (1 - fx) + b * fx of the row's two cells; then the sum is
    divided by 255 times the number of reads."""
    du, dv = float(u[1] - u[0]), float(v[1] - v[0])
    thirds = (-1, 0, 1) if du * COLS > 1.0 else (0,)
    xs = [(u + d * (du / 3.0)) * COLS - 0.5 for d in thirds]
    ys = [(det_math.merc_lat(v + d * (dv / 3.0)) + 90.0) * CELLS - 0.5 for d in thirds]
    c0, c1 = int(np.floor(min(x.min() for x in xs))), int(np.floor(max(x.max() for x in xs))) + 1
    r0, r1 = int(np.floor(min(y.min() for y in ys))), int(np.floor(max(y.max() for y in ys))) + 1
    cells = shares.window(r0, r1, c0, c1)
    if cells is None:
        return None
    total = np.zeros((len(v), len(u)))
    for y in ys:
        r = np.floor(y)
        fy, r = (y - r)[:, None], r.astype(np.int64) - r0
        for x in xs:
            c = np.floor(x)
            fx, c = x - c, c.astype(np.int64) - c0
            top = cells[r][:, c] * (1.0 - fx) + cells[r][:, c + 1] * fx
            foot = cells[r + 1][:, c] * (1.0 - fx) + cells[r + 1][:, c + 1] * fx
            total += top * (1.0 - fy) + foot * fy
    return (total / (255.0 * len(xs) * len(ys))).astype(np.float32)


def glacier_share(u: np.ndarray, v: np.ndarray, land: np.ndarray, lake: np.ndarray, ice, shares: Shares) -> np.ndarray | None:
    """window_share, 0 on the sea, on real lakes and where BedMachine (`ice`, an IceSample or None) covers
    the ground, as earth_bake.glacier_on_tile. None when nothing is left."""
    share = window_share(u, v, shares)
    if share is None:
        return None
    free = land.astype(bool) & ~lake.astype(bool)
    if ice is not None:
        free &= ~(np.nan_to_num(ice.cover, nan=0.0) >= 0.5)
    share = np.where(free, share, np.float32(0.0))
    return share if share.any() else None


def ice_codes(share: np.ndarray, cover: np.ndarray | None, frac: np.ndarray | None) -> np.ndarray | None:
    """The ice file's codes for a window without its margin, as earth_bake.ice_codes: 1 (none) to 255 (all
    ice), each the mean of k x k pixels. `cover` and `frac` are BedMachine's, finite. None when the window has no
    glacier (it can lie in the margin)."""
    if not share.any():
        return None
    s = share.astype(np.float64)
    if cover is not None:
        s = np.where(cover >= 0.5, frac.astype(np.float64), s)
    k = share.shape[0] // min(ICE_PX, share.shape[0] // 2)
    total = np.zeros((s.shape[0] // k, s.shape[1] // k))
    for r in range(k):  # added in this order, for the browser's sake
        for c in range(k):
            total += s[r::k, c::k]
    return (1 + np.rint(np.clip(total / (k * k), 0.0, 1.0) * 254.0)).astype(np.uint8)


OnIce = Callable[[np.ndarray], np.ndarray]


def on_ice(share: np.ndarray, margin: int) -> OnIce:
    """points -> bool: which window pixels (x, y), one a row, lie on ice. `share` has `margin` more
    pixels on every side than the window; beyond them nothing does."""
    icy = share >= ICY
    ny, nx = icy.shape

    def at(p: np.ndarray) -> np.ndarray:
        c = np.floor(p[:, 0] + 0.5) + margin
        r = np.floor(p[:, 1] + 0.5) + margin
        inside = (c >= 0) & (c < nx) & (r >= 0) & (r < ny)
        out = np.zeros(len(p), dtype=bool)
        out[inside] = icy[r[inside].astype(np.int64), c[inside].astype(np.int64)]
        return out

    return at


def leaves_ice(p: np.ndarray, on: OnIce) -> np.ndarray | None:
    """Where a reach (its vertices `p`, the first on ice) comes off the ice for good: the first of
    EDGE_STEPS steps past its last vertex on ice that is off it. None when it ends on ice."""
    k = int(np.nonzero(on(p))[0][-1])
    if k == len(p) - 1:
        return None
    a, b = p[k], p[k + 1]
    for i in range(1, EDGE_STEPS):
        q = a + (b - a) * (i / EDGE_STEPS)
        if not on(q[None])[0]:
            return q
    return b


def clear_ice(
    elev: np.ndarray, carved: np.ndarray, river: np.ndarray, lake: np.ndarray, rivers: list[dict], share: np.ndarray, span: float
) -> tuple[np.ndarray, np.ndarray, list[dict]]:
    """(carved, river, rivers) with no riverbed, river water or river line on the ice: the ground is `elev`,
    what the solver was given, again. All of the window without its margin. A line that crosses the ice
    is cut into the pieces beside it. Lakes the solver keeps on the ice stay."""
    dry = (share >= ICY) & (lake == 0)
    if not dry.any():
        return carved, river, rivers
    n = elev.shape[0]
    out = []
    for r in rivers:
        run: list = []
        runs = [run]
        for pt in r["points"]:
            c, w = (int(min(max(np.floor((q / span + 0.5) * (n - 1) + 0.5), 0), n - 1)) for q in pt[:2])
            if dry[w, c]:
                run = []
                runs.append(run)
            else:
                run.append(pt)
        out += [{**r, "points": run} for run in runs if len(run) >= 2]
    return np.where(dry, elev, carved).astype(np.float32), np.where(dry, 0, river).astype(river.dtype), out
