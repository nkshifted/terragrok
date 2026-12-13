"""List the Earth map tiles the Copernicus reading changes, and pre-fetch their GLO-90 tiles (terragrok-0hz).

A tile is in the area when its bake window (the tile plus MARGIN_PX each side) can have an
`earth_copernicus.area_weight` above 0: north of 59.5 N or within BOX_BLEND_DEG of a bad box. Three groups:

  north / box  tiles in the manifest that reach the area (a tile reaching both counts as north);
  new land     tiles NOT in the manifest whose area samples read land from GLO-90 as the bake would
               (averaged over the footprint, above LAND_MIN_M), tested at every STRIDE-th sample.

    uv run python experiments/list_copernicus_tiles.py --manifest PATH --out FILE [--fetch] [--min-free-gb 15]
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import earth_copernicus as ec  # noqa: E402
import earth_dateline as edl  # noqa: E402
from earth_grid import GRID, TILE_PX, equator_m_per_px, merc_to_lonlat, node_merc, tile_id  # noqa: E402

MARGIN_PX = 112  # earth_bake.MARGIN_PX
STRIDE = 4


def window(gi: int, gj: int, stride: int = 1) -> tuple[np.ndarray, np.ndarray]:
    k = np.arange(-MARGIN_PX, TILE_PX + MARGIN_PX, stride, dtype=np.float64)
    lons = np.array([merc_to_lonlat(node_merc(gi, v), 0.5)[0] for v in k])
    lats = np.array([merc_to_lonlat(0.5, node_merc(gj, v))[1] for v in k])
    return lons, lats


def cop_tiles(lons: np.ndarray, lats: np.ndarray, boxes: list) -> tuple[set, np.ndarray, np.ndarray]:
    """GLO-90 (lat_floor, lon_floor) tiles the samples with weight > 0 read, and the selection."""
    lon2, lat2 = np.meshgrid(lons, lats)
    sel = ec.area_weight(lon2, lat2, boxes) > 0
    if not sel.any():
        return set(), lon2, sel
    fp = equator_m_per_px() * np.cos(np.radians(lat2))
    half_lat = fp[sel] / 2 / edl.M_PER_DEG
    half_lon = edl.half_lon_deg(half_lat, lat2[sel])
    la = range(math.floor((lat2[sel] - half_lat).min() - 0.01), math.floor((lat2[sel] + half_lat).max() + 0.01) + 1)
    lo = range(math.floor((lon2[sel] - half_lon).min() - 0.01), math.floor((lon2[sel] + half_lon).max() + 0.01) + 1)
    return {(a, (b + 180) % 360 - 180) for a in la for b in lo if a <= 89}, lon2, sel


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--fetch", action="store_true")
    ap.add_argument("--min-free-gb", type=float, default=15.0)
    args = ap.parse_args()
    boxes = ec.load_boxes()
    manifest = {tuple(t) for t in json.loads(Path(args.manifest).read_text())["tiles"]}
    north, box, cand = [], [], []
    needed: set = set()
    for gj in range(GRID):
        for gi in range(GRID):
            lons, lats = window(gi, gj, 16)
            lons[0], lons[-1], lats[0], lats[-1] = lons[0], lons[-1], lats[0], lats[-1]
            lon_rng = (float(lons.min()), float(lons.max()))
            if not any(ec.touches_area(lo + s, hi + s, float(lats.min()), float(lats.max()), boxes) for s in (-360, 0, 360) for lo, hi in [lon_rng]):
                continue
            is_north = float(lats.max()) > ec.NORTH_LAT - ec.NORTH_BLEND_DEG
            if (gi, gj) in manifest:
                (north if is_north else box).append([gi, gj])
                tiles, _, _ = cop_tiles(*window(gi, gj, STRIDE), boxes)
                needed |= tiles
            else:
                cand.append([gi, gj, is_north])
    print(f"in manifest: {len(north)} north, {len(box)} box-only; {len(cand)} not in manifest to test", flush=True)

    # Candidates: fetch what they read, then test for land the way the bake would
    cand_tiles = {}
    for c in cand:
        cand_tiles[(c[0], c[1])] = cop_tiles(*window(c[0], c[1], STRIDE), boxes)[0]
    all_needed = needed.union(*cand_tiles.values()) if cand_tiles else needed
    print(f"{len(all_needed)} GLO-90 one-degree tiles named", flush=True)
    if args.fetch:
        def get(t: tuple[int, int]) -> int:
            if shutil.disk_usage(ec.COP90_DIR.parent).free / 1e9 < args.min_free_gb:
                raise SystemExit("disk under --min-free-gb")
            return 1 if _fetch90(t) else 0

        with ThreadPoolExecutor(max_workers=12) as pool:
            got = sum(pool.map(get, sorted(all_needed)))
        print(f"fetched/cached {got} of {len(all_needed)} (the rest are open ocean)", flush=True)

    reader = ec.quantised(ec.copernicus90_tile)
    new_land = []
    for c in cand:
        lons, lats = window(c[0], c[1], STRIDE)
        lon2, lat2 = np.meshgrid(lons, lats)
        sel = ec.area_weight(lon2, lat2, boxes) > 0
        if not sel.any() or not any(_exists(t) for t in cand_tiles[(c[0], c[1])]):
            continue
        fp = (equator_m_per_px() * np.cos(np.radians(lat2)))[sel]
        h = edl.dateline_elevation(lon2[sel], lat2[sel], fp, tile_reader=reader, sea_reader=lambda lo, la: np.full(lo.shape, -100.0))
        if bool((h > edl.LAND_MIN_M).any()):
            new_land.append([c[0], c[1]])
    new_north = [t for t in new_land if t in [[c[0], c[1]] for c in cand if c[2]]]
    out = {
        "north": north, "box": box, "new_land": new_land,
        "counts": {"north_in_manifest": len(north), "box_only_in_manifest": len(box), "new_land_candidates": len(new_land), "tested_not_in_manifest": len(cand), "new_land_north": len(new_north), "new_land_box_only": len(new_land) - len(new_north)},
        "test": f"new land: GLO-90 averaged over the footprint (bake's own reading), above LAND_MIN_M, at every {STRIDE}th sample of the window; heights quantised as the bake reads them",
        "glo90_tiles": len(all_needed),
    }
    Path(args.out).write_text(json.dumps(out))
    print(json.dumps(out["counts"]), flush=True)


def _fetch90(t: tuple[int, int]) -> bool:
    name = edl.copernicus_name(*t).replace("_COG_10_", "_COG_30_")
    return edl._fetch(ec.COP90_URL.format(name=name), ec.COP90_DIR / f"{name}.tif")


def _exists(t: tuple[int, int]) -> bool:
    name = edl.copernicus_name(*t).replace("_COG_10_", "_COG_30_")
    return (ec.COP90_DIR / f"{name}.tif").exists()


if __name__ == "__main__":
    main()
