"""Check baked Earth tiles: each tile's land share, and that neighbours agree along shared edges (numpy only).

  uv run --extra diffusion python experiments/check_tiles.py --worlds DIR [--share ID ...] [--edges]

Tiles share their edge samples: a tile's last column is its east neighbour's first column, and its last
row its south neighbour's first row, on the Mercator map and on each polar one. `--edges` lists the
pairs checked, the worst height difference and the number of land/sea flips, and exits 1 if any pair has a
flip or a difference above 1/64 m. Where a tile has an ice file it also gives the largest difference of
the two tiles' ice along the edge. An ice sample is the mean of 2 x 2 pixels, of which two tiles share only
the edge's own, so where both have a file a sharp edge of ice along the join differs by up to 127 codes, half
the scale; more than that fails. A neighbour of bake 18 or later with no ice file counts as no ice, and is
named. That does not fail, whatever the difference (up to 254): a tile with an ice sheet and no glacier has
no file by design. A tile whose JSON names an ice file that is not there fails, neighbours or not.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np
import tile_pack
import earth_polar
from earth_grid import GRID, tile_id

TOLERANCE = 1.0 / 64.0  # world metres: one height step
NOT_SEA_HEIGHT = -0.1  # the viewer's SEA_DEPTH: below this, with no lake mask, a point is sea
NOT_SEA_LAKE = 12  # plane 1 of the masks (u8): above this (the viewer's 0.05) the ground is not sea
ICE_BAKE = 18  # the first bake that writes ice files
NO_ICE_FILE = np.ones(1, dtype=np.uint8)  # an edge of a tile without one: no ice all along
ICE_TOLERANCE = 64  # codes of the ice file (254 from no ice to all ice): a larger difference is listed
ICE_LIMIT = 127  # and above this it fails, if both tiles have a file: they share half of each sample's pixels
_TILE = re.compile(r"earth_(?:([ns])_)?x(\d+)_y(\d+)")
Key = tuple[str, int, int]  # the map ("" for Mercator, or the pole) and the tile's place on it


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


def _id(key: Key) -> str:
    pole, i, j = key
    return earth_polar.tile_id(pole, i, j) if pole else tile_id(i, j)


def _baked(worlds: Path) -> set[Key]:
    found = set()
    for path in worlds.glob("earth_*x*_y*.json"):
        m = _TILE.fullmatch(path.stem)
        if not m:
            continue
        key = (m[1] or "", int(m[2]), int(m[3]))
        if all((worlds / f"{_id(key)}{ext}").exists() for ext in (".json", ".height.u16z", ".masks.u8z")):
            found.add(key)
    return found


def _edge_vectors(worlds: Path, key: Key) -> tuple[dict[str, tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray | None]], bool]:
    """A tile's four edges as (heights, land, not-sea flag, ice codes): west and east are its first and last column, north and south its first and last row.
    The ice is NO_ICE_FILE where there is no file, or None before ICE_BAKE. Also whether the JSON names an ice file that is not there."""
    h, m, meta = load(worlds, _id(key))
    land, flag = is_land(h, m), not_sea_flag(m)
    ice, path = None, worlds / f"{_id(key)}.ice.u8z"
    if "iceSize" in meta and path.exists():
        ice = tile_pack.unpack_planes(path.read_bytes(), int(meta["iceSize"]), 1)[..., 0]
    none = NO_ICE_FILE if (meta.get("earth") or {}).get("bake", 0) >= ICE_BAKE else None
    sides = {"west": (slice(None), 0), "east": (slice(None), -1), "north": (0, slice(None)), "south": (-1, slice(None))}
    cut = {name: (h[at].copy(), land[at].copy(), flag[at].copy(), none if ice is None else ice[at].copy()) for name, at in sides.items()}
    return cut, "iceSize" in meta and ice is None


def ice_diff(a: np.ndarray | None, b: np.ndarray | None) -> int | None:
    """The largest difference of two edges' ice codes where both are mapped (not 0), or None where nowhere is."""
    if a is None or b is None:
        return None
    a, b = np.broadcast_arrays(a, b)
    both = (a > 0) & (b > 0)
    return int(np.abs(a[both].astype(int) - b[both].astype(int)).max()) if both.any() else None


def lost_ice(worlds: Path) -> list[str]:
    """The baked tiles whose JSON names an ice file that is not there."""
    ids = (_id(key) for key in sorted(_baked(worlds)))
    return [t for t in ids if not (worlds / f"{t}.ice.u8z").exists() and "iceSize" in json.loads((worlds / f"{t}.json").read_text())]


def edges(worlds: Path) -> list[dict]:
    """Every pair of baked tiles that share an edge: east neighbours (wrapping at GRID on the Mercator
    map; a polar map does not wrap) and south ones.

    Each tile is read once and only its four edge vectors are kept.
    """
    baked = sorted(_baked(worlds))
    kept = {key: _edge_vectors(worlds, key) for key in baked}
    out = []
    for pole, i, j in baked:
        east = i + 1 if pole else (i + 1) % GRID
        for nb, side_a, side_b in (((pole, east, j), "east", "west"), ((pole, i, j + 1), "south", "north")):
            if nb not in kept:
                continue
            (a_edges, a_lost), (b_edges, b_lost) = kept[(pole, i, j)], kept[nb]
            (a_h, a_land, a_flag, a_ice), (b_h, b_land, b_flag, b_ice) = a_edges[side_a], b_edges[side_b]
            max_diff, flips = edge_diff(a_h, a_land, b_h, b_land, a_flag, b_flag)
            a, b = _id((pole, i, j)), _id(nb)
            no_ice = [t + (", though its JSON names one" if lost else "") for t, e, lost in ((a, a_ice, a_lost), (b, b_ice, b_lost)) if e is NO_ICE_FILE]
            # Two tiles without a file have nothing to compare, unless one was lost
            compared = len(no_ice) < 2 or a_lost or b_lost
            pair = {"a": a, "b": b, "maxDiff": max_diff, "flips": flips, "iceDiff": ice_diff(a_ice, b_ice) if compared else None}
            out.append({**pair, "noIceFile": no_ice, "iceLost": a_lost or b_lost})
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
    iced = [p for p in pairs if p["iceDiff"] is not None]
    far = [p for p in iced if p["iceDiff"] > ICE_TOLERANCE]
    bad_ice = [p for p in far if p["iceDiff"] > ICE_LIMIT and not p["noIceFile"]]
    for p in iced:
        if p["iceDiff"] > ICE_TOLERANCE or p["iceLost"]:
            missing = f" (no ice file: {', '.join(p['noIceFile'])})" if p["noIceFile"] else ""
            print(f"  {p['a']} | {p['b']}: ice differs by up to {p['iceDiff']} codes{missing}")
    print(f"{len(pairs)} pairs checked, worst difference {worst:.4f} m, {flips} flips, {len(bad)} failing")
    if iced:
        print(f"ice: {len(iced)} pairs compared, worst difference {max(p['iceDiff'] for p in iced)} codes, {len(far)} over {ICE_TOLERANCE}, {len(bad_ice)} failing")
    lost = lost_ice(args.worlds)
    if lost:
        print(f"ice files missing, though the tile's JSON names one: {', '.join(lost)}")
    return 1 if bad or bad_ice or lost else 0


if __name__ == "__main__":
    sys.exit(main())
