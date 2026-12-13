"""Ground from Copernicus DEM north of 60 degrees N and inside known bad boxes (terragrok-0hz).

AWS Terrarium has stitching defects there (see docs/superpowers/specs/2026-12-12-copernicus-north-design.md).
This reuses the 180-degree strip's machinery (`earth_dateline.dateline_elevation`): land from
Copernicus averaged over the footprint, sea from a sea reader. Callers blend the result with their
own Terrarium reading by `area_weight` and skip the work when `touches_area` is False.

Every value is a function of position (and footprint) only, so overlapping windows agree. A later
task ports this to JavaScript in float64, operation for operation, so the arithmetic is kept plain;
the order of operations is stated in each docstring.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

import numpy as np
from rasterio.transform import Affine

import det_math
import earth_dateline as edl
from earth_dateline import SEA_CEILING_M, SEA_Z, SeaReader, TileReader

# Weight is 0 at 59.5 N, ramping linearly to 1 at 60 N and everywhere north
NORTH_LAT = 60.0
NORTH_BLEND_DEG = 0.5
# Inside a bad box the weight is 1; it ramps to 0 over this many degrees outside it
BOX_BLEND_DEG = 0.05
# Where the footprint is under this many metres across, GLO-30 is read; otherwise GLO-90
FINE_BELOW_M = 50.0
# Heights are rounded to this many metres (as the JavaScript reader will see them)
QUANT_M = 0.25
# Quantised heights beyond this are refused (they would not survive the 16-bit encoding)
QUANT_MAX_M = 8191.75
# Under-sea heights average the real-sea zoom-6 pixels within this many pixels (a square window)
SEA_REACH_PX = 8
# Under this height the caller's own Terrarium reading is already sea and is kept
OWN_SEA_M = -1.0
# ...except in a rim round fake land, where it is not to be trusted either. Off Kanin
# (earth_x49_y20) earth_bake.sea_level_water turns the fake rectangle's flat outer bands into a
# -20 m trench a few zoom-10 pixels wide, beside and just inside the zoom-6 pixels that hold the
# rectangle: kept as own sea, it drew a deep outline round the filled rectangle. A zoom-6 pixel is
# fake land if its Terrarium zoom-6 height is above OWN_SEA_M and at most FAKE_LAND_MAX_M (the top
# of earth_bake.FLAT_SEA_RANGE_M: only such flat sheets become the trench, and real islands a pixel
# off, 100 m and more at zoom 6 round Alesund, stay out) and Copernicus averaged over the pixel is
# sea. Only solid blocks of it count, FAKE_BLOCK_PX across (the Kanin rectangle is 9 pixels wide;
# real coasts and fjords a pixel off make thin or small patches, none 5 x 5 in Sognefjord, Geiranger,
# Trondheimsfjord or Lofoten), and the rim is every pixel within FAKE_RIM_PX of such a block: the
# trench lies within the pixel next to the block's edge.
FAKE_LAND_MAX_M = 10.0
FAKE_BLOCK_PX = 5
FAKE_RIM_PX = 1
# How far beyond a position the rim's fake-land test reads GLO-90 (degrees, at most): the cores
# within FAKE_BLOCK_PX // 2 + FAKE_RIM_PX zoom-6 pixels, their blocks FAKE_BLOCK_PX // 2 more, and
# a pixel for the position's own and the last pixel's average (closeup_pieces.asked_rects)
FAKE_TEST_REACH_DEG = (2 * (FAKE_BLOCK_PX // 2) + FAKE_RIM_PX + 1) * 360.0 / (256 * 2**SEA_Z)

Box = tuple[float, float, float, float]  # west, south, east, north

DEFECTS_PATH = Path(__file__).resolve().parent / "source_defects.json"
COP90_URL = "https://copernicus-dem-90m.s3.amazonaws.com/{name}/{name}.tif"
COP90_DIR = edl.CACHE_DIR / "copernicus" / "90m"


def load_boxes(path: Path = DEFECTS_PATH) -> list[Box]:
    """The bad boxes (west, south, east, north) from the committed list; a missing file is empty."""
    if not path.exists():
        return []
    rows = json.loads(path.read_text())
    return [(float(r["west"]), float(r["south"]), float(r["east"]), float(r["north"])) for r in rows]


def area_weight(lon_deg: np.ndarray, lat_deg: np.ndarray, boxes: list[Box]) -> np.ndarray:
    """Weight of Copernicus against Terrarium, float64, same shape as the broadcast inputs.

    north = clip((lat - (NORTH_LAT - NORTH_BLEND_DEG)) / NORTH_BLEND_DEG, 0, 1).
    box   = clip(1 - d / BOX_BLEND_DEG, 0, 1) where d = max(dx, dy), dx = max(west - lon, 0, lon - east),
            dy likewise in latitude (distance 0 inside the box).
    The result is the maximum of the north weight and every box's weight. (The 180-degree strip is
    not included: callers blend that separately.) Longitudes are not wrapped.
    """
    lon, lat = np.broadcast_arrays(np.asarray(lon_deg, dtype=np.float64), np.asarray(lat_deg, dtype=np.float64))
    w = np.clip((lat - (NORTH_LAT - NORTH_BLEND_DEG)) / NORTH_BLEND_DEG, 0.0, 1.0)
    for west, south, east, north in boxes:
        dx = np.maximum(np.maximum(west - lon, 0.0), lon - east)
        dy = np.maximum(np.maximum(south - lat, 0.0), lat - north)
        d = np.maximum(dx, dy)
        w = np.maximum(w, np.clip(1.0 - d / BOX_BLEND_DEG, 0.0, 1.0))
    return w


def touches_area(lon_min: float, lon_max: float, lat_min: float, lat_max: float, boxes: list[Box]) -> bool:
    """Whether any position in the rectangle can have a weight above 0 (conservative: a rectangle
    that wraps, lon_min > lon_max, counts as touching only through the north test)."""
    if lat_max > NORTH_LAT - NORTH_BLEND_DEG:
        return True
    for west, south, east, north in boxes:
        if lon_min > lon_max:
            continue
        if (
            lon_max > west - BOX_BLEND_DEG
            and lon_min < east + BOX_BLEND_DEG
            and lat_max > south - BOX_BLEND_DEG
            and lat_min < north + BOX_BLEND_DEG
        ):
            return True
    return False


def copernicus90_tile(lat_floor: int, lon_floor: int) -> tuple[np.ndarray, Affine] | None:
    """A GLO-90 tile's heights (metres, nodata as 0; read-only) and transform, or None where there
    is none. Cached on disk in out/earth_cache/copernicus/90m/, and in memory as GLO-30 is."""
    name = edl.copernicus_name(lat_floor, lon_floor).replace("_COG_10_", "_COG_30_")
    dest = COP90_DIR / f"{name}.tif"
    if not edl._fetch(COP90_URL.format(name=name), dest):
        return None
    return edl._read_tile(str(dest))


@lru_cache(maxsize=8)
def quantised(reader: TileReader) -> TileReader:
    """`reader` with heights rounded to QUANT_M: float32(round(h / QUANT_M) * QUANT_M), read-only,
    cached per tile like `earth_dateline._read_tile`. np.round rounds half to even (0.125 -> 0.0,
    0.375 -> 0.5): a JavaScript port must do the same, as Math.round rounds half up. A rounded height beyond +-QUANT_MAX_M raises
    ValueError. Calling `quantised` twice with the same reader gives the same wrapper (and cache)."""

    @lru_cache(maxsize=edl.TILE_CACHE_SIZE)
    def read(lat_floor: int, lon_floor: int) -> tuple[np.ndarray, Affine] | None:
        got = reader(lat_floor, lon_floor)
        if got is None:
            return None
        heights, transform = got
        q = np.float32(np.round(np.asarray(heights, dtype=np.float64) / QUANT_M) * QUANT_M)
        if q.size and (float(q.max()) > QUANT_MAX_M or float(q.min()) < -QUANT_MAX_M):
            raise ValueError(f"tile {lat_floor},{lon_floor} has heights beyond +-{QUANT_MAX_M} m")
        q.setflags(write=False)
        return q, transform

    return read


def fake_land_cores(mosaic: np.ndarray, tx0: int, ty0: int, need: np.ndarray) -> np.ndarray:
    """The zoom-6 pixels of `mosaic` (tiles from column tx0, row ty0) at the middle of a
    FAKE_BLOCK_PX x FAKE_BLOCK_PX block of fake land (bool, the mosaic's shape), decided only where
    `need` is set and FAKE_BLOCK_PX // 2 around (False elsewhere: only the cores near `need` are
    right).

    A pixel is fake land if OWN_SEA_M < height <= FAKE_LAND_MAX_M and Copernicus GLO-90 (quantised)
    averaged over it is sea by dateline_elevation's test (mean not above LAND_MIN_M; no tile is
    sea). The average is over a square of side (lat(y) - lat(y + 1)) * M_PER_DEG metres centred on
    lon (x + 0.5) / world * 360 - 180 (x taken into the world), lat lat(y + 0.5), with
    lat(v) = det_math.merc_lat(v / world) and det=True: the same for map tiles and close-ups. The
    pixels are read in C order (row-major over the mosaic). Outside the mosaic counts as not fake.
    """
    from scipy.ndimage import binary_dilation, binary_erosion

    half = FAKE_BLOCK_PX // 2
    world = 256 * 2**SEA_Z
    cand = binary_dilation(need, np.ones((2 * half + 1, 2 * half + 1), dtype=bool)) & (mosaic > OWN_SEA_M) & (mosaic <= FAKE_LAND_MAX_M)
    fake = np.zeros(mosaic.shape, dtype=bool)
    if cand.any():
        r, c = np.nonzero(cand)
        y = (r + ty0 * 256).astype(np.float64)
        x = ((c + tx0 * 256) % world).astype(np.float64)
        lon = (x + 0.5) / world * 360.0 - 180.0
        lat = det_math.merc_lat((y + 0.5) / world)
        fp = (det_math.merc_lat(y / world) - det_math.merc_lat((y + 1.0) / world)) * edl.M_PER_DEG
        mean = edl.dateline_elevation(lon, lat, fp, tile_reader=quantised(copernicus90_tile),
                                      sea_reader=lambda lo, la: np.full(lo.shape, -np.inf), det=True)
        fake[r, c] = np.isneginf(mean)
    return binary_erosion(fake, np.ones((FAKE_BLOCK_PX, FAKE_BLOCK_PX), dtype=bool), border_value=0)


def area_sea(lon_deg: np.ndarray, lat_deg: np.ndarray, own: np.ndarray, det: bool = False) -> np.ndarray:
    """Sea heights for positions Copernicus calls sea (float64, never above SEA_CEILING_M).

    Where `own` (the caller's Terrarium height there) is below OWN_SEA_M it is kept, except in the
    rim round fake land: where a fake_land_cores pixel lies within +-(FAKE_BLOCK_PX // 2 +
    FAKE_RIM_PX) zoom-6 pixels (a square) of the pixel holding the position. Elsewhere (fake
    land, its rim, or Terrarium's own zoom-10 misplacement) the value is the distance-weighted average of the
    real-sea zoom-6 Terrarium pixels (those at or below SEA_CEILING_M) within +-SEA_REACH_PX pixels
    (a (2R+1)^2 square) of the pixel holding the position, weight 1 / (1 + dx^2 + dy^2), summed dy
    outer, dx inner in float64; SEA_CEILING_M if none qualifies; then
    min(that, SEA_CEILING_M). The pixel holding a position is floor(world_x), floor(world_y) with
    world = 256 * 2**SEA_Z * (lon + 180) / 360 and the Web Mercator v for y, y clamped to the world
    rows and x (an integer) shifted by whole multiples of the world width to lie within half a world
    of the middle position's x, so a window across 180 degrees is contiguous. Nearest pixel (no
    interpolation), so the value is a function of position only whatever else is in the window. `det` as in earth_dateline.sea_v.
    """
    from scipy.ndimage import binary_dilation

    own = np.asarray(own, dtype=np.float64)
    world = 256 * 2**SEA_Z
    # The pixel from the position's own longitude, then made continuous across 180 degrees around
    # the middle position in whole pixels (exact). Unwrapping the longitude first (_unwrap) moved
    # it by an ulp depending on the other positions, which flips floor() on a pixel edge
    wx = (np.asarray(lon_deg, dtype=np.float64) + 180.0) / 360.0 * world
    wy = edl.sea_v(lat_deg, det) * world
    ix = np.floor(wx).astype(np.int64)
    ref = int(ix.flat[ix.size // 2])
    ix = ref + (ix - ref + world // 2) % world - world // 2
    iy = np.minimum(np.maximum(np.floor(wy).astype(np.int64), 0), world - 1)
    r = SEA_REACH_PX
    tx0, tx1 = (int(ix.min()) - r) // 256, (int(ix.max()) + r) // 256
    ty0, ty1 = max((int(iy.min()) - r) // 256, 0), min((int(iy.max()) + r) // 256, 2**SEA_Z - 1)
    rows = [np.hstack([edl._terrarium_tile(SEA_Z, tx, ty) for tx in range(tx0, tx1 + 1)]) for ty in range(ty0, ty1 + 1)]
    mosaic = np.vstack(rows).astype(np.float64)
    h, w = mosaic.shape
    # Sums in one fixed order (dy outer, dx inner), one vectorised add per offset, so the browser's
    # per-position loop (closeupBake/copernicus.js areaSea) gives the same bits
    num = np.zeros(ix.shape)
    den = np.zeros(ix.shape)
    for dy in range(-r, r + 1):
        # Rows above or below the world repeat its edge row
        yy = np.minimum(np.maximum(iy + dy, 0), world - 1) - ty0 * 256
        yy = np.minimum(np.maximum(yy, 0), h - 1)
        for dx in range(-r, r + 1):
            xx = ix + dx - tx0 * 256
            v = mosaic[yy, np.minimum(np.maximum(xx, 0), w - 1)]
            wt = 1.0 / float(1 + dx * dx + dy * dy)
            real = v <= SEA_CEILING_M
            num = num + np.where(real, wt * v, 0.0)
            den = den + np.where(real, wt, 0.0)
    has = den > 0.0
    avg = np.where(has, num / np.where(has, den, 1.0), SEA_CEILING_M)
    out = np.minimum(avg, SEA_CEILING_M)
    keep = own < OWN_SEA_M
    if keep.any():
        # The rim: cores near the positions that would keep their own height
        ry, rx = iy - ty0 * 256, ix - tx0 * 256
        need = np.zeros(mosaic.shape, dtype=bool)
        need[ry[keep], rx[keep]] = True
        reach = FAKE_BLOCK_PX // 2 + FAKE_RIM_PX
        need = binary_dilation(need, np.ones((2 * reach + 1, 2 * reach + 1), dtype=bool))
        near = binary_dilation(fake_land_cores(mosaic, tx0, ty0, need), np.ones((2 * reach + 1, 2 * reach + 1), dtype=bool))
        keep = keep & ~near[ry, rx]
    return np.where(keep, own, out)


def blend_copernicus(
    terrarium: np.ndarray,
    lon_cols: np.ndarray,
    lat_rows: np.ndarray,
    footprint_m: float | np.ndarray,
    fine: bool,
    boxes: list[Box],
    det: bool = False,
) -> np.ndarray:
    """A caller's Terrarium heights (rows at `lat_rows`, columns at `lon_cols`) with Copernicus
    blended in by `area_weight`: the same object, and nothing read, where `touches_area` is False.

    Ground comes from `dateline_elevation` over the cells with weight above 0, reading GLO-30
    (`fine`) or GLO-90 through `quantised`, and `area_sea` for sea, given the caller's own heights
    at those positions. The result is w * ground + (1 - w) * terrarium, cast to the input's dtype.
    `footprint_m` is one value, or one per row. `det` (the close-ups; the map tiles leave it off):
    det_math for the positions' transcendentals (earth_dateline.sea_v).
    """
    lon_cols = np.asarray(lon_cols, dtype=np.float64)
    lat_rows = np.asarray(lat_rows, dtype=np.float64)
    if not touches_area(float(lon_cols.min()), float(lon_cols.max()), float(lat_rows.min()), float(lat_rows.max()), boxes):
        return terrarium
    lon2, lat2 = np.meshgrid(lon_cols, lat_rows)
    weight = area_weight(lon2, lat2, boxes)
    sel = weight > 0.0
    if not sel.any():
        return terrarium
    fp = np.asarray(footprint_m, dtype=np.float64)
    fp = np.broadcast_to(fp[:, None] if fp.ndim == 1 else fp, lon2.shape)
    own_all = terrarium.astype(np.float64)

    # The first column and row holding each longitude and latitude, to find a position's own height
    ucol, col_first = np.unique(lon_cols, return_index=True)
    urow, row_first = np.unique(lat_rows, return_index=True)

    def sea_reader(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        c = col_first[np.searchsorted(ucol, lon)]
        r = row_first[np.searchsorted(urow, lat)]
        return area_sea(lon, lat, own_all[r, c], det)

    reader = quantised(edl.copernicus_tile if fine else copernicus90_tile)
    ground = edl.dateline_elevation(lon2[sel], lat2[sel], fp[sel], tile_reader=reader, sea_reader=sea_reader, det=det)
    w = weight[sel]
    out = terrarium.copy()
    out[sel] = (w * ground.astype(np.float64) + (1.0 - w) * own_all[sel]).astype(terrarium.dtype)
    return out
