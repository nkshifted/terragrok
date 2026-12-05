"""The Earth world's tile grid: a Web Mercator square cut into GRID x GRID tiles (no numpy).

Earth is a special, pre-baked planet (see earth_bake.py). Its flat map is the Mercator square:
`u` runs 0..1 eastwards from 180 W, `v` runs 0..1 southwards from 85.05 N. Tile (gi, gj) is the
square [gi, gi+1] x [gj, gj+1] / GRID, so `gj` grows southwards like every other tile index in
this repo. Mercator keeps local shapes true at every latitude; what varies is the scale: one
pixel is `equator_m_per_px * cos(lat)` of real ground.
"""

from __future__ import annotations

import math

GRID = 80
TILE_PX = 2048
WORLD_SPAN_M = 4800.0
EARTH_CIRCUMFERENCE_M = 40_075_017.0
MAX_LAT_DEG = math.degrees(math.atan(math.sinh(math.pi)))  # 85.0511


def tile_id(gi: int, gj: int) -> str:
    return f"earth_x{int(gi) % GRID:02d}_y{int(gj):02d}"


def merc_to_lonlat(u: float, v: float) -> tuple[float, float]:
    """Mercator square position -> (lon, lat) in degrees."""
    return u * 360.0 - 180.0, math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * v))))


def lonlat_to_merc(lon_deg: float, lat_deg: float) -> tuple[float, float]:
    lat = math.radians(max(-MAX_LAT_DEG, min(MAX_LAT_DEG, lat_deg)))
    u = ((lon_deg + 180.0) / 360.0) % 1.0
    v = 0.5 - math.log(math.tan(math.pi / 4.0 + lat / 2.0)) / (2.0 * math.pi)
    return u, v


def tile_at(lon_deg: float, lat_deg: float) -> tuple[int, int]:
    """The tile holding a place."""
    u, v = lonlat_to_merc(lon_deg, lat_deg)
    return min(GRID - 1, int(u * GRID)), min(GRID - 1, max(0, int(v * GRID)))


def tile_centre_lonlat(gi: int, gj: int) -> tuple[float, float]:
    return merc_to_lonlat((gi + 0.5) / GRID, (gj + 0.5) / GRID)


def node_merc(g: int, k: float, n: int = TILE_PX) -> float:
    """Mercator coordinate of sample `k` of tile index `g` along one axis.

    Tiles are node-registered: samples 0 and n-1 sit on the tile's edges, so neighbouring tiles
    share their edge samples exactly. `k` may run outside 0..n-1 (the bake margin).
    """
    return (g + k / (n - 1)) / GRID


def equator_m_per_px(n: int = TILE_PX) -> float:
    return EARTH_CIRCUMFERENCE_M / (GRID * (n - 1))
