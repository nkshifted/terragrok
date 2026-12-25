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
  glaciers   the Randolph Glacier Inventory 7.0, outside BedMachine (earth_glaciers.py)
  climate    CHELSA V2.1 climatologies 1981-2010, bio1 / bio4 / bio12: https://chelsa-climate.org

What every Earth tile must share, for the same reason chart tiles do (see AGENTS.md): the grid,
`V_SCALE`, `DETAIL_SEED`, and per-pixel-only climate. Changing one means re-baking all.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from collections.abc import Callable, Iterable
from pathlib import Path

import numpy as np
from scipy.ndimage import distance_transform_edt, gaussian_filter, map_coordinates, zoom

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_grid import (  # noqa: E402
    GRID,
    TILE_PX,
    WORLD_SPAN_M,
    EARTH_CIRCUMFERENCE_M,
    merc_to_lonlat,
    tile_at,
    tile_id,
)
import earth_ice  # noqa: E402
import earth_source
from earth_frame import MercatorFrame, PolarFrame, TileFrame  # noqa: E402
from earth_polar import POLAR_GRID, POLE_TILE, PROJ_M_PER_UNIT, ground_m_per_unit, lonlat_to_xz, xz_to_lonlat  # noqa: E402
from earth_glaciers import load_shares  # noqa: E402
from earth_hydro import _hits, carve_block, load_lakes, load_map_rivers, network_reach_px, network_rivers, real_lakes, seeded_lakes  # noqa: E402
from earth_ice import RELIEF_K_MAX, RELIEF_TARGET, IceSample, apply_ice, base_exaggeration, ice_at, ice_at_lonlat, ice_tiles  # noqa: E402
from river_carve import carve_channels  # noqa: E402
from paths import OUT_DIR, VIEWER_WORLDS_DIR  # noqa: E402
from tile_pack import pack_heights, pack_planes  # noqa: E402

CACHE_DIR = OUT_DIR / "earth_cache"
CLIMATE_CACHE_DIR = CACHE_DIR / "climate"  # read_climate's per-tile cache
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
BAKE_VERSION = 19  # 11: flat sea from the old source's coarse soundings (since removed), rivers stamped segment by segment; 12: those stamps rounded alike in every tile; 13: river slopes, climate and refinement alike in neighbouring tiles; 14: rivers and lakes cut before the desert dunes, which keep away from them; lake strips too thin to draw left to the river; 15: ground, sea and land from the Copernicus and GEBCO chunk sets, the sea floor's whole depth, heights packed over a wider range; 16: no river where its line runs between two visits to one lake (over an island or a headland); 17: slopes relaxed pixel by pixel, not by a test over the whole window; no river cut where the ice lasts; ground never read finer than a source pixel (near the poles); 18: mapped mountain glaciers: an ice file for the tiles that have them, no river on them, and rivers that start at their edge; no river water in the sea beyond a short mouth; 19: no lake that lies in the sea
# The map tile's height file spans the deepest trench (-10935 m is -547 here) to above the highest
# ice (448): 1/64 m a step. Close-ups pack with tile_pack's own, narrower range.
MAP_HEIGHT_OFFSET = -576.0
MAP_HEIGHT_STEP = 1.0 / 64.0


def frame_of(earth: dict) -> TileFrame:
    """The frame of a baked tile, from its meta's "earth" block."""
    return PolarFrame(earth["polar"], earth["pi"], earth["pj"]) if "polar" in earth else MercatorFrame(earth["gi"], earth["gj"])


