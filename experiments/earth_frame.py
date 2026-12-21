"""Where a map tile's pixels lie on the globe: the one thing the Earth map bake asks of a tile's map.

A tile is baked from data indexed by longitude and latitude (ground, climate, ice, lakes, rivers).
Everything the bake needs to know about the tile's map is behind a TileFrame:

  lonlat(n, margin)       the (lon, lat) of every padded sample, one pair per pixel
  footprint_m(n, lat2d)   the real ground metres a pixel spans (what a ground sample averages over)
  bounds(n, margin)       the padded tile's lon/lat box, for finding the lakes and rivers on it
  to_px(lonlat, n, margin) lon/lat points into the padded tile's pixels
  detail_origin_px        where the tile sits on its map's detail lattice (the surface refinement)
  ice / relief            BedMachine's answer at the samples and the relief factor it implies

Samples are node-registered (samples 0 and n-1 lie on the tile's edges), rows run top to bottom
and `margin` extra samples pad every side. Nothing assumes that longitude follows columns and
latitude rows: a polar stereographic tile gives every pixel its own pair, and a tile holding a pole
spans every longitude (its bounds are then the whole range, to +-90).

MercatorFrame is the Web Mercator grid of earth_grid.py; its arithmetic is the bake's from before
frames existed, so Mercator tiles bake byte-identically.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import Protocol

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

import earth_ice  # noqa: E402
from earth_grid import GRID, equator_m_per_px, merc_to_lonlat, node_merc, tile_centre_lonlat, tile_id  # noqa: E402


class TileFrame(Protocol):
    id: str  # the tile's world id, which names its files
    climate_key: str  # the stem of its climate cache file
    grid: int  # tiles a side of the map it belongs to

    def lonlat(self, n: int, margin: int) -> tuple[np.ndarray, np.ndarray]:
        """(lon2d, lat2d) in degrees, float64, shape (n + 2 margin,) * 2, rows top to bottom."""
        ...

    def footprint_m(self, n: int, lat2d: np.ndarray) -> np.ndarray:
        """Real ground metres across each pixel of `lat2d` (as lonlat returned it for n)."""
        ...

    def bounds(self, n: int, margin: int) -> tuple[float, float, float, float]:
        """(west, south, east, north) degrees holding the padded tile. West may be below -180 or
        east above 180 at the 180 degree join; a tile holding a pole gives every longitude and +-90."""
        ...

    def to_px(self, lonlat: np.ndarray, n: int, margin: int) -> np.ndarray:
        """(k, 2) lon/lat points -> (k, 2) (x, y) in the padded tile's pixels, by position: a point
        just across a join of the map is placed beside the tile, not a map's width away."""
        ...

    def detail_origin_px(self, n: int, margin: int) -> tuple[float, float]:
        """Pixel (x, y) of the padded tile's first sample on its map's own pixel lattice."""
        ...

    def ice(self, n: int, margin: int, grids: list[earth_ice.IceGrid] | None = None) -> earth_ice.IceSample | None:
        """BedMachine at the padded samples (earth_ice.ice_at_lonlat), or None where it speaks for none."""
        ...

    def relief(self, ice: earth_ice.IceSample | None, n: int, margin: int, v_scale: float) -> np.ndarray | None:
        """earth_ice.relief_factor at the padded samples, or None (a factor of 1) without ice."""
        ...

    def relief_at(self, lon: float, lat: float, v_scale: float) -> float:
        """The relief factor at one point, as the pixel there gets it (a lake's level takes it)."""
        ...

    def centre_lonlat(self) -> tuple[float, float]: ...

    def real_m_per_px(self, n: int) -> float:
        """Real metres a pixel spans at the tile's centre (the tile's subtitle and meta)."""
        ...

    def meta_ids(self) -> dict:
        """The keys that place the tile on its map, for its meta's "earth" block."""
        ...


