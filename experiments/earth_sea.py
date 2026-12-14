"""Decide land or sea once per source pixel of a Copernicus elevation tile.

A pixel is sea when it is open ocean, or when it is low water (a lake, river or flooded flat at
or below sea level) that is connected to open ocean. Connection is followed by 8-neighbours and
across the tile edges, so a bay that crosses from one 1 x 1 degree tile into the next is not cut
in two. Pure array code, no I/O: the cutter feeds it each tile with its eight neighbours.

  water_classes(heights_q, mask)  ->  (ocean, low) per pixel of one tile
  prepared_sea(block)             ->  the centre tile's sea, judged with its neighbours
"""

from __future__ import annotations

import numpy as np
from scipy import ndimage

# Metres. Water-mask pixels (lake, river) at or below this are treated as sea level, not as a lake
# in the land; higher ones are real inland water and stay land for this rule.
LOW_WATER_M = 0.5


def water_classes(heights_q: np.ndarray, mask: np.ndarray | None) -> tuple[np.ndarray, np.ndarray]:
    """Return `(ocean, low)` booleans for one tile.

    With a water mask, ocean is mask value 1 and low is inland water (mask 2 or more) at sea level.
    Without one the tile has no inland water to tell apart, so ocean is simply height zero.
    """
    if mask is None:
        return heights_q == 0, np.zeros(heights_q.shape, dtype=bool)
    return mask == 1, (mask >= 2) & (heights_q <= LOW_WATER_M)


def _fit(plane: np.ndarray, shape: tuple[int, int]) -> np.ndarray:
    """Resample a neighbour's boolean plane to the centre's pixel size by nearest pixel."""
    h, w = plane.shape
    H, W = shape
    if (h, w) == (H, W):
        return plane
    rows = ((np.arange(H) + 0.5) * h / H).astype(int)
    cols = ((np.arange(W) + 0.5) * w / W).astype(int)
    return plane[np.ix_(rows, cols)]


def prepared_sea(block: dict[tuple[int, int], tuple[np.ndarray, np.ndarray] | None]) -> np.ndarray:
    """Return the centre tile's sea, as a bool array of the centre's shape.

    `block` maps `(d_row, d_col)` in -1..1 to a tile's `(ocean, low)`; `(0, 0)` is the centre and
    `d_row = -1` is the tile to the north. `None` means there is no tile there (open ocean, so all
    ocean); a missing key means beyond the pole, where there is no water at all.
    """
    H, W = block[(0, 0)][0].shape
    wet = np.zeros((3 * H, 3 * W), dtype=bool)
    ocean_all = np.zeros((3 * H, 3 * W), dtype=bool)
    for (dr, dc), tile in block.items():
        rs, cs = slice((dr + 1) * H, (dr + 2) * H), slice((dc + 1) * W, (dc + 2) * W)
        if tile is None:
            ocean_all[rs, cs] = wet[rs, cs] = True
            continue
        ocean, low = _fit(tile[0], (H, W)), _fit(tile[1], (H, W))
        ocean_all[rs, cs] = ocean
        wet[rs, cs] = ocean | low
    groups, _ = ndimage.label(wet, structure=np.ones((3, 3)))
    sea_groups = np.unique(groups[ocean_all & wet])
    sea = np.isin(groups, sea_groups[sea_groups > 0])
    return sea[H : 2 * H, W : 2 * W]
