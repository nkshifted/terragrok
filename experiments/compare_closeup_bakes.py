"""Compare the Python close-up bake with the JS one (viewer/src/closeupBake) on real places.

    uv run --extra diffusion python experiments/compare_closeup_bakes.py [name ...]

Bakes each place with Python into out/compare_closeups/python/, runs compare_closeup_bakes.mjs
for the JS bake into out/compare_closeups/js/, then prints the metrics as a markdown table.
Nothing under out/ is committed.
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
sys.path.insert(0, str(HERE))
OUT = REPO / "out" / "compare_closeups"

# (name, lat, lon, km, red_rock): the same places as compare_closeup_bakes.mjs
PLACES = {
    "matterhorn": (45.9766, 7.6585, 45.0, 0.0),
    "crater_lake": (43.0226, -122.0957, 45.0, 0.0),
    "grand_canyon": (36.10, -112.10, 45.0, 0.9),
    "baikal_olkhon": (53.15, 107.40, 140.0, 0.0),
}


def load(dirpath: Path, world_id: str | None):
    import tile_pack

    stem = f"{world_id}." if world_id else ""  # the JS bake's files are not prefixed with the id
    meta = json.loads((dirpath / f"{stem}json").read_text())
    n, p = meta["size"], meta["packed"]
    raw = (dirpath / f"{stem}height.u16z").read_bytes()
    h = tile_pack.unpack_heights(raw, n)  # at the default offset: shift to this bake's own
    h = (h - np.float32(tile_pack.HEIGHT_OFFSET)) / np.float32(tile_pack.HEIGHT_STEP)
    h = np.rint(h).astype(np.float64) * p["heightStep"] + p["heightOffset"]
    masks = tile_pack.unpack_planes((dirpath / f"{stem}masks.u8z").read_bytes(), n)
    clim = tile_pack.unpack_planes((dirpath / f"{stem}climate.u8z").read_bytes(), meta["climateSize"])
    return meta, h, masks, clim


def iou(a: np.ndarray, b: np.ndarray) -> float:
    union = np.count_nonzero(a | b)
    return 1.0 if union == 0 else np.count_nonzero(a & b) / union


def main() -> None:
    import earth_closeup as ec

    names = sys.argv[1:] or list(PLACES)
    py_dir = OUT / "python"
    for name in names:
        lat, lon, km, rr = PLACES[name]
        d = py_dir / name
        if not (d / f"earth_closeup_{name}.json").exists():
            ec.bake_closeup(name, lat, lon, km, rr, worlds_dir=d)
    subprocess.run(["node", str(HERE / "compare_closeup_bakes.mjs"), *names], check=True, cwd=REPO)
    timings = json.loads((OUT / "js" / "timings.json").read_text())
    rows = []
    for name in names:
        wid = f"earth_closeup_{name}"
        pm, ph, pk, pc = load(py_dir / name, wid)
        jm, jh, jk, jc = load(OUT / "js" / name, None)
        d = np.abs(ph - jh)
        rows.append({
            "place": name,
            "h_mean": float(d.mean()), "h_p99": float(np.percentile(d, 99)), "h_max": float(d.max()),
            "river_iou": iou(pk[..., 0] > 0, jk[..., 0] > 0), "lake_iou": iou(pk[..., 1] > 0, jk[..., 1] > 0),
            "rivers": (pm["riverCount"], jm["riverCount"]), "lakes": (pm["lakeCount"], jm["lakeCount"]),
            "clim": [float(np.abs(pc[..., c].astype(np.int16) - jc[..., c].astype(np.int16)).mean()) for c in range(4)],
            "biome": (pm["biome"] == jm["biome"]), "js_seconds": timings[name],
        })
    (OUT / "metrics.json").write_text(json.dumps(rows, indent=1))
    print(json.dumps(rows, indent=1))


if __name__ == "__main__":
    main()
