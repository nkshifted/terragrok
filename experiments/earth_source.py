"""Read the prepared ground and depth chunks, and sample them the way every Earth bake does.

The cutters (ground_pieces, depth_pieces) write chunk files and a sub-index under PIECES_DIR; this is
the one reader of them. `sample` gives, at flat arrays of positions, an elevation and a land flag:

  land where under half of the box (footprint_m across) is sea or has no ground; its height is the
  box's mean over the ground that is there, and never under LAND_MIN_M, so land at 0 m stays clear of
  the water; sea takes GEBCO's depth, never shallower than SEA_CEILING_M.

Ground that was never cut is not open sea: a floor outside the index's `asked` rectangles, when a box
reaches it, raises MissingGround. Nothing here touches the disk until a set is first used.
"""

from __future__ import annotations

import json
import math
import re
import sys
from collections import OrderedDict
from functools import cache
from pathlib import Path

import numpy as np
from rasterio.transform import Affine

sys.path.insert(0, str(Path(__file__).resolve().parent))

import depth_pieces as dep
import earth_dateline as edl
import ground_pieces as gp
from paths import OUT_DIR

PIECES_DIR = OUT_DIR / "closeup_pieces"
PX_DEG = {"30": 1.0 / 3600.0, "90": 3.0 / 3600.0}  # each ground set's row spacing
LAND_FRAC = 0.5  # a box with at least this fraction of sea (or no ground) is sea
LAND_MIN_M = 0.01  # land that averages below this (and not below 0) is lifted to it
SEA_CEILING_M = -1.0  # the sea is never shallower than this

_NAME = re.compile(r"_([NS])(\d+)_00_([EW])(\d+)_00_DEM$")


ZERO_NOISE_M = 1e-4  # a box mean of ground at 0 m can come out a rounding error under 0; real ground below the sea is far past this


def lifted(height: np.ndarray) -> np.ndarray:
    """Land heights with ground at sea level lifted to LAND_MIN_M. Ground a rounding error under 0
    counts as 0: left alone it would read as land below the sea (the inland mark, scattered)."""
    return np.where((height > -ZERO_NOISE_M) & (height < LAND_MIN_M), LAND_MIN_M, height)


class MissingGround(RuntimeError):
    """The prepared set does not cover what was asked of it."""


def _floors_of(name: str) -> tuple[int, int]:
    m = _NAME.search(name)
    if m is None:
        raise ValueError(f"not a Copernicus tile name: {name}")
    la, lo = int(m.group(2)), int(m.group(4))
    return (la if m.group(1) == "N" else -la), (lo if m.group(3) == "E" else -lo)


def _in_asked(asked: list, la: int, lo: int) -> bool:
    for la0, la1, lo0, lo1 in asked:
        if not la0 <= la <= la1:
            continue
        if (lo0 <= lo <= lo1) if lo0 <= lo1 else (lo >= lo0 or lo <= lo1):
            return True
    return False


