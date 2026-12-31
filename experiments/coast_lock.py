"""
The last step of Stage 2's coast lock: land exactly where the reference has land.

The lock itself (fuse_laplacian_coastline in stage2_server.py) pulls the model's terrain toward
the planet's reference after blurring that reference by 2.5 to 7.5 pixels. A blur cannot hold a
shape narrower than itself, and here it is lopsided as well: the sea beside the planet's land is
deep (clipped to -320 m) where a low island is a few tens of metres, so the blurred sea outweighs
the island. Islands of a few hundred pixels were drowned whole, narrow straits filled in and
narrow necks cut (terragrok-ixf: every one of 16 small islands in the test patch, 57% of its
narrow water, 71% of its thin land).

keep_reference_coast puts those back. Ground the lock left on the wrong side of sea level is
moved just across it, onto a gentle shore that rises (or deepens) a step a pixel from the
reference's waterline. Ground already on the right side is not touched, so mainland coasts keep
the slopes the lock gave them.

Land that was drowned has no terrain of the model's to show, and on the shore alone it stood
as a slab two metres high. So where land was drowned it is also given a hill: it climbs from
its waterline at RELIEF_STEP_M a pixel towards the height the planet gives it there, no higher
than RELIEF_CAP_M. The surface detail that follows roughens it like any other ground.

It reads only what is near each pixel (no further than the hill's reach, well inside the margin
a tile is synthesized with), so two tiles of a chart agree where they overlap.
"""
from __future__ import annotations

import numpy as np
from scipy.ndimage import distance_transform_edt, gaussian_filter

# Homes made since this step record COAST_LOCK_VERSION in planetOrigin.coastLock, and every
# later tile of their chart is made the same way; a chart without it keeps the lock as it was,
# so a new tile's shore meets its older neighbour's.
COAST_LOCK_VERSION = 2

# The shore it builds, in the DEM metres the lock works in (Stage 1 land starts at 15 m)
LAND_STEP_M = 3.0
LAND_CAP_M = 15.0
SEA_STEP_M = 6.0
SEA_CAP_M = 60.0
# The hill a drowned island or neck is given: about 25 degrees at a home's usual vertical scale
RELIEF_STEP_M = 16.0
RELIEF_CAP_M = 320.0


def keep_reference_coast(elev: np.ndarray, ref_up: np.ndarray) -> np.ndarray:
    """`elev` with land where `ref_up` > 0 and sea elsewhere; both in DEM metres, same shape."""
    ref_land = ref_up > 0.0
    out = elev.astype(np.float32, copy=True)
    if ref_land.all() or not ref_land.any():
        # No waterline in the window to measure from: the whole of it is one or the other
        floor = np.float32(LAND_CAP_M if ref_land.all() else -SEA_CAP_M)
        return np.maximum(out, floor) if ref_land.all() else np.minimum(out, floor)
    inland = distance_transform_edt(ref_land).astype(np.float32)  # pixels to the nearest sea
    offshore = distance_transform_edt(~ref_land).astype(np.float32)
    floor = np.minimum(inland * LAND_STEP_M, LAND_CAP_M)
    ceiling = -np.minimum(offshore * SEA_STEP_M, SEA_CAP_M)
    drowned = ref_land & (out <= 0.0)
    if drowned.any():
        hill = np.minimum(inland * RELIEF_STEP_M, np.clip(ref_up, 0.0, RELIEF_CAP_M)).astype(np.float32)
        hill = gaussian_filter(hill, sigma=1.0, mode="nearest")
        # Only where land was drowned, fading out over a few pixels into land that was not
        share = np.clip(gaussian_filter(drowned.astype(np.float32), sigma=2.0, mode="nearest") * 2.0, 0.0, 1.0)
        floor = np.maximum(floor, share * hill)
    return np.where(ref_land, np.maximum(out, floor), np.minimum(out, ceiling)).astype(np.float32)