def _inside(rings: list[np.ndarray], side: int) -> np.ndarray:
    """Points (lon, lat) in a lake's water, given its closed rings, the shore first and then the islands: those
    of a side x side grid over its box, or the shore's first vertex where there is none."""
    (west, south), (east, north) = rings[0].min(axis=0), rings[0].max(axis=0)
    at = (np.arange(side) + 0.5) / side
    x, y = (v.ravel() for v in np.meshgrid(west + at * (east - west), south + at * (north - south)))
    x0, y0 = np.concatenate([r[:-1] for r in rings]).T
    x1, y1 = np.concatenate([r[1:] for r in rings]).T
    odd = np.zeros(len(x), dtype=bool)
    for p in np.array_split(np.arange(len(x)), max(1, len(x) * len(x0) // 2_000_000)):
        crosses = (y0 > y[p, None]) != (y1 > y[p, None])
        with np.errstate(divide="ignore", invalid="ignore"):
            east_of = x[p, None] < x0 + (y[p, None] - y0) * (x1 - x0) / (y1 - y0)
        odd[p] = (crosses & east_of).sum(axis=1) % 2 == 1
    return np.stack([x[odd], y[odd]], axis=1) if odd.any() else rings[0][:1]


def _land_at(lonlat: np.ndarray) -> np.ndarray:
    """Is each (lon, lat) land in the bake, as final_land has it? By the ground's own pixel there: averaging
    over a box, as a tile's samples do, takes many times as long for points so far apart."""
    ground = earth_source.ground("90")
    land = np.array([not earth_source.point_is_sea(float(lon), float(lat), ground) for lon, lat in lonlat])
    ice = ice_at_lonlat(*lonlat.T)
    return final_land(land, ice, apply_ice(np.zeros(len(land), np.float32), ice)[1])


IN_SEA_SHARE = 0.5  # a lake with this much of it in our sea is left out
_IN_SEA_RULES = np.array([2.0, IN_SEA_SHARE])  # the first number: raise it when the ground or the rule changes


def lakes_in_sea(cache: Path | None = None) -> np.ndarray:
    """For each lake of load_lakes(), does at least IN_SEA_SHARE of it lie in our sea? HydroLAKES has fjords,
    lagoons and glacier fronts as lakes that our ground has as sea. A whole lake is asked about, never the
    part a tile sees, so tiles agree. Worked out once (a few minutes) and kept beside the lakes."""
    lakes = load_lakes()
    cache = cache or CACHE_DIR / "hydro" / "lakes_in_sea.npz"
    rules = np.append(_IN_SEA_RULES, len(lakes["elev"]))
    if cache.exists():
        with np.load(cache) as z:
            if np.array_equal(z["rules"], rules):
                return z["in_sea"]
    shore = np.unique(lakes["ring_lake"], return_index=True)[1]  # a lake's first ring is its shore
    corner = np.floor(lakes["bbox"][shore][:, :2])
    todo = np.lexsort((corner[:, 0], corner[:, 1]))  # by square degree, as the ground is stored
    share = np.zeros(len(shore))
    after = np.append(shore[1:], len(lakes["ring_lake"]))
    water = lambda lake: [lakes["xy"][lakes["off"][r] : lakes["off"][r + 1]].astype(np.float64) for r in range(shore[lake], after[lake])]  # noqa: E731
    few = np.zeros(len(shore), dtype=bool)
    # A few points of every lake, then more of those that have any in the sea, or too few to tell
    for side in (5, 16):
        for some in np.array_split(todo, max(1, len(todo) // 1000)):
            if not len(some):
                continue
            points = [_inside(water(lake), side) for lake in some]
            counts = np.array([len(p) for p in points])
            sea = ~_land_at(np.concatenate(points))
            share[some] = np.add.reduceat(sea, np.cumsum(counts) - counts, dtype=np.int64) / counts
            few[some] = counts < 5
        todo = todo[(share[todo] > 0.0) | few[todo]]
    in_sea = share >= IN_SEA_SHARE
    cache.parent.mkdir(parents=True, exist_ok=True)
    tmp = cache.with_name(f"{cache.stem}.{os.getpid()}.npz")
    np.savez(tmp, rules=rules, in_sea=in_sea)
    tmp.replace(cache)
    print(f"  {int(in_sea.sum())} of {len(in_sea)} lakes lie in the sea", flush=True)
    return in_sea


def changed_since_18(frame: TileFrame, n: int = TILE_PX, margin: int = MARGIN_PX) -> bool:
    """May bake 19 draw this tile differently from bake 18? It does where bake 18 cut a lake that 19 leaves
    out (lakes_in_sea): one whose outline reaches the padded tile."""
    lakes, in_sea = load_lakes(), lakes_in_sea()
    hits = _hits(lakes["bbox"], frame.bounds(n, margin))
    for r in hits[in_sea[lakes["ring_lake"][hits]]]:
        px = frame.to_px(lakes["xy"][lakes["off"][r] : lakes["off"][r + 1]], n, margin)
        if (px.max(axis=0) >= 0).all() and (px.min(axis=0) <= n + 2 * margin - 1).all():
            return True
    return False


def _upgrade_tile(path: Path, worlds_dir: Path, min_free_gb: float) -> str:
    """Bake or mark one tile of bake 18: "baked", "marked", or what stopped it."""
    import shutil

    meta = json.loads(path.read_text())
    frame = frame_of(meta["earth"])
    try:
        if changed_since_18(frame):
            free_gb = shutil.disk_usage(worlds_dir).free / 1e9
            if free_gb < min_free_gb:
                return f"{path.stem}: {free_gb:.1f} GB free is under --min-free-gb {min_free_gb}"
            bake_tile(frame, worlds_dir=worlds_dir)
            return "baked"
    except Exception as exc:  # one bad tile must not end the run
        return f"{path.stem}: {type(exc).__name__}: {exc}"
    meta["earth"]["bake"] = BAKE_VERSION
    tmp = path.with_name(f"{path.stem}.{os.getpid()}.tmp")  # moved in whole: a run may be stopped here
    tmp.write_text(json.dumps(meta, indent=2))
    tmp.replace(path)
    return "marked"


def upgrade_touched(min_free_gb: float = 15.0, worlds_dir: Path = VIEWER_WORLDS_DIR, jobs: int = 1) -> None:
    """Bring the tiles of bake 18 in `worlds_dir` (Mercator and polar) to this BAKE_VERSION without
    baking all of them again: those it changed are baked, the others are the same under both and are
    just marked (changed_since_18).
    Older tiles are left for `bake_all`. Safe to stop and run again."""
    from concurrent.futures import ProcessPoolExecutor, as_completed

    problems = earth_source.prepared_sets_complete(earth_source.ground("90"), earth_source.depth())
    if problems:
        raise SystemExit("the prepared sets are not complete, nothing baked:\n  " + "\n  ".join(problems))
    # Once here, before the workers: they find the rivers' cache built, and without the glacier
    # outlines the run stops now
    load_shares()
    load_map_rivers()
    lakes_in_sea()
    todo, older = [], 0
    for path in sorted(worlds_dir.glob("earth_*x*_y*.json")):
        if path.name.count(".") != 1:
            continue  # the tile's rivers / lakes files
        bake = (json.loads(path.read_text()).get("earth") or {}).get("bake")
        if bake == 18:
            todo.append(path)
        elif bake is not None and bake < 18:
            older += 1
    print(f"{len(todo)} tiles of bake 18 to look at, {older} older ones left for --all", flush=True)
    counts, failures = {"baked": 0, "marked": 0}, []
    with ProcessPoolExecutor(jobs) as pool:
        for k, fut in enumerate(as_completed([pool.submit(_upgrade_tile, p, worlds_dir, min_free_gb) for p in todo]), 1):
            what = fut.result()
            if what in counts:
                counts[what] += 1
            else:
                failures.append(what)
                print(f"  FAILED {what}", flush=True)
            if k % 100 == 0:
                print(f"  -- {k} of {len(todo)}: {counts['baked']} baked, {counts['marked']} marked, {len(failures)} failed", flush=True)
    print(f"baked {counts['baked']} tiles, marked {counts['marked']} unchanged ones as bake {BAKE_VERSION}, {len(failures)} failed", flush=True)
    if failures:
        raise SystemExit(1)


SEA_MIN_DEPTH = 0.2  # world metres


def read_ground(frame: TileFrame, n: int = TILE_PX, margin: int = MARGIN_PX) -> tuple[np.ndarray, np.ndarray]:
    """`(elev_m float32, land bool)` at the tile's samples plus `margin` around, from the prepared
    ground and depth sets (earth_source.sample): each sample averages the ground under its own
    pixel, so the source's resolution never shows through, and land is decided there, not by height."""
    lon2, lat2 = frame.lonlat(n, margin)
    foot2 = frame.footprint_m(n, lat2)
    elev, land = earth_source.sample(lon2.ravel(), lat2.ravel(), foot2.ravel(), earth_source.ground("90"), earth_source.depth())
    return elev.reshape(lon2.shape), land.reshape(lon2.shape)


def final_land(land: np.ndarray, ice: IceSample | None, ice_land: np.ndarray | None) -> np.ndarray:
    """Where the tile is land: the source's, except that where BedMachine speaks (`ice`, Greenland
    and Antarctica) its ocean overrules the source and its land (`ice_land`) is added."""
    if ice is None or ice_land is None:
        return land
    return (land & ~(ice.ocean >= 0.5)) | ice_land


ICE_PX = 1024  # the ice file's samples a side: the resolution the ground around the player is drawn at


def glacier_on_tile(frame: TileFrame, n: int, margin: int, land: np.ndarray, lake: np.ndarray, ice: IceSample | None) -> np.ndarray | None:
    """The mapped glaciers' share (0..1) of each padded pixel, or None when they have none of the tile.
    The outlines are from about 2000, older than the ground: sea (`land` False) and mapped lakes
    (`lake`) keep their place. Where BedMachine covers the ground (`ice`) its answer stands, ice or
    not. All of it per pixel, so neighbours agree."""
    shares = load_shares()
    lon2, lat2 = frame.lonlat(n, margin)
    foot2 = frame.footprint_m(n, lat2)
    if not shares.any_in(frame.bounds(n, margin), float(foot2.max())):
        return None
    free = land & ~lake
    if ice is not None:
        free = free & ~_bedmachine_covers(ice)
    out = np.zeros(land.shape, dtype=np.float32)
    out[free] = shares.at(lon2[free], lat2[free], foot2[free])
    return out if out.any() else None


def _bedmachine_covers(ice: IceSample) -> np.ndarray:
    """Where BedMachine decides what is ice, and the glacier outlines do not (NaN: it does not speak)."""
    return np.nan_to_num(ice.cover, nan=0.0) >= 0.5


def ice_codes(glacier: np.ndarray | None, ice: IceSample | None, n_out: int = ICE_PX) -> np.ndarray | None:
    """The ice file's bytes, (n_out, n_out, 1), from the tile's own pixels (no margin; a whole number of
    them to a sample a side): the mean share of ice, BedMachine's where it covers the ground and the
    glaciers' elsewhere, as 1 (none) to 255 (all ice). 0 is never written: the explorer reads it as
    "not mapped". None, for no file, when the tile has no glacier: the climate raster has the ice sheets."""
    if glacier is None or not glacier.any():
        return None
    share = glacier if ice is None else np.where(_bedmachine_covers(ice), np.nan_to_num(ice.ice, nan=0.0), glacier)
    k = share.shape[0] // n_out
    mean = share.reshape(n_out, k, n_out, k).mean(axis=(1, 3), dtype=np.float64)
    return (1 + np.rint(np.clip(mean, 0.0, 1.0) * 254.0)).astype(np.uint8)[..., None]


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


def read_climate(frame: TileFrame, n: int = 512, margin: int = 16) -> dict[str, np.ndarray]:
    """Mean temperature (deg C), yearly rainfall (mm) and temperature seasonality (sd x 100) over
    the tile plus `margin`, at n + 2*margin samples a side, each read at its own lon/lat
    (frame.lonlat). Cached per tile."""
    cache = CLIMATE_CACHE_DIR / f"{frame.climate_key}_{n}_{margin}.npz"
    if cache.exists():
        with np.load(cache) as z:
            return {k: z[k] for k in z.files}
    import rasterio

    lon2, lat2 = frame.lonlat(n, margin)
    pieces = _climate_pieces(lon2)
    out: dict[str, np.ndarray] = {}
    for key, name in (("temp", "bio1"), ("precip", "bio12"), ("season", "bio4")):
        # Read from a local copy when there is one (out/earth_cache/chelsa/, 1.2 GB for the three):
        # over the network each tile waits half a minute for its windows
        url = CHELSA_URL.format(name=name)
        local = CACHE_DIR / "chelsa" / url.rsplit("/", 1)[1]
        with rasterio.open(str(local) if local.exists() else "/vsicurl/" + url) as ds:
            if pieces is None:
                out[key] = _chelsa_at(ds, lon2, lat2)
            else:
                val = np.empty(lon2.shape, dtype=np.float32)
                for piece in pieces:
                    val[piece] = _chelsa_at(ds, lon2[piece], lat2[piece])
                out[key] = val
    cache.parent.mkdir(parents=True, exist_ok=True)
    # Written aside and moved in whole: another bake process baking the same tile reads it
    # meanwhile, and a half-written file failed it (BadZipFile)
    tmp = cache.with_name(f"{cache.stem}.{os.getpid()}.tmp.npz")
    np.savez_compressed(tmp, **out)
    tmp.replace(cache)
    return out


CLIMATE_PIECE_DEG = 10.0


def _climate_pieces(lon2: np.ndarray) -> list[np.ndarray] | None:
    """None when one window reads the samples (a Mercator tile, a few degrees wide); else masks of
    the samples by CLIMATE_PIECE_DEG of longitude. A polar tile across 180 degrees, or holding a
    pole, has samples all round: one window would be the raster's whole width for every band."""
    if lon2.max() - lon2.min() <= 3.0 * CLIMATE_PIECE_DEG:
        return None
    band = np.floor((lon2 + 180.0) / CLIMATE_PIECE_DEG).astype(np.int64)
    return [band == b for b in np.unique(band)]


def _chelsa_at(ds, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
    """One CHELSA band at points (any shape), bilinear, from the window they span. CHELSA stops at
    84 N: points north of it take its top rows (only sea lies there but for a few islands' tips)."""
    from rasterio.windows import from_bounds

    west, east = max(lon.min() - 0.1, -180.0), min(lon.max() + 0.1, 180.0)
    south, north = max(lat.min() - 0.1, -89.9), min(lat.max() + 0.1, 83.9)
    south = min(south, north - 0.2)  # every point north of the top: a window of its top rows
    win = from_bounds(west, south, east, north, ds.transform).round_offsets().round_lengths()
    raw = ds.read(1, window=win).astype(np.float32)
    tr = ds.window_transform(win)
    val = raw * float(ds.scales[0]) + float(ds.offsets[0])
    col = (np.clip(lon, west, east) - tr.c) / tr.a - 0.5
    row = (np.clip(lat, south, north) - tr.f) / tr.e - 0.5
    return map_coordinates(val, [row, col], order=1, mode="nearest").astype(np.float32)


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


def bake_tile(frame: TileFrame, n: int = TILE_PX, worlds_dir: Path = VIEWER_WORLDS_DIR) -> dict:
    """Bake the map tile `frame` places on the globe (earth_frame.MercatorFrame for the Mercator
    grid) into `worlds_dir`. Returns its meta, or {"id", ..., "ocean": True} when it holds no land."""
    # Imported here: these live beside the diffusion engine, and importing that module loads torch
    from basins import dry_landlocked_basins
    from biome_profile import compute_biome_hydrology_profile
    from stage2_server import _apply_biome_surface_refinement, _relax_angle_of_repose

    t0 = time.perf_counter()
    world_id = frame.id
    margin = MARGIN_PX
    pad_n = n + 2 * margin
    elev_m, src_land = read_ground(frame, n, margin)
    t_elev = time.perf_counter() - t0
    # Greenland and Antarctica: the source's ice is patched with bedrock (false seas, steps,
    # trenches), so BedMachine's surface and classes take over, per pixel (earth_ice.py)
    ice = frame.ice(n, margin)
    elev_m, ice_land = apply_ice(elev_m, ice)
    land = final_land(src_land, ice, ice_land)
    core = slice(margin, -margin)
    if not land[core, core].any():
        if frame.holds_pole:
            # The pole's tile is always there (the flag stands on it): open sea at the depth the
            # explorer gives its ocean tiles, so the sea floor has no step around it
            return _bake_flat_sea(frame, n, worlds_dir, t0)
        # A tile an earlier bake found land in (a change of rule can turn a speck of coast into
        # sea): take its files away, or the old tile stays on the map beside its new neighbours
        for stale in worlds_dir.glob(f"{world_id}.*"):
            stale.unlink()
        return {"id": world_id, **frame.meta_ids(), "ocean": True}

    # Where BedMachine covers the ground, land is stretched toward RELIEF_TARGET times true
    # steepness by a factor of latitude and cover alone, so neighbours agree (earth_ice.relief_factor)
    relief = frame.relief(ice, n, margin, V_SCALE)
    elev = to_world_heights(elev_m, land, relief=relief)
    # Heights are drawn about 2-3x true proportion, so a real 45 degree face is near 70 here.
    # A lower limit shaves the great peaks (58 took 300 m off Everest).
    elev = _relax_angle_of_repose(elev, cell_size_m=WORLD_SPAN_M / n, max_slope_deg=MAX_SLOPE_DEG, iterations=6)

    clim_margin = margin * 512 // n
    clim = read_climate(frame, 512, clim_margin)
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
        elev, frame, n, margin, v_scale=V_SCALE, ice=None if ice is None else ice.ice, relief_at=lambda lon, lat: frame.relief_at(lon, lat, V_SCALE),
        inland_lake=earth_source.lake_is_inland, in_sea=lakes_in_sea(),
    )
    # After the lakes, which win over the glaciers (and lose to BedMachine's ice, above)
    glacier = glacier_on_tile(frame, n, margin, land, lake_pad, ice)
    ice_pad = None if ice is None else ice.ice
    if glacier is not None:
        ice_pad = glacier if ice_pad is None else np.fmax(glacier, ice_pad)
    courses, rivers_data, shown = network_rivers(elev, lake_pad, level_pad, frame, n, margin, world_m_per_px, ice=ice_pad, land=land)
    uncut = elev
    elev, wet = carve_channels(elev, courses, world_m_per_px, blocked=carve_block(lake_pad, ice_pad))
    riv_mask = wet
    if shown is not courses:
        # The mask says where there is river water, so it goes from the sea with the water; the bed stays
        without = carve_channels(elev, shown, world_m_per_px, blocked=carve_block(lake_pad, ice_pad))[1]
        riv_mask = np.where(land, wet, np.minimum(wet, without))

    # The refinement smooths ground colder than -2.5 C into snowfields, which suits invented
    # terrain; real ice is already in the heights, and smoothing it flattens every high summit
    refined = _apply_biome_surface_refinement(
        elev,
        np.maximum(temp_c, -2.5),
        precip_mm,
        world_span_m=WORLD_SPAN_M * pad_n / n,
        seed=DETAIL_SEED,
        origin_px=frame.detail_origin_px(n, margin),
        min_weight=0.0,  # a pass any weight at all calls for, or two tiles disagree at their edge
    )
    # ...and leaves rivers, lakes and the ground beside them as they are: a floodplain or a
    # shore has no dunes, and a trough beside the water would stand lower than the water
    elev = elev + (refined - elev) * (1.0 - near_water(wet, lake_pad))
    crop = slice(margin, margin + n)
    lake_mask = np.ascontiguousarray(lake_pad[crop, crop])
    lake_level = np.ascontiguousarray(level_pad[crop, crop])
    carved = np.ascontiguousarray(elev[crop, crop])
    riv_u8 = np.clip(riv_mask[crop, crop] * 255.0, 0, 255).astype(np.uint8)
    temp_c = np.ascontiguousarray(temp_c[crop, crop])
    precip_mm = np.ascontiguousarray(precip_mm[crop, crop])
    t_season = np.ascontiguousarray(t_season[crop, crop])
    ice_frac = ice_cover = None
    if ice is not None:
        # The climate raster's alpha holds the ice class (chart.pack_climate); `ice` includes the
        # shelves. Finite only: a NaN would pack as full ice
        ice_cover = np.nan_to_num(np.ascontiguousarray(ice.cover[crop, crop]), nan=0.0)
        ice_frac = np.nan_to_num(np.ascontiguousarray(ice.ice[crop, crop]), nan=0.0)
    ice_u8 = None
    if glacier is not None:
        ice_core = None if ice is None else IceSample(**{k: v[crop, crop] for k, v in vars(ice).items()})
        ice_u8 = ice_codes(glacier[crop, crop], ice_core, min(ICE_PX, n // 2))

    hydro_prof = compute_biome_hydrology_profile(carved, temp_c, precip_mm, (n / 512.0) ** 2)
    lak_u8, lakes_data, lake_grid = tile_lakes(
        carved, lake_mask, lake_level, np.ascontiguousarray(land[crop, crop]), np.ascontiguousarray(elev_m[crop, crop])
    )
    undried = carved
    carved, _salt = dry_landlocked_basins(carved, lak_u8)
    # Pockets of sea closed off inside the tile are dry ground now: rivers cross them like any other. A
    # pocket that reaches the tile's edge is left as sea in both tiles, so nothing changes at an edge
    filled = (carved != undried) & ~land[crop, crop]
    if shown is not courses and (filled & (wet[crop, crop] > 0.0)).any():
        rivers_data = network_rivers(uncut, lake_pad, level_pad, frame, n, margin, world_m_per_px, ice=ice_pad, land=land, filled=np.pad(filled, margin))[1]
        riv_u8 = np.where(filled, np.clip(wet[crop, crop] * 255.0, 0, 255).astype(np.uint8), riv_u8)
    return _write_tile(
        frame, n, worlds_dir, carved, riv_u8, lak_u8, lakes_data, lake_grid, rivers_data,
        temp_c, precip_mm, t_season, ice_frac, ice_cover, ice_u8, hydro_prof, t0, t_elev,
    )


OCEAN_TILE_DEPTH = -55.0  # world metres: the explorer's ocean tiles (oceanTile in viewer/src/tileStream.js)


def _bake_flat_sea(frame: TileFrame, n: int, worlds_dir: Path, t0: float) -> dict:
    """A tile with no land that must exist anyway (a pole's): flat sea at OCEAN_TILE_DEPTH, no
    rivers or lakes, the climate read like any tile's."""
    from biome_profile import compute_biome_hydrology_profile

    margin = MARGIN_PX
    carved = np.full((n, n), OCEAN_TILE_DEPTH, dtype=np.float32)
    clim_margin = margin * 512 // n
    clim = read_climate(frame, 512, clim_margin)
    crop = slice(margin, margin + n)
    temp_c, precip_mm, t_season = (np.ascontiguousarray(climate_on_tile(clim[k], n, margin, clim_margin)[crop, crop]) for k in ("temp", "precip", "season"))
    hydro_prof = compute_biome_hydrology_profile(carved, temp_c, precip_mm, (n / 512.0) ** 2)
    none = np.zeros((n, n), dtype=bool)
    lak_u8, lakes_data, lake_grid = tile_lakes(carved, none, np.zeros((n, n), np.float32), none, carved)
    riv_u8 = np.zeros((n, n), dtype=np.uint8)
    return _write_tile(frame, n, worlds_dir, carved, riv_u8, lak_u8, lakes_data, lake_grid, [], temp_c, precip_mm, t_season, None, None, None, hydro_prof, t0, 0.0)


def _write_tile(
    frame: TileFrame,
    n: int,
    worlds_dir: Path,
    carved: np.ndarray,
    riv_u8: np.ndarray,
    lak_u8: np.ndarray,
    lakes_data: list,
    lake_grid: int,
    rivers_data: list,
    temp_c: np.ndarray,
    precip_mm: np.ndarray,
    t_season: np.ndarray,
    ice_frac: np.ndarray | None,
    ice_cover: np.ndarray | None,
    ice_u8: np.ndarray | None,
    hydro_prof: dict,
    t0: float,
    t_elev: float,
) -> dict:
    """The tile's masks, packed rasters, rivers, lakes and meta, from its finished heights. `ice_u8`:
    its ice file (ice_codes), or None for none, and then an earlier bake's is taken away."""
    from chart import CLIMATE_PRECIP_RANGE, CLIMATE_TEMP_RANGE, CLIMATE_VERSION, pack_climate
    from export_viewer_worlds import compute_curvature_ao, find_landmarks

    world_id = frame.id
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
    if ice_u8 is None:
        (worlds_dir / f"{world_id}.ice.u8z").unlink(missing_ok=True)
    else:
        (worlds_dir / f"{world_id}.ice.u8z").write_bytes(pack_planes(ice_u8))
    for old in ("climate.u8", "height.f32", "masks.u8"):  # an earlier, unpacked bake of this tile
        (worlds_dir / f"{world_id}.{old}").unlink(missing_ok=True)
    (worlds_dir / f"{world_id}.rivers.json").write_text(json.dumps(rivers_data))
    (worlds_dir / f"{world_id}.lakes.json").write_text(json.dumps(lakes_data))

    lon, lat = frame.centre_lonlat()
    where = f"{abs(lat):.0f}°{'N' if lat >= 0 else 'S'} {abs(lon):.0f}°{'E' if lon >= 0 else 'W'}"
    m_per_px = frame.real_m_per_px(n)
    meta = {
        "id": world_id,
        "title": f"Earth · {where} ({hydro_prof['biome']})",
        "subtitle": f"{hydro_prof['biome']} ({hydro_prof['mean_t']:.0f}°C, {hydro_prof['mean_p']:.0f}mm) · real terrain, {m_per_px:.0f} m/px",
        "size": n,
        "climateSize": climate_n,
        **({} if ice_u8 is None else {"iceSize": ice_u8.shape[0]}),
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
            "grid": frame.grid,
            "bake": BAKE_VERSION,
            **frame.meta_ids(),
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
    """List the baked tiles; a grid position that is not listed is open sea. The polar maps' key
    (write_polar_manifest) is kept as it is."""
    tiles = []
    for p in sorted(worlds_dir.glob("earth_x*_y*.json")):
        if p.name.count(".") != 1:
            continue  # the tile's rivers / lakes files
        e = json.loads(p.read_text()).get("earth") or {}
        if "gi" in e:
            tiles.append([e["gi"], e["gj"]])
    manifest = {"grid": GRID, "tilePx": TILE_PX, "worldSpan": WORLD_SPAN_M, "vScale": V_SCALE, "tiles": tiles}
    old = _read_manifest(worlds_dir)
    if old is not None and "polar" in old:
        manifest["polar"] = old["polar"]
    (worlds_dir / MANIFEST_NAME).write_text(json.dumps(manifest))
    return manifest


def _read_manifest(worlds_dir: Path) -> dict | None:
    path = worlds_dir / MANIFEST_NAME
    return json.loads(path.read_text()) if path.exists() else None


def write_polar_manifest(pole: str, worlds_dir: Path = VIEWER_WORLDS_DIR) -> dict:
    """Set the manifest's `polar[pole]` to the baked tiles of that pole's map, keeping the rest of
    the manifest (a missing one is made, listing the Mercator tiles in `worlds_dir`)."""
    tiles = []
    for p in sorted(worlds_dir.glob(f"earth_{pole}_x*_y*.json")):
        if p.name.count(".") != 1:
            continue  # the tile's rivers / lakes files
        e = json.loads(p.read_text()).get("earth") or {}
        if e.get("polar") == pole:
            tiles.append([e["pi"], e["pj"]])
    manifest = _read_manifest(worlds_dir)
    if manifest is None:
        manifest = write_manifest(worlds_dir)
    manifest.setdefault("polar", {})[pole] = {"grid": POLAR_GRID, "tiles": tiles}
    (worlds_dir / MANIFEST_NAME).write_text(json.dumps(manifest))
    return manifest


def polar_candidate_tiles(pole: str, ground_tiles: Iterable[str] | None = None, ice: bool = True, margin_px: int = MARGIN_PX) -> np.ndarray:
    """POLAR_GRID x POLAR_GRID booleans [j, i]: does the tile's padded ground reach a one degree
    square of the named ground tiles (Copernicus names; the prepared ground set's when None), or,
    with `ice`, BedMachine land (an ice shelf stands on what the ground calls sea)? Errs towards
    marking: a square is taken as the box round its outline on the polar map."""
    sign = 1.0 if pole == "n" else -1.0
    m = margin_px / (TILE_PX - 1)  # the margin, in tiles
    out = np.zeros((POLAR_GRID, POLAR_GRID), dtype=bool)
    reach = (POLE_TILE + 0.5 + m) * WORLD_SPAN_M * math.sqrt(2.0)  # the map's farthest padded corner
    lat_edge = abs(xz_to_lonlat(pole, reach, 0.0)[1])
    t = np.linspace(0.0, 1.0, 9)

    def mark(x_lo: float, x_hi: float, z_lo: float, z_hi: float) -> None:
        # Tile i's padded ground is x in [(i - POLE_TILE - 0.5 - m), (i - POLE_TILE + 0.5 + m)] tiles
        i0 = max(math.ceil(x_lo / WORLD_SPAN_M + POLE_TILE - 0.5 - m - 1e-9), 0)
        i1 = min(math.floor(x_hi / WORLD_SPAN_M + POLE_TILE + 0.5 + m + 1e-9), POLAR_GRID - 1)
        j0 = max(math.ceil(z_lo / WORLD_SPAN_M + POLE_TILE - 0.5 - m - 1e-9), 0)
        j1 = min(math.floor(z_hi / WORLD_SPAN_M + POLE_TILE + 0.5 + m + 1e-9), POLAR_GRID - 1)
        if i0 <= i1 and j0 <= j1:
            out[j0 : j1 + 1, i0 : i1 + 1] = True

    names = earth_source.ground("90").tiles if ground_tiles is None else ground_tiles
    for name in names:
        la, lo = earth_source._floors_of(name)
        if (la + 1 if sign < 0 else la) * sign < 0 or max(abs(la), abs(la + 1)) < lat_edge:
            continue  # the other hemisphere, or wholly beyond the map
        # The square's outline, densely enough that its box holds the curved edges
        lons = np.concatenate([lo + t, np.full(9, lo + 1.0), lo + 1.0 - t, np.full(9, float(lo))])
        lats = np.concatenate([np.full(9, float(la)), la + t, np.full(9, la + 1.0), la + 1.0 - t])
        x, z = lonlat_to_xz(pole, lons, lats)
        slack = 0.01 * WORLD_SPAN_M  # the arcs between outline points bulge by far less
        mark(x.min() - slack, x.max() + slack, z.min() - slack, z.max() + slack)
    if ice:
        _mark_polar_ice(pole, mark)
    return out


def _mark_polar_ice(pole: str, mark: Callable[[float, float, float, float], None]) -> None:
    """Calls `mark` with the polar map box of each square of BedMachine cells holding land (not
    ocean), grown by the cells a read reaches (as earth_ice.ice_tiles does for Mercator)."""
    from rasterio.warp import transform

    from earth_ice import READ_REACH, _covered_blocks, load_grids

    block = 64
    for g in load_grids():
        br, bc = _covered_blocks(g, block, land_only=True)
        if len(br) == 0:
            continue
        xa = g.x0 + (bc * block - READ_REACH) * g.dx
        xb = g.x0 + (np.minimum((bc + 1) * block, g.mask.shape[1]) - 1 + READ_REACH) * g.dx
        ya = g.y0 + (br * block - READ_REACH) * g.dy
        yb = g.y0 + (np.minimum((br + 1) * block, g.mask.shape[0]) - 1 + READ_REACH) * g.dy
        px = np.stack([xa, xb, xb, xa], axis=1)
        py = np.stack([ya, ya, yb, yb], axis=1)
        lon, lat = transform(g.crs, "EPSG:4326", px.ravel().tolist(), py.ravel().tolist())
        lon, lat = np.asarray(lon).reshape(px.shape), np.asarray(lat).reshape(px.shape)
        # Both maps are polar stereographic, so a square of cells is near enough a square here too:
        # the box round its corners holds it (with a little slack for the ellipsoid)
        x, z = lonlat_to_xz(pole, lon, lat)
        slack = 0.01 * WORLD_SPAN_M
        for k in np.nonzero((lat.mean(axis=1) > 0) == (pole == "n"))[0]:
            mark(x[k].min() - slack, x[k].max() + slack, z[k].min() - slack, z[k].max() + slack)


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

    lat2 = np.broadcast_to(lats[:, None], (size, size))
    lon2 = np.broadcast_to(lons[None, :], (size, size))
    glacier = glacier_cover(lon2, lat2, lambda x, y: (x / size * 360.0 - 180.0, np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * y / size))))))
    out = _relief_colours(elev, final_land(src_land, ice, ice_land), _lake_coverage(size), ice, glacier, lon2, lat2, 900.0 * 2048.0 / size)
    dest = worlds_dir / "earth_overview.jpg"
    Image.fromarray(out).save(dest, quality=86)
    return dest


def _relief_colours(
    elev: np.ndarray,
    land: np.ndarray,
    lake: np.ndarray,
    ice: IceSample | None,
    glacier: np.ndarray,
    lon2: np.ndarray,
    lat2: np.ndarray,
    shade_m: float,
) -> np.ndarray:
    """An overview's shaded relief (uint8 RGB) from its heights (metres, BedMachine applied), land,
    lake cover and glacier cover (0..1) and the lon/lat of each pixel. `shade_m` is the height step across a pixel
    that shades it fully (scale it with the ground a pixel spans, so relief looks alike at any size)."""
    # Land below sea level (a dry basin) is land, not the sea its height suggests; and land under a
    # metre sits at the tint's green stop, not between it and the sea's blue
    elev = np.where(land & (elev < 1.0), 1.0, elev)
    # Lakes are drawn from the lake data below; under one, the source may give its bed, which
    # for the Caspian is below sea level and would be tinted as sea
    elev = np.where((lake > 0.5) & (elev <= 0.0), 1.0, elev)
    # Height tints: sea by depth, land from lowland green through dry brown to snow
    stops_m = np.array([-8000, -4000, -200, 0, 1, 250, 900, 1800, 3000, 4500, 6500], dtype=np.float32)
    stops_rgb = np.array(
        [[8, 22, 48], [14, 40, 84], [34, 84, 138], [70, 132, 176], [96, 132, 84], [122, 148, 92],
         [164, 160, 104], [158, 132, 96], [136, 116, 100], [206, 204, 204], [250, 250, 252]], dtype=np.float32)  # fmt: skip
    rgb = np.stack([np.interp(elev, stops_m, stops_rgb[:, c]) for c in range(3)], axis=-1)
    # By the land mask, not the height: thin BedMachine cover can lift a sea pixel above 0
    rgb = _tint_permanent_ice(rgb, elev, elev.shape[0], ice, np.where(land, glacier, 0.0), lon2, lat2)
    rgb = rgb * (1.0 - lake[..., None]) + np.array(LAKE_RGB, dtype=np.float32) * lake[..., None]
    gy, gx = np.gradient(np.where(elev > 0, elev, elev * 0.15))
    shade = np.clip(1.0 + (-gx - gy) / shade_m, 0.55, 1.35)
    shade = shade + lake * (1.0 - shade)  # a lake's surface is flat
    return np.clip(rgb * shade[..., None], 0, 255).astype(np.uint8)


OVERVIEW_POLAR_EDGE_DEG = 84.0


def write_polar_overview(pole: str, worlds_dir: Path = VIEWER_WORLDS_DIR, size: int = 1024) -> Path:
    """The globe's picture of a polar cap: a square of the pole's stereographic map (earth_polar,
    oriented like its tiles: +x right, +z down) reaching OVERVIEW_POLAR_EDGE_DEG at the middle of
    each edge, coloured as write_overview colours the Mercator square."""
    from PIL import Image

    sign = 1.0 if pole == "n" else -1.0
    half = float(np.hypot(*lonlat_to_xz(pole, 0.0, sign * OVERVIEW_POLAR_EDGE_DEG)))  # world units
    centres = ((np.arange(size, dtype=np.float64) + 0.5) / size * 2.0 - 1.0) * half
    x2, z2 = np.meshgrid(centres, centres)
    lon2, lat2 = (np.asarray(a, dtype=np.float64) for a in xz_to_lonlat(pole, x2, z2))
    px_units = 2.0 * half / size
    footprint = ground_m_per_unit(lat2) * px_units  # each cell averages the ground under it
    ground, depth = earth_source.ground("90"), earth_source.depth()
    elev = np.empty((size, size), dtype=np.float32)
    src_land = np.empty((size, size), dtype=bool)
    for r0 in range(0, size, 64):  # bands of rows: the sampler holds several arrays per position
        r1 = min(r0 + 64, size)
        e, lnd = earth_source.sample(lon2[r0:r1].ravel(), lat2[r0:r1].ravel(), footprint[r0:r1].ravel(), ground, depth)
        elev[r0:r1], src_land[r0:r1] = e.reshape(r1 - r0, size), lnd.reshape(r1 - r0, size)
    ice = earth_ice.ice_at_lonlat(lon2, lat2)
    elev, ice_land = apply_ice(elev, ice)
    lake = _polar_lake_coverage(pole, size, half)
    # The shading's full step scales with the ground a pixel spans, as write_overview's does
    shade_m = 900.0 * 2048.0 * (PROJ_M_PER_UNIT * px_units) / EARTH_CIRCUMFERENCE_M
    glacier = glacier_cover(lon2, lat2, lambda x, y: xz_to_lonlat(pole, (x / size * 2.0 - 1.0) * half, (y / size * 2.0 - 1.0) * half))
    out = _relief_colours(elev, final_land(src_land, ice, ice_land), lake, ice, glacier, lon2, lat2, shade_m)
    dest = worlds_dir / f"earth_overview_{pole}.jpg"
    dest.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(out).save(dest, quality=86)
    return dest


def _polar_lake_coverage(pole: str, size: int, half: float) -> np.ndarray:
    """_lake_coverage for the polar overview square (`half` world units from the pole to an edge)."""
    from PIL import Image, ImageDraw

    from earth_hydro import load_lakes

    lakes = load_lakes()
    big = size * 2
    img = Image.new("L", (big, big), 0)
    draw = ImageDraw.Draw(img)
    lat_edge = abs(xz_to_lonlat(pole, half * math.sqrt(2.0), 0.0)[1])
    bb = lakes["bbox"]
    near = (bb[:, 3] >= lat_edge) if pole == "n" else (bb[:, 1] <= -lat_edge)
    for r in np.nonzero(near)[0]:
        ll = lakes["xy"][lakes["off"][r] : lakes["off"][r + 1]].astype(np.float64)
        x, z = lonlat_to_xz(pole, ll[:, 0], ll[:, 1])
        island = r > 0 and lakes["ring_lake"][r - 1] == lakes["ring_lake"][r]
        pts = [(float((a / half + 1.0) / 2.0 * big), float((b / half + 1.0) / 2.0 * big)) for a, b in zip(x, z)]
        draw.polygon(pts, fill=0 if island else 255)
    return (np.asarray(img, dtype=np.float32) / 255.0).reshape(size, 2, size, 2).mean(axis=(1, 3))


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


def glacier_cover(lon2: np.ndarray, lat2: np.ndarray, lonlat_at: Callable[[np.ndarray, np.ndarray], tuple[np.ndarray, np.ndarray]]) -> np.ndarray:
    """The mapped glaciers' share of each pixel of an overview, the mean of 8 x 8 points spread over it.
    `lon2` / `lat2` are the pixels' centres, and `lonlat_at(x, y)` the lon/lat of points in pixels
    from the map's top left corner. Only pixels near ice are read, some rows at a time: one kilometre
    points all over the globe would be a billion."""
    shares = load_shares()
    # Degree squares with ice in or beside them: a pixel is under 2 degrees wide, so its box is in these
    near = np.array([[shares.any_in((w - 1.0, s - 1.0, w + 2.0, s + 2.0)) for w in range(-180, 180)] for s in range(-90, 90)])
    near = near[np.clip(np.floor(lat2 + 90.0).astype(int), 0, 179), np.floor(lon2 + 180.0).astype(int) % 360]
    points = (np.arange(8) + 0.5) / 8.0
    out = np.zeros(lon2.shape, dtype=np.float32)
    for r0 in range(0, len(out), 16):
        r, c = np.nonzero(near[r0 : r0 + 16])
        lon, lat = lonlat_at(c[:, None, None] + points[None, None, :], r[:, None, None] + r0 + points[None, :, None])
        out[r + r0, c] = shares.at(lon, lat).mean(axis=(1, 2))
    return out


WHITE_ICE_RGB = (236.0, 242.0, 248.0)


def _tint_permanent_ice(
    rgb: np.ndarray, elev: np.ndarray, size: int, sample: IceSample | None, glacier: np.ndarray, lon2: np.ndarray, lat2: np.ndarray
) -> np.ndarray:
    """Whiten land that stays frozen through its summer (_frozen_land) or lies under mapped glaciers
    (`glacier`, glacier_cover's share, 0 on sea), whichever is more; where BedMachine covers the ground (`sample`)
    the glaciers have no say."""
    mapped = glacier if sample is None else np.where(_bedmachine_covers(sample), 0.0, glacier)
    ice = np.maximum(_frozen_land(elev, size, sample, lon2, lat2), mapped.astype(np.float32))[..., None]
    return rgb * (1.0 - ice) + np.array(WHITE_ICE_RGB, dtype=np.float32) * ice


def _frozen_land(elev: np.ndarray, size: int, sample: IceSample | None, lon2: np.ndarray, lat2: np.ndarray) -> np.ndarray:
    """How white (0..1) the summer's cold makes each pixel: ice sheets, ice caps and shelves.
    Height alone cannot show them: Greenland's ice is no higher than the Rockies. `lon2` / `lat2`
    place each pixel. Needs the local CHELSA files; without them it is 0 everywhere."""
    files = {k: CACHE_DIR / "chelsa" / CHELSA_URL.format(name=k).rsplit("/", 1)[1] for k in ("bio1", "bio4")}
    if not all(p.exists() for p in files.values()):
        return np.zeros(elev.shape, dtype=np.float32)
    import rasterio
    from rasterio.enums import Resampling

    grids = {}
    for key, path in files.items():
        with rasterio.open(path) as ds:
            raw = ds.read(1, out_shape=(ds.height // 10, ds.width // 10), resampling=Resampling.average, masked=True)
            val = raw.astype(np.float32) * float(ds.scales[0]) + float(ds.offsets[0])
            grids[key] = (val.filled(np.nan), ds.bounds)
    fields = {}
    for key, (val, b) in grids.items():
        # North of CHELSA's top (84 N) a pixel takes its top row
        row = np.clip(((b.top - lat2) / (b.top - b.bottom) * val.shape[0]).astype(int), 0, val.shape[0] - 1)
        col = np.clip(((lon2 - b.left) / (b.right - b.left) * val.shape[1]).astype(int), 0, val.shape[1] - 1)
        fields[key] = val[row, col]
    # Warmest month, near enough: the yearly mean plus 1.4 standard deviations of the months
    summer_c = fields["bio1"] + 1.4 * fields["bio4"] / 100.0
    polar = np.abs(lat2) > 60.0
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
    return gaussian_filter(frozen.astype(np.float32), sigma=1.2 * size / 2048.0)


def _is_baked(wid: str, worlds_dir: Path = VIEWER_WORLDS_DIR) -> bool:
    """Baked in the current form: packed, and by this BAKE_VERSION."""
    p = worlds_dir / f"{wid}.json"
    if not p.exists() or not (worlds_dir / f"{wid}.height.u16z").exists():
        return False
    meta = json.loads(p.read_text())
    return "packed" in meta and meta.get("earth", {}).get("bake") == BAKE_VERSION


def bake_all(rows: range, min_free_gb: float, force: bool, worlds_dir: Path = VIEWER_WORLDS_DIR) -> None:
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
                meta = bake_tile(MercatorFrame(gi, gj), worlds_dir=worlds_dir)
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


def _polar_sea_log(pole: str, worlds_dir: Path) -> Path:
    """Candidate tiles of `pole`'s map that held no land when baked (they write no files)."""
    return worlds_dir / f"polar_sea_{pole}.json"


def _read_polar_sea(pole: str, worlds_dir: Path) -> set[tuple[int, int]]:
    """The logged sea tiles, if the log is of this BAKE_VERSION (an older bake's rules may differ)."""
    path = _polar_sea_log(pole, worlds_dir)
    if not path.exists():
        return set()
    log = json.loads(path.read_text())
    return {(int(i), int(j)) for i, j in log.get("tiles", [])} if log.get("bake") == BAKE_VERSION else set()


def _write_polar_sea(pole: str, worlds_dir: Path, sea: set[tuple[int, int]]) -> None:
    path = _polar_sea_log(pole, worlds_dir)
    tmp = path.with_name(f"{path.stem}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps({"bake": BAKE_VERSION, "tiles": sorted([i, j] for i, j in sea)}))
    tmp.replace(path)


def bake_polar(pole: str, min_free_gb: float, force: bool, worlds_dir: Path = VIEWER_WORLDS_DIR) -> None:
    """Bake every land tile of `pole`'s polar map, and its pole's tile whatever it holds; then set
    the manifest's polar key and write the cap's overview. Safe to stop and run again: finished
    tiles are skipped, and so are candidates an earlier run of this bake found to be sea (logged in
    polar_sea_<pole>.json; --force bakes them again); a tile that fails is reported and left for
    the next run."""
    import shutil

    problems = earth_source.prepared_sets_complete(earth_source.ground("90"), earth_source.depth())
    if problems:
        raise SystemExit("the prepared sets are not complete, nothing baked:\n  " + "\n  ".join(problems))
    land = polar_candidate_tiles(pole)
    land[POLE_TILE, POLE_TILE] = True
    todo = [(i, j) for j in range(POLAR_GRID) for i in range(POLAR_GRID) if land[j, i]]
    print(f"{len(todo)} candidate tiles on the {pole} polar map", flush=True)
    worlds_dir.mkdir(parents=True, exist_ok=True)
    sea_tiles = _read_polar_sea(pole, worlds_dir)
    done = failed = sea = 0
    t0 = time.perf_counter()
    for i, j in todo:
        frame = PolarFrame(pole, i, j)
        if not force and ((i, j) in sea_tiles or _is_baked(frame.id, worlds_dir)):
            continue
        free_gb = shutil.disk_usage(worlds_dir).free / 1e9
        if free_gb < min_free_gb:
            write_polar_manifest(pole, worlds_dir)
            raise SystemExit(f"stopped before {frame.id}: {free_gb:.1f} GB free is under --min-free-gb {min_free_gb}")
        try:
            meta = bake_tile(frame, worlds_dir=worlds_dir)
        except Exception as exc:  # one bad tile must not end the run
            failed += 1
            print(f"  FAILED {frame.id}: {type(exc).__name__}: {exc}", flush=True)
            continue
        done += 1
        sea += bool(meta.get("ocean"))
        was_sea = (i, j) in sea_tiles
        if meta.get("ocean") and not frame.holds_pole:  # the pole's tile is always baked, never logged
            sea_tiles.add((i, j))
        else:
            sea_tiles.discard((i, j))
        if was_sea != ((i, j) in sea_tiles):
            _write_polar_sea(pole, worlds_dir, sea_tiles)
        if done % 20 == 0:
            write_polar_manifest(pole, worlds_dir)
            print(f"  -- {done} baked this run ({sea} sea), {failed} failed, {(time.perf_counter() - t0) / done:.1f} s a tile, {free_gb:.0f} GB free", flush=True)
    m = write_polar_manifest(pole, worlds_dir)
    secs = (time.perf_counter() - t0) / max(done, 1)
    print(f"finished the {pole} polar map: {done} baked this run ({sea} of them sea, left out), {failed} failed, {secs:.1f} s a tile; manifest lists {len(m['polar'][pole]['tiles'])} tiles", flush=True)
    print(f"wrote {write_polar_overview(pole, worlds_dir)}", flush=True)
    if failed:
        raise SystemExit(1)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--all", action="store_true", help="bake every land tile (see --rows)")
    ap.add_argument("--rows", default=f"0,{GRID - 1}", help="with --all: first,last grid row (gj) to bake, inclusive")
    ap.add_argument("--min-free-gb", type=float, default=15.0, help="with --all or --polar: stop when the disk has less free than this")
    ap.add_argument("--place", help="lat,lon of the tile to bake, e.g. 45.98,7.66")
    ap.add_argument("--tile", help="gi,gj of the tile to bake")
    ap.add_argument("--ring", type=int, default=0, help="also bake this many rings of tiles around it")
    ap.add_argument("--force", action="store_true", help="re-bake tiles that already exist (also with --polar)")
    ap.add_argument("--upgrade", action="store_true", help="bring the bake 18 tiles of --worlds, Mercator and polar, to this bake: re-bake only those it changed and mark the rest as current; older tiles are left for --all")
    ap.add_argument("--jobs", type=int, default=1, help="with --upgrade: tiles worked on at once")
    ap.add_argument("--worlds", type=Path, default=VIEWER_WORLDS_DIR, help="the folder the tiles are baked into and read from")
    ap.add_argument("--overview", action="store_true", help="write the map the globe page's Earth picker shows")
    ap.add_argument("--polar", choices=("n", "s"), help="bake that pole's polar map (its land tiles and the pole's tile), its manifest key and overview")
    args = ap.parse_args()
    if args.polar:
        bake_polar(args.polar, args.min_free_gb, args.force, args.worlds)
        return
    if args.overview:
        print(f"wrote {write_overview(args.worlds)}")
        return
    if args.upgrade:
        upgrade_touched(args.min_free_gb, args.worlds, args.jobs)
        return
    if args.all:
        a, b = (int(v) for v in args.rows.split(","))
        bake_all(range(max(a, 0), min(b, GRID - 1) + 1), args.min_free_gb, args.force, args.worlds)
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
            bake_tile(MercatorFrame(ti, tj), worlds_dir=args.worlds)
    m = write_manifest(args.worlds)
    print(f"manifest: {len(m['tiles'])} Earth tiles baked")


if __name__ == "__main__":
    main()
