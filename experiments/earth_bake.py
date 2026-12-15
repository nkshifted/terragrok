"""Bake tiles of the Earth world from real elevation and climate data.

Earth is the one planet that is not generated: its ground is the real planet's, resampled onto
the Mercator tile grid of earth_grid.py, and its tiles are baked once and served as static
files. No diffusion model is involved. After the heights are in place a tile goes through the
same steps as a synthesized one (surface detail, rivers and lakes, climate, masks), so the
explorer reads it like any other world.

  uv run --extra diffusion python experiments/earth_bake.py --place 45.98,7.66 --ring 1

Sources (the climate is fetched on demand and cached under out/earth_cache/):
  elevation  Copernicus GLO-90 for the ground and GEBCO for the sea floor, both cut into chunk sets
             under out/closeup_pieces/ and read by earth_source.py (land and sea come from there);
             BedMachine for Greenland and Antarctica (earth_ice.py)
  water      HydroRIVERS and HydroLAKES (see earth_hydro.py)
  climate    CHELSA V2.1 climatologies 1981-2010, bio1 / bio4 / bio12: https://chelsa-climate.org

What every Earth tile must share, for the same reason chart tiles do (see AGENTS.md): the grid,
`V_SCALE`, `DETAIL_SEED`, and per-pixel-only climate. Changing one means re-baking all.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import os
import sys
import time
import urllib.request
from collections.abc import Callable, Iterable
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation, binary_erosion, distance_transform_edt, gaussian_filter, map_coordinates, minimum_filter, uniform_filter, zoom

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_grid import (  # noqa: E402
    GRID,
    TILE_PX,
    WORLD_SPAN_M,
    EARTH_CIRCUMFERENCE_M,
    equator_m_per_px,
    merc_to_lonlat,
    node_merc,
    tile_at,
    tile_centre_lonlat,
    tile_id,
)
import earth_copernicus  # noqa: E402
import earth_dateline  # noqa: E402
import earth_source
from earth_hydro import network_reach_px, network_rivers, real_lakes, seeded_lakes  # noqa: E402
from earth_ice import RELIEF_K_MAX, RELIEF_TARGET, IceSample, apply_ice, base_exaggeration, ice_at, ice_tiles, relief_at, relief_grid  # noqa: E402
from river_carve import carve_channels  # noqa: E402
from paths import OUT_DIR, VIEWER_WORLDS_DIR  # noqa: E402
from tile_pack import pack_heights, pack_planes  # noqa: E402

CACHE_DIR = OUT_DIR / "earth_cache"
TERRARIUM_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
TERRARIUM_Z = 10  # 153 m per pixel at the equator: a little finer than a tile's own pixels
CHELSA_URL = "https://os.zhdk.cloud.switch.ch/chelsav2/GLOBAL/climatologies/1981-2010/bio/CHELSA_{name}_1981-2010_V.2.1.tif"

# Neighbourhood filters run on this much extra ground, cropped afterwards. A tile's rivers depend
# on the ground up to network_reach_px (103) beyond it, which is what sets the size.
MARGIN_PX = 112
# Real metres -> world metres, one factor for the whole planet, so real heights compare
# everywhere and a lake's flat surface stays flat. Against the map's horizontal scale this draws
# mountains about 3x taller than true proportion at the equator, 2.2x at 45 degrees and 1.6x at
# 60 (Mercator stretches the ground there, not the heights).
V_SCALE = 0.03
DETAIL_SEED = 2026
MAX_SLOPE_DEG = 72.0
MANIFEST_NAME = "earth_manifest.json"
# Raised whenever a change here or in the steps a tile goes through alters what is baked. A tile
# of an older version is baked again by the next run, so a planet is never left half and half.
BAKE_VERSION = 15  # 11: flat sea from the coarse soundings, rivers stamped segment by segment; 12: those stamps rounded alike in every tile; 13: river slopes, climate and refinement alike in neighbouring tiles; 14: rivers and lakes cut before the desert dunes, which keep away from them; lake strips too thin to draw left to the river; 15: ground, sea and land from the Copernicus and GEBCO chunk sets, the sea floor's whole depth, heights packed over a wider range
# The map tile's height file spans the deepest trench (-10935 m is -547 here) to above the highest
# ice (448): 1/64 m a step. Close-ups pack with tile_pack's own, narrower range.
MAP_HEIGHT_OFFSET = -576.0
MAP_HEIGHT_STEP = 1.0 / 64.0
SOURCE_PAD_PX = 48  # source pixels read beyond a tile's outermost sample, for the filters below (SOUNDED_BLEND_PX the widest)
# The source has small bad patches: holes a few pixels across and hundreds of metres deep.
SOURCE_PIT_M = 150.0
SOURCE_PIT_EDGE_M = 40.0


def _fetch(url: str, dest: Path, tries: int = 4) -> None:
    if dest.exists() and dest.stat().st_size > 0:
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "terrain-tile-baker"})
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = resp.read()
            tmp = dest.with_suffix(f"{dest.suffix}.{os.getpid()}.part")  # bake processes run side by side
            tmp.write_bytes(data)
            tmp.replace(dest)
            return
        except Exception:
            if attempt == tries - 1:
                raise
            time.sleep(1.5 * (attempt + 1))


def _terrarium_tile(x: int, y: int, z: int = TERRARIUM_Z) -> np.ndarray:
    from PIL import Image

    n = 2**z
    dest = CACHE_DIR / "terrarium" / str(z) / str(x % n) / f"{y}.png"
    _fetch(TERRARIUM_URL.format(z=z, x=x % n, y=y), dest)
    try:
        data = dest.read_bytes()
    except FileNotFoundError:  # another bake process cleared it from the cache: fetch it again
        _fetch(TERRARIUM_URL.format(z=z, x=x % n, y=y), dest)
        data = dest.read_bytes()
    rgb = np.asarray(Image.open(io.BytesIO(data)).convert("RGB")).astype(np.float32)
    return rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0 - 32768.0


def _terrarium_rows(gj: int, n: int = TILE_PX, margin: int = MARGIN_PX) -> tuple[int, int]:
    """First and last source tile row that grid row `gj` reads."""
    world_px = 256 * 2**TERRARIUM_Z
    lo = node_merc(gj, -margin, n) * world_px - 0.5 - SOURCE_PAD_PX
    hi = node_merc(gj, n - 1 + margin, n) * world_px - 0.5 + SOURCE_PAD_PX
    return int(math.floor(lo / 256)), int(math.floor(hi / 256))


def drop_elevation_cache(gj_done: int, gj_next: int | None) -> None:
    """Delete the cached source tiles of a finished grid row that the next row does not read.
    A whole-globe bake would otherwise keep some 60 GB of them."""
    y0, y1 = _terrarium_rows(gj_done)
    keep_from = _terrarium_rows(gj_next)[0] if gj_next is not None else y1 + 1
    root = CACHE_DIR / "terrarium" / str(TERRARIUM_Z)
    if not root.exists():
        return
    for col in root.iterdir():
        for y in range(y0, min(keep_from, y1 + 1)):
            (col / f"{y}.png").unlink(missing_ok=True)


def dry_basin_tiles(margin_px: int = MARGIN_PX) -> np.ndarray:
    """GRID x GRID booleans [gj, gi]: does the tile (with its bake margin) touch a dry basin?"""
    from earth_ocean import SIZE, load

    f = load()
    out = np.zeros((GRID, GRID), dtype=bool)
    per = SIZE / GRID  # coarse cells to a tile
    reach = margin_px / (TILE_PX - 1) * per + 1.0
    rows, cols = f["rows"].astype(np.float64) + 0.5, f["cols"].astype(np.float64) + 0.5
    for dj in (-reach, 0.0, reach):
        for di in (-reach, 0.0, reach):
            gj = np.clip(np.floor((rows + dj) / per), 0, GRID - 1).astype(np.int64)
            gi = np.floor((cols + di) / per).astype(np.int64) % GRID
            out[gj, gi] = True
    return out


def upgrade_action(bake: int | None, in_ice: bool, in_old: bool, may_exist: bool, in_join: bool = False) -> str:
    """What `upgrade_touched` does with one tile: "bake", "mark" (as this BAKE_VERSION) or "skip".
    `bake` is the tile's bake, None when there is no tile; `in_ice` that its padded ground touches
    BedMachine (`ice_tiles`); `in_old` that it is a dry basin or beside the 180 degree join (what
    versions 5 to 7 changed); `in_join` that it is in a column that meets at the join (what version
    10 changed: its ground there comes from Copernicus DEM); `may_exist` that land may stand there that the source calls sea (a
    dry basin, or ice and BedMachine land: `ice_tiles(land_only=True)`)."""
    if bake is None:
        return "bake" if may_exist else "skip"  # open sea: never a tile, and no version makes it one
    if bake == BAKE_VERSION:
        return "skip"
    if bake < 15:
        return "skip"  # 11 to 15 changed every tile with a river or flat sea (13: every tile; 14: every desert or snow tile with water; 15: every tile, a new source): `bake_all` bakes it in full
    if (in_ice and bake < 9) or (in_old and bake < 7) or in_join:
        return "bake"  # 8 and 9 changed the ground BedMachine covers, 5 to 7 the basins and the join, 10 the join's ground
    return "skip" if bake < 4 else "mark"  # older than 4: `bake_all` bakes it in full


def upgrade_touched(min_free_gb: float = 15.0) -> None:
    """Bring a planet from bake 4-9 to this BAKE_VERSION without baking all of it again. Versions
    5 to 10 each changed only some tiles: 5 and 6 the ground in dry basins below sea level (land,
    then at its true height), 7 the rivers and lakes beside the 180 degree join, 8 and 9 the ground
    BedMachine covers (Greenland, Antarctica and their seas: `ice_tiles`; 8 its surface and classes,
    9 the relief factor, its smooth read and its surface on ice-free land), 10 the ground within
    1.40625 degrees of 180 (the two join columns; Copernicus DEM, terragrok-0cv). A tile is baked if
    a version newer than its own touched it: one at bake 7 or 8 only if it touches the ice, one at
    9 only if it is in a join column. A tile
    that does not exist yet is baked where ice or BedMachine land may stand on the source's sea (an
    ice shelf) or where a dry basin is. Every other tile is the same under all these versions and is
    just marked (`upgrade_action` decides)."""
    basin = dry_basin_tiles()
    old = basin.copy()  # what versions 5 to 7 changed
    join = np.zeros_like(basin)
    join[:, 0] = join[:, GRID - 1] = True  # the two columns that meet at the join
    old |= join
    ice = ice_tiles(margin_px=MARGIN_PX)
    ice_land = ice_tiles(margin_px=MARGIN_PX, land_only=True)
    sea_log = CACHE_DIR / "sea_tiles.json"
    sea = set(json.loads(sea_log.read_text())) if sea_log.exists() else set()

    def bake_of(wid: str) -> int | None:
        p = VIEWER_WORLDS_DIR / f"{wid}.json"
        return (json.loads(p.read_text()).get("earth") or {}).get("bake") if p.exists() else None

    def action(gi: int, gj: int, bake: int | None) -> str:
        return upgrade_action(bake, bool(ice[gj, gi]), bool(old[gj, gi]), bool(basin[gj, gi] or ice_land[gj, gi]), bool(join[gj, gi]))

    todo = [(gi, gj) for gj in range(GRID) for gi in range(GRID) if ice[gj, gi] or old[gj, gi]]
    print(f"{len(todo)} tiles touch BedMachine's ice, a dry basin or the 180 degree join ({int(ice.sum())} the ice)", flush=True)
    done = 0
    for gi, gj in todo:
        wid = tile_id(gi, gj)
        if _is_baked(wid) or action(gi, gj, bake_of(wid)) != "bake":
            continue
        try:
            meta = bake_tile(gi, gj)
        except Exception as exc:
            print(f"  FAILED {wid}: {type(exc).__name__}: {exc}", flush=True)
            continue
        sea.discard(wid) if not meta.get("ocean") else sea.add(wid)
        done += 1
    sea_log.write_text(json.dumps(sorted(sea)))
    marked = 0
    for path in VIEWER_WORLDS_DIR.glob("earth_x*_y*.json"):
        if path.name.endswith((".rivers.json", ".lakes.json")):
            continue
        meta = json.loads(path.read_text())
        e = meta.get("earth") or {}
        if e.get("bake") is not None and action(e["gi"], e["gj"], e["bake"]) == "mark":
            e["bake"] = BAKE_VERSION
            path.write_text(json.dumps(meta, indent=2))
            marked += 1
    m = write_manifest()
    print(f"baked {done} tiles, marked {marked} unchanged ones as bake {BAKE_VERSION}; manifest lists {len(m['tiles'])} tiles", flush=True)


def land_tiles() -> np.ndarray:
    """GRID x GRID booleans [gj, gi]: does the tile hold any land? Read from the source at a
    coarse zoom (1.2 km pixels at the equator), so a whole-globe bake skips the open sea without
    fetching it. An islet smaller than that can be missed."""
    cache = CACHE_DIR / "land_tiles.npy"
    if cache.exists():
        # A tile wholly below sea level is still land if it lies in a dry basin (the Caspian shore)
        return np.load(cache) | dry_basin_tiles(margin_px=0)
    from PIL import Image

    z = 5
    side = 2**z

    def read(xy: tuple[int, int]) -> np.ndarray:
        dest = CACHE_DIR / "terrarium" / str(z) / str(xy[0]) / f"{xy[1]}.png"
        _fetch(TERRARIUM_URL.format(z=z, x=xy[0], y=xy[1]), dest)
        rgb = np.asarray(Image.open(dest).convert("RGB")).astype(np.float32)
        return rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0 - 32768.0

    with ThreadPoolExecutor(max_workers=16) as pool:
        tiles = list(pool.map(read, [(x, y) for y in range(side) for x in range(side)]))
    mosaic = np.vstack([np.hstack(tiles[r * side : (r + 1) * side]) for r in range(side)])
    px = mosaic.shape[0] / GRID
    land = np.zeros((GRID, GRID), dtype=bool)
    for gj in range(GRID):
        for gi in range(GRID):
            # One source pixel of overlap each way, so land on a tile's edge counts for both
            block = mosaic[max(int(gj * px) - 1, 0) : int((gj + 1) * px) + 2, max(int(gi * px) - 1, 0) : int((gi + 1) * px) + 2]
            land[gj, gi] = bool((block > 0.0).any())
    np.save(cache, land)
    return land


SEA_MIN_DEPTH = 0.2  # world metres
COARSE_Z = 7  # the coarse source, 8x coarser than TERRARIUM_Z: its sea has soundings (Kane Basin is flat to z8)
FLAT_SEA_RANGE_M = (-5.0, 10.0)  # a flat sheet at these heights is sea where the coarse source has sea
FLAT_SEA_UNSOUNDED_M = 20.0  # flat sea's floor is the coarse soundings, but at least this deep
SEA_SHELF_PX = 10  # it deepens from the shore to that floor over this many source pixels (< SOURCE_PAD_PX)...
SEA_SHELVE_M = 40.0  # ...and by at least this much a pixel, or a softened coast creeps out over it
# Where the coarse sea is deeper than FLAT_SEA_UNSOUNDED_M, neighbours this close are one sheet (Kane
# Basin's wavers between 6.2 and 6.3 m); elsewhere only equal ones are: low coast is land
FLAT_SHEET_TOL_M = 0.25
# Where flat sea meets sea with soundings, its bed starts at their depth and eases to its own over
# this many source pixels, through the water only (< SOURCE_PAD_PX). The source's soundings can
# stop on a straight line (15.0 E off Pag), and a step down to the floor there drew that line.
SOUNDED_BLEND_PX = 40


def _same_as_neighbours(a: np.ndarray, tol: np.ndarray) -> np.ndarray:
    """How many of each pixel's eight neighbours are within `tol` of it (edges: nearest)."""
    p = np.pad(a, 1, mode="edge")
    h, w = a.shape
    return sum((np.abs(p[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w] - a) <= tol).astype(np.int8) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx)


