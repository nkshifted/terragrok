"""Spike (terragrok-bsa): bake Earth map tiles from one consistent source, to compare with today's.

Ground from Copernicus GLO-90 everywhere; land or sea from Copernicus's own water mask (WBM:
0 land, 1 ocean, 2 lake, 3 river); sea depth from ETOPO 2022 (15 arc-seconds). No Terrarium, no
pit filling, no flat-sea rule, no bad boxes, no dateline strip, no dry-basin table. Everything
after the elevation (ice, lakes, rivers, refinement, packing) is earth_bake's, unchanged.

    uv run --extra diffusion python experiments/spike_single_source.py --worlds DIR --tiles 43,29 49,19
    uv run --extra diffusion python experiments/spike_single_source.py --worlds DIR --closeups pag:44.45,15.05:45

Close-ups (earth_closeup) the same way, from GLO-30 and its mask.

Throwaway: nothing here is used by the real bake.
"""

from __future__ import annotations

import argparse
import sys
import time
from functools import lru_cache
from pathlib import Path

import numpy as np
from scipy.ndimage import distance_transform_edt, label, map_coordinates

sys.path.insert(0, str(Path(__file__).resolve().parent))

import earth_bake as eb
import earth_copernicus as ecop
import earth_dateline as edl
from earth_grid import TILE_PX, merc_to_lonlat, node_merc

WBM_URL = "https://copernicus-dem-{res}m.s3.amazonaws.com/{dem}/AUXFILES/{wbm}.tif"
ETOPO_URL = "https://www.ngdc.noaa.gov/mgg/global/relief/ETOPO2022/data/15s/15s_surface_elev_gtif/ETOPO_2022_v1_15s_{name}_surface.tif"
ETOPO_DIR = edl.CACHE_DIR / "etopo15s"
OFFSET_M = 1000.0  # heights are averaged with this added, so ground below zero survives the mean
SHORE_STEP_M = 4.0  # the sea is at least this much deeper per 180 m pixel from the shore...
SHORE_PX = 10  # ...for this many pixels
SEA_CEILING_M = -1.0
LOW_WATER_M = 0.5  # mask rivers and lakes no higher than this, joined to the ocean, are sea (estuaries)
LAND_FRAC = 0.5  # a pixel is sea when at least this much of it is

_last_land: dict[object, np.ndarray] = {}


def _has30(la: int, lo: int) -> bool:
    return edl.copernicus_tile(la, lo) is not None


def _tile(fine: bool, la: int, lo: int):
    """GLO-30 when `fine`, falling back to GLO-90 where GLO-30 has no tile (Armenia, Azerbaijan)."""
    if fine and _has30(la, lo):
        return edl.copernicus_tile(la, lo)
    return ecop.copernicus90_tile(la, lo)


@lru_cache(maxsize=24)
def _mask(fine: bool, la: int, lo: int):
    """The water mask on the ground tile's own grid, or None where there is no mask file."""
    import rasterio

    fine = fine and _has30(la, lo)
    dem = edl.copernicus_name(la, lo)
    if not fine:
        dem = dem.replace("_COG_10_", "_COG_30_")
    wbm = dem.replace("_DEM", "_WBM")
    dest = (edl.COPERNICUS_DIR if fine else ecop.COP90_DIR) / "wbm" / f"{wbm}.tif"
    if not edl._fetch(WBM_URL.format(res=30 if fine else 90, dem=dem, wbm=wbm), dest):
        return None
    with rasterio.open(dest) as src:
        return src.read(1)


def _reader(fine: bool, kind: str):
    @lru_cache(maxsize=24)
    def read(la: int, lo: int):
        got = _tile(fine, la, lo)
        if got is None:
            return None
        h, tr = got
        if kind == "dem":
            return h + np.float32(OFFSET_M), tr
        if kind == "cover":
            return np.ones(h.shape, dtype=np.float32), tr
        mask = _mask(fine, la, lo)
        if mask is not None and mask.shape != h.shape:
            raise SystemExit(f"water mask {la},{lo} is {mask.shape}, ground {h.shape}")
        if kind == "ocean":  # with no mask: ocean where the ground is exactly 0
            return ((h == 0) if mask is None else (mask == 1)).astype(np.float32), tr
        low = np.zeros(h.shape, dtype=np.float32) if mask is None else ((mask >= 2) & (h <= LOW_WATER_M)).astype(np.float32)
        return low, tr

    return read