def _to_uv(lonlat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(lon, lat) -> Mercator (u, v); u is not wrapped."""
    u = (lonlat[:, 0].astype(np.float64) + 180.0) / 360.0
    lat = np.radians(np.clip(lonlat[:, 1].astype(np.float64), -85.0, 85.0))
    return u, 0.5 - np.log(np.tan(np.pi / 4.0 + lat / 2.0)) / (2.0 * np.pi)


class MercatorFrame:
    """Tile (gi, gj) of the Web Mercator grid (earth_grid.py): columns are longitudes, rows latitudes."""

    def __init__(self, gi: int, gj: int) -> None:
        self.gi, self.gj = int(gi), int(gj)
        self.id = tile_id(self.gi, self.gj)
        self.climate_key = self.id
        self.grid = GRID

    def __repr__(self) -> str:
        return f"MercatorFrame({self.gi}, {self.gj})"

    def _axes(self, n: int, margin: int) -> tuple[np.ndarray, np.ndarray]:
        """Longitude of each column and latitude of each row (merc_to_lonlat, one sample at a time)."""
        k = np.arange(-margin, n + margin, dtype=np.float64)
        lons = np.array([merc_to_lonlat(node_merc(self.gi, v, n), 0.5)[0] for v in k])
        lats = np.array([merc_to_lonlat(0.5, node_merc(self.gj, v, n))[1] for v in k])
        return lons, lats

    def lonlat(self, n: int, margin: int) -> tuple[np.ndarray, np.ndarray]:
        lons, lats = self._axes(n, margin)
        lon2, lat2 = np.meshgrid(lons, lats)
        return lon2, lat2

    def footprint_m(self, n: int, lat2d: np.ndarray) -> np.ndarray:
        # Taken along one column and broadcast, as the bake always has: a row shares its latitude
        footprint = equator_m_per_px(n) * np.cos(np.radians(lat2d[:, 0]))
        return np.broadcast_to(footprint[:, None], lat2d.shape)

    def bounds(self, n: int, margin: int) -> tuple[float, float, float, float]:
        west, north = merc_to_lonlat(node_merc(self.gi, -margin, n), node_merc(self.gj, -margin, n))
        east, south = merc_to_lonlat(node_merc(self.gi, n - 1 + margin, n), node_merc(self.gj, n - 1 + margin, n))
        return west, south, east, north

    def to_px(self, lonlat: np.ndarray, n: int, margin: int) -> np.ndarray:
        u, v = _to_uv(lonlat)
        east = (u * GRID - self.gi + GRID / 2.0) % GRID - GRID / 2.0  # tiles east of this one, the short way round
        return np.stack([east * (n - 1) + margin, (v * GRID - self.gj) * (n - 1) + margin], axis=1)

    def detail_origin_px(self, n: int, margin: int) -> tuple[float, float]:
        return float(self.gi * (n - 1) - margin), float(self.gj * (n - 1) - margin)

    def ice(self, n: int, margin: int, grids: list[earth_ice.IceGrid] | None = None) -> earth_ice.IceSample | None:
        lon2, lat2 = self.lonlat(n, margin)
        return earth_ice.ice_at_lonlat(lon2, lat2, grids)

    def relief(self, ice: earth_ice.IceSample | None, n: int, margin: int, v_scale: float) -> np.ndarray | None:
        if ice is None:
            return None
        _, lat2 = self.lonlat(n, margin)
        return earth_ice.relief_factor(lat2, ice.cover, v_scale)

    def relief_at(self, lon: float, lat: float, v_scale: float) -> float:
        # Through the point's Mercator (u, v), as lakes always read it: the same bits as before frames
        u, v = _to_uv(np.array([[lon, lat]], dtype=np.float64))
        return float(earth_ice.relief_at(float(u[0] % 1.0), float(v[0]), v_scale))

    def centre_lonlat(self) -> tuple[float, float]:
        return tile_centre_lonlat(self.gi, self.gj)

    def real_m_per_px(self, n: int) -> float:
        return equator_m_per_px(n) * math.cos(math.radians(self.centre_lonlat()[1]))

    def meta_ids(self) -> dict:
        return {"gi": self.gi, "gj": self.gj}