def sea_level_water(mosaic: np.ndarray, coarse: np.ndarray) -> np.ndarray:
    """Give depth to sea the source records as a flat sheet.

    Open sea has soundings, but fjords, estuaries, much coastal water and whole blocks of the
    source (Nova Scotia, the Gulf of St Lawrence, Kane Basin) are one flat value: 0 m, or a little
    above or below. They baked as bare ground, or as a trench of made-up depth beside the real
    sea floor. `coarse` is the source at COARSE_Z on the same pixels, whose sea has soundings.

    A pixel with at least six of its eight neighbours at its own value (see FLAT_SHEET_TOL_M) is
    water if that value is 0, or is in FLAT_SEA_RANGE_M where the coarse source has sea; so are the
    pixels of that value touching it. The water deepens from the land (not from sea with soundings
    beside it) over SEA_SHELF_PX to the coarse soundings, at least FLAT_SEA_UNSOUNDED_M deep; beside sea with
    soundings it starts at their depth instead and eases to that over SOUNDED_BLEND_PX. The
    rules look only a few pixels around, and the coarse source is read by position, so tiles agree.
    """
    lo, hi = FLAT_SEA_RANGE_M
    candidate = (mosaic == 0.0) | ((mosaic >= lo) & (mosaic <= hi) & (coarse < 0.0))
    if not candidate.any():
        return mosaic
    tol = np.where(coarse < -FLAT_SEA_UNSOUNDED_M, FLAT_SHEET_TOL_M, 0.0).astype(np.float32)
    seed = candidate & (_same_as_neighbours(mosaic, tol) >= 6)
    if not seed.any():
        return mosaic
    # And its rim, up to the shore: pixels of the same value beside the water
    p, ps = np.pad(mosaic, 1, mode="edge"), np.pad(seed, 1)
    h, w = mosaic.shape
    rim = np.zeros(mosaic.shape, dtype=bool)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            rim |= ps[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w] & (np.abs(p[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w] - mosaic) <= tol)
    water = candidate & (seed | rim)
    # Distance to the nearest land, capped, by repeated erosion: the same answer whatever part of
    # the world the mosaic happens to cover. Sea with soundings beside the water is not a shore.
    dist = np.zeros(mosaic.shape, dtype=np.float32)
    inside = water | (mosaic < 0.0)
    for _ in range(SEA_SHELF_PX):
        dist += inside
        inside = binary_erosion(inside, border_value=1)
    floor = np.minimum(coarse, -FLAT_SEA_UNSOUNDED_M)
    depth = np.minimum(floor * (dist / SEA_SHELF_PX), np.maximum(-dist * SEA_SHELVE_M, floor))
    # The soundings beside the water spread into it a pixel a step (the four neighbours, as the
    # erosion above), the shallowest of those reaching a pixel winning: max is exact in any order
    sounded = (mosaic < 0.0) & ~water
    if sounded.any():
        reach = np.where(sounded, mosaic, np.nan).astype(np.float32)
        steps = np.zeros(mosaic.shape, dtype=np.float32)
        for k in range(1, SOUNDED_BLEND_PX):
            r = np.pad(reach, 1, constant_values=np.nan)
            near = np.fmax(np.fmax(r[:-2, 1:-1], r[2:, 1:-1]), np.fmax(r[1:-1, :-2], r[1:-1, 2:]))
            new = water & np.isnan(reach) & ~np.isnan(near)
            if not new.any():
                break
            reach = np.where(new, near, reach)
            steps[new] = k
        t = (steps / np.float32(SOUNDED_BLEND_PX)).astype(np.float32)
        eased = reach + (depth - reach) * t
        depth = np.where(steps > 0, eased, depth)
    return np.where(water, depth, mosaic).astype(mosaic.dtype)