class GroundSet:
    """A ground90 / ground30 folder: whole tiles built from their chunks, the last `cache_tiles` kept."""

    def __init__(self, folder: Path, cache_tiles: int = 16):
        self.folder = Path(folder)
        self._cache_tiles = cache_tiles
        self._index: dict | None = None
        self._names: dict[tuple[int, int], str] = {}
        self._cache: OrderedDict[tuple[int, int], tuple[np.ndarray, np.ndarray, Affine]] = OrderedDict()

    def _load(self) -> dict:
        if self._index is None:
            path = self.folder / "index.json"
            if not path.exists():
                raise MissingGround(f"no ground index at {path}")
            self._index = json.loads(path.read_text())
            self._names = {_floors_of(n): n for n in self._index["tiles"]}
        return self._index

    @property
    def tiles(self) -> dict:
        return self._load()["tiles"]

    @property
    def asked(self) -> list:
        """The inclusive floor rectangles `[la0, la1, lo0, lo1]` that were cut (lo0 > lo1: wraps the 180 line)."""
        return self._load()["asked"]

    @property
    def px_deg(self) -> float:
        """The set's row spacing in degrees."""
        return PX_DEG[next(which for which, name in gp.GROUND_FOLDERS.items() if name == self.folder.name)]

    def tile(self, la: int, lo: int) -> tuple[np.ndarray, np.ndarray, Affine] | None:
        """`(heights float32 with sea as 0.0, sea float32 0/1, transform)`, or None where there is no tile."""
        index = self._load()
        if not _in_asked(index["asked"], la, lo):
            raise MissingGround(f"ground floor {la},{lo} was never cut in {self.folder}")
        name = self._names.get((la, lo))
        if name is None:
            return None
        key = (la, lo)
        if key in self._cache:
            self._cache.move_to_end(key)
            return self._cache[key]
        entry = index["tiles"][name]
        h, w = entry["shape"]
        chunk = index["chunk"]
        per_row = math.ceil(w / chunk)
        heights = np.zeros((h, w), dtype=np.float32)
        sea = np.ones((h, w), dtype=np.float32)  # a chunk that was not written is all sea
        for k in entry["chunks"]:
            r0, c0 = (k // per_row) * chunk, (k % per_row) * chunk
            ch, cw = min(chunk, h - r0), min(chunk, w - c0)
            blob = (self.folder / name / f"{k // per_row}_{k % per_row}.binz").read_bytes()
            hh, ss = gp.unpack_ground_chunk(blob, ch, cw)
            heights[r0 : r0 + ch, c0 : c0 + cw] = hh
            sea[r0 : r0 + ch, c0 : c0 + cw] = ss
        heights.flags.writeable = False
        sea.flags.writeable = False
        got = (heights, sea, Affine(*entry["transform"]))
        self._cache[key] = got
        while len(self._cache) > self._cache_tiles:
            self._cache.popitem(last=False)
        return got


class DepthSet:
    """The depth folder: GEBCO depth, bilinear between cell centres."""

    def __init__(self, folder: Path):
        self.folder = Path(folder)
        self._index: dict | None = None
        self._have: set[int] = set()
        self._bands: set[int] = set()
        self._cache: OrderedDict[tuple[int, int], np.ndarray] = OrderedDict()

    def _load(self) -> dict:
        if self._index is None:
            path = self.folder / "index.json"
            if not path.exists():
                raise MissingGround(f"no depth index at {path}")
            self._index = json.loads(path.read_text())
            self._have = set(self._index["chunks"])
            self._bands = set(self._index["bands"])
        return self._index

    @property
    def index(self) -> dict:
        """The depth index: `rows`, `bandRows`, `bands` (the band numbers cut) and the rest of what the cutter wrote."""
        return self._load()

    def _chunk(self, cr: int, cc: int) -> np.ndarray | None:
        index = self._index
        assert index is not None
        key = (cr, cc)
        if key in self._cache:
            self._cache.move_to_end(key)
            return self._cache[key]
        chunk, rows, cols = index["chunk"], index["rows"], index["cols"]
        k = cr * math.ceil(cols / chunk) + cc
        if k not in self._have:
            return None
        h, w = min(chunk, rows - cr * chunk), min(chunk, cols - cc * chunk)
        got = dep.unpack_depth_chunk((self.folder / f"{cr}_{cc}.binz").read_bytes(), h, w)
        self._cache[key] = got
        while len(self._cache) > 300:
            self._cache.popitem(last=False)
        return got

    def _cells(self, r: np.ndarray, c: np.ndarray) -> np.ndarray:
        index = self._load()
        chunk, missing = index["chunk"], index["missing"]
        bad = ~np.isin(r // index["bandRows"], list(self._bands))
        if bad.any():
            raise MissingGround(f"depth band {int(r[bad][0]) // index['bandRows']} was never cut in {self.folder}")
        out = np.full(r.shape, float(missing), dtype=np.float64)
        # Sort the cells by chunk once, then load each chunk once and gather its cells
        per_row = math.ceil(index["cols"] / chunk)
        key = (r // chunk) * per_row + c // chunk
        order = np.argsort(key, kind="stable")
        sorted_key = key[order]
        keys, starts = np.unique(sorted_key, return_index=True)
        ends = np.append(starts[1:], len(order))
        for k, i0, i1 in zip(keys.tolist(), starts.tolist(), ends.tolist(), strict=True):
            cr, cc = divmod(k, per_row)
            got = self._chunk(cr, cc)
            if got is None:
                continue
            at = order[i0:i1]
            out[at] = got[r[at] - cr * chunk, c[at] - cc * chunk]
        return out

    def at(self, lon_deg: np.ndarray, lat_deg: np.ndarray) -> np.ndarray:
        index = self._load()
        step = index["step"]
        rows, cols = index["rows"], index["cols"]
        x = (np.asarray(lon_deg, dtype=np.float64) + 180.0) / step - 0.5
        y = (90.0 - np.asarray(lat_deg, dtype=np.float64)) / step - 0.5
        x0, y0 = np.floor(x), np.floor(y)
        fx, fy = x - x0, y - y0
        xi, yi = x0.astype(np.int64), y0.astype(np.int64)
        ca, cb = xi % cols, (xi + 1) % cols
        ra, rb = np.clip(yi, 0, rows - 1), np.clip(yi + 1, 0, rows - 1)
        n = len(ra.ravel())
        cells = self._cells(
            np.concatenate([ra.ravel(), ra.ravel(), rb.ravel(), rb.ravel()]),
            np.concatenate([ca.ravel(), cb.ravel(), ca.ravel(), cb.ravel()]),
        )
        v00, v01, v10, v11 = (cells[i * n : (i + 1) * n].reshape(ra.shape) for i in range(4))
        return (v00 * (1 - fx) + v01 * fx) * (1 - fy) + (v10 * (1 - fx) + v11 * fx) * fy


def sample(
    lon_deg: np.ndarray,
    lat_deg: np.ndarray,
    footprint_m: float | np.ndarray,
    ground: GroundSet,
    depth: DepthSet,
    det: bool = False,
    min_px: bool = True,
) -> tuple[np.ndarray, np.ndarray]:
    """`(elev float32, land bool)` at flat arrays of positions. `det`: det_math's cosine, for the
    close-ups. `min_px`: boxes no smaller than a pixel of the ground (earth_dateline.box_half); off only
    to read as map tiles up to bake 16 did."""
    lon = np.asarray(lon_deg, dtype=np.float64)
    lat = np.asarray(lat_deg, dtype=np.float64)
    px_deg = ground.px_deg if min_px else 0.0
    skipped: set[tuple[int, int]] = set()  # floors box_mean asked for that were never cut

    def reader(pick):
        def read(la: int, lo: int):
            if not _in_asked(ground._load()["asked"], la, lo):  # a missing index raises here
                skipped.add((la, lo))
                return None
            got = ground.tile(la, lo)
            if got is None:
                return None
            heights, sea, tr = got
            return pick(heights, sea), tr

        return read

    cover = edl.box_mean(lon, lat, footprint_m, reader(lambda h, s: np.ones_like(h)), det, px_deg)
    hsum = edl.box_mean(lon, lat, footprint_m, reader(lambda h, s: h), det, px_deg)
    seaf = edl.box_mean(lon, lat, footprint_m, reader(lambda h, s: s), det, px_deg)

    if skipped:
        # A floor that was not cut is only a problem for a box that overlaps it and is not fully covered
        half_lat, half_lon = edl.box_half(lat, footprint_m, det, px_deg)
        short = cover < 1.0 - 1e-9
        for la, lo in skipped:
            d = (lon - lo + 180.0) % 360.0 - 180.0  # east of the floor's west edge
            over = short & (lat + half_lat > la) & (lat - half_lat < la + 1) & (d + half_lon > 0) & (d - half_lon < 1)
            if over.any():
                raise MissingGround(f"ground floor {la},{lo} was never cut, and a sample reaches it")

    sea = (seaf + (1.0 - cover)) >= LAND_FRAC
    height = np.where(cover > 1e-9, hsum / np.where(cover > 1e-9, cover, 1.0), 0.0)
    height = lifted(height)
    elev = height.copy()
    if sea.any():
        elev[sea] = np.minimum(depth.at(lon[sea], lat[sea]), SEA_CEILING_M)
    return elev.astype(np.float32), ~sea


def floors_covered(asked: list) -> int:
    """How many of the 180 x 360 one-degree floors the `asked` rectangles cover, however they overlap or wrap."""
    seen = np.zeros((180, 360), dtype=bool)  # [la + 90, lo + 180]
    for la0, la1, lo0, lo1 in asked:
        cols = np.arange(lo0, lo1 + 1) if lo0 <= lo1 else np.concatenate([np.arange(lo0, 180), np.arange(-180, lo1 + 1)])
        seen[max(la0, -90) + 90 : min(la1, 89) + 91, cols + 180] = True
    return int(seen.sum())


def prepared_sets_complete(ground: GroundSet, depth: DepthSet) -> list[str]:
    """What is missing from the planet-wide prepared sets, one sentence each; empty when both are whole.

    Ground must have been cut for every floor (a floor with no tile is open sea, but it must have been
    asked); depth must hold every band."""
    problems = []
    try:
        got = floors_covered(ground.asked)
        if got < 180 * 360:
            problems.append(f"ground set {ground.folder}: only {got} of {180 * 360} one-degree floors were cut")
    except MissingGround as exc:
        problems.append(f"ground set: {exc}")
    try:
        index = depth.index
        want = set(range(math.ceil(index["rows"] / index["bandRows"])))
        lacking = sorted(want - set(index["bands"]))
        if lacking:
            problems.append(f"depth set {depth.folder}: bands {lacking} were not cut (first {lacking[0]})")
    except MissingGround as exc:
        problems.append(f"depth set: {exc}")
    return problems


_GROUND: dict[str, GroundSet] = {}
_DEPTH: list[DepthSet] = []


def _ground_set(which: str) -> GroundSet:
    if which not in _GROUND:
        _GROUND[which] = GroundSet(PIECES_DIR / gp.GROUND_FOLDERS[which], cache_tiles=64 if which == "90" else 16)  # a 90 m tile is small
    return _GROUND[which]


def ground(which: str = "90") -> GroundSet:
    """The ground set under PIECES_DIR, made once."""
    return _ground_set(which)


def ensure_cut(which: str, lon: np.ndarray, lat: np.ndarray, footprint_m: float) -> None:
    """Cuts the ground a sample at these positions (boxes `footprint_m` across, det=True) would read, when the
    set `which` was not cut there yet: every floor box_mean asks for (earth_dateline.box_floors, slack
    included), which is also every floor whose entry the browser's reader (ground.js) fetches, so its bake
    never stops on a floor this one did not cut. The cut is that inclusive floor rectangle (lon0 > lon1 when
    it crosses 180 degrees); the set is forgotten afterwards so the next `ground(which)` reads the new index."""
    lon = np.asarray(lon, dtype=np.float64).ravel()
    lat = np.asarray(lat, dtype=np.float64).ravel()
    la0, la1, lo_lo, lo_hi = edl.box_floors(lon, lat, footprint_m, det=True, px_deg=PX_DEG[which])
    if lo_hi - lo_lo >= 359:
        lo0, lo1 = -180, 179
    else:
        lo0, lo1 = (lo_lo + 180) % 360 - 180, (lo_hi + 180) % 360 - 180
    try:
        asked = _ground_set(which).asked
    except MissingGround:
        asked = []
    lons = range(lo0, lo1 + 1) if lo0 <= lo1 else [*range(lo0, 180), *range(-180, lo1 + 1)]
    if all(_in_asked(asked, la, lo) for la in range(la0, la1 + 1) for lo in lons):
        return
    gp.cut_ground(PIECES_DIR, which, (la0, la1, lo0, lo1))
    _GROUND.pop(which, None)


def depth() -> DepthSet:
    """The depth set under PIECES_DIR, made once."""
    if not _DEPTH:
        _DEPTH.append(DepthSet(PIECES_DIR / "depth"))
    return _DEPTH[0]


def point_is_sea(lon: float, lat: float, ground: GroundSet) -> bool:
    """The sea flag of the source pixel holding the point, with no averaging; True where there is no tile."""
    la, lo = math.floor(lat), math.floor((lon + 180.0) % 360.0 - 180.0)
    got = ground.tile(la, lo)
    if got is None:
        return True
    _, sea, tr = got
    h, w = sea.shape
    col = min(max(math.floor((_wrap_near(lon, tr.c) - tr.c) / tr.a), 0), w - 1)
    row = min(max(math.floor((lat - tr.f) / tr.e), 0), h - 1)
    return bool(sea[row, col] >= 0.5)


def _wrap_near(lon: float, west: float) -> float:
    """`lon` shifted by whole turns to the one nearest `west`."""
    return lon - 360.0 * round((lon - west) / 360.0)


@cache
def lake_is_inland(lake: int) -> bool:
    """A lake at or below sea level is inland (keeps its own level) where its shore's first vertex is not sea in the 90 m ground."""
    import earth_hydro  # heavy, and needs the lake data: not imported until a lake is asked about

    lakes = earth_hydro.load_lakes()
    ring = int(np.argmax(lakes["ring_lake"] == lake))  # the first ring of a lake is its shore
    lon, lat = lakes["xy"][lakes["off"][ring]]
    return not point_is_sea(float(lon), float(lat), ground("90"))
