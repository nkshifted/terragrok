"""Check review_source_seams.py's suspects against Copernicus DEM: which straight runs are flaws in
the Terrain Tiles source, and which are real straight coasts.

For each suspect outside Antarctica (whose ground the bakes take from BedMachine), the source at
find_source_seams.ZOOM and Copernicus GLO-90 (averaged over the same pixels, earth_dateline's
reader) are compared in a band BAND_PX wide either side of each run:

  coast run: the fraction of the band where the two disagree on land and sea;
  step run:  the jump across the line in the source against the jump in Copernicus.

A suspect is a `defect` when a coast run disagrees over DEFECT_SHARE of its band or a step run's
jump is STEP_RATIO times Copernicus's, `real` when nothing does, and `unknown` when Copernicus has
no tile over a region the source has UNKNOWN_LAND of land in (a tile missing from the public
release, such as Azerbaijan's; open ocean has no tiles either, so a thin line there is judged).

    uv run --extra diffusion python experiments/check_source_seams.py [--only N]
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_opening

sys.path.insert(0, str(Path(__file__).resolve().parent))

import earth_dateline  # noqa: E402
from earth_bake import _terrarium_tile  # noqa: E402
from earth_grid import lonlat_to_merc, merc_to_lonlat  # noqa: E402
from find_source_seams import SIZE, ZOOM  # noqa: E402
from paths import OUT_DIR  # noqa: E402

COP90_URL = "https://copernicus-dem-90m.s3.amazonaws.com/{name}/{name}.tif"
COP90_DIR = earth_dateline.CACHE_DIR / "copernicus" / "90m"
PAD_DEG = 0.15
BAND_PX = 1  # the pixel either side of the line: a one-pixel line in the sea shows as clearly as a block
SHIFT_PX = 2
UNKNOWN_LAND = 0.02  # no Copernicus tile, yet this much of the region is land in the source
DEFECT_SHARE = 0.35
STEP_RATIO = 3.0


def cop90_tile(lat_floor: int, lon_floor: int):
    name = earth_dateline.copernicus_name(lat_floor, lon_floor).replace("_COG_10_", "_COG_30_")
    dest = COP90_DIR / f"{name}.tif"
    if not earth_dateline._fetch(COP90_URL.format(name=name), dest):
        return None
    return earth_dateline._read_tile(str(dest))


def bbox(run: dict) -> tuple[float, float, float, float]:
    if run["along"] == "longitude":
        return run["lon"], run["lat"][0], run["lon"], run["lat"][1]
    return run["lon"][0], run["lat"], run["lon"][1], run["lat"]


def region(g: dict):
    """The source and Copernicus over the suspect (plus PAD_DEG), on the source's own pixels."""
    w, s, e, n = g["bbox"]
    w, s, e, n = w - PAD_DEG, max(s - PAD_DEG, -84.0), e + PAD_DEG, min(n + PAD_DEG, 84.0)
    u0, v0 = lonlat_to_merc(w, n)
    u1, v1 = lonlat_to_merc(e, s)
    x0, x1, y0, y1 = int(u0 * SIZE), int(math.ceil(u1 * SIZE)), int(v0 * SIZE), int(math.ceil(v1 * SIZE))
    tiles = {}
    src = np.zeros((y1 - y0, x1 - x0), dtype=np.float32)
    for y in range(y0, y1):
        for x in range(x0, x1):
            key = ((x // 256) % 2**ZOOM, y // 256)
            if key not in tiles:
                tiles[key] = _terrarium_tile(key[0], key[1], ZOOM)
            src[y - y0, x - x0] = tiles[key][y % 256, x % 256]
    lons = np.array([merc_to_lonlat((x + 0.5) / SIZE, 0.5)[0] for x in range(x0, x1)])
    lats = np.array([merc_to_lonlat(0.5, (y + 0.5) / SIZE)[1] for y in range(y0, y1)])
    lon2, lat2 = np.meshgrid(lons, lats)
    px_m = 40075017.0 / SIZE * np.cos(np.radians(lats))
    missed: list[str] = []

    def reader(lat_floor: int, lon_floor: int):
        got = cop90_tile(lat_floor, lon_floor)
        if got is None:
            missed.append(f"{lat_floor},{lon_floor}")
        return got

    cop = earth_dateline.dateline_elevation(
        lon2, lat2, np.broadcast_to(px_m[:, None], lon2.shape), tile_reader=reader, sea_reader=lambda lo, la: np.full(lo.shape, -10.0)
    )
    return src, cop, (x0, y0), bool(missed)


def band(run: dict, origin: tuple[int, int], shape: tuple[int, int]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Pixels within BAND_PX of the run's line, and for each the pixel straight across the line."""
    x0, y0 = origin
    rw, rs, re_, rn = bbox(run)
    (a, b), (c, d) = lonlat_to_merc(rw, rn), lonlat_to_merc(re_, rs)
    if run["along"] == "longitude":
        line = a * SIZE - x0  # between columns line-1 and line
        rows = np.arange(int(b * SIZE) - y0, int(math.ceil(d * SIZE)) - y0)
        near = np.concatenate([np.round(line).astype(int) - 1 - np.arange(BAND_PX), np.round(line).astype(int) + np.arange(BAND_PX)])
        rr, cc = np.meshgrid(rows, near, indexing="ij")
        across = (2 * int(round(line)) - 1 - cc)
        return rr.ravel(), cc.ravel(), across.ravel()
    line = b * SIZE - y0
    cols = np.arange(int(a * SIZE) - x0, int(math.ceil(c * SIZE)) - x0)
    near = np.concatenate([np.round(line).astype(int) - 1 - np.arange(BAND_PX), np.round(line).astype(int) + np.arange(BAND_PX)])
    rr, cc = np.meshgrid(near, cols, indexing="ij")
    across = (2 * int(round(line)) - 1 - rr)
    return rr.ravel(), cc.ravel(), across.ravel()


def judge(g: dict) -> dict:
    src, cop, origin, missing = region(g)
    out = []
    for run in g["runs"]:
        rr, cc, across = band(run, origin, src.shape)
        ok = (rr >= 0) & (rr < src.shape[0]) & (cc >= 0) & (cc < src.shape[1])
        rr, cc, across = rr[ok], cc[ok], across[ok]
        if run["kind"] == "coast":
            # Copernicus's coast may sit a pixel or two off the source's: the best of a few shifts
            # across the line, so only a coast that is not there at all counts as disagreeing
            cop_land = cop > earth_dateline.LAND_MIN_M
            shares = []
            for k in range(-SHIFT_PX, SHIFT_PX + 1):
                r2, c2 = (rr, cc + k) if run["along"] == "longitude" else (rr + k, cc)
                inside = (r2 >= 0) & (r2 < src.shape[0]) & (c2 >= 0) & (c2 < src.shape[1])
                shares.append(float(np.mean((src[rr[inside], cc[inside]] > 0) != cop_land[r2[inside], c2[inside]])))
            share = min(shares)
            out.append({"kind": "coast", "km": run["km"], "disagree": round(share, 2)})
        else:
            if run["along"] == "longitude":
                okx = (across >= 0) & (across < src.shape[1])
                s_jump = np.abs(src[rr[okx], cc[okx]] - src[rr[okx], across[okx]])
                c_jump = np.abs(cop[rr[okx], cc[okx]] - cop[rr[okx], across[okx]])
            else:
                oky = (across >= 0) & (across < src.shape[0])
                s_jump = np.abs(src[rr[oky], cc[oky]] - src[across[oky], cc[oky]])
                c_jump = np.abs(cop[rr[oky], cc[oky]] - cop[across[oky], cc[oky]])
            ratio = float(np.median(s_jump) / max(float(np.median(c_jump)), 1.0))
            out.append({"kind": "step", "km": run["km"], "ratio": round(ratio, 1)})
    defect = any(r.get("disagree", 0) >= DEFECT_SHARE or r.get("ratio", 0) >= STEP_RATIO for r in out)
    land_src = float(binary_opening(src > 0, iterations=2).mean())  # not counting thin lines
    verdict = "defect" if defect else "real"
    if missing and land_src >= UNKNOWN_LAND and not (cop > earth_dateline.LAND_MIN_M).any():
        verdict = "unknown"
    return {**{k: g[k] for k in ("centre", "bbox", "coast_km", "step_km")}, "verdict": verdict, "runs": out}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--suspects", type=Path, default=OUT_DIR / "source_seams" / "suspects.json")
    ap.add_argument("--only", type=int, nargs="*", help="only these suspects, by their number in the list (from 1)")
    ap.add_argument("--out", type=Path, default=OUT_DIR / "source_seams" / "checked.json")
    args = ap.parse_args()
    groups = json.loads(args.suspects.read_text())
    todo = [(i + 1, g) for i, g in enumerate(groups) if g["centre"][0] >= -60.0 and (not args.only or i + 1 in args.only)]
    results = []
    t0 = time.perf_counter()
    for k, (num, g) in enumerate(todo):
        r = judge(g)
        r["number"] = num
        results.append(r)
        print(f"  #{num} {g['centre']}: {r['verdict']} {r['runs']} ({k + 1}/{len(todo)}, {time.perf_counter() - t0:.0f}s)", flush=True)
    args.out.write_text(json.dumps(results, indent=1))
    counts = {v: sum(r["verdict"] == v for r in results) for v in ("defect", "real", "unknown")}
    print(f"{len(results)} suspects checked: {counts} -> {args.out}")


if __name__ == "__main__":
    main()