def fill_source_pits(mosaic: np.ndarray) -> np.ndarray:
    """Fill the source's bad patches: a pixel far below every pixel four away is a closed hole
    under 600 m across, which real ground almost never has (a canyon is open along its length
    and is left alone). Without this a river that crosses one is cut down to its floor.

    Works on source pixels, which neighbouring tiles read identically, so both fill alike."""
    ring = np.ones((9, 9), dtype=bool)
    ring[1:-1, 1:-1] = False
    out = mosaic
    seeds = np.zeros(mosaic.shape, dtype=bool)
    for _ in range(3):  # a wide hole is filled from its rim inwards
        rim = minimum_filter(out, footprint=ring, mode="nearest")
        pit = out < rim - SOURCE_PIT_M
        if not pit.any():
            break
        seeds |= pit
        out = np.where(pit, rim, out)
    if not seeds.any():
        return mosaic
    # The pixels around a hole are often partly bad too: hold them to a tighter limit
    rim = minimum_filter(out, footprint=ring, mode="nearest")
    edge = binary_dilation(seeds, iterations=3) & (out < rim - SOURCE_PIT_EDGE_M)
    return np.where(edge, rim, out).astype(mosaic.dtype)


def coarse_on_mosaic(tx0: int, ty0: int, shape: tuple[int, int], z: int = TERRARIUM_Z) -> np.ndarray:
    """The source at COARSE_Z, read at the pixels of a zoom-`z` mosaic whose first tile is
    (tx0, ty0). By position alone, so every mosaic over a place reads the same values there."""
    f = 2.0 ** (z - COARSE_Z)
    h, w = shape
    # Mosaic pixel centres in coarse pixels
    cy = (ty0 * 256 + np.arange(h) + 0.5) / f - 0.5
    cx = (tx0 * 256 + np.arange(w) + 0.5) / f - 0.5
    cty0, cty1 = int(math.floor((cy[0] - 1) / 256)), int(math.floor((cy[-1] + 1) / 256))
    ctx0, ctx1 = int(math.floor((cx[0] - 1) / 256)), int(math.floor((cx[-1] + 1) / 256))
    max_ty = 2**COARSE_Z - 1
    jobs = [(tx, min(max(ty, 0), max_ty)) for ty in range(cty0, cty1 + 1) for tx in range(ctx0, ctx1 + 1)]
    with ThreadPoolExecutor(max_workers=8) as pool:
        tiles = list(pool.map(lambda j: _terrarium_tile(j[0], j[1], COARSE_Z), jobs))
    cw = ctx1 - ctx0 + 1
    grid = np.vstack([np.hstack(tiles[r * cw : (r + 1) * cw]) for r in range(cty1 - cty0 + 1)])
    yy, xx = np.meshgrid(cy - cty0 * 256, cx - ctx0 * 256, indexing="ij")
    return map_coordinates(grid, [yy, xx], order=1, mode="nearest").astype(np.float32)


@lru_cache(maxsize=1)
def area_boxes() -> list:
    """The source's bad boxes (experiments/source_defects.json), read once per process."""
    return earth_copernicus.load_boxes()


