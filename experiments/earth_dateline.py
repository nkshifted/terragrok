"""Ground near the 180 degree line, where AWS Terrarium's tiles are misplaced (terragrok-0cv).

Terrarium's zoom-10 columns within STRIP_DEG of 180 degrees are shifted (out/fiji_seams_report.md).
There, land comes from Copernicus DEM GLO-30 (1x1 degree Cloud-Optimised GeoTIFFs on AWS Open
Data) and the sea floor from Terrarium zoom 6, which is placed correctly. Callers blend this with
their own Terrarium reading by `dateline_weight`, and skip the work when `touches_strip` is False.

Every value is a function of longitude and latitude only (plus the footprint), so windows that
overlap agree, and so do the tiles either side of the line.

A `.missing` marker in the cache records a 404 (open ocean); delete
`out/earth_cache/copernicus/30m/*.missing` to fetch those tiles again.
"""

from __future__ import annotations

import io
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

# The four bad zoom-10 columns on each side of 180 degrees
STRIP_DEG = 4 * 360 / 1024
# Beyond the strip, the weight ramps from Copernicus to Terrarium over this much longitude
BLEND_DEG = 0.1

CACHE_DIR = OUT_DIR / "earth_cache"
COPERNICUS_DIR = CACHE_DIR / "copernicus" / "30m"
COPERNICUS_URL = "https://copernicus-dem-30m.s3.amazonaws.com/{name}/{name}.tif"
TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
SEA_Z = 6  # the finest Terrarium zoom placed correctly at 180 degrees
M_PER_DEG = 111_320.0
# Read tiles this far beyond a box: GLO-30 tiles are offset from whole degrees by half a pixel
# (at most 5 arc-seconds near the poles)
TILE_SLACK_DEG = 0.002
# Sea under the strip is never at or above sea level: Copernicus decides the coast
SEA_CEILING_M = -1.0
# A footprint's mean must be above this to be land. Not 0: the summed-area table's rounding leaves
# open sea a hair either side of 0 (under a millimetre) wherever land lies north or west of it
LAND_MIN_M = 0.01

TileReader = Callable[[int, int], "tuple[np.ndarray, Affine] | None"]
SeaReader = Callable[[np.ndarray, np.ndarray], np.ndarray]


def _wrap(lon: np.ndarray) -> np.ndarray:
    return (np.asarray(lon, dtype=np.float64) + 180.0) % 360.0 - 180.0


def dateline_weight(lon_deg: np.ndarray) -> np.ndarray:
    """1 inside the strip, ramping linearly to 0 over BLEND_DEG outside it."""
    d = 180.0 - np.abs(_wrap(lon_deg))
    return np.clip((STRIP_DEG + BLEND_DEG - d) / BLEND_DEG, 0.0, 1.0)


def touches_strip(lon_min: float, lon_max: float) -> bool:
    """Whether any longitude in [lon_min, lon_max] has a weight above 0; lon_min > lon_max wraps."""
    if lon_min > lon_max:
        return True
    edge = 180.0 - STRIP_DEG - BLEND_DEG
    return bool(lon_max > edge or lon_min < -edge)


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


def _terrarium_tile(z: int, x: int, y: int) -> np.ndarray:
    from PIL import Image

    n = 2**z
    dest = CACHE_DIR / "terrarium" / str(z) / str(x % n) / f"{y}.png"
    if not _fetch(TERRARIUM_URL.format(z=z, x=x % n, y=y), dest):
        raise FileNotFoundError(f"no Terrarium tile {z}/{x % n}/{y}")
    rgb = np.asarray(Image.open(io.BytesIO(dest.read_bytes())).convert("RGB")).astype(np.float32)
    return rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0 - 32768.0


