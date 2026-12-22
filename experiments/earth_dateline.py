"""The GLO-30 reader and the box mean over it (terragrok-0cv, terragrok-8xn).

`copernicus_tile` reads a Copernicus DEM GLO-30 tile (1x1 degree Cloud-Optimised GeoTIFFs on AWS
Open Data), cached under out/earth_cache/copernicus/30m/; `_fetch` and `_read_tile` do the
fetching and decoding, and GLO-90 reads through them too. `box_mean` averages a tile reader's
pixels over a box of ground centred on each position, wherever the box falls, across the 180 degree
line as well; `box_floors` says which tiles it asks for.

Every value is a function of longitude and latitude only (plus the footprint), so windows that
overlap agree, and so do the tiles either side of the line.

A `.missing` marker in the cache records a 404 (open ocean); delete
`out/earth_cache/copernicus/30m/*.missing` to fetch those tiles again.
"""

from __future__ import annotations

import math
import os
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path

import numpy as np
from rasterio.transform import Affine

import det_math
from paths import OUT_DIR

CACHE_DIR = OUT_DIR / "earth_cache"
COPERNICUS_DIR = CACHE_DIR / "copernicus" / "30m"
COPERNICUS_URL = "https://copernicus-dem-30m.s3.amazonaws.com/{name}/{name}.tif"
M_PER_DEG = 111_320.0
# Read tiles this far beyond a box: GLO-30 tiles are offset from whole degrees by half a pixel
# (at most 5 arc-seconds near the poles)
TILE_SLACK_DEG = 0.002

TileReader = Callable[[int, int], "tuple[np.ndarray, Affine] | None"]


def _wrap(lon: np.ndarray) -> np.ndarray:
    return (np.asarray(lon, dtype=np.float64) + 180.0) % 360.0 - 180.0


def copernicus_name(lat_floor: int, lon_floor: int) -> str:
    ns = f"{'N' if lat_floor >= 0 else 'S'}{abs(lat_floor):02d}"
    ew = f"{'E' if lon_floor >= 0 else 'W'}{abs(lon_floor):03d}"
    return f"Copernicus_DSM_COG_10_{ns}_00_{ew}_00_DEM"


def _fetch(url: str, dest: Path, tries: int = 4) -> bool:
    """Fetch `url` to `dest` once; False (remembered by a marker file) if it does not exist."""
    missing = dest.with_suffix(dest.suffix + ".missing")
    if missing.exists():
        return False
    if dest.exists() and dest.stat().st_size > 0:
        return True
    dest.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "terrain-tile-baker"})
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = resp.read()
            tmp = dest.with_suffix(f"{dest.suffix}.{os.getpid()}.part")  # bake processes run side by side
            tmp.write_bytes(data)
            tmp.replace(dest)
            return True
        except urllib.error.HTTPError as e:
            if e.code == 404:  # open ocean: no tile
                missing.touch()
                return False
            if attempt == tries - 1:
                raise
        except Exception:
            if attempt == tries - 1:
                raise
        time.sleep(1.5 * (attempt + 1))
    return False  # unreachable


# Decoded tiles kept in memory (52 MB each): a close-up or a column of tiles reads the same few
# again, and decoding one takes about as long as the rest of the reading
TILE_CACHE_SIZE = 4


@lru_cache(maxsize=TILE_CACHE_SIZE)
def _read_tile(path: str) -> tuple[np.ndarray, Affine]:
    import rasterio

    with rasterio.open(path) as src:
        heights = src.read(1, masked=True).filled(0).astype(np.float32)
        transform = src.transform
    heights.setflags(write=False)  # shared by every caller of the cache
    return heights, transform


def copernicus_tile(lat_floor: int, lon_floor: int) -> tuple[np.ndarray, Affine] | None:
    """A GLO-30 tile's heights (metres, nodata as 0; read-only) and transform, or None where there
    is none."""
    name = copernicus_name(lat_floor, lon_floor)
    dest = COPERNICUS_DIR / f"{name}.tif"
    if not _fetch(COPERNICUS_URL.format(name=name), dest):
        return None
    return _read_tile(str(dest))