def read_elevation(gi: int, gj: int, n: int = TILE_PX, margin: int = MARGIN_PX) -> np.ndarray:
    """Real elevation (metres, sea floor negative) at the tile's samples plus `margin` around."""
    world_px = 256 * 2**TERRARIUM_Z
    k = np.arange(-margin, n + margin, dtype=np.float64)
    sx = np.array([node_merc(gi, v, n) for v in k]) * world_px - 0.5
    sy = np.array([node_merc(gj, v, n) for v in k]) * world_px - 0.5
    pad = SOURCE_PAD_PX
    tx0, tx1 = int(math.floor((sx[0] - pad) / 256)), int(math.floor((sx[-1] + pad) / 256))
    ty0, ty1 = int(math.floor((sy[0] - pad) / 256)), int(math.floor((sy[-1] + pad) / 256))
    max_ty = 2**TERRARIUM_Z - 1
    jobs = [(tx, min(max(ty, 0), max_ty)) for ty in range(ty0, ty1 + 1) for tx in range(tx0, tx1 + 1)]
    with ThreadPoolExecutor(max_workers=16) as pool:
        tiles = list(pool.map(lambda j: _terrarium_tile(*j), jobs))
    w = tx1 - tx0 + 1
    mosaic = np.vstack([np.hstack(tiles[r * w : (r + 1) * w]) for r in range(ty1 - ty0 + 1)])
    mosaic = sea_level_water(fill_source_pits(mosaic), coarse_on_mosaic(tx0, ty0, mosaic.shape))
    # The source is ~1.6x finer than the tile: soften it by that much before point sampling
    step = float(sx[1] - sx[0])
    if step > 1.0:
        mosaic = gaussian_filter(mosaic, sigma=0.42 * step)
    yy, xx = np.meshgrid(sy - ty0 * 256, sx - tx0 * 256, indexing="ij")
    elev = map_coordinates(mosaic, [yy, xx], order=1, mode="nearest").astype(np.float32)
    # Terrarium is stitched badly north of 60 N and in the boxes of source_defects.json: there the
    # ground comes from Copernicus (GLO-90 for a tile), read at each row's own metres per pixel.
    # Then the same near 180 degrees from earth_dateline, which wins there. Both are blended in
    # last, so the filters above never see the shift.
    lons = np.array([merc_to_lonlat(node_merc(gi, v, n), 0.5)[0] for v in k])
    lats = np.array([merc_to_lonlat(0.5, node_merc(gj, v, n))[1] for v in k])
    footprint = equator_m_per_px(n) * np.cos(np.radians(lats))
    elev = earth_copernicus.blend_copernicus(elev, lons, lats, footprint, False, area_boxes())
    return earth_dateline.blend_dateline(elev, lons, lats, footprint)


def read_ground(gi: int, gj: int, n: int = TILE_PX, margin: int = MARGIN_PX) -> tuple[np.ndarray, np.ndarray]:
    """`(elev_m float32, land bool)` at the tile's samples plus `margin` around, from the prepared
    ground and depth sets (earth_source.sample): each sample averages the ground under its own
    pixel, so the source's resolution never shows through, and land is decided there, not by height."""
    k = np.arange(-margin, n + margin, dtype=np.float64)
    lons = np.array([merc_to_lonlat(node_merc(gi, v, n), 0.5)[0] for v in k])
    lats = np.array([merc_to_lonlat(0.5, node_merc(gj, v, n))[1] for v in k])
    footprint = equator_m_per_px(n) * np.cos(np.radians(lats))
    lon2, lat2 = np.meshgrid(lons, lats)
    foot2 = np.broadcast_to(footprint[:, None], lon2.shape)
    elev, land = earth_source.sample(lon2.ravel(), lat2.ravel(), foot2.ravel(), earth_source.ground("90"), earth_source.depth())
    shape = (len(lats), len(lons))
    return elev.reshape(shape), land.reshape(shape)


def final_land(land: np.ndarray, ice: IceSample | None, ice_land: np.ndarray | None) -> np.ndarray:
    """Where the tile is land: the source's, except that where BedMachine speaks (`ice`, Greenland
    and Antarctica) its ocean overrules the source and its land (`ice_land`) is added."""
    if ice is None or ice_land is None:
        return land
    return (land & ~(ice.ocean >= 0.5)) | ice_land


def candidate_tiles(ground_tiles: Iterable[str]) -> np.ndarray:
    """GRID x GRID booleans [gj, gi]: does the tile's lon/lat box overlap the 1 degree square of any
    of the named ground tiles (Copernicus names such as Copernicus_DSM_COG_30_N44_00_E015_00_DEM)?"""
    import closeup_pieces as cp

    out = np.zeros((GRID, GRID), dtype=bool)
    # Each square falls in a short run of columns and rows, found by search on the tile edges
    wests = np.array([cp.tile_lonlat_bounds(gi, 0)[0] for gi in range(GRID + 1)])  # edge GRID is the east edge
    norths = np.array([cp.tile_lonlat_bounds(0, gj)[3] for gj in range(GRID + 1)])  # edge GRID is the south edge
    for name in ground_tiles:
        la, lo = earth_source._floors_of(name)
        # Columns: from the first whose east edge is past the square's west edge, to the last whose west edge is before its east edge
        gi0 = int(np.searchsorted(wests, lo, side="right")) - 1
        gi1 = int(np.searchsorted(wests, lo + 1, side="left")) - 1
        # Rows likewise; north edges fall as gj rises, so search their negatives
        gj0 = int(np.searchsorted(-norths, -(la + 1), side="right")) - 1
        gj1 = int(np.searchsorted(-norths, -la, side="left")) - 1
        out[max(gj0, 0) : min(gj1, GRID - 1) + 1, max(gi0, 0) : min(gi1, GRID - 1) + 1] = True
    return out


def read_climate(gi: int, gj: int, n: int = 512, margin: int = 16) -> dict[str, np.ndarray]:
    """Mean temperature (deg C), yearly rainfall (mm) and temperature seasonality (sd x 100) over
    the tile plus `margin`, at n + 2*margin samples a side. Cached per tile."""
    cache = CACHE_DIR / "climate" / f"{tile_id(gi, gj)}_{n}_{margin}.npz"
    if cache.exists():
        with np.load(cache) as z:
            return {k: z[k] for k in z.files}
    import rasterio
    from rasterio.windows import from_bounds

    k = np.arange(-margin, n + margin, dtype=np.float64)
    lons = np.array([merc_to_lonlat(node_merc(gi, v, n), 0.5)[0] for v in k])
    lats = np.array([merc_to_lonlat(0.5, node_merc(gj, v, n))[1] for v in k])
    out: dict[str, np.ndarray] = {}
    for key, name in (("temp", "bio1"), ("precip", "bio12"), ("season", "bio4")):
        # Read from a local copy when there is one (out/earth_cache/chelsa/, 1.2 GB for the three):
        # over the network each tile waits half a minute for its windows
        url = CHELSA_URL.format(name=name)
        local = CACHE_DIR / "chelsa" / url.rsplit("/", 1)[1]
        with rasterio.open(str(local) if local.exists() else "/vsicurl/" + url) as ds:
            west, east = max(lons[0] - 0.1, -180.0), min(lons[-1] + 0.1, 180.0)
            south, north = max(lats[-1] - 0.1, -89.9), min(lats[0] + 0.1, 83.9)
            win = from_bounds(west, south, east, north, ds.transform).round_offsets().round_lengths()
            raw = ds.read(1, window=win).astype(np.float32)
            tr = ds.window_transform(win)
            val = raw * float(ds.scales[0]) + float(ds.offsets[0])
            col = (np.clip(lons, west, east) - tr.c) / tr.a - 0.5
            row = (np.clip(lats, south, north) - tr.f) / tr.e - 0.5
            rr, cc = np.meshgrid(row, col, indexing="ij")
            out[key] = map_coordinates(val, [rr, cc], order=1, mode="nearest").astype(np.float32)
    cache.parent.mkdir(parents=True, exist_ok=True)
    # Written aside and moved in whole: another bake process baking the same tile reads it
    # meanwhile, and a half-written file failed it (BadZipFile)
    tmp = cache.with_name(f"{cache.stem}.{os.getpid()}.tmp.npz")
    np.savez_compressed(tmp, **out)
    tmp.replace(cache)
    return out


