"""Spike (terragrok-bsa): bake Earth map tiles from one consistent source, to compare with today's.

Ground from Copernicus GLO-90 everywhere; land or sea from Copernicus's own water mask (WBM:
0 land, 1 ocean, 2 lake, 3 river); sea depth from ETOPO 2022 (15 arc-seconds). No Terrarium, no
pit filling, no flat-sea rule, no bad boxes, no dateline strip, no dry-basin table. Everything
after the elevation (ice, lakes, rivers, refinement, packing) is earth_bake's, unchanged.

    uv run --extra diffusion python experiments/spike_single_source.py --worlds DIR --tiles 43,29 49,19

Throwaway: nothing here is used by the real bake.
"""

from __future__ import annotations

import argparse
import math
import sys
import time
from functools import lru_cache
from pathlib import Path

import numpy as np
from scipy.ndimage import distance_transform_edt, map_coordinates

sys.path.insert(0, str(Path(__file__).resolve().parent))

import earth_bake as eb  # noqa: E402
import earth_copernicus as ecop  # noqa: E402
import earth_dateline as edl  # noqa: E402
from earth_grid import TILE_PX, merc_to_lonlat, node_merc  # noqa: E402

WBM_URL = "https://copernicus-dem-90m.s3.amazonaws.com/{dem}/AUXFILES/{wbm}.tif"
ETOPO_URL = "https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/15s/15s_surface_elev_gtif/ETOPO_2022_v1_15s_{name}_surface.tif"
ETOPO_DIR = edl.CACHE_DIR / "etopo15s"
OFFSET_M = 1000.0  # heights are averaged with this added, so ground below zero survives the mean
SHORE_STEP_M = 4.0  # the sea is at least this much deeper per pixel from the shore...
SHORE_PX = 10  # ...for this many pixels
SEA_CEILING_M = -1.0

_last_land: dict[tuple[int, int], np.ndarray] = {}


def _dem_name(la: int, lo: int) -> str:
    return edl.copernicus_name(la, lo).replace("_COG_10_", "_COG_30_")


@lru_cache(maxsize=40)
def _dem(la: int, lo: int):
    got = ecop.copernicus90_tile(la, lo)
    if got is None:
        return None
    h, tr = got
    return (h + np.float32(OFFSET_M)), tr


@lru_cache(maxsize=40)
def _cover(la: int, lo: int):
    got = ecop.copernicus90_tile(la, lo)
    if got is None:
        return None
    return np.ones(got[0].shape, dtype=np.float32), got[1]


@lru_cache(maxsize=40)
def _ocean(la: int, lo: int):
    """1 where the water mask says ocean. Where a tile has ground but no mask: ocean where the
    ground is exactly 0."""
    import rasterio

    got = ecop.copernicus90_tile(la, lo)
    if got is None:
        return None
    dem = _dem_name(la, lo)
    wbm = dem.replace("_DEM", "_WBM")
    dest = ecop.COP90_DIR / "wbm" / f"{wbm}.tif"
    if not edl._fetch(WBM_URL.format(dem=dem, wbm=wbm), dest):
        return (got[0] == 0).astype(np.float32), got[1]
    with rasterio.open(dest) as src:
        mask = src.read(1)
        tr = src.transform
    return (mask == 1).astype(np.float32), tr


def _box_mean(reader, lon, lat, fp) -> np.ndarray:
    """dateline_elevation's box average of `reader`, as a raw sum over the box's whole area
    (missing tiles add nothing). Readers here are never negative, so 0 means nothing was there."""
    out = edl.dateline_elevation(lon, lat, fp, tile_reader=reader, sea_reader=lambda lo, la: np.full(lo.shape, -1.0))
    return np.maximum(out.astype(np.float64), 0.0)


@lru_cache(maxsize=6)
def _etopo(name: str):
    import rasterio

    dest = ETOPO_DIR / f"{name}.tif"
    if not edl._fetch(ETOPO_URL.format(name=name), dest):
        return None
    with rasterio.open(dest) as src:
        return src.read(1).astype(np.float32), src.transform