def _unwrap(lon: np.ndarray) -> np.ndarray:
    """Longitudes made continuous around the array's middle element (so 180 is not a jump)."""
    lon = np.asarray(lon, dtype=np.float64)
    ref = float(lon.flat[lon.size // 2])
    return ref + (lon - ref + 180.0) % 360.0 - 180.0


def half_lon_deg(half_lat: np.ndarray, lat_deg: np.ndarray, det: bool = False) -> np.ndarray:
    """box_mean's box half-width in longitude: half_lat / cos(lat), at most 180 (a box that wide
    already holds every longitude, as at the poles). `det`: det_math's cosine (the close-ups, so the
    browser bake gets the same bits); otherwise numpy's."""
    lat = np.asarray(lat_deg, dtype=np.float64)
    c = det_math.cos(lat * det_math.RAD) if det else np.cos(np.radians(lat))
    return np.minimum(half_lat / np.maximum(c, 1e-12), 180.0)


def px_width(lat_deg: np.ndarray) -> np.ndarray:
    """How many times wider in degrees than it is tall a Copernicus pixel is at a latitude (the DEM's
    own bands, the same in GLO-30 and GLO-90)."""
    a = np.abs(np.asarray(lat_deg, dtype=np.float64))
    return np.select([a < 50.0, a < 60.0, a < 70.0, a < 80.0, a < 85.0], [1.0, 1.5, 2.0, 3.0, 5.0], 10.0)


def box_half(lat_deg: np.ndarray, footprint_m: float | np.ndarray, det: bool = False, px_deg: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
    """box_mean's box half sizes, `(half_lat, half_lon)` in degrees. `px_deg`: the source's row spacing;
    the box is then never smaller than one source pixel either way. A smaller box reads the pixels
    as flat steps, and the slope between them comes and goes (a hatch over the ground); one exactly
    a pixel across is bilinear interpolation between their centres."""
    lat = np.asarray(lat_deg, dtype=np.float64)
    half_lat = np.broadcast_to(np.asarray(footprint_m, dtype=np.float64), lat.shape) / 2.0 / M_PER_DEG
    half_lon = half_lon_deg(half_lat, lat, det)
    if px_deg > 0.0:
        half_lat = np.maximum(half_lat, px_deg / 2.0)
        half_lon = np.maximum(half_lon, px_width(lat) * px_deg / 2.0)
    return half_lat, half_lon


def _sat_at(sat: np.ndarray, y: np.ndarray, x: np.ndarray) -> np.ndarray:
    """The summed-area table at fractional corner positions. The integral of piecewise-constant
    pixels is bilinear within each pixel, so this is exact."""
    h, w = sat.shape[0] - 1, sat.shape[1] - 1
    iy = np.minimum(np.floor(y).astype(np.int64), h - 1)
    ix = np.minimum(np.floor(x).astype(np.int64), w - 1)
    fy, fx = y - iy, x - ix
    top = sat[iy, ix] * (1 - fx) + sat[iy, ix + 1] * fx
    bot = sat[iy + 1, ix] * (1 - fx) + sat[iy + 1, ix + 1] * fx
    return top * (1 - fy) + bot * fy


def box_floors(lon_deg: np.ndarray, lat_deg: np.ndarray, footprint_m: float | np.ndarray, det: bool = False, px_deg: float = 0.0) -> tuple[int, int, int, int]:
    """The inclusive floor ranges `(la_lo, la_hi, lo_lo, lo_hi)` box_mean asks its tile reader for: every
    box widened by TILE_SLACK_DEG, latitudes clipped to -90..89 and at most 360 longitude floors
    (every tile once). The longitudes are continuous around
    the middle position's (lo_lo may be under -180 or lo_hi over 179 near 180 degrees); a floor is
    `(lo + 180) % 360 - 180`."""
    lat = np.asarray(lat_deg, dtype=np.float64)
    half_lat, half_lon = box_half(lat, footprint_m, det, px_deg)
    lon = _unwrap(lon_deg)  # only to choose the tiles: positions within them come from the caller's longitudes
    la_lo = max(int(math.floor((lat - half_lat).min() - TILE_SLACK_DEG)), -90)
    la_hi = min(int(math.floor((lat + half_lat).max() + TILE_SLACK_DEG)), 89)
    lo_lo = int(math.floor((lon - half_lon).min() - TILE_SLACK_DEG))
    lo_hi = min(int(math.floor((lon + half_lon).max() + TILE_SLACK_DEG)), lo_lo + 359)
    return la_lo, la_hi, lo_lo, lo_hi


def box_mean(
    lon_deg: np.ndarray,
    lat_deg: np.ndarray,
    footprint_m: float | np.ndarray,
    tile_reader: TileReader,
    det: bool = False,
    px_deg: float = 0.0,
) -> np.ndarray:
    """For each position, the sum of `tile_reader`'s pixels over the box `footprint_m` of ground
    across, divided by the whole box's area (float64). A missing tile adds nothing. `footprint_m`
    is one value, or one per position, and must be positive. `det`: the box half-width from det_math.
    `px_deg`: the source's row spacing, under which the box does not shrink (box_half).
    """
    lon_in = np.asarray(lon_deg, dtype=np.float64)
    lat = np.asarray(lat_deg, dtype=np.float64)
    half_lat, half_lon = box_half(lat, footprint_m, det, px_deg)
    lat0, lat1 = lat - half_lat, lat + half_lat
    # A box reaching past a pole stops at it, and its area shrinks to match
    past_pole = (lat0 < -90.0) | (lat1 > 90.0)
    lat0, lat1 = np.maximum(lat0, -90.0), np.minimum(lat1, 90.0)
    all_lon = half_lon >= 180.0
    half_lat_in_box = np.where(past_pole, (lat1 - lat0) / 2.0, half_lat)

    total = np.zeros(lon_in.shape, dtype=np.float64)
    la_lo, la_hi, lo_lo, lo_hi = box_floors(lon_in, lat, footprint_m, det, px_deg)
    for la in range(la_lo, la_hi + 1):
        for lo in range(lo_lo, lo_hi + 1):
            got = tile_reader(la, (lo + 180) % 360 - 180)
            if got is None:
                continue  # open ocean: adds nothing to the average
            heights, tr = got
            h, w = heights.shape
            # Columns and rows within the tile, from the caller's own longitudes, so a position
            # gives the same numbers in every window that holds it, either side of 180
            east_of_west = _wrap(lon_in - tr.c)
            x0, x1 = (east_of_west - half_lon) / tr.a, (east_of_west + half_lon) / tr.a
            if all_lon.any():  # 360 degrees across: the whole tile, whichever side of it the position is
                x0, x1 = np.where(all_lon, 0.0, x0), np.where(all_lon, float(w), x1)
            y0, y1 = (lat1 - tr.f) / tr.e, (lat0 - tr.f) / tr.e  # tr.e < 0: the north edge is the lower row
            hit = (x1 > 0) & (x0 < w) & (y1 > 0) & (y0 < h)
            if not hit.any():
                continue
            x0, x1 = np.clip(x0[hit], 0, w), np.clip(x1[hit], 0, w)
            y0, y1 = np.clip(y0[hit], 0, h), np.clip(y1[hit], 0, h)
            # The summed-area table over only the rows and columns the boxes reach
            c0, c1 = math.floor(x0.min()), min(math.ceil(x1.max()), w)
            r0, r1 = math.floor(y0.min()), min(math.ceil(y1.max()), h)
            c1, r1 = max(c1, c0 + 1), max(r1, r0 + 1)
            sat = np.zeros((r1 - r0 + 1, c1 - c0 + 1), dtype=np.float64)
            np.cumsum(np.cumsum(heights[r0:r1, c0:c1], axis=0, dtype=np.float64), axis=1, out=sat[1:, 1:])
            x0, x1, y0, y1 = x0 - c0, x1 - c0, y0 - r0, y1 - r0
            area_px = _sat_at(sat, y1, x1) - _sat_at(sat, y0, x1) - _sat_at(sat, y1, x0) + _sat_at(sat, y0, x0)
            total[hit] += area_px * abs(tr.a * tr.e)
    mean = total / (4.0 * half_lat_in_box * half_lon)
    return mean