# Land below sea level (the source's own ground, any of it, not only the dry basins of the old
# earth_ocean table) keeps its true height. What tells the explorer it is not sea is the lake mask:
# a lake's own water is 255 there, and inland ground is this low value, which is enough to keep the
# sea's surface, boats and beach colours off it (NOT_SEA_MASK in viewer/src/vehiclePhysics.js is the
# reader; LAKE_MASK_MIN in basins.py).
INLAND_MASK = 32


WATER_CALM_PX = (4.0, 16.0)  # the refinement is off this close to water, full this far away


def near_water(wet: np.ndarray, lake: np.ndarray) -> np.ndarray:
    """1 at and near a river or lake, fading to 0 over WATER_CALM_PX (pixels from the water).
    Distances are measured on the padded tile, whose margin covers them, so neighbours agree."""
    water = (wet > 0.05) | lake
    if not water.any():
        return np.zeros(wet.shape, dtype=np.float32)
    d = distance_transform_edt(~water)
    near, far = WATER_CALM_PX
    return np.clip((far - d) / (far - near), 0.0, 1.0).astype(np.float32)


def to_world_heights(elev_m: np.ndarray, land: np.ndarray, relief: np.ndarray | None = None) -> np.ndarray:
    """Land scaled by V_SCALE (also where it lies below sea level: a dry basin, a lake's bed); the
    sea floor at a twentieth of its depth, with no lower stop, so the deepest trench keeps its
    place. `land` is the tile's land mask (read_ground, final_land), not decided by height here.
    `relief` is a per-pixel factor land is stretched by as well (earth_ice.relief_grid: the ice
    sheets, drawn steeper toward the poles), or None for 1; the sea is never stretched."""
    # The bed starts SEA_MIN_DEPTH under the surface, however shallow the water: a bed a hair
    # below the sea shows through it as bare mud, and flickers against it from a distance
    scale = V_SCALE if relief is None else V_SCALE * relief
    return np.where(land, elev_m * scale, np.minimum(elev_m * 0.05, -SEA_MIN_DEPTH)).astype(np.float32)


def tile_lakes(
    carved: np.ndarray, lake_mask: np.ndarray, lake_level: np.ndarray, land: np.ndarray, elev_m: np.ndarray
) -> tuple[np.ndarray, list[dict], int]:
    """The tile's lake mask, lakes and lake grid (seeded_lakes), with the inland mark on land below
    sea level. What is ocean is the source's sea (`land` False), never the height: a lake at sea
    level whose bed is cut below 0 and meets a river bed running to the tile's edge is still a lake
    (Caxiuana Bay, 1.7S 51.4W, was thrown away but for scattered pixels), and a lake outline that
    lies over the source's sea is not. `elev_m` is the real ground, before any cutting."""
    lak_u8, lakes_data, lake_grid = seeded_lakes(carved, lake_mask, lake_level, WORLD_SPAN_M, inland=land)
    below = land & (elev_m < 0.0)
    return np.maximum(lak_u8, np.where(below, INLAND_MASK, 0).astype(np.uint8)), lakes_data, lake_grid


def climate_on_tile(grid: np.ndarray, n: int, margin: int, clim_margin: int) -> np.ndarray:
    """A climate raster from read_climate (a tile of c samples a side plus `clim_margin`)
    at the tile's own pixels plus `margin`. Pixel k of the tile lies at coarse sample
    clim_margin + k (c - 1) / (n - 1): placed so, neighbours read the same climate where they
    meet. (A plain zoom of the padded raster stretches the margins too, a few hundredths of a
    sample off at the edge, and the two sides of an edge disagreed.)"""
    c = grid.shape[0] - 2 * clim_margin
    pos = clim_margin + np.arange(-margin, n + margin, dtype=np.float64) * (c - 1) / (n - 1)
    i0 = np.clip(np.floor(pos).astype(np.int64), 0, grid.shape[0] - 2)
    w = (pos - i0).astype(np.float32)
    g = grid.astype(np.float32)
    rows = g[i0] * (1.0 - w)[:, None] + g[i0 + 1] * w[:, None]
    return np.ascontiguousarray(rows[:, i0] * (1.0 - w)[None, :] + rows[:, i0 + 1] * w[None, :])