READERS = {fine: {k: _reader(fine, k) for k in ("dem", "cover", "ocean", "low")} for fine in (False, True)}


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


SUBSET_DIR = edl.CACHE_DIR / "depth_subsets"  # regional cut-outs of other depth grids, to compare
DEPTH = "etopo"
DEPTH_FILL = False  # a depth cell that is land takes its nearest sea cell's depth before the grid is read


@lru_cache(maxsize=1)
def _subsets(src: str):
    return [np.load(f) for f in sorted(SUBSET_DIR.glob(f"{src}_*.npz"))]


def subset_depth(src: str, lon2: np.ndarray, lat2: np.ndarray) -> np.ndarray:
    """Heights from a cut-out grid (GEBCO 2026 or SRTM15+ V2.7), bilinear."""
    out = np.full(lon2.shape, np.nan, dtype=np.float32)
    lonw = (lon2 + 180.0) % 360.0 - 180.0
    for d in _subsets(src):
        z, step = d["z"], float(d["step"])
        if DEPTH_FILL:
            dry = z > SEA_CEILING_M
            near = distance_transform_edt(dry, return_distances=False, return_indices=True)
            z = z[near[0], near[1]]
        x = (lonw - float(d["lon0"])) / step - 0.5
        y = (float(d["lat1"]) - lat2) / step - 0.5
        sel = (x >= -0.5) & (x <= z.shape[1] - 0.5) & (y >= -0.5) & (y <= z.shape[0] - 0.5) & np.isnan(out)
        out[sel] = map_coordinates(z.astype(np.float32), [y[sel], x[sel]], order=1, mode="nearest")
    if np.isnan(out).any():
        raise SystemExit(f"no {src} cut-out covers part of this tile")
    return out


def sample(lons: np.ndarray, lats: np.ndarray, footprint_m, fine: bool, shore_step_m: float) -> tuple[np.ndarray, np.ndarray]:
    """Real heights (m, sea negative) and the land mask on the grid lats x lons."""
    lon2, lat2 = np.meshgrid(lons, lats)
    fp = np.asarray(footprint_m, dtype=np.float64)
    fp = np.broadcast_to(fp[:, None] if fp.ndim == 1 else fp, lon2.shape)
    flat = (lon2.ravel(), lat2.ravel(), fp.ravel())
    r = READERS[fine]
    cover, ground, ocean, low = (_box_mean(r[k], *flat).reshape(lon2.shape) for k in ("cover", "dem", "ocean", "low"))
    has = cover > 1e-6
    height = np.where(has, ground / np.maximum(cover, 1e-6) - OFFSET_M, 0.0)
    # Sea where enough of the box is ocean; ground with no Copernicus tile is open sea
    open_sea = ocean + (1.0 - cover)
    sea = ~has | (open_sea >= LAND_FRAC)
    # ...and where it is low mask water (a river mouth, a lagoon) joined to that sea
    lbl, _ = label(sea | ((open_sea + low) >= LAND_FRAC), structure=np.ones((3, 3), dtype=bool))
    sea = np.isin(lbl, np.unique(lbl[sea])) & (lbl > 0)
    land = ~sea

    depth = (etopo_depth(lon2, lat2) if DEPTH == "etopo" else subset_depth(DEPTH, lon2, lat2)).astype(np.float64)
    shore = np.minimum(distance_transform_edt(sea), SHORE_PX) * shore_step_m
    floor = np.minimum(np.minimum(depth, SEA_CEILING_M), SEA_CEILING_M - shore + shore_step_m)
    return np.where(land, height, floor).astype(np.float32), land


def read_elevation(gi: int, gj: int, n: int = TILE_PX, margin: int = eb.MARGIN_PX) -> np.ndarray:
    k = np.arange(-margin, n + margin, dtype=np.float64)
    lons = np.array([merc_to_lonlat(node_merc(gi, v, n), 0.5)[0] for v in k])
    lats = np.array([merc_to_lonlat(0.5, node_merc(gj, v, n))[1] for v in k])
    footprint = eb.equator_m_per_px(n) * np.cos(np.radians(lats))
    elev, land = sample(lons, lats, footprint, False, SHORE_STEP_M)
    _last_land[(gi, gj)] = land
    return elev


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


