"""How much of the ground is mountain glacier, read by position alone.

The Randolph Glacier Inventory 7.0 (RGI 7.0, shapefiles by region 01..19) outlines the world's
glaciers outside the two ice sheets. The outlines are rasterised once, on one lattice for the whole
planet: cells of 3 arc-seconds in longitude and latitude, each holding the share of it that is ice,
in blocks of 1 degree (1200 x 1200 cells, one compressed file a block, only where there is ice). A
cell belongs to one block, so there is one answer everywhere, and `Shares.at` reads it bilinearly
between cell centres: two tiles get the same answer for a point they share.

Pillow fills a polygon with every pixel its boundary passes through, which would fatten each glacier
by a pixel of the 4 x 4 per cell it is drawn at. Boundary pixels are counted half, which takes that
out (an edge lands within half a pixel, about 12 m, of its place), and two glaciers' halves add to a
whole along the ice divide they share.

Put the region shapefiles (.shp, or the .zip each comes in) under RGI_DIR, then:

    python experiments/earth_glaciers.py --build [--jobs N]
"""

from __future__ import annotations

import argparse
import io
import json
import os
import re
import sys
import zipfile
from collections import OrderedDict
from collections.abc import Iterable, Iterator
from concurrent.futures import ProcessPoolExecutor
from functools import lru_cache
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_grid import EARTH_CIRCUMFERENCE_M  # noqa: E402
from paths import OUT_DIR  # noqa: E402

RGI_DIR = OUT_DIR / "earth_cache" / "rgi"
SHARES_DIR = RGI_DIR / "shares"
RULES = 1  # raise when the blocks would come out differently: older builds then read as not built
BUILD_COMMAND = "python experiments/earth_glaciers.py --build"

CELLS = 1200  # cells to a degree, and to a block's side (3 arc-seconds)
SUB = 4  # pixels to a cell's side when the outlines are drawn
PX = CELLS * SUB  # pixels to a block's side
COLS, ROWS = 360 * CELLS, 180 * CELLS  # cells round the planet and pole to pole
M_PER_DEG = EARTH_CIRCUMFERENCE_M / 360.0
READ_CHUNK = 1 << 20  # points read at once, to bound the memory a large read takes
KEEP_BLOCKS = 32  # blocks a reader holds (1.4 MB each)


def _sources(src: Path, regions: list[int]) -> list[tuple[str, Path]]:
    """The (name, file) of every shapefile or zip to read for `regions`: the glacier product (-G-)
    rather than the complexes (-C-) where a region has both, and the unpacked file rather than the
    zip of the same name. Stops, naming them, if a region has none."""
    found: dict[int, dict[str, dict[str, Path]]] = {}
    for path in sorted([*src.rglob("*.zip"), *src.rglob("*.shp")]):  # a .shp replaces its .zip below
        m = re.search(r"-([GC])-(\d\d)_", path.stem)
        if m:
            stems = found.setdefault(int(m[2]), {}).setdefault(m[1], {})
            if path.suffix == ".shp" or path.stem not in stems:
                stems[path.stem] = path
    missing = [r for r in regions if r not in found]
    if missing:
        raise SystemExit(
            f"Glacier outlines: missing {', '.join(f'region {r:02d}' for r in missing)}. Put the RGI 7.0 "
            f"shapefiles (RGI2000-v7.0-G-NN_name.zip, or unpacked) under {src}, then run: {BUILD_COMMAND}"
        )
    files = [p for r in regions for p in found[r].get("G", found[r].get("C", {})).values()]
    return [(p.relative_to(src).as_posix(), p) for p in files]


def _shapes(path: Path) -> Iterator:
    """The shapes of a shapefile, or of the shapefiles inside a zip."""
    import shapefile

    if path.suffix == ".shp":
        with shapefile.Reader(str(path)) as r:
            yield from r.iterShapes()
        return
    with zipfile.ZipFile(path) as z:
        for name in z.namelist():
            if name.endswith(".shp") and not name.startswith("__MACOSX"):
                parts = {s: io.BytesIO(z.read(name[:-4] + f".{s}")) for s in ("shp", "shx")}
                with shapefile.Reader(**parts) as r:
                    yield from r.iterShapes()


def _glacier(shape) -> tuple[tuple[int, int, int, int], list[np.ndarray], list[np.ndarray]] | None:
    """(bounds, outer rings, holes) of one outline in pixels east of 180W and north of the south
    pole, or None for an empty shape. A glacier over the date line is unwrapped to run past 180E."""
    pts = np.array(shape.points, dtype=np.float64)
    if len(pts) == 0:
        return None
    pts = pts[:, :2]
    if np.ptp(pts[:, 0]) > 180.0:
        pts[pts[:, 0] < 0, 0] += 360.0
    px = np.floor((pts + (180.0, 90.0)) * PX).astype(np.int32)
    outers, holes = [], []
    ends = [*shape.parts, len(pts)]
    for a, b in zip(ends[:-1], ends[1:]):
        x, y = pts[a:b, 0] - pts[a, 0], pts[a:b, 1] - pts[a, 1]
        clockwise = np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)) < 0
        (outers if clockwise else holes).append(px[a:b])
    (x0, y0), (x1, y1) = px.min(axis=0), px.max(axis=0)
    return (int(x0), int(y0), int(x1), int(y1)), outers, holes


