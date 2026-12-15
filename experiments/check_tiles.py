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
NOT_SEA_HEIGHT = -0.1  # the viewer's SEA_DEPTH: below this, with no lake mask, a point is sea
NOT_SEA_LAKE = 12  # plane 1 of the masks (u8): above this (the viewer's 0.05) the ground is not sea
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
    """Not sea, by the viewer's own test (vehiclePhysics.js: SEA_DEPTH, NOT_SEA_MASK, underSea).

    The viewer calls a point sea only where the height is below -0.1 m and the lake mask is at or
    below 0.05 (u8 12), so land is the opposite: height above -0.1, or a lake mask above 12.
    """
    return (heights > NOT_SEA_HEIGHT) | not_sea_flag(masks)


def not_sea_flag(masks: np.ndarray) -> np.ndarray:
    """Where the lake mask alone says the ground is not sea."""
    return masks[..., 1] > NOT_SEA_LAKE


def land_share(worlds: Path, tile_id: str) -> float:
    heights, masks, _ = load(worlds, tile_id)
    return float(is_land(heights, masks).mean())


def edge_diff(
    a_h: np.ndarray,
    a_land: np.ndarray,
    b_h: np.ndarray,
    b_land: np.ndarray,
    a_not_sea: np.ndarray | None = None,
    b_not_sea: np.ndarray | None = None,
    *,
    tolerance: float = TOLERANCE,
) -> tuple[float, int]:
    """Largest height difference and number of flips between two 1-D edges.

    A flip is a sample where the two land answers differ and either the heights differ by more than
    `tolerance` or the two tiles' lake-mask not-sea flags differ (`a_not_sea`, `b_not_sea`; absent
    means no flag). Heights a step apart on either side of the sea threshold are not a flip.
    """
    diff = np.abs(np.asarray(a_h, dtype=np.float64) - np.asarray(b_h, dtype=np.float64))
    a_flag = np.zeros(diff.shape, dtype=bool) if a_not_sea is None else np.asarray(a_not_sea)
    b_flag = np.zeros(diff.shape, dtype=bool) if b_not_sea is None else np.asarray(b_not_sea)
    flips = (np.asarray(a_land) != np.asarray(b_land)) & ((diff > tolerance) | (a_flag != b_flag))
    return float(diff.max()), int(np.count_nonzero(flips))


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


def _edge_vectors(worlds: Path, key: tuple[int, int]) -> dict[str, tuple[np.ndarray, np.ndarray, np.ndarray]]:
    """A tile's four edges as (heights, land, not-sea flag): west and east are its first and last column, north and south its first and last row."""
    h, m, _ = load(worlds, tile_id(*key))
    land, flag = is_land(h, m), not_sea_flag(m)
    sides = {"west": (slice(None), 0), "east": (slice(None), -1), "north": (0, slice(None)), "south": (-1, slice(None))}
    return {name: (h[at].copy(), land[at].copy(), flag[at].copy()) for name, at in sides.items()}


def edges(worlds: Path) -> list[dict]:
    """Every pair of baked tiles that share an edge: east neighbours (wrapping at GRID) and south ones.

    Each tile is read once and only its four edge vectors are kept.
    """
    baked = sorted(_baked(worlds))
    kept = {key: _edge_vectors(worlds, key) for key in baked}
    out = []
    for gi, gj in baked:
        for nb, side_a, side_b in ((((gi + 1) % GRID, gj), "east", "west"), ((gi, gj + 1), "south", "north")):
            if nb not in kept:
                continue
            (a_h, a_land, a_flag), (b_h, b_land, b_flag) = kept[(gi, gj)][side_a], kept[nb][side_b]
            max_diff, flips = edge_diff(a_h, a_land, b_h, b_land, a_flag, b_flag)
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