TRUE_FLOOR_OFFSET = -576.0  # world metres: the Mariana Trench at 5% is -547
TRUE_FLOOR_STEP = 1.0 / 64.0  # 16 bits then reach +448 m, as today


def install_true_floor() -> None:
    """Keep the sea floor at its whole depth (still drawn at 5%), not stopped at -55 world metres;
    the height file's range is moved down to hold it, at half today's precision."""
    import tile_pack

    def to_world_heights(elev_m, dry=None, extra_land=None, relief=None):
        land = elev_m >= 0.0
        if dry is not None:
            land = land | (dry >= 0.5)
        if extra_land is not None:
            land = land | extra_land
        scale = eb.V_SCALE if relief is None else eb.V_SCALE * relief
        return np.where(land, elev_m * scale, np.minimum(elev_m * 0.05, -eb.SEA_MIN_DEPTH)).astype(np.float32)

    eb.to_world_heights = to_world_heights
    eb.HEIGHT_OFFSET, eb.HEIGHT_STEP = TRUE_FLOOR_OFFSET, TRUE_FLOOR_STEP
    eb.pack_heights = lambda h: tile_pack.pack_heights(h, TRUE_FLOOR_OFFSET, TRUE_FLOOR_STEP)


def install_closeup():
    """The same for earth_closeup: GLO-30 under FINE_BELOW_M a pixel, as today's Copernicus areas."""
    import det_math
    import earth_closeup as ecl

    def closeup_elevation(u, v, real_m_per_px):
        lons = np.asarray(u, dtype=np.float64) * 360.0 - 180.0
        fine = real_m_per_px < ecop.FINE_BELOW_M
        elev, land = sample(lons, det_math.merc_lat(v), real_m_per_px, fine, SHORE_STEP_M * real_m_per_px / 180.0)
        _last_land["closeup"] = land
        print(f"  elevation: Copernicus GLO-{30 if fine else 90}, land {land.mean():.3f}", flush=True)
        return elev

    def dry_ground(elev_m, dry, real_m_per_px):
        low = _last_land["closeup"] & (elev_m < 0.0)
        return low if low.any() else None

    ecl.read_elevation = closeup_elevation
    ecl.dry_ground = dry_ground
    return ecl


def main() -> None:
    global LAND_FRAC, DEPTH, SHORE_STEP_M, DEPTH_FILL
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--worlds", type=Path, required=True)
    ap.add_argument("--tiles", nargs="*", default=[], help="gi,gj ...")
    ap.add_argument("--closeups", nargs="*", default=[], help="name:lat,lon:km[:red_rock] ...")
    ap.add_argument("--today", action="store_true", help="bake the close-ups with today's sources, to compare")
    ap.add_argument("--depth", default=DEPTH, choices=["etopo", "gebco", "srtm15"], help="sea depth source")
    ap.add_argument("--shore-step", type=float, default=SHORE_STEP_M, help="0: no forced deepening from the shore")
    ap.add_argument("--land-frac", type=float, default=LAND_FRAC)
    ap.add_argument("--true-floor", action="store_true", help="map tiles keep the sea floor's whole depth (no -55 m stop)")
    ap.add_argument("--depth-fill", action="store_true", help="depth cells that are land take the nearest sea cell's depth")
    args = ap.parse_args()
    LAND_FRAC = args.land_frac
    DEPTH = args.depth
    DEPTH_FILL = args.depth_fill
    SHORE_STEP_M = args.shore_step
    if args.worlds.resolve() == eb.VIEWER_WORLDS_DIR.resolve():
        raise SystemExit("not into the real worlds folder")
    args.worlds.mkdir(parents=True, exist_ok=True)
    if args.tiles:
        install()
        if args.true_floor:
            install_true_floor()
    for t in args.tiles:
        gi, gj = (int(v) for v in t.split(","))
        t0 = time.perf_counter()
        meta = eb.bake_tile(gi, gj, worlds_dir=args.worlds)
        print(f"{t}: {'ocean' if meta.get('ocean') else 'baked'} in {time.perf_counter() - t0:.1f}s", flush=True)
    if args.closeups:
        import earth_closeup as ecl

        if not args.today:
            install_closeup()
        for c in args.closeups:
            name, place, km, *rest = c.split(":")
            lat, lon = (float(x) for x in place.split(","))
            ecl.bake_closeup(name, lat, lon, float(km), float(rest[0]) if rest else 0.0, worlds_dir=args.worlds)


if __name__ == "__main__":
    main()