def bake_tile(gi: int, gj: int, n: int = TILE_PX, worlds_dir: Path = VIEWER_WORLDS_DIR) -> dict:
    # Imported here: these live beside the diffusion engine, and importing that module loads torch
    from basins import dry_landlocked_basins
    from biome_profile import compute_biome_hydrology_profile
    from chart import CLIMATE_PRECIP_RANGE, CLIMATE_TEMP_RANGE, CLIMATE_VERSION, pack_climate
    from export_viewer_worlds import compute_curvature_ao, find_landmarks
    from stage2_server import _apply_biome_surface_refinement, _relax_angle_of_repose

    t0 = time.perf_counter()
    world_id = tile_id(gi, gj)
    margin = MARGIN_PX
    pad_n = n + 2 * margin
    elev_m, src_land = read_ground(gi, gj, n, margin)
    t_elev = time.perf_counter() - t0
    k = np.arange(-margin, n + margin, dtype=np.float64)
    u_axis = np.array([node_merc(gi, a, n) for a in k])
    v_axis = np.array([node_merc(gj, a, n) for a in k])
    # Greenland and Antarctica: the source's ice is patched with bedrock (false seas, steps,
    # trenches), so BedMachine's surface and classes take over, per pixel (earth_ice.py)
    ice = ice_at(u_axis, v_axis)
    elev_m, ice_land = apply_ice(elev_m, ice)
    land = final_land(src_land, ice, ice_land)
    core = slice(margin, -margin)
    if not land[core, core].any():
        # A tile an earlier bake found land in (a change of rule can turn a speck of coast into
        # sea): take its files away, or the old tile stays on the map beside its new neighbours
        for stale in worlds_dir.glob(f"{world_id}.*"):
            stale.unlink()
        return {"id": world_id, "gi": gi, "gj": gj, "ocean": True}

    # Where BedMachine covers the ground, land is stretched toward RELIEF_TARGET times true
    # steepness by a factor of latitude and cover alone, so neighbours agree (earth_ice.relief_factor)
    relief = relief_grid(v_axis, ice, V_SCALE)
    elev = to_world_heights(elev_m, land, relief=relief)
    # Heights are drawn about 2-3x true proportion, so a real 45 degree face is near 70 here.
    # A lower limit shaves the great peaks (58 took 300 m off Everest).
    elev = _relax_angle_of_repose(elev, cell_size_m=WORLD_SPAN_M / n, max_slope_deg=MAX_SLOPE_DEG, iterations=6)

    clim_margin = margin * 512 // n
    clim = read_climate(gi, gj, 512, clim_margin)
    temp_c, precip_mm, t_season = (climate_on_tile(clim[k], n, margin, clim_margin) for k in ("temp", "precip", "season"))

    # Lakes and rivers are cut in on the padded ground, from data that is the same for every
    # tile, so what is cut near an edge is the same in the tile beyond it. They are cut in on the
    # real ground, before the refinement below: its desert dunes rise and fall by up to 5 world
    # metres (170 real), and a river's water follows the lowest ground along it, so a dune trough
    # on a valley floor pulled whole rivers 100 m under the lakes they run into (the Colorado at
    # Lake Havasu, 34.55N 114.37W)
    world_m_per_px = WORLD_SPAN_M / (n - 1)
    assert margin >= network_reach_px(world_m_per_px), "the margin must cover what a tile's rivers depend on"
    elev, lake_pad, level_pad = real_lakes(
        elev, gi, gj, n, margin, v_scale=V_SCALE, ice=None if ice is None else ice.ice, relief_at=lambda u, v: relief_at(u, v, V_SCALE),
        inland_lake=earth_source.lake_is_inland,
    )
    courses, rivers_data = network_rivers(elev, lake_pad, level_pad, gi, gj, n, margin, world_m_per_px)
    lake_block = binary_dilation(lake_pad, iterations=1) if lake_pad.any() else None
    elev, wet = carve_channels(elev, courses, world_m_per_px, blocked=lake_block)

    # The refinement smooths ground colder than -2.5 C into snowfields, which suits invented
    # terrain; real ice is already in the heights, and smoothing it flattens every high summit
    refined = _apply_biome_surface_refinement(
        elev,
        np.maximum(temp_c, -2.5),
        precip_mm,
        world_span_m=WORLD_SPAN_M * pad_n / n,
        seed=DETAIL_SEED,
        origin_px=(float(gi * (n - 1) - margin), float(gj * (n - 1) - margin)),
        min_weight=0.0,  # a pass any weight at all calls for, or two tiles disagree at their edge
    )
    # ...and leaves rivers, lakes and the ground beside them as they are: a floodplain or a
    # shore has no dunes, and a trough beside the water would stand lower than the water
    elev = elev + (refined - elev) * (1.0 - near_water(wet, lake_pad))
    crop = slice(margin, margin + n)
    lake_mask = np.ascontiguousarray(lake_pad[crop, crop])
    lake_level = np.ascontiguousarray(level_pad[crop, crop])
    carved = np.ascontiguousarray(elev[crop, crop])
    riv_u8 = np.clip(wet[crop, crop] * 255.0, 0, 255).astype(np.uint8)
    temp_c = np.ascontiguousarray(temp_c[crop, crop])
    precip_mm = np.ascontiguousarray(precip_mm[crop, crop])
    t_season = np.ascontiguousarray(t_season[crop, crop])
    ice_frac = ice_cover = None
    if ice is not None:
        # The climate raster's alpha holds the ice class (chart.pack_climate); `ice` includes the
        # shelves. Finite only: a NaN would pack as full ice
        ice_cover = np.nan_to_num(np.ascontiguousarray(ice.cover[crop, crop]), nan=0.0)
        ice_frac = np.nan_to_num(np.ascontiguousarray(ice.ice[crop, crop]), nan=0.0)

    hydro_prof = compute_biome_hydrology_profile(carved, temp_c, precip_mm, (n / 512.0) ** 2)
    lak_u8, lakes_data, lake_grid = tile_lakes(
        carved, lake_mask, lake_level, np.ascontiguousarray(land[crop, crop]), np.ascontiguousarray(elev_m[crop, crop])
    )
    carved, _salt = dry_landlocked_basins(carved, lak_u8)

    elev_ao = zoom(carved, 1024.0 / n, order=1).astype(np.float32) if n > 1024 else carved
    curv = compute_curvature_ao(elev_ao)
    curv_u8 = np.clip(zoom(curv.astype(np.float32), n / float(curv.shape[0]), order=1), 0, 255).astype(np.uint8)
    wet_seed = np.clip((riv_u8.astype(np.float32) + lak_u8.astype(np.float32)) / 255.0, 0.0, 1.0)
    wet_halo = 0.0
    if wet_seed.max() > 0.01:
        wet_1k = gaussian_filter(zoom(wet_seed, 1024.0 / n, order=1), sigma=10.0)
        wet_halo = zoom(wet_1k, n / 1024.0, order=1)
    moisture = np.clip(hydro_prof["abs_moist"] + wet_halo * 0.75, 0.0, 1.0)
    masks = np.stack([riv_u8, lak_u8, curv_u8, (moisture * 255.0).astype(np.uint8)], axis=-1)

    worlds_dir.mkdir(parents=True, exist_ok=True)
    climate_n = 512
    # Packed rasters (tile_pack.py): a quarter of the raw size, which is what makes a whole
    # planet of tiles storable
    clim_rgba = pack_climate(temp_c, precip_mm, t_season, climate_n, ice=ice_frac, cover=ice_cover).reshape(climate_n, climate_n, 4)
    (worlds_dir / f"{world_id}.climate.u8z").write_bytes(pack_planes(clim_rgba))
    (worlds_dir / f"{world_id}.height.u16z").write_bytes(pack_heights(carved, MAP_HEIGHT_OFFSET, MAP_HEIGHT_STEP))
    (worlds_dir / f"{world_id}.masks.u8z").write_bytes(pack_planes(masks.astype(np.uint8)))
    for old in ("climate.u8", "height.f32", "masks.u8"):  # an earlier, unpacked bake of this tile
        (worlds_dir / f"{world_id}.{old}").unlink(missing_ok=True)
    (worlds_dir / f"{world_id}.rivers.json").write_text(json.dumps(rivers_data))
    (worlds_dir / f"{world_id}.lakes.json").write_text(json.dumps(lakes_data))

    lon, lat = tile_centre_lonlat(gi, gj)
    where = f"{abs(lat):.0f}°{'N' if lat >= 0 else 'S'} {abs(lon):.0f}°{'E' if lon >= 0 else 'W'}"
    m_per_px = equator_m_per_px(n) * math.cos(math.radians(lat))
    meta = {
        "id": world_id,
        "title": f"Earth · {where} ({hydro_prof['biome']})",
        "subtitle": f"{hydro_prof['biome']} ({hydro_prof['mean_t']:.0f}°C, {hydro_prof['mean_p']:.0f}mm) · real terrain, {m_per_px:.0f} m/px",
        "size": n,
        "climateSize": climate_n,
        "lakeGridSize": lake_grid,
        "resolution": f"{n // 1024}K",
        "biome": hydro_prof["biome"],
        "worldSpan": WORLD_SPAN_M,
        "minElev": round(float(carved.min()), 2),
        "maxElev": round(float(carved.max()), 2),
        "seaLevel": 0.0,
        "hasClimate": True,
        "climateVersion": CLIMATE_VERSION,
        "hasRock": False,
        "packed": {"heightOffset": MAP_HEIGHT_OFFSET, "heightStep": MAP_HEIGHT_STEP},
        "tempRange": list(CLIMATE_TEMP_RANGE),
        "precipRange": list(CLIMATE_PRECIP_RANGE),
        "riverCount": len(rivers_data),
        "lakeCount": len(lakes_data),
        # Marks an Earth tile: the explorer streams its neighbours from static files by grid index
        "earth": {
            "grid": GRID,
            "bake": BAKE_VERSION,
            "gi": gi,
            "gj": gj,
            "latDeg": round(lat, 3),
            "lonDeg": round(lon, 3),
            "vScale": V_SCALE,
            # Land BedMachine covers is stretched by a factor of latitude (earth_ice.relief_factor)
            "relief": {"target": RELIEF_TARGET, "kMax": RELIEF_K_MAX, "base": round(base_exaggeration(V_SCALE), 5)},
            "realMetresPerPx": round(m_per_px, 1),
        },
        "landmarks": find_landmarks(carved, riv_u8, lak_u8, lakes_data, rivers_data, WORLD_SPAN_M),
    }
    (worlds_dir / f"{world_id}.json").write_text(json.dumps(meta, indent=2))
    print(
        f"  {world_id} {where}: {hydro_prof['biome']}, {len(rivers_data)} rivers, {len(lakes_data)} lakes, "
        f"heights {meta['minElev']:.0f}..{meta['maxElev']:.0f} m ({t_elev:.1f}s fetch, {time.perf_counter() - t0:.1f}s total)",
        flush=True,
    )
    return meta


