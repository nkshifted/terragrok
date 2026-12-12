"""Find straight seams in the Terrain Tiles elevation source: places where the source was stitched
from different datasets and left a block of fake land or a step in the ground.

Real coasts are never straight for tens of kilometres along a line of latitude or longitude; the
source's seams often are (the White Sea strip at 42.8-43.0 E, 66.42-67.0 N). The scan reads the
whole planet at ZOOM (about 1.2 km a pixel at the equator) and reports runs of at least
COAST_RUN_PX pixels where

  coast:  land and sea swap across the same row or column line, and
  step:   the ground jumps by STEP_M or more across the line, far more than just beside it,

along straight lines of latitude (rows) or longitude (columns). A run is a suspect, not a verdict:
dikes, harbour walls, canals and dams are straight too.

    uv run --extra diffusion python experiments/find_source_seams.py [--rows a:b] [--out FILE]
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_bake import _terrarium_tile  # noqa: E402
from earth_grid import merc_to_lonlat  # noqa: E402
from paths import OUT_DIR  # noqa: E402

ZOOM = 7
N_TILES = 2**ZOOM
SIZE = 256 * N_TILES
COAST_RUN_PX = 24  # about 30 km at the equator, 12 km at 66 N
STEP_RUN_PX = 40
STEP_M = 4.0  # a jump across the line at least this big...
STEP_RATIO = 4.0  # ...and this many times the jumps just either side of it
MAX_LAT = 84.0  # the source's rows beyond this are stretched copies


def band(ty: int, pool: ThreadPoolExecutor) -> np.ndarray:
    """Source row `ty` of tiles across the planet, metres (256 x SIZE); off the map: sea."""
    if ty < 0 or ty >= N_TILES:
        return np.full((256, SIZE), -1000.0, dtype=np.float32)
    return np.hstack(list(pool.map(lambda tx: _terrarium_tile(tx, ty, ZOOM), range(N_TILES)))).astype(np.float32)


def runs_1d(mask: np.ndarray, min_len: int) -> list[tuple[int, int]]:
    """(start, end) of runs of True at least min_len long, end exclusive."""
    d = np.diff(np.concatenate(([0], mask.astype(np.int8), [0])))
    starts, ends = np.flatnonzero(d == 1), np.flatnonzero(d == -1)
    keep = ends - starts >= min_len
    return list(zip(starts[keep].tolist(), ends[keep].tolist()))


def lat_of_row(r: float) -> float:
    return merc_to_lonlat(0.5, r / SIZE)[1]


def lon_of_col(c: float) -> float:
    return merc_to_lonlat(c / SIZE, 0.5)[0]


def km_per_px(lat: float) -> float:
    return 40075.017 / SIZE * math.cos(math.radians(lat))


def edges(h: np.ndarray, axis: int) -> tuple[np.ndarray, np.ndarray]:
    """Coast and step lines between neighbours along `axis` (1: between columns c and c+1; 0:
    between rows r and r+1), for the inner lines of `h` (one neighbour line kept either side)."""
    land = h > 0.0
    if axis == 1:
        flip = land[:, 1:] != land[:, :-1]
        d = np.abs(np.diff(h, axis=1))
        local = np.maximum(d[:, :-2], d[:, 2:])
        both_land = land[:, 1:-2] & land[:, 2:-1]
        step = both_land & (d[:, 1:-1] >= STEP_M) & (d[:, 1:-1] >= STEP_RATIO * np.maximum(local, 0.25))
        return flip[:, 1:-1], step
    flip = land[1:, :] != land[:-1, :]
    d = np.abs(np.diff(h, axis=0))
    local = np.maximum(d[:-2, :], d[2:, :])
    both_land = land[1:-2, :] & land[2:-1, :]
    step = both_land & (d[1:-1, :] >= STEP_M) & (d[1:-1, :] >= STEP_RATIO * np.maximum(local, 0.25))
    return flip[1:-1, :], step


def scan(rows: range) -> list[dict]:
    found: list[dict] = []
    # Column lines: a run continues down the rows, so each column line keeps its run's start row
    open_runs = {k: np.full(SIZE - 1, -1, dtype=np.int64) for k in ("coast", "step")}

    def close(kind: str, active: np.ndarray, row: int) -> None:
        start = open_runs[kind]
        ending = (~active) & (start >= 0)
        min_len = COAST_RUN_PX if kind == "coast" else STEP_RUN_PX
        for c in np.flatnonzero(ending & (row - start >= min_len)):
            r0, r1 = int(start[c]), row
            lat0, lat1 = lat_of_row(r1), lat_of_row(r0)
            if max(abs(lat0), abs(lat1)) <= MAX_LAT:
                lon = lon_of_col(c + 1)  # the line between source columns c and c+1
                found.append({"kind": kind, "along": "longitude", "lon": round(lon, 4), "lat": [round(lat0, 4), round(lat1, 4)],
                              "px": r1 - r0, "km": round((r1 - r0) * km_per_px((lat0 + lat1) / 2), 1)})
        start[ending] = -1
        start[active & (start < 0)] = row

    with ThreadPoolExecutor(max_workers=16) as pool:
        prev, cur = band(rows.start - 1, pool), band(rows.start, pool)
        for ty in rows:
            t = time.perf_counter()
            nxt = band(ty + 1, pool)
            h = np.vstack([prev[-2:], cur, nxt[:2]])  # 260 rows: cur is rows 2..257
            # Lines between columns, for cur's rows (one column of padding either side)
            hp = np.hstack([h[:, -1:], h, h[:, :1]])
            vc, vs = edges(hp, axis=1)
            for i in range(2, 258):
                row = ty * 256 + (i - 2)
                close("coast", vc[i], row)
                close("step", vs[i], row)
            # Lines between rows r and r+1, for r in cur's rows
            hc, hs = edges(h, axis=0)  # line k lies between rows k+1 and k+2 of h
            for k in range(1, 257):
                r = ty * 256 + (k - 1)  # the line between rows r and r+1
                lat = lat_of_row(r + 1)
                if abs(lat) > MAX_LAT:
                    continue
                for kind, m in (("coast", hc[k]), ("step", hs[k])):
                    for c0, c1 in runs_1d(m, COAST_RUN_PX if kind == "coast" else STEP_RUN_PX):
                        found.append({"kind": kind, "along": "latitude", "lat": round(lat, 4), "lon": [round(lon_of_col(c0), 4), round(lon_of_col(c1), 4)],
                                      "px": c1 - c0, "km": round((c1 - c0) * km_per_px(lat), 1)})
            prev, cur = cur, nxt
            print(f"  row {ty}/{rows.stop - 1}: {len(found)} runs so far ({time.perf_counter() - t:.1f}s)", flush=True)
        for kind in ("coast", "step"):
            close(kind, np.zeros(SIZE - 1, dtype=bool), rows.stop * 256)
    return found


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--rows", default=f"0:{N_TILES}", help="tile rows a:b at ZOOM (default: the whole planet)")
    ap.add_argument("--out", type=Path, default=OUT_DIR / "source_seams.json")
    args = ap.parse_args()
    a, b = (int(x) for x in args.rows.split(":"))
    found = scan(range(a, b))
    args.out.write_text(json.dumps(found, indent=1))
    by = {}
    for f in found:
        by[(f["kind"], f["along"])] = by.get((f["kind"], f["along"]), 0) + 1
    print(f"{len(found)} straight runs: {by} -> {args.out}")


if __name__ == "__main__":
    main()