def etopo_depth(lon2: np.ndarray, lat2: np.ndarray) -> np.ndarray:
    """ETOPO 2022 heights, bilinear, at each position (tiles are 15 degrees, named by their NW corner)."""
    out = np.zeros(lon2.shape, dtype=np.float32)
    lonw = (lon2 + 180.0) % 360.0 - 180.0
    ti = np.floor(lonw / 15.0).astype(int)
    tj = np.ceil(np.minimum(lat2, 89.999) / 15.0).astype(int)
    tj = np.where(lat2 == tj * 15.0 - 15.0, tj - 1, tj)
    for i, j in {(int(a), int(b)) for a, b in zip(ti.ravel(), tj.ravel())}:
        sel = (ti == i) & (tj == j)
        ns = f"{'N' if j >= 0 else 'S'}{abs(j * 15):02d}"
        ew = f"{'E' if i >= 0 else 'W'}{abs(i * 15):03d}"
        got = _etopo(ns + ew)
        if got is None:
            raise SystemExit(f"no ETOPO tile {ns}{ew}")
        grid, tr = got
        x = (lonw[sel] - tr.c) / tr.a - 0.5
        y = (lat2[sel] - tr.f) / tr.e - 0.5
        out[sel] = map_coordinates(grid, [y, x], order=1, mode="nearest")
    return out


def read_elevation(gi: int, gj: int, n: int = TILE_PX, margin: int = eb.MARGIN_PX) -> np.ndarray:
    k = np.arange(-margin, n + margin, dtype=np.float64)
    lons = np.array([merc_to_lonlat(node_merc(gi, v, n), 0.5)[0] for v in k])
    lats = np.array([merc_to_lonlat(0.5, node_merc(gj, v, n))[1] for v in k])
    footprint = eb.equator_m_per_px(n) * np.cos(np.radians(lats))
    lon2, lat2 = np.meshgrid(lons, lats)
    fp = np.broadcast_to(footprint[:, None], lon2.shape)
    flat = (lon2.ravel(), lat2.ravel(), fp.ravel())

    cover = _box_mean(_cover, *flat).reshape(lon2.shape)
    ground = _box_mean(_dem, *flat).reshape(lon2.shape)
    ocean = _box_mean(_ocean, *flat).reshape(lon2.shape)
    has = cover > 1e-6
    height = np.where(has, ground / np.maximum(cover, 1e-6) - OFFSET_M, 0.0)
    # Land where less than half the box is ocean; ground with no Copernicus tile is open sea
    land = has & ((ocean + (1.0 - cover)) < 0.5)

    depth = etopo_depth(lon2, lat2).astype(np.float64)
    shore = np.minimum(distance_transform_edt(~land), SHORE_PX) * SHORE_STEP_M
    sea = np.minimum(np.minimum(depth, SEA_CEILING_M), SEA_CEILING_M - shore + SHORE_STEP_M)
    _last_land[(gi, gj)] = land
    return np.where(land, height, sea).astype(np.float32)


def install() -> None:
    """Point earth_bake at this source: its elevation, and the mask's land as the 'dry' ground
    (land below sea level stays land with no basin table)."""
    eb.read_elevation = read_elevation
    current: dict[str, tuple[int, int]] = {}
    real_bake = eb.bake_tile

    def dry_weight(u_axis, v_axis):
        return _last_land[current["tile"]].astype(np.float32)

    def bake_tile(gi, gj, n=TILE_PX, worlds_dir=eb.VIEWER_WORLDS_DIR):
        current["tile"] = (gi, gj)
        return real_bake(gi, gj, n, worlds_dir)

    eb.dry_weight = dry_weight
    eb.bake_tile = bake_tile


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--worlds", type=Path, required=True)
    ap.add_argument("--tiles", nargs="+", required=True, help="gi,gj ...")
    args = ap.parse_args()
    if args.worlds.resolve() == eb.VIEWER_WORLDS_DIR.resolve():
        raise SystemExit("not into the real worlds folder")
    args.worlds.mkdir(parents=True, exist_ok=True)
    install()
    for t in args.tiles:
        gi, gj = (int(v) for v in t.split(","))
        t0 = time.perf_counter()
        meta = eb.bake_tile(gi, gj, worlds_dir=args.worlds)
        print(f"{t}: {'ocean' if meta.get('ocean') else 'baked'} in {time.perf_counter() - t0:.1f}s", flush=True)


if __name__ == "__main__":
    main()