def _draw_block(path: Path, bj: int, glaciers: list[tuple[int, tuple]]) -> bool:
    """Write the block of row `bj` from its glaciers, each with the block column in the glacier's own
    (possibly unwrapped) longitudes. False, and nothing written, when no cell of it holds ice."""
    from PIL import Image, ImageDraw

    halves = np.zeros((PX, PX), dtype=np.uint8)  # 0 rock, 1 on an outline, 2 ice; row 0 is south
    for bi, ((x0, y0, x1, y1), outers, holes) in glaciers:
        ox, oy = bi * PX, bj * PX
        a, b = max(x0 - ox, 0), min(x1 - ox + 1, PX)
        c, d = max(y0 - oy, 0), min(y1 - oy + 1, PX)
        if a >= b or c >= d:
            continue
        img = Image.new("L", (b - a, d - c), 0)
        draw = ImageDraw.Draw(img)
        for rings, fill in ((outers, 2), (holes, 0)):
            for ring in rings:
                draw.polygon((ring - (ox + a, oy + c)).ravel().tolist(), fill=fill, outline=1)
        window = halves[c:d, a:b]
        np.minimum(window + np.asarray(img), 2, out=window)
    sums = halves.reshape(CELLS, SUB, CELLS, SUB).sum(axis=(1, 3), dtype=np.uint16)
    share = ((sums * 255 + SUB * SUB) // (2 * SUB * SUB)).astype(np.uint8)
    if not share.any():
        return False
    tmp = path.with_name(f"{path.stem}.{os.getpid()}.tmp.npz")
    np.savez_compressed(tmp, share=share)
    tmp.replace(path)
    return True


def _block_name(bj: int, bi: int) -> str:
    """The file of the block whose south-west corner is at latitude bj - 90, longitude bi - 180."""
    return f"block_{bj:03d}_{bi:03d}.npz"


def build_shares(src: Path = RGI_DIR, out: Path = SHARES_DIR, regions: Iterable[int] = range(1, 20), jobs: int = 1) -> int:
    """Rasterise the outlines of `regions` under `src` into blocks in `out`; returns how many were
    written. index.json is removed first and written last, so a build that stops part-way reads as
    not built."""
    sources = _sources(Path(src), list(regions))
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "index.json").unlink(missing_ok=True)
    for old in out.glob("block_*.npz"):
        old.unlink()

    blocks: dict[tuple[int, int], list[tuple[int, tuple]]] = {}
    for name, path in sources:
        for shape in _shapes(path):
            g = _glacier(shape)
            if g is None:
                continue
            x0, y0, x1, y1 = g[0]
            for bj in range(y0 // PX, min(y1 // PX, 179) + 1):
                for bi in range(x0 // PX, x1 // PX + 1):
                    blocks.setdefault((bj, bi % 360), []).append((bi, g))
        print(f"  read {name}", flush=True)

    keys = sorted(blocks)
    args = ([out / _block_name(*k) for k in keys], [k[0] for k in keys], [blocks[k] for k in keys])
    if jobs > 1:
        with ProcessPoolExecutor(jobs) as pool:
            written = sum(pool.map(_draw_block, *args))
    else:
        written = sum(map(_draw_block, *args))

    index = {"rules": RULES, "sources": {name: path.stat().st_size for name, path in sources}}
    tmp = out / "index.json.tmp"
    tmp.write_text(json.dumps(index, indent=1))
    tmp.replace(out / "index.json")
    return written


class Shares:
    """The built blocks of one folder. Safe to use from several processes: each reads for itself."""

    def __init__(self, folder: Path):
        self.folder = Path(folder)
        try:
            rules = json.loads((self.folder / "index.json").read_text())["rules"]
        except FileNotFoundError:
            rules = None
        if rules != RULES:
            raise SystemExit(f"Glacier shares are not built (or are out of date) in {self.folder}: run {BUILD_COMMAND}")
        self._has = np.zeros((180, 360), dtype=bool)  # blocks holding ice
        for p in self.folder.glob("block_*.npz"):
            m = re.fullmatch(r"block_(\d{3})_(\d{3})\.npz", p.name)
            if m:
                self._has[int(m[1]), int(m[2])] = True
        # Blocks with ice in them or beside them: points elsewhere are answered without a look
        wide = self._has | np.roll(self._has, 1, axis=1) | np.roll(self._has, -1, axis=1)
        self._near = wide.copy()
        self._near[1:] |= wide[:-1]
        self._near[:-1] |= wide[1:]
        self._blocks: OrderedDict[int, np.ndarray] = OrderedDict()

    def _block(self, key: int) -> np.ndarray:
        block = self._blocks.pop(key, None)
        if block is None:
            with np.load(self.folder / _block_name(*divmod(key, 360))) as z:
                block = z["share"]
            while len(self._blocks) >= KEEP_BLOCKS:
                self._blocks.popitem(last=False)
        self._blocks[key] = block
        return block

    def _cells(self, row: np.ndarray, col: np.ndarray) -> np.ndarray:
        """The shares (0..255) of lattice cells: 1-d row and column numbers, within the planet."""
        out = np.zeros(len(row), dtype=np.float32)
        key = (row // CELLS) * 360 + col // CELLS
        sel = np.nonzero(self._has.ravel()[key])[0]
        if len(sel) == 0:
            return out
        sel = sel[np.argsort(key[sel], kind="stable")]  # each block's points together, to load it once
        ends = np.nonzero(np.diff(key[sel]))[0] + 1
        for part in np.split(sel, ends):
            out[part] = self._block(int(key[part[0]]))[row[part] % CELLS, col[part] % CELLS]
        return out

    def _bilinear(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        x = (lon + 180.0) * CELLS - 0.5  # in cells, from the first cell's centre
        y = (lat + 90.0) * CELLS - 0.5
        c, r = np.floor(x), np.floor(y)
        fx, fy = x - c, y - r
        c, r = c.astype(np.int64), r.astype(np.int64)
        out = np.zeros(len(lon))
        for dr, wy in ((0, 1.0 - fy), (1, fy)):
            row = np.clip(r + dr, 0, ROWS - 1)
            for dc, wx in ((0, 1.0 - fx), (1, fx)):
                out += wy * wx * self._cells(row, (c + dc) % COLS)
        return out / 255.0

    def at(self, lon: np.ndarray, lat: np.ndarray, footprint_m: float | None = None) -> np.ndarray:
        """The glacier share (0..1) at each point, in the shape lon and lat broadcast to. With
        `footprint_m`, the mean of 3 x 3 points at the middles of the thirds of a square that wide."""
        lon, lat = np.broadcast_arrays(np.asarray(lon, dtype=np.float64), np.asarray(lat, dtype=np.float64))
        out = np.zeros(lon.shape, dtype=np.float32)
        flat_lon, flat_lat, flat = lon.ravel(), lat.ravel(), out.reshape(-1)
        for start in range(0, flat.size, READ_CHUNK):
            x, y = flat_lon[start : start + READ_CHUNK], flat_lat[start : start + READ_CHUNK]
            j = np.clip(np.floor(y + 90.0).astype(np.int64), 0, 179)
            i = np.floor(x + 180.0).astype(np.int64) % 360
            sel = np.nonzero(self._near[j, i])[0]
            if len(sel) == 0:
                continue
            x, y = x[sel], y[sel]
            if footprint_m is None:
                got = self._bilinear(x, y)
            else:
                step = footprint_m / 3.0 / M_PER_DEG
                step_x = step / np.maximum(np.cos(np.radians(y)), 0.01)
                got = sum(self._bilinear(x + dx * step_x, y + dy * step) for dy in (-1, 0, 1) for dx in (-1, 0, 1)) / 9.0
            flat[start + sel] = got
        return out

    def any_in(self, bounds: tuple[float, float, float, float]) -> bool:
        """Whether a block holding ice touches (west, south, east, north); west may be under -180
        and east over 180. By whole blocks, so it can say yes where `at` finds none."""
        west, south, east, north = bounds
        cell = 1.0 / CELLS  # a read reaches this far past its point
        j0, j1 = (int(np.clip(np.floor(v + 90.0), 0, 179)) for v in (south - cell, north + cell))
        i0, i1 = (int(np.floor(v + 180.0)) for v in (west - cell, east + cell))
        cols = np.arange(i0, min(i1, i0 + 359) + 1) % 360
        return bool(self._has[j0 : j1 + 1, cols].any())


@lru_cache(maxsize=1)
def load_shares() -> Shares:
    """The built shares, once per process; stops with the build command when there are none."""
    return Shares(SHARES_DIR)


def main() -> None:
    ap = argparse.ArgumentParser(description="Glacier shares from the RGI 7.0 outlines.")
    ap.add_argument("--build", action="store_true", required=True, help=f"rasterise the outlines under {RGI_DIR}")
    ap.add_argument("--jobs", type=int, default=1, help="blocks drawn at once")
    args = ap.parse_args()
    n = build_shares(jobs=args.jobs)
    print(f"{n} blocks in {SHARES_DIR}")


if __name__ == "__main__":
    main()
