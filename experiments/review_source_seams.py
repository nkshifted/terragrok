"""Group find_source_seams.py's straight runs into suspects and draw each one.

Runs within GROUP_DEG of each other are one suspect (a block of fake land has two or three edges).
Suspects are ranked by their longest run, coast runs before height steps, and the first --top are
drawn from the source at find_source_seams.ZOOM into one contact sheet: land grey by height, sea
blue, the runs in red.

    uv run --extra diffusion python experiments/review_source_seams.py [--top 48]
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_bake import _terrarium_tile  # noqa: E402
from earth_grid import lonlat_to_merc  # noqa: E402
from find_source_seams import SIZE, ZOOM  # noqa: E402
from paths import OUT_DIR  # noqa: E402

GROUP_DEG = 0.6
PAD_DEG = 0.6


def bbox(run: dict) -> tuple[float, float, float, float]:
    """(west, south, east, north) of a run."""
    if run["along"] == "longitude":
        return run["lon"], run["lat"][0], run["lon"], run["lat"][1]
    return run["lon"][0], run["lat"], run["lon"][1], run["lat"]


def group(runs: list[dict]) -> list[dict]:
    groups: list[dict] = []
    for r in sorted(runs, key=lambda r: -r["km"]):
        w, s, e, n = bbox(r)
        for g in groups:
            gw, gs, ge, gn = g["bbox"]
            if w <= ge + GROUP_DEG and e >= gw - GROUP_DEG and s <= gn + GROUP_DEG and n >= gs - GROUP_DEG:
                g["runs"].append(r)
                g["bbox"] = (min(gw, w), min(gs, s), max(ge, e), max(gn, n))
                break
        else:
            groups.append({"runs": [r], "bbox": (w, s, e, n)})
    for g in groups:
        g["coast_km"] = round(sum(r["km"] for r in g["runs"] if r["kind"] == "coast"), 1)
        g["step_km"] = round(sum(r["km"] for r in g["runs"] if r["kind"] == "step"), 1)
        w, s, e, n = g["bbox"]
        g["centre"] = [round((s + n) / 2, 3), round((w + e) / 2, 3)]
    return sorted(groups, key=lambda g: (-(g["coast_km"] > 0), -max(r["km"] for r in g["runs"])))


def picture(g: dict, size: int = 300):
    from PIL import Image, ImageDraw

    w, s, e, n = g["bbox"]
    w, s, e, n = w - PAD_DEG, max(s - PAD_DEG, -84.0), e + PAD_DEG, min(n + PAD_DEG, 84.0)
    u0, v0 = lonlat_to_merc(w, n)
    u1, v1 = lonlat_to_merc(e, s)
    x0, x1, y0, y1 = int(u0 * SIZE), int(np.ceil(u1 * SIZE)), int(v0 * SIZE), int(np.ceil(v1 * SIZE))
    side = max(x1 - x0, y1 - y0, 32)
    cx, cy = (x0 + x1) // 2, (y0 + y1) // 2
    x0, y0 = cx - side // 2, cy - side // 2
    tx0, ty0, tx1, ty1 = x0 // 256, max(y0 // 256, 0), (x0 + side) // 256, min((y0 + side) // 256, 2**ZOOM - 1)
    rows = [np.hstack([_terrarium_tile(tx % 2**ZOOM, ty, ZOOM) for tx in range(tx0, tx1 + 1)]) for ty in range(ty0, ty1 + 1)]
    m = np.vstack(rows)
    oy, ox = y0 - ty0 * 256, x0 - tx0 * 256
    m = m[max(oy, 0) : oy + side, ox : ox + side]
    land = m > 0
    g_ = np.clip(m / max(float(np.percentile(m[land], 98)) if land.any() else 1.0, 1.0), 0, 1)
    rgb = np.stack([0.25 + 0.6 * g_] * 3, -1)
    rgb[~land] = [0.2, 0.35, 0.7]
    img = Image.fromarray((rgb * 255).astype(np.uint8)).resize((size, size), Image.NEAREST)
    d = ImageDraw.Draw(img)
    k = size / side
    for r in g["runs"]:
        rw, rs, re_, rn = bbox(r)
        (a, b), (c, dd) = lonlat_to_merc(rw, rn), lonlat_to_merc(re_, rs)
        d.line([((a * SIZE - x0) * k, (b * SIZE - y0) * k), ((c * SIZE - x0) * k, (dd * SIZE - y0) * k)], fill=(255, 40, 40), width=2)
    return img


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--runs", type=Path, default=OUT_DIR / "source_seams.json")
    ap.add_argument("--top", type=int, default=48)
    ap.add_argument("--out", type=Path, default=OUT_DIR / "source_seams")
    args = ap.parse_args()
    from PIL import Image, ImageDraw

    groups = group(json.loads(args.runs.read_text()))
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "suspects.json").write_text(json.dumps(groups, indent=1))
    top = groups[: args.top]
    cols = 6
    sheet = Image.new("RGB", (cols * 310, ((len(top) + cols - 1) // cols) * 340), (15, 15, 15))
    d = ImageDraw.Draw(sheet)
    for i, g in enumerate(top):
        x, y = (i % cols) * 310, (i // cols) * 340
        sheet.paste(picture(g), (x + 5, y + 35))
        lat, lon = g["centre"]
        d.text((x + 5, y + 4), f"#{i + 1}  {lat:.2f}, {lon:.2f}", fill=(255, 255, 255))
        d.text((x + 5, y + 18), f"coast {g['coast_km']} km, step {g['step_km']} km", fill=(200, 200, 200))
    sheet.save(args.out / "suspects.png")
    print(f"{len(groups)} suspects ({sum(g['coast_km'] > 0 for g in groups)} with a straight coast); top {len(top)} drawn -> {args.out}")


if __name__ == "__main__":
    main()