def _unwrap(lon: np.ndarray) -> np.ndarray:
    """Longitudes made continuous around the array's middle element (so 180 is not a jump)."""
    lon = np.asarray(lon, dtype=np.float64)
    ref = float(lon.flat[lon.size // 2])
    return ref + (lon - ref + 180.0) % 360.0 - 180.0


def sea_v(lat_deg: np.ndarray, det: bool = False) -> np.ndarray:
    """Web Mercator v of each latitude, clipped to the map, as terrarium_sea and area_sea place
    their zoom-6 pixels. `det`: det_math's v (the close-ups, so the browser bake gets the same bits);
    otherwise numpy's log and tan (the map tiles)."""
    lat = np.clip(np.asarray(lat_deg, dtype=np.float64), -85.05112878, 85.05112878)
    if det:
        return det_math.merc_v(lat)
    return (1.0 - np.log(np.tan(np.pi / 4 + np.radians(lat) / 2)) / np.pi) / 2.0


def half_lon_deg(half_lat: np.ndarray, lat_deg: np.ndarray, det: bool = False) -> np.ndarray:
    """dateline_elevation's box half-width in longitude: half_lat / cos(lat), the cosine floored at
    1e-6. `det` as in sea_v."""
    lat = np.asarray(lat_deg, dtype=np.float64)
    c = det_math.cos(lat * det_math.RAD) if det else np.cos(np.radians(lat))
    return half_lat / np.maximum(c, 1e-6)


def terrarium_sea(lon_deg: np.ndarray, lat_deg: np.ndarray, det: bool = False) -> np.ndarray:
    """Terrarium zoom-6 heights (bilinear) at each position (`det` as in sea_v)."""
    from scipy.ndimage import map_coordinates

    lon = _unwrap(lon_deg)
    world = 256.0 * 2**SEA_Z
    x = (lon + 180.0) / 360.0 * world - 0.5
    y = sea_v(lat_deg, det) * world - 0.5
    tx0, tx1 = int(math.floor(x.min() / 256)), int(math.floor((x.max() + 1) / 256))
    ty0, ty1 = int(math.floor(y.min() / 256)), int(math.floor((y.max() + 1) / 256))
    last = 2**SEA_Z - 1
    rows = [np.hstack([_terrarium_tile(SEA_Z, tx, min(max(ty, 0), last)) for tx in range(tx0, tx1 + 1)]) for ty in range(ty0, ty1 + 1)]
    mosaic = np.vstack(rows)
    return map_coordinates(mosaic, [y - ty0 * 256, x - tx0 * 256], order=1, mode="nearest")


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


def box_floors(lon_deg: np.ndarray, lat_deg: np.ndarray, footprint_m: float | np.ndarray, det: bool = False) -> tuple[int, int, int, int]:
    """The inclusive floor ranges `(la_lo, la_hi, lo_lo, lo_hi)` box_mean asks its tile reader for: every
    box widened by TILE_SLACK_DEG, latitudes clipped to -90..89. The longitudes are continuous around
    the middle position's (lo_lo may be under -180 or lo_hi over 179 near 180 degrees); a floor is
    `(lo + 180) % 360 - 180`."""
    lat = np.asarray(lat_deg, dtype=np.float64)
    footprint = np.broadcast_to(np.asarray(footprint_m, dtype=np.float64), lat.shape)
    half_lat = footprint / 2.0 / M_PER_DEG
    half_lon = half_lon_deg(half_lat, lat, det)
    lon = _unwrap(lon_deg)  # only to choose the tiles: positions within them come from the caller's longitudes
    la_lo = max(int(math.floor((lat - half_lat).min() - TILE_SLACK_DEG)), -90)
    la_hi = min(int(math.floor((lat + half_lat).max() + TILE_SLACK_DEG)), 89)
    lo_lo = int(math.floor((lon - half_lon).min() - TILE_SLACK_DEG))
    lo_hi = int(math.floor((lon + half_lon).max() + TILE_SLACK_DEG))
    return la_lo, la_hi, lo_lo, lo_hi


def box_mean(
    lon_deg: np.ndarray,
    lat_deg: np.ndarray,
    footprint_m: float | np.ndarray,
    tile_reader: TileReader,
    det: bool = False,
) -> np.ndarray:
    """For each position, the sum of `tile_reader`'s pixels over the box `footprint_m` of ground
    across, divided by the whole box's area (float64). A missing tile adds nothing. `footprint_m`
    is one value, or one per position, and must be positive. `det`: the box half-width from det_math.
    """
    lon_in = np.asarray(lon_deg, dtype=np.float64)
    lat = np.asarray(lat_deg, dtype=np.float64)
    footprint = np.broadcast_to(np.asarray(footprint_m, dtype=np.float64), lat.shape)
    half_lat = footprint / 2.0 / M_PER_DEG
    half_lon = half_lon_deg(half_lat, lat, det)
    lat0, lat1 = lat - half_lat, lat + half_lat

    total = np.zeros(lon_in.shape, dtype=np.float64)
    la_lo, la_hi, lo_lo, lo_hi = box_floors(lon_in, lat, footprint_m, det)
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
    mean = total / (4.0 * half_lat * half_lon)
    return mean


def dateline_elevation(
    lon_deg: np.ndarray,
    lat_deg: np.ndarray,
    footprint_m: float | np.ndarray,
    tile_reader: TileReader | None = None,
    sea_reader: SeaReader | None = None,
    det: bool = False,
) -> np.ndarray:
    """Real heights (metres, sea floor negative) for the strip at each position.

    Copernicus is averaged over a box `footprint_m` of ground across centred on each position (one
    value, or one per position), so islands smaller than a pixel are kept rather than aliased.
    Where that average is above LAND_MIN_M the position is land and takes it; elsewhere it is sea and takes
    `sea_reader`'s depth (never above SEA_CEILING_M). A missing tile counts as sea. `det`: the box
    half-width (and the default sea reader's rows) from det_math, as the close-ups need (sea_v).
    """
    lon_in = np.asarray(lon_deg, dtype=np.float64)
    lat = np.asarray(lat_deg, dtype=np.float64)
    footprint = np.broadcast_to(np.asarray(footprint_m, dtype=np.float64), lat.shape)
    if not (footprint > 0).all():
        raise ValueError("footprint_m must be positive")
    tile_reader = tile_reader or copernicus_tile
    sea_reader = sea_reader or (lambda lo, la: terrarium_sea(lo, la, det))
    mean = box_mean(lon_in, lat, footprint, tile_reader, det)

    out = mean.astype(np.float32)
    sea = ~(mean > LAND_MIN_M)
    if sea.any():
        depth = np.asarray(sea_reader(lon_in[sea], lat[sea]), dtype=np.float64)
        out[sea] = np.minimum(depth, SEA_CEILING_M)
    return out


def blend_dateline(
    terrarium: np.ndarray, lon_cols: np.ndarray, lat_rows: np.ndarray, footprint_m: float | np.ndarray, det: bool = False
) -> np.ndarray:
    """A caller's Terrarium heights (rows at `lat_rows`, columns at `lon_cols`) with the strip's
    ground blended in by `dateline_weight`: unchanged, and nothing read, away from 180 degrees.
    `footprint_m` is one value, or one per row. `det` (the close-ups; the map tiles leave it off):
    det_math for the positions' transcendentals (sea_v)."""
    lon_cols = np.asarray(lon_cols, dtype=np.float64)
    if not touches_strip(float(lon_cols.min()), float(lon_cols.max())):
        return terrarium
    weight = dateline_weight(lon_cols)
    cols = np.flatnonzero(weight > 0.0)
    if cols.size == 0:
        return terrarium
    lon2, lat2 = np.meshgrid(lon_cols[cols], np.asarray(lat_rows, dtype=np.float64))
    fp = np.asarray(footprint_m, dtype=np.float64)
    fp = np.broadcast_to(fp[:, None] if fp.ndim == 1 else fp, lon2.shape)
    ground = dateline_elevation(lon2, lat2, fp, det=det)
    w = weight[cols][None, :]
    out = terrarium.copy()
    out[:, cols] = (w * ground + (1.0 - w) * terrarium[:, cols]).astype(terrarium.dtype)
    return out
