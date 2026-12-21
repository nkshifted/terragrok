"""The Earth world's polar maps: one polar stereographic tile map per pole.

Web Mercator cannot reach the poles, so each pole gets its own flat map, a POLAR_GRID x POLAR_GRID
square of tiles centred on the pole (the pole is the centre of tile POLE_TILE, POLE_TILE). The
projection is spherical stereographic on a sphere of the Mercator circumference, so it is conformal
like Mercator. Its scale is matched to Mercator at SWITCH_LAT_DEG: a world unit is the same real
ground length on both maps there, so the explorer's switch between them does not jump in scale.

Orientation: at longitude 0 a polar map is oriented like Mercator (east = +x, north = -z). With r in
world units from the pole, north map: x = r sin(lon), z = r cos(lon); south map: x = r sin(lon),
z = -r cos(lon). Tile index i grows with +x and j with +z.

Works on plain floats and numpy arrays alike.
"""

from __future__ import annotations

import math

import numpy as np

from earth_grid import EARTH_CIRCUMFERENCE_M, GRID, TILE_PX, WORLD_SPAN_M

POLAR_GRID = 35
POLE_TILE = 17
SWITCH_LAT_DEG = 83.0
SWITCH_MARGIN_DEG = 0.05

R_M = EARTH_CIRCUMFERENCE_M / (2.0 * math.pi)
_MERC_GROUND_M_PER_UNIT_AT_SWITCH = (
    EARTH_CIRCUMFERENCE_M * math.cos(math.radians(SWITCH_LAT_DEG)) / (GRID * WORLD_SPAN_M)
)
# Projected metres per world unit, so that ground metres per unit equals Mercator's at the switch.
PROJ_M_PER_UNIT = _MERC_GROUND_M_PER_UNIT_AT_SWITCH * 2.0 / (1.0 + math.sin(math.radians(SWITCH_LAT_DEG)))


def _south_sign(pole: str) -> float:
    if pole not in ("n", "s"):
        raise ValueError(f"pole must be 'n' or 's', not {pole!r}")
    return -1.0 if pole == "s" else 1.0


def lonlat_to_xz(pole: str, lon, lat):
    """(lon, lat) in degrees -> (x, z) in world units from the pole."""
    s = _south_sign(pole)
    lam = np.radians(lon)
    phi = np.radians(np.abs(lat))
    r = 2.0 * R_M * np.tan(math.pi / 4.0 - phi / 2.0) / PROJ_M_PER_UNIT
    return r * np.sin(lam), s * r * np.cos(lam)


def xz_to_lonlat(pole: str, x, z):
    """(x, z) world units from the pole -> (lon, lat) in degrees. The pole itself gives lon 0."""
    s = _south_sign(pole)
    r = np.hypot(x, z)
    lon = np.degrees(np.arctan2(x, s * z))
    lon = np.where(r == 0.0, 0.0, lon)
    lat = np.degrees(math.pi / 2.0 - 2.0 * np.arctan(r * PROJ_M_PER_UNIT / (2.0 * R_M)))
    lat = s * lat
    if np.ndim(lon) == 0:
        return float(lon), float(lat)
    return lon, lat


def ground_m_per_unit(lat):
    """True ground metres per world unit on a polar map at this latitude (either hemisphere)."""
    return PROJ_M_PER_UNIT * (1.0 + np.sin(np.radians(np.abs(lat)))) / 2.0


def tile_id(pole: str, i: int, j: int) -> str:
    _south_sign(pole)
    return f"earth_{pole}_x{int(i):02d}_y{int(j):02d}"


def tile_at(pole: str, lon, lat) -> tuple[int, int]:
    """The tile holding a place. May fall outside 0..POLAR_GRID-1 (not clamped)."""
    x, z = lonlat_to_xz(pole, lon, lat)
    return (
        int(math.floor(float(x) / WORLD_SPAN_M + POLE_TILE + 0.5)),
        int(math.floor(float(z) / WORLD_SPAN_M + POLE_TILE + 0.5)),
    )


def node_xz(i_or_j: int, k: float, n: int = TILE_PX) -> float:
    """World coordinate, relative to the pole, of sample `k` of tile index `i_or_j` along one axis.

    Node-registered like Mercator: samples 0 and n-1 sit half a tile either side of the tile centre,
    so neighbours share their edge samples. The pole tile's centre is at 0.
    """
    return (i_or_j - POLE_TILE - 0.5 + k / (n - 1)) * WORLD_SPAN_M


def north_angle(pole: str, x, z):
    """Radians from the map's -z axis to true north at (x, z), measured from -z towards +x.

    Compass-style: positive turns clockwise seen from above (from -z towards +x). On the north map
    true north points at the pole, so the angle is -lon; on the south map it points away from the
    pole, so the angle is +lon. 0 at lon 0 on both; at the pole itself returns 0.
    """
    s = _south_sign(pole)
    r = np.hypot(x, z)
    safe = np.where(r == 0.0, 1.0, r)
    nx, nz = (-x / safe, -z / safe) if s > 0 else (x / safe, z / safe)
    ang = np.where(r == 0.0, 0.0, np.arctan2(nx, -nz))
    return float(ang) if np.ndim(ang) == 0 else ang
