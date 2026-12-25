"""Which natural region (ecoregion) each part of a map tile is in, from RESOLVE Ecoregions 2017.

The regions are drawn once, on one lon/lat lattice for the whole planet (60 cells a degree, rows
from the north), and each tile of the three maps reads it at the middles of its own 256 x 256
cells, so two maps over one place agree. A cell's stored code is its region's ECO_ID + 1; 0 is
none. Regions reach 12 cells past their outlines, so that coasts, which the outlines and the
tiles draw a little differently, have one.

Written to the --out folder:

  index.json   the codes each tile holds, and each code's biome; a tile with no region is left out
  <tile>.u8z   only for a tile of two or more codes: each cell's position in the tile's list
               (tile_pack.pack_planes, one plane)

    python experiments/earth_regions.py --out out/regions
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from collections.abc import Iterable
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

import earth_polar  # noqa: E402
from earth_frame import MercatorFrame, PolarFrame, TileFrame  # noqa: E402
from earth_grid import GRID  # noqa: E402
from paths import OUT_DIR  # noqa: E402
from tile_pack import pack_planes  # noqa: E402

SHAPEFILE = OUT_DIR / "earth_cache" / "ecoregions" / "shp" / "Ecoregions2017.shp"
PER_DEGREE = 60  # cells of the drawing to a degree
COAST_CELLS = 12  # how far a region reaches past its outline
FILL_BAND = 1200  # rows filled at once, to bound the memory the distances take
CELLS = 256  # cells to a tile's side
CODES = 848  # 0 for none, and ECO_ID 0..846 (0 is Rock and Ice) one up


def read_shapes(path: Path) -> tuple[list[tuple[dict, int]], list[int]]:
    """The shapefile's (outline, ECO_ID) pairs, and the biome number of each stored code."""
    import shapefile

    shapes, biomes = [], [0] * CODES
    with shapefile.Reader(str(path), encoding="latin1") as r:
        for s in r.iterShapeRecords():
            eco = int(s.record["ECO_ID"])
            biomes[eco + 1] = int(s.record["BIOME_NUM"])
            shapes.append((s.shape.__geo_interface__, eco))
    return shapes, biomes


def draw_regions(shapes: Iterable[tuple[dict, int]], per_degree: int = PER_DEGREE) -> np.ndarray:
    """(180 p, 360 p) stored codes of (outline, ECO_ID) pairs, rows from the north: a cell takes
    the region its middle is in."""
    from rasterio.features import rasterize
    from rasterio.transform import from_origin

    return rasterize(
        ((shape, eco + 1) for shape, eco in shapes),
        out_shape=(180 * per_degree, 360 * per_degree),
        transform=from_origin(-180, 90, 1 / per_degree, 1 / per_degree),
        fill=0,
        dtype="uint16",
    )


def fill_coast(codes: np.ndarray, cells: int = COAST_CELLS) -> np.ndarray:
    """A copy where each empty cell within `cells` of a region takes the nearest one's code; the
    first and last columns are neighbours."""
    from scipy.ndimage import distance_transform_edt

    out = codes.copy()
    wide = np.pad(codes, ((0, 0), (cells, cells)), mode="wrap")
    for top in range(0, len(codes), FILL_BAND):
        a = max(top - cells, 0)  # the band, with the rows that can reach into it
        band = wide[a : top + FILL_BAND + cells]
        if not band.any():
            continue
        dist, near = distance_transform_edt(band == 0, return_indices=True)
        filled = np.where(dist <= cells, band[near[0], near[1]], 0)
        out[top : top + FILL_BAND] = filled[top - a : top - a + FILL_BAND, cells:-cells]
    return out


def tile_regions(codes: np.ndarray, frame: TileFrame, n: int = CELLS) -> np.ndarray:
    """(n, n) stored codes read from a drawing at the middles of the tile's n x n cells."""
    # The frame's samples lie on the tile's edges: of 2n + 1 of them, every second one is a middle
    lon, lat = (v[1::2, 1::2] for v in frame.lonlat(2 * n + 1, 0))
    per_degree = codes.shape[1] / 360
    row = np.clip(np.floor((90.0 - lat) * per_degree).astype(np.int64), 0, codes.shape[0] - 1)
    col = np.floor((lon + 180.0) * per_degree).astype(np.int64) % codes.shape[1]
    return codes[row, col]


def all_frames() -> list[TileFrame]:
    """Every tile of the three maps, baked or not."""
    polar = range(earth_polar.POLAR_GRID)
    return [MercatorFrame(i, j) for j in range(GRID) for i in range(GRID)] + [
        PolarFrame(pole, i, j) for pole in "ns" for j in polar for i in polar
    ]


def frame_of(tile: str) -> TileFrame:
    m = re.fullmatch(r"earth_(?:([ns])_)?x(\d+)_y(\d+)", tile)
    if not m:
        raise SystemExit(f"not a map tile: {tile}")
    pole, i, j = m[1], int(m[2]), int(m[3])
    return PolarFrame(pole, i, j) if pole else MercatorFrame(i, j)


def write_tiles(codes: np.ndarray, biomes: list[int], frames: Iterable[TileFrame], out: Path, keep: bool = False) -> dict:
    """Write the tiles' files and the index into `out`; returns the index. With `keep`, the other
    tiles of an index already there stay in it."""
    out.mkdir(parents=True, exist_ok=True)
    index_path = out / "index.json"
    tiles = json.loads(index_path.read_text())["tiles"] if keep and index_path.exists() else {}
    for frame in frames:
        present, plane = np.unique(tile_regions(codes, frame), return_inverse=True)
        path = out / f"{frame.id}.u8z"
        if len(present) > 1:
            if len(present) > 256:
                raise SystemExit(f"{frame.id} holds {len(present)} regions: more than a byte can tell apart")
            path.write_bytes(pack_planes(plane.reshape(CELLS, CELLS, 1).astype(np.uint8)))
        else:
            path.unlink(missing_ok=True)
        if present[-1]:
            tiles[frame.id] = present.tolist()
        else:
            tiles.pop(frame.id, None)
    index = {"version": 1, "n": CELLS, "biomes": biomes, "tiles": tiles}
    index_path.write_text(json.dumps(index, separators=(",", ":")))
    return index


def main() -> None:
    ap = argparse.ArgumentParser(description="Which natural region each map tile's cells are in.")
    ap.add_argument("--out", type=Path, required=True, help="folder for index.json and the tiles' files")
    ap.add_argument("--shp", type=Path, default=SHAPEFILE, help="the Ecoregions 2017 shapefile")
    ap.add_argument("--tiles", nargs="+", metavar="ID", help="only these tiles (the index keeps the rest)")
    args = ap.parse_args()
    frames = [frame_of(t) for t in args.tiles] if args.tiles else all_frames()
    t0 = time.perf_counter()
    shapes, biomes = read_shapes(args.shp)
    codes = fill_coast(draw_regions(shapes))
    print(f"drawn in {time.perf_counter() - t0:.0f} s", flush=True)
    index = write_tiles(codes, biomes, frames, args.out, keep=bool(args.tiles))
    print(f"{len(index['tiles'])} tiles with a region in {args.out}, {time.perf_counter() - t0:.0f} s")


if __name__ == "__main__":
    main()
