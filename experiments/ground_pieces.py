"""Cut Copernicus DEM tiles into "ground" chunks that carry height or sea, for a browser to fetch.

A browser cannot read the Copernicus buckets (no CORS), and the sea rule (earth_sea) needs each tile's
water mask and its neighbours, so the cutter decides land or sea once per source pixel and stores the
answer with the height. Two sets, each its own folder and sub-index under --out:

  "90"  ground90/index.json   GLO-90 (earth_copernicus.copernicus90_tile, its water masks)
  "30"  ground30/index.json   GLO-30 (earth_dateline.copernicus_tile, its water masks); where GLO-30 has no
                              tile and GLO-90 has (Armenia and Azerbaijan, 25 floors), the GLO-90 tile and its
                              mask stand in under the 30 m name, with their own shape and transform

    uv run --extra diffusion python experiments/ground_pieces.py --out out/closeup_pieces --set 90 \
        [--floors LA0,LA1,LO0,LO1] [--drop-source] [--force]

This never touches --out/index.json (closeup_pieces.cut_copernicus owns that). Each sub-index:

    {"chunk": 256, "quant": 0.25, "offsetQ": 12000, "sea": -32768,
     "asked": [[latFloor0, latFloor1, lonFloor0, lonFloor1], ...],
     "tiles": {<name>: {"shape": [h, w], "transform": [a, b, c, d, e, f], "chunks": [k, ...], "bytes": [size of chunk k's file, ...]}}}

`asked` and `transform` mean what they do in closeup_pieces' Copernicus sub-indexes (inclusive floor
rectangles, lonFloor0 > lonFloor1 wraps; the tile's rasterio Affine). `name` is the bucket's tile name
(...COG_30... for "90", ...COG_10... for "30"). A tile in `asked` and not in `tiles` has no ground (open
ocean, or a floor the bucket's tileList.txt does not list): all sea. A listed tile has every chunk
k = chunkRow * ceil(w / chunk) + chunkCol not in "chunks" entirely sea (such chunks are not written).

  <folder>/<name>/<chunkRow>_<chunkCol>.binz   gzip (level 9, no timestamp) of the chunk's h x w int16 values,
                                               little-endian, as two byte planes (all low bytes, then all high bytes)

A pixel's value is SEA (-32768) where the sea rule (earth_sea.prepared_sea) says sea, else
round(height / quant) - offsetQ: heights are multiples of 0.25 m from -5191.75 to 11191.75 m, which
keeps Everest and the Dead Sea shore in range, and ground at exactly 0 m is a real value (-12000).

The water mask is the bucket's AUXFILES/<tile>_WBM.tif (1 = ocean, 2 and up = lake, river, ...), cached
beside the ground in a wbm/ folder. A tile with no mask file is judged by its heights alone (earth_sea).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from collections import OrderedDict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

import closeup_pieces as cp
import earth_copernicus as ec
import earth_dateline as edl
import earth_sea

GROUND_FOLDERS = {"90": "ground90", "30": "ground30"}
OFFSET_Q = 12000  # stored = round(height / QUANT_M) - OFFSET_Q
SEA_VALUE = -32768
CHUNK = 256  # pixels
QUANT_M = 0.25
MAX_Q = 32767  # the stored range is -MAX_Q..MAX_Q; SEA_VALUE is outside it
BUCKET_URL = "https://copernicus-dem-{res}m.s3.amazonaws.com/{path}"
CLASS_CACHE_TILES = 16  # three tiles' neighbourhood along a row, with room: see cut_ground


def pack_ground_chunk(heights_q: np.ndarray, sea: np.ndarray) -> bytes | None:
    """One chunk's file (see the docstring), or None when every pixel is sea. ValueError where a land
    height is not a multiple of 0.25 m or its integer leaves -MAX_Q..MAX_Q (after the offset)."""
    sea = np.asarray(sea, dtype=bool)
    h = np.asarray(heights_q, dtype=np.float32)
    if sea.all():
        return None
    k = np.round(h.astype(np.float64) / QUANT_M)
    q = k - OFFSET_Q
    land = ~sea
    if not (np.abs(q[land]) <= MAX_Q).all() or not (np.float32(k[land] * QUANT_M) == h[land]).all():  # also refuses NaN
        raise ValueError("a land height is not a multiple of 0.25 m within -5191.75..11191.75")
    stored = np.where(sea, SEA_VALUE, q).astype("<i2")
    return cp.gzip_piece(np.ascontiguousarray(stored.reshape(-1).view(np.uint8).reshape(-1, 2).T).tobytes())


def unpack_ground_chunk(blob: bytes, h: int, w: int) -> tuple[np.ndarray, np.ndarray]:
    """`(heights float32 with sea as 0.0, sea bool)` of a chunk file of h x w pixels."""
    import gzip

    planes = np.frombuffer(gzip.decompress(blob), dtype=np.uint8).reshape(2, h * w)
    stored = np.ascontiguousarray(planes.T).view("<i2").reshape(h, w).astype(np.int32)
    sea = stored == SEA_VALUE
    heights = np.where(sea, 0.0, (stored + OFFSET_Q) * QUANT_M).astype(np.float32)
    return heights, sea


def _dem_name(which: str, la: int, lo: int) -> str:
    return cp._tile_name(which, la, lo)


def _cache_dir(which: str) -> Path:
    return edl.COPERNICUS_DIR if which == "30" else ec.COP90_DIR


def _wbm_path(which: str, la: int, lo: int) -> Path:
    return _cache_dir(which) / "wbm" / f"{_dem_name(which, la, lo).replace('_DEM', '_WBM')}.tif"


def source_tile(which: str, la: int, lo: int):
    """`(heights, mask, transform)` of one tile, or None where there is no ground. Heights are rounded
    to 0.25 m (half to even, as earth_copernicus.quantised, but with no height limit: Everest is
    inside GLO-30). `mask` is the water mask on the ground's own grid, None when the bucket has no mask
    file for the tile; a mask of another shape raises. For "30", a tile GLO-30 does not have is the GLO-90
    tile (its heights, its mask, its transform), or None where neither bucket has it."""
    import rasterio

    got = (edl.copernicus_tile if which == "30" else ec.copernicus90_tile)(la, lo)
    if got is None:
        return source_tile("90", la, lo) if which == "30" else None
    heights, tr = got
    q = np.float32(np.round(heights.astype(np.float64) / QUANT_M) * QUANT_M)
    dem = _dem_name(which, la, lo)
    wbm = dem.replace("_DEM", "_WBM")
    dest = _wbm_path(which, la, lo)
    if not edl._fetch(BUCKET_URL.format(res=which, path=f"{dem}/AUXFILES/{wbm}.tif"), dest):
        return q, None, tr
    with rasterio.open(dest) as src:
        mask = src.read(1)
    if mask.shape != q.shape:
        raise ValueError(f"water mask {la},{lo} is {mask.shape}, ground {q.shape}")
    return q, mask, tr


def known_tiles(which: str) -> set[tuple[int, int]]:
    """The (latFloor, lonFloor) of every tile the bucket lists (its tileList.txt, cached in the ground's
    cache folder), so a tile that is not there is never requested. For "30" it is also the floors of the
    GLO-90 bucket, whose tile stands in where GLO-30 has none (see source_tile)."""
    floors = _listed_floors(which)
    return floors | _listed_floors("90") if which == "30" else floors


def _listed_floors(which: str) -> set[tuple[int, int]]:
    dest = _cache_dir(which) / "tileList.txt"
    if not edl._fetch(BUCKET_URL.format(res=which, path="tileList.txt"), dest):
        raise FileNotFoundError("the bucket has no tileList.txt")
    return {_floors_of(m.group(0)) for m in _NAME_RE.finditer(dest.read_text())}


_NAME_RE = re.compile(r"_(N|S)(\d+)_00_(E|W)(\d+)_00_DEM")


def _floors_of(text: str) -> tuple[int, int]:
    m = _NAME_RE.search(text)
    if m is None:
        raise ValueError(f"no tile name in {text!r}")
    return int(m.group(2)) * (1 if m.group(1) == "N" else -1), int(m.group(4)) * (1 if m.group(3) == "E" else -1)


class _Classes:
    """Each tile's `(ocean, low)` planes, kept for the few tiles a row of cuts keeps asking for. Tiles
    not in `known` (when given) or with no ground are None without a request."""

    def __init__(self, which: str, source, known) -> None:
        self.which, self.source, self.known = which, source, known
        self.kept: OrderedDict[tuple[int, int], tuple[np.ndarray, np.ndarray] | None] = OrderedDict()

    def put(self, la: int, lo: int, classes) -> None:
        self.kept[(la, lo)] = classes
        self.kept.move_to_end((la, lo))
        while len(self.kept) > CLASS_CACHE_TILES:
            self.kept.popitem(last=False)

    def get(self, la: int, lo: int):
        if (la, lo) in self.kept:
            self.kept.move_to_end((la, lo))
            return self.kept[(la, lo)]
        got = None if self.known is not None and (la, lo) not in self.known else self.source(self.which, la, lo)
        classes = None if got is None else earth_sea.water_classes(got[0], got[1])
        self.put(la, lo, classes)
        return classes

    def block(self, la: int, lo: int) -> dict:
        """The 3 x 3 block earth_sea.prepared_sea takes: longitude wraps at 180, no row beyond a pole."""
        out = {}
        for dr in (-1, 0, 1):
            if not -90 <= la - dr <= 89:  # d_row = -1 is the tile to the north
                continue
            for dc in (-1, 0, 1):
                out[(dr, dc)] = self.get(la - dr, (lo + dc + 180) % 360 - 180)
        return out


def tile_sea(which: str, la: int, lo: int, source=source_tile, known=None) -> np.ndarray:
    """The sea of one tile (bool, the ground's shape), judged with its eight neighbours. A tile with no ground raises."""
    classes = _Classes(which, source, known)
    if classes.get(la, lo) is None:
        raise ValueError(f"no ground at {la},{lo}")
    return prepared_sea_of(classes, la, lo)


def prepared_sea_of(classes: _Classes, la: int, lo: int) -> np.ndarray:
    return earth_sea.prepared_sea(classes.block(la, lo))


def _cut_tile(folder: Path, name: str, heights: np.ndarray, sea: np.ndarray, tr, chunk: int) -> dict:
    tile_dir = folder / name
    if tile_dir.exists():
        shutil.rmtree(tile_dir)
    tile_dir.mkdir()
    h, w = heights.shape
    n_cols = -(-w // chunk)
    keys, sizes = [], []
    for a in range(0, h, chunk):
        for b in range(0, w, chunk):
            blob = pack_ground_chunk(heights[a : a + chunk, b : b + chunk], sea[a : a + chunk, b : b + chunk])
            if blob is None:
                continue
            (tile_dir / f"{a // chunk}_{b // chunk}.{cp.PIECE_EXT}").write_bytes(blob)
            keys.append((a // chunk) * n_cols + b // chunk)
            sizes.append(len(blob))
    return {"shape": [h, w], "transform": [float(x) for x in list(tr)[:6]], "chunks": keys, "bytes": sizes}


def _drop_row(which: str, la: int, los: list[int]) -> None:
    """Delete the cached ground and masks of latitude row `la` (the cut has moved past every use of them)."""
    for lo in los:
        (_cache_dir(which) / f"{_dem_name(which, la, lo)}.tif").unlink(missing_ok=True)
        _wbm_path(which, la, lo).unlink(missing_ok=True)


def _stale_missing(entry_path: Path, la: int, lo: int, known) -> bool:
    """True where the entry records the floor as missing but the bucket lists it now (an earlier cut ran
    before the 90 m stand-in, or before the list changed): such a floor is cut again."""
    return (la, lo) in known and bool(json.loads(entry_path.read_text()).get("missing"))


def cut_ground(
    out_dir: Path,
    which: str,
    floors: tuple[int, int, int, int] | None = None,
    force: bool = False,
    drop_source: bool = False,
    source=source_tile,
    known=None,
    chunk: int = CHUNK,
) -> dict:
    """Cuts every tile of the inclusive `floors` (lat0, lat1, lon0, lon1; lon0 > lon1 wraps through 180;
    None is the whole planet) into set `which` under out_dir/ground90 or ground30, and writes its
    index.json (see the docstring). `source(which, la, lo)` is source_tile; `known` is the bucket's
    (la, lo) set (known_tiles, fetched when None): a floor outside it is recorded as missing with no
    request. Resumable: one entry file per tile in <folder>/.entries/, written after its chunks, and the
    sub-index is rebuilt from all entries, so batches add up; an entry with chunks, or a missing entry for a
    floor not in `known`, is kept without any read, but a missing entry for a floor `known` lists now is cut
    again (the 30 m gap floors cut as missing before the 90 m stand-in). Rows are cut north to south, each west to
    east, so the neighbours a tile needs are at hand; with `drop_source`, a finished row's northern
    neighbour row loses its cached ground and masks. Returns the sub-index."""
    if which not in GROUND_FOLDERS:
        raise ValueError(f"unknown set {which!r}")
    if known is None:
        known = known_tiles(which)
    rects = [[-90, 89, -180, 179]] if floors is None else [list(floors)]
    todo = sorted(cp.rect_floors(rects), key=lambda t: (-t[0], t[1]))
    folder = out_dir / GROUND_FOLDERS[which]
    entries = folder / ".entries"
    entries.mkdir(parents=True, exist_ok=True)
    classes = _Classes(which, source, known)
    row_los = {la: [lo for l, lo in todo if l == la] for la in {la for la, _ in todo}}
    size, cut_n, done_n = 0, 0, 0
    for n, (la, lo) in enumerate(todo):
        name = cp._tile_name(which, la, lo)
        entry_path = entries / f"{name}.json"
        if entry_path.exists() and not force and not _stale_missing(entry_path, la, lo, known):
            done_n += 1
        else:
            free = shutil.disk_usage(out_dir).free
            if free < cp.MIN_FREE_BYTES:
                raise SystemExit(f"stopping: {free / 1e9:.1f} GB free is under 15 GB; make room and run again (the cut resumes), {done_n + cut_n}/{len(todo)} tiles done")
            entry_path.unlink(missing_ok=True)  # a recut that stops midway must not leave an entry claiming chunks that are gone
            got = source(which, la, lo) if (la, lo) in known else None
            if got is None:
                entry = {"missing": True}  # no ground: looked for, not there
            else:
                heights, mask, tr = got
                classes.put(la, lo, earth_sea.water_classes(heights, mask))
                sea = prepared_sea_of(classes, la, lo)
                entry = _cut_tile(folder, name, heights, sea, tr, chunk)
                size += sum(entry["bytes"])
                print(f"  [{n + 1}/{len(todo)}] {name}: {len(entry['chunks'])} chunks, {sum(entry['bytes']) / 1e6:.2f} MB, {sea.mean() * 100:.1f}% sea; "
                      f"total {size / 1e6:.0f} MB, {shutil.disk_usage(out_dir).free / 1e9:.0f} GB free", flush=True)
            tmp = entry_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(entry, separators=(",", ":")))
            os.replace(tmp, entry_path)
            cut_n += 1
        if drop_source and (n + 1 == len(todo) or todo[n + 1][0] != la) and la + 1 in row_los:
            _drop_row(which, la + 1, row_los[la + 1])
    asked_floors, tiles = [], {}
    for path in sorted(entries.glob("*.json")):
        asked_floors.append(_floors_of(path.stem))
        entry = json.loads(path.read_text())
        if not entry.get("missing"):
            tiles[path.stem] = entry
    sub = {"chunk": chunk, "quant": QUANT_M, "offsetQ": OFFSET_Q, "sea": SEA_VALUE, "asked": cp.floors_to_rects(asked_floors), "tiles": tiles}
    (folder / "index.json").write_text(json.dumps(sub, separators=(",", ":")))
    print(f"ground {which}: {len(tiles)} tiles of {len(asked_floors)} asked ({cut_n} done now), {sum(sum(t['bytes']) for t in tiles.values()) / 1e6:.1f} MB")
    return sub


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", type=Path, default=cp.REPO / "out" / "closeup_pieces")
    ap.add_argument("--set", dest="which", choices=sorted(GROUND_FOLDERS), required=True, help="GLO-90 or GLO-30")
    ap.add_argument("--floors", metavar="LAT0,LAT1,LON0,LON1", help="only these floors (inclusive; LON0 > LON1 wraps through 180)")
    ap.add_argument("--drop-source", action="store_true", help="delete each finished row's cached ground and masks once the row below is cut")
    ap.add_argument("--force", action="store_true", help="recut tiles already cut")
    args = ap.parse_args()
    floors = tuple(int(x) for x in args.floors.split(",")) if args.floors else None
    cut_ground(args.out, args.which, floors, force=args.force, drop_source=args.drop_source)


if __name__ == "__main__":
    main()
