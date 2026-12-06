"""Ground near the 180 degree line, where AWS Terrarium's tiles are misplaced (terragrok-0cv).

Terrarium's zoom-10 columns within STRIP_DEG of 180 degrees are shifted (out/fiji_seams_report.md).
There, land comes from Copernicus DEM GLO-30 (1x1 degree Cloud-Optimised GeoTIFFs on AWS Open
Data) and the sea floor from Terrarium zoom 6, which is placed correctly. Callers blend this with
their own Terrarium reading by `dateline_weight`, and skip the work when `touches_strip` is False.

Every value is a function of longitude and latitude only (plus the footprint), so windows that
overlap agree, and so do the tiles either side of the line.
"""

from __future__ import annotations

import io
import math
import os
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from pathlib import Path

import numpy as np
from rasterio.transform import Affine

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


def copernicus_tile(lat_floor: int, lon_floor: int) -> tuple[np.ndarray, Affine] | None:
    """A GLO-30 tile's heights (metres, nodata as 0) and transform, or None where there is none."""
    import rasterio

    name = copernicus_name(lat_floor, lon_floor)
    dest = COPERNICUS_DIR / f"{name}.tif"
    if not _fetch(COPERNICUS_URL.format(name=name), dest):
        return None
    with rasterio.open(dest) as src:
        heights = src.read(1, masked=True).filled(0).astype(np.float32)
        return heights, src.transform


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


def terrarium_sea(lon_deg: np.ndarray, lat_deg: np.ndarray) -> np.ndarray:
    """Terrarium zoom-6 heights (bilinear) at each position."""
    from scipy.ndimage import map_coordinates

    lon = _unwrap(lon_deg)
    lat = np.clip(np.asarray(lat_deg, dtype=np.float64), -85.05112878, 85.05112878)
    world = 256.0 * 2**SEA_Z
    x = (lon + 180.0) / 360.0 * world - 0.5
    v = (1.0 - np.log(np.tan(np.pi / 4 + np.radians(lat) / 2)) / np.pi) / 2.0
    y = v * world - 0.5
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


def dateline_elevation(
    lon_deg: np.ndarray,
    lat_deg: np.ndarray,
    footprint_m: float,
    tile_reader: TileReader | None = None,
    sea_reader: SeaReader | None = None,
) -> np.ndarray:
    """Real heights (metres, sea floor negative) for the strip at each position.

    Copernicus is averaged over a box `footprint_m` of ground across centred on each position, so
    islands smaller than a pixel are kept rather than aliased. Where that average is above 0 the
    position is land and takes it; elsewhere it is sea and takes `sea_reader`'s depth (never above
    SEA_CEILING_M). A missing tile counts as sea.
    """
    if footprint_m <= 0:
        raise ValueError("footprint_m must be positive")
    tile_reader = tile_reader or copernicus_tile
    sea_reader = sea_reader or terrarium_sea
    lon_in = np.asarray(lon_deg, dtype=np.float64)
    lat = np.asarray(lat_deg, dtype=np.float64)
    lon = _unwrap(lon_in)
    half_lat = footprint_m / 2.0 / M_PER_DEG
    half_lon = half_lat / np.maximum(np.cos(np.radians(lat)), 1e-6)
    lat0, lat1 = lat - half_lat, lat + half_lat
    lon0, lon1 = lon - half_lon, lon + half_lon

    total = np.zeros(lon.shape, dtype=np.float64)
    la_lo = max(int(math.floor(lat0.min() - TILE_SLACK_DEG)), -90)
    la_hi = min(int(math.floor(lat1.max() + TILE_SLACK_DEG)), 89)
    lo_lo = int(math.floor(lon0.min() - TILE_SLACK_DEG))
    lo_hi = int(math.floor(lon1.max() + TILE_SLACK_DEG))
    for la in range(la_lo, la_hi + 1):
        for lo in range(lo_lo, lo_hi + 1):
            lo_wrapped = (lo + 180) % 360 - 180
            got = tile_reader(la, lo_wrapped)
            if got is None:
                continue  # open ocean: adds nothing to the average
            heights, transform = got
            tr = Affine.translation(lo - lo_wrapped, 0.0) @ transform  # into the unwrapped longitudes
            h, w = heights.shape
            west, north = tr.c, tr.f
            east, south = west + w * tr.a, north + h * tr.e
            hit = (lon1 > west) & (lon0 < east) & (lat1 > south) & (lat0 < north)
            if not hit.any():
                continue
            sat = np.zeros((h + 1, w + 1), dtype=np.float64)
            np.cumsum(np.cumsum(heights, axis=0, dtype=np.float64), axis=1, out=sat[1:, 1:])
            x0 = np.clip((lon0[hit] - west) / tr.a, 0, w)
            x1 = np.clip((lon1[hit] - west) / tr.a, 0, w)
            y0 = np.clip((lat1[hit] - north) / tr.e, 0, h)  # tr.e < 0: the north edge is the lower row
            y1 = np.clip((lat0[hit] - north) / tr.e, 0, h)
            area_px = _sat_at(sat, y1, x1) - _sat_at(sat, y0, x1) - _sat_at(sat, y1, x0) + _sat_at(sat, y0, x0)
            total[hit] += area_px * abs(tr.a * tr.e)
    mean = total / (4.0 * half_lat * half_lon)

    out = mean.astype(np.float32)
    sea = ~(mean > 0.0)
    if sea.any():
        depth = np.asarray(sea_reader(lon_in[sea], lat[sea]), dtype=np.float64)
        out[sea] = np.minimum(depth, SEA_CEILING_M)
    return out