def write_manifest(worlds_dir: Path = VIEWER_WORLDS_DIR) -> dict:
    """List the baked tiles; a grid position that is not listed is open sea."""
    tiles = []
    for p in sorted(worlds_dir.glob("earth_x*_y*.json")):
        if p.name.count(".") != 1:
            continue  # the tile's rivers / lakes files
        e = json.loads(p.read_text()).get("earth") or {}
        if "gi" in e:
            tiles.append([e["gi"], e["gj"]])
    manifest = {"grid": GRID, "tilePx": TILE_PX, "worldSpan": WORLD_SPAN_M, "vScale": V_SCALE, "tiles": tiles}
    (worlds_dir / MANIFEST_NAME).write_text(json.dumps(manifest))
    return manifest


def _sample_grid(
    lons: np.ndarray,
    lats: np.ndarray,
    footprint_per_row: np.ndarray,
    sample_fn: Callable[[np.ndarray, np.ndarray, np.ndarray], tuple[np.ndarray, np.ndarray]],
    rows_per_block: int,
    cols_per_block: int,
) -> tuple[np.ndarray, np.ndarray]:
    """`(elev float32, land bool)` over the grid of `lons` by `lats`, sampled a block of rows and columns at a time.

    The sampler holds several arrays per position, so rows come in bands; and it reads every
    degree between a call's west and east ends (earth_dateline.box_mean), which at the 180 degree line
    counts a floor twice if one call spans the whole globe. Columns come in blocks too, so none does."""
    elev = np.empty((len(lats), len(lons)), dtype=np.float32)
    land = np.empty((len(lats), len(lons)), dtype=bool)
    for r0 in range(0, len(lats), rows_per_block):
        r1 = min(r0 + rows_per_block, len(lats))
        for c0 in range(0, len(lons), cols_per_block):
            c1 = min(c0 + cols_per_block, len(lons))
            lon2, lat2 = np.meshgrid(lons[c0:c1], lats[r0:r1])
            foot2 = np.broadcast_to(np.asarray(footprint_per_row)[r0:r1, None], lon2.shape)
            e, lnd = sample_fn(lon2.ravel(), lat2.ravel(), foot2.ravel())
            elev[r0:r1, c0:c1], land[r0:r1, c0:c1] = e.reshape(lon2.shape), lnd.reshape(lon2.shape)
    return elev, land


def write_overview(worlds_dir: Path = VIEWER_WORLDS_DIR, size: int = 4096) -> Path:
    """The map the globe page's Earth picker shows, flat and wrapped on its globe: the whole
    Mercator square as shaded relief."""
    from PIL import Image

    centres = (np.arange(size, dtype=np.float64) + 0.5) / size
    lons = np.array([merc_to_lonlat(u, 0.5)[0] for u in centres])
    lats = np.array([merc_to_lonlat(0.5, v)[1] for v in centres])
    # Each cell averages the ground under its own width, as a tile's samples do
    footprint = EARTH_CIRCUMFERENCE_M / size * np.cos(np.radians(lats))
    ground, depth = earth_source.ground("90"), earth_source.depth()
    elev, src_land = _sample_grid(lons, lats, footprint, lambda lo, la, fp: earth_source.sample(lo, la, fp, ground, depth), 256, 512)
    # On the ice sheets BedMachine decides the heights and land against sea, as in the tiles: the
    # ice surface's relief, and sea where the source has slabs of sea ice (82.14N 58.86W)
    ice = ice_at(centres, centres)
    elev, ice_land = apply_ice(elev, ice)

    # Land below sea level (a dry basin) is land, not the sea its height suggests; and land under a
    # metre sits at the tint's green stop, not between it and the sea's blue
    elev = np.where(final_land(src_land, ice, ice_land) & (elev < 1.0), 1.0, elev)
    # Lakes are drawn from the lake data below; under one, the source may give its bed, which
    # for the Caspian is below sea level and would be tinted as sea
    lake = _lake_coverage(size)
    elev = np.where((lake > 0.5) & (elev <= 0.0), 1.0, elev)
    # Height tints: sea by depth, land from lowland green through dry brown to snow
    stops_m = np.array([-8000, -4000, -200, 0, 1, 250, 900, 1800, 3000, 4500, 6500], dtype=np.float32)
    stops_rgb = np.array(
        [[8, 22, 48], [14, 40, 84], [34, 84, 138], [70, 132, 176], [96, 132, 84], [122, 148, 92],
         [164, 160, 104], [158, 132, 96], [136, 116, 100], [206, 204, 204], [250, 250, 252]], dtype=np.float32)  # fmt: skip
    rgb = np.stack([np.interp(elev, stops_m, stops_rgb[:, c]) for c in range(3)], axis=-1)
    rgb = _tint_permanent_ice(rgb, elev, size, ice)
    rgb = rgb * (1.0 - lake[..., None]) + np.array(LAKE_RGB, dtype=np.float32) * lake[..., None]
    gy, gx = np.gradient(np.where(elev > 0, elev, elev * 0.15))
    shade = np.clip(1.0 + (-gx - gy) / (900.0 * 2048.0 / size), 0.55, 1.35)  # the same relief at any size
    shade = shade + lake * (1.0 - shade)  # a lake's surface is flat
    out = np.clip(rgb * shade[..., None], 0, 255).astype(np.uint8)
    dest = worlds_dir / "earth_overview.jpg"
    Image.fromarray(out).save(dest, quality=86)
    return dest


LAKE_RGB = (46, 102, 160)  # a little deeper than the shallow sea, so a lake reads against a coast


def _lake_coverage(size: int) -> np.ndarray:
    """How much of each pixel of the map HydroLAKES' lakes cover, 0..1. Height alone shows no
    lakes: Lake Victoria is 1,100 m up and the Dead Sea 400 m down."""
    from PIL import Image, ImageDraw

    from earth_hydro import load_lakes

    lakes = load_lakes()
    big = size * 2  # drawn at twice the size and averaged down, for soft shores
    img = Image.new("L", (big, big), 0)
    draw = ImageDraw.Draw(img)
    for r in range(len(lakes["bbox"])):
        ll = lakes["xy"][lakes["off"][r] : lakes["off"][r + 1]].astype(np.float64)
        u = (ll[:, 0] + 180.0) / 360.0
        lat = np.radians(np.clip(ll[:, 1], -85.0, 85.0))
        v = 0.5 - np.log(np.tan(np.pi / 4.0 + lat / 2.0)) / (2.0 * np.pi)
        island = r > 0 and lakes["ring_lake"][r - 1] == lakes["ring_lake"][r]
        draw.polygon([(float(a) * big, float(b) * big) for a, b in zip(u, v)], fill=0 if island else 255)
    return (np.asarray(img, dtype=np.float32) / 255.0).reshape(size, 2, size, 2).mean(axis=(1, 3))


