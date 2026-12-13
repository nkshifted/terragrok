"""Size the bad boxes: for each seam defect south of 60 N, the area where the Terrain Tiles source
and Copernicus GLO-90 disagree on land and sea, touching the seam (terragrok-0hz).

Over a 1 degree window around the seam line, the land/sea masks of the source (check_source_seams.region)
and GLO-90 are compared; a pixel disagrees when the source's mask differs from every GLO-90 pixel within
SHIFT_PX (a coast a pixel or two off is not a defect). The connected disagreement touching the seam is
bounded, grown by GROW_DEG, and written as a candidate to out/source_seams/boxes/candidates.json; a PNG per box (source |
GLO-90 | box outline) goes to out/source_seams/boxes/. Candidates are then checked by eye and fixed
by hand into experiments/source_defects.json, with the reason in "note".

    uv run --extra diffusion python experiments/size_source_defects.py [--only N ...]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from scipy.ndimage import binary_dilation, label

sys.path.insert(0, str(Path(__file__).resolve().parent))

import earth_dateline  # noqa: E402
import check_source_seams as css  # noqa: E402
from earth_grid import merc_to_lonlat  # noqa: E402
from find_source_seams import SIZE  # noqa: E402
from paths import OUT_DIR  # noqa: E402

HALF_DEG = 0.5  # the window is 1 degree either way
GROW_DEG = 0.02
SHIFT_PX = 2
SEAM_PX = 3  # a disagreement touches the seam if within this many pixels of its line
MIN_BLOB_PX = 4  # single stray pixels are not a defect
CANDIDATES_PATH = OUT_DIR / "source_seams" / "boxes" / "candidates.json"  # source_defects.json is that list after a hand check


def disagreement(src_land: np.ndarray, cop_land: np.ndarray, shift: int = SHIFT_PX) -> np.ndarray:
    """Pixels where the source says land and no GLO-90 pixel within `shift` does, or the reverse."""
    st = np.ones((2 * shift + 1, 2 * shift + 1), dtype=bool)
    near_land = binary_dilation(cop_land, structure=st)
    near_sea = binary_dilation(~cop_land, structure=st)
    return (src_land & ~near_land) | (~src_land & ~near_sea)


def blob_bounds(dis: np.ndarray, seam: np.ndarray, min_px: int = MIN_BLOB_PX):
    """Rows/columns (r0, r1, c0, c1, inclusive) bounding the connected disagreement touching `seam`; None if none."""
    lab, n = label(dis, structure=np.ones((3, 3)))
    keep = np.unique(lab[dis & seam])
    keep = [k for k in keep if k > 0 and (lab == k).sum() >= min_px]
    if not keep:
        return None
    m = np.isin(lab, keep)
    rows, cols = np.where(m)
    return int(rows.min()), int(rows.max()), int(cols.min()), int(cols.max())


def seam_mask(shape, origin, bbox) -> np.ndarray:
    """Pixels within SEAM_PX of the seam line (bbox = west, south, east, north, degenerate in one axis)."""
    x0, y0 = origin
    lons = np.array([merc_to_lonlat((x + 0.5) / SIZE, 0.5)[0] for x in range(x0, x0 + shape[1])])
    lats = np.array([merc_to_lonlat(0.5, (y + 0.5) / SIZE)[1] for y in range(y0, y0 + shape[0])])
    w, s, e, n = bbox
    px_deg = 360.0 / SIZE
    tol = SEAM_PX * px_deg
    colin = (lons >= w - tol) & (lons <= e + tol)
    rowin = (lats >= s - tol) & (lats <= n + tol)
    return rowin[:, None] & colin[None, :]


def size_one(e: dict, half: float = HALF_DEG):
    lat, lon = e["centre"]
    g = {"bbox": [lon - half + 0.15, lat - half + 0.15, lon + half - 0.15, lat + half - 0.15]}
    src, cop, origin, _missing = css.region(g)
    lons = np.array([merc_to_lonlat((x + 0.5) / SIZE, 0.5)[0] for x in range(origin[0], origin[0] + src.shape[1])])
    lats = np.array([merc_to_lonlat(0.5, (y + 0.5) / SIZE)[1] for y in range(origin[1], origin[1] + src.shape[0])])
    src_land = src > 0
    cop_land = cop > earth_dateline.LAND_MIN_M
    seam = seam_mask(src.shape, origin, e["bbox"])
    b = None
    for shift in range(SHIFT_PX, -1, -1):  # a thin defect may hide inside the coast tolerance: tighten it
        dis = disagreement(src_land, cop_land, shift)
        b = blob_bounds(dis, seam)
        if b is not None:
            break
    if b is None:
        return None, (src, cop, lons, lats, dis)
    r0, r1, c0, c1 = b
    px = 360.0 / SIZE
    w, s, ea, n = e["bbox"]  # the box also covers the seam line itself
    box = (
        round(min(float(lons[c0]) - px / 2, w) - GROW_DEG, 4),
        round(min(float(lats[r1]) - px / 2, s) - GROW_DEG, 4),
        round(max(float(lons[c1]) + px / 2, ea) + GROW_DEG, 4),
        round(max(float(lats[r0]) + px / 2, n) + GROW_DEG, 4),
    )
    return box, (src, cop, lons, lats, dis)


def png(path: Path, e: dict, box, data, shipped=None) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    src, cop, lons, lats, dis = data
    ext = [lons[0], lons[-1], lats[-1], lats[0]]
    fig, ax = plt.subplots(1, 3, figsize=(18, 6))
    ax[0].imshow(src > 0, extent=ext, cmap="gray", aspect="auto")
    ax[0].set_title(f"#{e['number']} Terrarium z7 (land white)")
    ax[1].imshow(cop > earth_dateline.LAND_MIN_M, extent=ext, cmap="gray", aspect="auto")
    ax[1].set_title("GLO-90")
    ax[2].imshow(dis, extent=ext, cmap="gray", aspect="auto")
    ax[2].set_title("disagreement + box")
    w, s, ea, n = e["bbox"]
    for a in ax:
        a.plot([w, ea], [s, n], "c-", lw=0.8)
        for b, colour in ((box, "r-"), (shipped, "lime")):  # candidate in red, the committed box in green
            if b:
                a.plot([b[0], b[2], b[2], b[0], b[0]], [b[1], b[1], b[3], b[3], b[1]], colour, lw=1.2)
    fig.tight_layout()
    fig.savefig(path, dpi=70)
    plt.close(fig)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--checked", type=Path, default=OUT_DIR / "source_seams" / "checked.json")
    ap.add_argument("--only", type=int, nargs="*")
    ap.add_argument("--half", type=float, default=HALF_DEG, help="half the window's size in degrees")
    ap.add_argument("--shipped", type=Path, default=Path(__file__).resolve().parent / "source_defects.json", help="committed boxes, drawn in green")
    ap.add_argument("--out", type=Path, default=CANDIDATES_PATH)
    args = ap.parse_args()
    boxes_dir = OUT_DIR / "source_seams" / "boxes"
    boxes_dir.mkdir(parents=True, exist_ok=True)
    rows = []
    shipped = {r["id"]: (r["west"], r["south"], r["east"], r["north"]) for r in json.loads(args.shipped.read_text())} if args.shipped.exists() else {}
    for e in json.loads(args.checked.read_text()):
        if e["verdict"] != "defect" or e["centre"][0] >= 60.0 or not any(r["kind"] == "coast" for r in e["runs"]):
            continue
        if args.only and e["number"] not in args.only:
            continue
        box, data = size_one(e, args.half)
        print(f"#{e['number']} {e['centre']}: {box}", flush=True)
        png(boxes_dir / f"box_{e['number']}.png", e, box, data, shipped.get(e["number"]))
        if box:
            rows.append({"id": e["number"], "west": box[0], "south": box[1], "east": box[2], "north": box[3], "note": "sized from the Terrarium/GLO-90 disagreement"})
    args.out.write_text(json.dumps(rows, indent=1) + "\n")


if __name__ == "__main__":
    main()
