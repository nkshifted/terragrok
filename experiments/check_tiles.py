"""Check baked Earth tiles: each tile's land share, and that neighbours agree along shared edges (numpy only).

  uv run --extra diffusion python experiments/check_tiles.py --worlds DIR [--share ID ...] [--edges]

Tiles share their edge samples: a tile's last column is its east neighbour's first column, and its last
row its south neighbour's first row. `--edges` lists the pairs checked, the worst height difference and
the number of land/sea flips, and exits 1 if any pair has a flip or a difference above 1/64 m.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np
import tile_pack
from earth_grid import GRID, tile_id

TOLERANCE = 1.0 / 64.0  # world metres: one height step
LAND_LAKE = 32  # plane 1 of the masks: inland ground, not sea
_TILE = re.compile(r"earth_x(\d+)_y(\d+)")


def load(worlds: Path, tile_id: str) -> tuple[np.ndarray, np.ndarray, dict]:
    meta = json.loads((worlds / f"{tile_id}.json").read_text())
    n = int(meta["size"])
    packed = meta["packed"]
    heights = tile_pack.unpack_heights(
        (worlds / f"{tile_id}.height.u16z").read_bytes(), n, packed["heightOffset"], packed["heightStep"]
    )
    masks = tile_pack.unpack_planes((worlds / f"{tile_id}.masks.u8z").read_bytes(), n, 4)
    return heights, masks, meta


def is_land(heights: np.ndarray, masks: np.ndarray) -> np.ndarray:
    return (heights > 0) | (masks[..., 1] >= LAND_LAKE)


def land_share(worlds: Path, tile_id: str) -> float:
    heights, masks, _ = load(worlds, tile_id)
    return float(is_land(heights, masks).mean())


def edge_diff(a_h: np.ndarray, a_land: np.ndarray, b_h: np.ndarray, b_land: np.ndarray) -> tuple[float, int]:
    """Largest height difference and number of land/sea disagreements between two 1-D edges."""
    return float(np.abs(np.asarray(a_h, dtype=np.float64) - np.asarray(b_h, dtype=np.float64)).max()), int(np.count_nonzero(a_land != b_land))


def _baked(worlds: Path) -> set[tuple[int, int]]:
    found = set()
    for path in worlds.glob("earth_x*_y*.json"):
        m = _TILE.fullmatch(path.stem)
        if not m:
            continue
        gi, gj = int(m[1]), int(m[2])
        tid = tile_id(gi, gj)
        if all((worlds / f"{tid}{ext}").exists() for ext in (".json", ".height.u16z", ".masks.u8z")):
            found.add((gi, gj))
    return found


def edges(worlds: Path) -> list[dict]:
    """Every pair of baked tiles that share an edge: east neighbours (wrapping at GRID) and south ones."""
    baked = _baked(worlds)
    cache: dict[tuple[int, int], tuple[np.ndarray, np.ndarray]] = {}

    def get(key: tuple[int, int]) -> tuple[np.ndarray, np.ndarray]:
        if key not in cache:
            h, m, _ = load(worlds, tile_id(*key))
            cache[key] = (h, is_land(h, m))
        return cache[key]

    out = []
    for gi, gj in sorted(baked):
        a_h, a_land = get((gi, gj))
        east, south = ((gi + 1) % GRID, gj), (gi, gj + 1)
        for nb, ia, ib in ((east, (slice(None), -1), (slice(None), 0)), (south, (-1, slice(None)), (0, slice(None)))):
            if nb not in baked:
                continue
            b_h, b_land = get(nb)
            max_diff, flips = edge_diff(a_h[ia], a_land[ia], b_h[ib], b_land[ib])
            out.append({"a": tile_id(gi, gj), "b": tile_id(*nb), "maxDiff": max_diff, "flips": flips})
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--worlds", type=Path, required=True, help="folder of baked tiles")
    ap.add_argument("--share", nargs="*", default=[], metavar="ID", help="print these tiles' land share")
    ap.add_argument("--edges", action="store_true", help="check that neighbouring tiles agree on shared edges")
    args = ap.parse_args()
    for tid in args.share:
        print(f"{tid}: land share {land_share(args.worlds, tid):.4f}")
    if not args.edges:
        return 0
    pairs = edges(args.worlds)
    worst = max((p["maxDiff"] for p in pairs), default=0.0)
    flips = sum(p["flips"] for p in pairs)
    bad = [p for p in pairs if p["flips"] or p["maxDiff"] > TOLERANCE]
    for p in bad:
        print(f"  {p['a']} | {p['b']}: maxDiff {p['maxDiff']:.4f} m, {p['flips']} flips")
    print(f"{len(pairs)} pairs checked, worst difference {worst:.4f} m, {flips} flips, {len(bad)} failing")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
