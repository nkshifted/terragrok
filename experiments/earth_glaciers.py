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
import hashlib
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
REGIONS = range(1, 20)  # RGI 7.0 regions that make a whole planet
SAMPLES_AT_ONCE = 1 << 21  # cells looked up together, to bound the memory a large read takes (about 100 MB)
KEEP_BLOCKS = 32  # blocks a reader holds (1.4 MB each)


def _sources(src: Path, regions: list[int]) -> list[tuple[int, str, Path]]:
    """The (region, name, file) of every shapefile or zip to read for `regions`: the glacier product (-G-)
    rather than the complexes (-C-) where a region has both, and the unpacked file rather than the
    zip of the same name. Stops, naming them, if a region has none."""
    found: dict[int, dict[str, dict[str, Path]]] = {}
    for path in sorted([*src.rglob("*.zip"), *src.rglob("*.shp")]):  # a .shp replaces its .zip below
        m = re.search(r"-([GC])-(\d\d)_", path.stem)
        if m and not path.name.startswith("._"):  # macOS's companion files are not shapefiles
            stems = found.setdefault(int(m[2]), {}).setdefault(m[1], {})
            if path.suffix == ".shp" or path.stem not in stems:
                stems[path.stem] = path
    missing = [r for r in regions if r not in found]
    if missing:
        raise SystemExit(
            f"Glacier outlines: missing {', '.join(f'region {r:02d}' for r in missing)}. Put the RGI 7.0 "
            f"shapefiles (RGI2000-v7.0-G-NN_name.zip, or unpacked) under {src}, then run: {BUILD_COMMAND}"
        )
    return [(r, p.relative_to(src).as_posix(), p) for r in regions for p in found[r].get("G", found[r].get("C", {})).values()]


def _shapes(path: Path) -> Iterator:
    """The shapes of a shapefile, or of the shapefiles inside a zip."""
    import shapefile

    if path.suffix == ".shp":
        with shapefile.Reader(str(path)) as r:
            yield from r.iterShapes()
        return
    with zipfile.ZipFile(path) as z:
        for name in z.namelist():
            if name.endswith(".shp") and not name.startswith("__MACOSX") and not name.rsplit("/", 1)[-1].startswith("._"):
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


