"""The GLO-90 reader (terragrok-8xn).

`copernicus90_tile` reads a GLO-90 tile (cached under out/earth_cache/copernicus/90m/) and
`FINE_BELOW_M` says where a footprint reads GLO-30 and where GLO-90.
"""

from __future__ import annotations

import numpy as np
from rasterio.transform import Affine

import earth_dateline as edl

# Where the footprint is under this many metres across, GLO-30 is read; otherwise GLO-90
FINE_BELOW_M = 50.0

COP90_URL = "https://copernicus-dem-90m.s3.amazonaws.com/{name}/{name}.tif"
COP90_DIR = edl.CACHE_DIR / "copernicus" / "90m"


def copernicus90_tile(lat_floor: int, lon_floor: int) -> tuple[np.ndarray, Affine] | None:
    """A GLO-90 tile's heights (metres, nodata as 0; read-only) and transform, or None where there
    is none. Cached on disk in out/earth_cache/copernicus/90m/, and in memory as GLO-30 is."""
    name = edl.copernicus_name(lat_floor, lon_floor).replace("_COG_10_", "_COG_30_")
    dest = COP90_DIR / f"{name}.tif"
    if not edl._fetch(COP90_URL.format(name=name), dest):
        return None
    return edl._read_tile(str(dest))