def _tint_permanent_ice(rgb: np.ndarray, elev: np.ndarray, size: int, sample: IceSample | None) -> np.ndarray:
    """Whiten land that stays frozen through its summer (ice sheets, ice caps and shelves).
    Height alone cannot show them: Greenland's ice is no higher than the Rockies. Needs the
    local CHELSA files; without them the map is left as it is."""
    files = {k: CACHE_DIR / "chelsa" / CHELSA_URL.format(name=k).rsplit("/", 1)[1] for k in ("bio1", "bio4")}
    if not all(p.exists() for p in files.values()):
        return rgb
    import rasterio
    from rasterio.enums import Resampling

    grids = {}
    for key, path in files.items():
        with rasterio.open(path) as ds:
            raw = ds.read(1, out_shape=(ds.height // 10, ds.width // 10), resampling=Resampling.average, masked=True)
            val = raw.astype(np.float32) * float(ds.scales[0]) + float(ds.offsets[0])
            grids[key] = (val.filled(np.nan), ds.bounds)
    lats = np.array([merc_to_lonlat(0.5, (j + 0.5) / size)[1] for j in range(size)])
    lons = np.array([merc_to_lonlat((i + 0.5) / size, 0.5)[0] for i in range(size)])
    fields = {}
    for key, (val, b) in grids.items():
        row = np.clip(((b.top - lats) / (b.top - b.bottom) * val.shape[0]).astype(int), 0, val.shape[0] - 1)
        col = np.clip(((lons - b.left) / (b.right - b.left) * val.shape[1]).astype(int), 0, val.shape[1] - 1)
        fields[key] = val[np.ix_(row, col)]
    # Warmest month, near enough: the yearly mean plus 1.4 standard deviations of the months
    summer_c = fields["bio1"] + 1.4 * fields["bio4"] / 100.0
    polar = (np.abs(lats) > 60.0)[:, None]
    # Floating ice shelves have no climate record: frozen if they are polar and above the sea
    frozen = np.where(np.isnan(summer_c), polar, summer_c < 1.5) & (elev > 0.0)
    # The source gives the rock under parts of the ice sheets, which lies below sea level and
    # would show as lakes of open sea inside Greenland and Antarctica: close those over
    from scipy.ndimage import binary_closing, binary_fill_holes

    frozen = binary_fill_holes(binary_closing(frozen, iterations=4 * size // 2048))
    # Where BedMachine speaks (Greenland, Antarctica) its ice class (`sample`, ice_at on the map's
    # pixel centres) is the answer: no hole-filling
    if sample is not None:
        cover = np.nan_to_num(sample.cover, nan=0.0)
        frozen = np.where(cover >= 0.5, np.nan_to_num(sample.ice, nan=0.0) >= 0.5, frozen)
    ice = gaussian_filter(frozen.astype(np.float32), sigma=1.2 * size / 2048.0)[..., None]
    return rgb * (1.0 - ice) + np.array([236.0, 242.0, 248.0], dtype=np.float32) * ice


def _is_baked(wid: str, worlds_dir: Path = VIEWER_WORLDS_DIR) -> bool:
    """Baked in the current form: packed, and by this BAKE_VERSION."""
    p = worlds_dir / f"{wid}.json"
    if not p.exists() or not (worlds_dir / f"{wid}.height.u16z").exists():
        return False
    meta = json.loads(p.read_text())
    return "packed" in meta and meta.get("earth", {}).get("bake") == BAKE_VERSION


def bake_all(rows: range, min_free_gb: float, force: bool, drop_cache: bool = False, worlds_dir: Path = VIEWER_WORLDS_DIR) -> None:
    """Bake every land tile of `rows`, north to south. Safe to stop and run again: finished
    tiles are skipped, and a tile that fails is reported and left for the next run."""
    import shutil

    # A partly cut set would bake only part of the planet, and a clean-up after it would drop the rest
    problems = earth_source.prepared_sets_complete(earth_source.ground("90"), earth_source.depth())
    if problems:
        raise SystemExit("the prepared sets are not complete, nothing baked:\n  " + "\n  ".join(problems))
    # Every tile over a ground tile is tried. An ice shelf stands on what the ground calls sea, so
    # BedMachine's land is added
    land = candidate_tiles(earth_source.ground("90").tiles) | ice_tiles(margin_px=0, land_only=True)
    sea_log = CACHE_DIR / "sea_tiles_v15.json"  # tiles over a ground tile that hold no land
    sea = set(json.loads(sea_log.read_text())) if sea_log.exists() else set()
    todo = [(gi, gj) for gj in rows for gi in range(GRID) if land[gj, gi]]
    print(f"{len(todo)} land tiles in rows {rows.start}..{rows.stop - 1}", flush=True)
    done = failed = 0
    t0 = time.perf_counter()
    row_list = [gj for gj in rows if land[gj].any()]
    for gj in row_list:
        for gi in range(GRID):
            if not land[gj, gi]:
                continue
            wid = tile_id(gi, gj)
            if wid in sea or (not force and _is_baked(wid, worlds_dir)):
                continue
            free_gb = shutil.disk_usage(worlds_dir).free / 1e9
            if free_gb < min_free_gb:
                write_manifest(worlds_dir)
                raise SystemExit(f"stopped before {wid}: {free_gb:.1f} GB free is under --min-free-gb {min_free_gb}")
            try:
                meta = bake_tile(gi, gj, worlds_dir=worlds_dir)
            except Exception as exc:  # one bad tile must not end a day-long run
                failed += 1
                print(f"  FAILED {wid}: {type(exc).__name__}: {exc}", flush=True)
                continue
            if meta.get("ocean"):
                # Other bake processes add to this list too: merge, do not overwrite
                sea |= set(json.loads(sea_log.read_text())) if sea_log.exists() else set()
                sea.add(wid)
                sea_log.write_text(json.dumps(sorted(sea)))
            done += 1
            if done % 20 == 0:
                write_manifest(worlds_dir)
                print(f"  -- {done} baked this run, {failed} failed, {(time.perf_counter() - t0) / done:.1f} s a tile, {free_gb:.0f} GB free", flush=True)
    m = write_manifest(worlds_dir)
    print(f"finished rows {rows.start}..{rows.stop - 1}: {done} baked this run, {failed} failed; manifest lists {len(m['tiles'])} tiles", flush=True)
    if failed:
        raise SystemExit(1)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--all", action="store_true", help="bake every land tile (see --rows)")
    ap.add_argument("--rows", default=f"0,{GRID - 1}", help="with --all: first,last grid row (gj) to bake, inclusive")
    ap.add_argument("--min-free-gb", type=float, default=15.0, help="with --all: stop when the disk has less free than this")
    ap.add_argument("--drop-cache", action="store_true", help="accepted for old scripts and does nothing: nothing is cached per row now")
    ap.add_argument("--place", help="lat,lon of the tile to bake, e.g. 45.98,7.66")
    ap.add_argument("--tile", help="gi,gj of the tile to bake")
    ap.add_argument("--ring", type=int, default=0, help="also bake this many rings of tiles around it")
    ap.add_argument("--force", action="store_true", help="re-bake tiles that already exist")
    ap.add_argument("--upgrade", action="store_true", help="re-bake only the tiles a recent bake version changed (ice sheets, dry basins, the 180 degree join) and mark the unchanged ones as current; tiles from before bake 15 are left for --all; works on the default tiles folder only")
    ap.add_argument("--worlds", type=Path, default=VIEWER_WORLDS_DIR, help="the folder the tiles are baked into and read from")
    ap.add_argument("--overview", action="store_true", help="write the map the globe page's Earth picker shows")
    args = ap.parse_args()
    if args.upgrade and args.worlds != VIEWER_WORLDS_DIR:
        ap.error("--upgrade works on the default tiles folder only: do not give --worlds with it")
    if args.overview:
        print(f"wrote {write_overview(args.worlds)}")
        return
    if args.upgrade:
        upgrade_touched(args.min_free_gb)
        return
    if args.all:
        a, b = (int(v) for v in args.rows.split(","))
        bake_all(range(max(a, 0), min(b, GRID - 1) + 1), args.min_free_gb, args.force, args.drop_cache, args.worlds)
        return
    if args.tile:
        gi, gj = (int(v) for v in args.tile.split(","))
    elif args.place:
        lat, lon = (float(v) for v in args.place.split(","))
        gi, gj = tile_at(lon, lat)
    else:
        ap.error("give --place, --tile or --all")
    for dj in range(-args.ring, args.ring + 1):
        for di in range(-args.ring, args.ring + 1):
            tj = gj + dj
            if not 0 <= tj < GRID:
                continue
            ti = (gi + di) % GRID
            if not args.force and _is_baked(tile_id(ti, tj), args.worlds):
                continue
            bake_tile(ti, tj, worlds_dir=args.worlds)
    m = write_manifest(args.worlds)
    print(f"manifest: {len(m['tiles'])} Earth tiles baked")


if __name__ == "__main__":
    main()