def build_shares(src: Path = RGI_DIR, out: Path = SHARES_DIR, regions: Iterable[int] = REGIONS, jobs: int = 1) -> int:
    """Rasterise the outlines of `regions` under `src` into blocks in `out`; returns how many were
    written. Every region must give some outlines. index.json is removed before the blocks are
    touched and written last, so a build that stops part-way reads as not built."""
    regions = sorted(set(regions))
    sources = _sources(Path(src), regions)
    outlines = dict.fromkeys(regions, 0)
    blocks: dict[tuple[int, int], list[tuple[int, tuple]]] = {}
    for region, name, path in sources:
        for shape in _shapes(path):
            g = _glacier(shape)
            if g is None:
                continue
            outlines[region] += 1
            x0, y0, x1, y1 = g[0]
            for bj in range(y0 // PX, min(y1 // PX, 179) + 1):
                for bi in range(x0 // PX, x1 // PX + 1):
                    blocks.setdefault((bj, bi % 360), []).append((bi, g))
        print(f"  read {name}", flush=True)
    empty = [f"region {r:02d} ({', '.join(n for q, n, _ in sources if q == r)})" for r in regions if not outlines[r]]
    if empty:
        raise SystemExit(f"Glacier outlines: no outlines in {'; '.join(empty)} under {src}")

    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "index.json").unlink(missing_ok=True)
    for old in out.glob("block_*.npz"):
        old.unlink()

    keys = sorted(blocks)
    args = ([out / _block_name(*k) for k in keys], [k[0] for k in keys], [blocks[k] for k in keys])
    if jobs > 1:
        with ProcessPoolExecutor(jobs) as pool:
            written = sum(pool.map(_draw_block, *args))
    else:
        written = sum(map(_draw_block, *args))

    index = {"rules": RULES, "regions": regions, "sources": {name: path.stat().st_size for _, name, path in sources}}
    tmp = out / "index.json.tmp"
    tmp.write_text(json.dumps(index, indent=1))
    tmp.replace(out / "index.json")
    return written


class Shares:
    """The built blocks of one folder. Safe to use from several processes: each reads for itself."""

    def __init__(self, folder: Path):
        self.folder = Path(folder)
        try:
            index = json.loads((self.folder / "index.json").read_text())
        except FileNotFoundError:
            index = {}
        self.regions = set(index.get("regions", ()))  # the RGI regions built in
        if index.get("rules") != RULES:
            raise SystemExit(f"Glacier shares are not built (or are out of date) in {self.folder}: run {BUILD_COMMAND}")
        # Digest of the rules and outlines these were built from, for caches of what is worked out from them
        self.identity = hashlib.sha256(json.dumps([index["rules"], index.get("sources")], sort_keys=True).encode()).digest()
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

    def block_keys(self) -> list[int]:
        """The blocks holding ice, each as row * 360 + column, ascending."""
        return [int(k) for k in np.nonzero(self._has.ravel())[0]]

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

    def window(self, r0: int, r1: int, c0: int, c1: int) -> np.ndarray | None:
        """The shares (0..255, uint8) of rows r0..r1 and columns c0..c1 of the lattice, both ends in;
        columns may run past the date line. None when no block of it holds ice."""
        out = None
        for bj in range(r0 // CELLS, r1 // CELLS + 1):
            for bi in range(c0 // CELLS, c1 // CELLS + 1):
                if not (0 <= bj < 180 and self._has[bj, bi % 360]):
                    continue
                if out is None:
                    out = np.zeros((r1 - r0 + 1, c1 - c0 + 1), dtype=np.uint8)
                top, left = bj * CELLS, bi * CELLS
                a, b = max(r0, top), min(r1 + 1, top + CELLS)
                c, d = max(c0, left), min(c1 + 1, left + CELLS)
                out[a - r0 : b - r0, c - c0 : d - c0] = self._block(bj * 360 + bi % 360)[a - top : b - top, c - left : d - left]
        return out

    def _mean(self, lon: np.ndarray, lat: np.ndarray, footprint_m: np.ndarray | None) -> np.ndarray:
        """The share at each of some points (1-d), every cell they need looked up in one go."""
        if footprint_m is None:
            lons, lats = lon[None], lat[None]
        else:
            step = footprint_m / 3.0 / M_PER_DEG
            step_x = step / np.maximum(np.cos(np.radians(lat)), 0.01)
            lons = np.stack([lon + dx * step_x for _ in (-1, 0, 1) for dx in (-1, 0, 1)])
            lats = np.stack([lat + dy * step for dy in (-1, 0, 1) for _ in (-1, 0, 1)])
        x = (lons + 180.0) * CELLS - 0.5  # in cells, from the first cell's centre
        y = (lats + 90.0) * CELLS - 0.5
        c, r = np.floor(x), np.floor(y)
        fx, fy = x - c, y - r
        c, r = c.astype(np.int64), r.astype(np.int64)
        # Bilinear: the four cells round each sample, and the weight of each
        row = np.stack([np.clip(r + dr, 0, ROWS - 1) for dr in (0, 0, 1, 1)])
        col = np.stack([(c + dc) % COLS for dc in (0, 1, 0, 1)])
        weight = np.stack([(1.0 - fy) * (1.0 - fx), (1.0 - fy) * fx, fy * (1.0 - fx), fy * fx])
        got = weight * self._cells(row.ravel(), col.ravel()).reshape(row.shape)
        # Added row by row, so a point sums alike however many are read with it
        return sum(got.reshape(-1, len(lon))) / (255.0 * len(lons))

    def at(self, lon: np.ndarray, lat: np.ndarray, footprint_m: float | np.ndarray | None = None) -> np.ndarray:
        """The glacier share (0..1) at each point, in the shape lon and lat broadcast to. With
        `footprint_m`, the mean of 3 x 3 points at the middles of the thirds of a square that wide: one
        width, or one for each point."""
        lon, lat = np.broadcast_arrays(np.asarray(lon, dtype=np.float64), np.asarray(lat, dtype=np.float64))
        out = np.zeros(lon.shape, dtype=np.float32)
        flat_lon, flat_lat, flat = lon.ravel(), lat.ravel(), out.reshape(-1)
        wide = None if footprint_m is None else np.broadcast_to(np.asarray(footprint_m, dtype=np.float64), lon.shape).ravel()
        j = np.clip(np.floor(flat_lat + 90.0).astype(np.int32), 0, 179)
        i = np.floor(flat_lon + 180.0).astype(np.int32) % 360
        sel = np.nonzero(self._near[j, i])[0]
        many = max(SAMPLES_AT_ONCE // (4 if footprint_m is None else 36), 1)  # points at a time
        if len(sel) > many:  # read in parts: block by block, so a block's points come together
            sel = sel[np.argsort(j[sel] * 360 + i[sel], kind="stable")]
        for start in range(0, len(sel), many):
            part = sel[start : start + many]
            flat[part] = self._mean(flat_lon[part], flat_lat[part], None if wide is None else wide[part])
        return out

    def any_in(self, bounds: tuple[float, float, float, float], footprint_m: float | None = None) -> bool:
        """Whether a block holding ice touches (west, south, east, north), or lies as near as reads
        with `footprint_m` inside it reach; west may be under -180 and east over 180. By whole
        blocks, so it can say yes where `at` finds none."""
        west, south, east, north = bounds
        cell = 1.0 / CELLS  # a read reaches this far past its samples
        step = (footprint_m or 0.0) / 3.0 / M_PER_DEG  # and its samples this far past the point
        lat_reach = cell + step
        lon_reach = cell + step / max(np.cos(np.radians(max(abs(south), abs(north)))), 0.01)
        j0, j1 = (int(np.clip(np.floor(v + 90.0), 0, 179)) for v in (south - lat_reach, north + lat_reach))
        i0, i1 = (int(np.floor(v + 180.0)) for v in (west - lon_reach, east + lon_reach))
        cols = np.arange(i0, min(i1, i0 + 359) + 1) % 360
        return bool(self._has[j0 : j1 + 1, cols].any())


@lru_cache(maxsize=1)
def load_shares() -> Shares:
    """The built shares of the whole planet, once per process; stops with the build command when
    there are none, or some regions are not in them."""
    shares = Shares(SHARES_DIR)
    missing = [f"region {r:02d}" for r in REGIONS if r not in shares.regions]
    if missing:
        raise SystemExit(f"Glacier shares in {SHARES_DIR} lack {', '.join(missing)}: run {BUILD_COMMAND}")
    return shares


def main() -> None:
    ap = argparse.ArgumentParser(description="Glacier shares from the RGI 7.0 outlines.")
    ap.add_argument("--build", action="store_true", required=True, help=f"rasterise the outlines under {RGI_DIR}")
    ap.add_argument("--jobs", type=int, default=1, help="blocks drawn at once")
    args = ap.parse_args()
    n = build_shares(jobs=args.jobs)
    print(f"{n} blocks in {SHARES_DIR}")


if __name__ == "__main__":
    main()
