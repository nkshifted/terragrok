"""Cut the Earth close-up bake's local sources into per-Earth-tile pieces a browser can fetch.

The Python bake (earth_closeup.py) reads ~15 GB of local files: HydroLAKES, HydroRIVERS (through
earth_hydro.load_lakes / load_rivers) and CHELSA (earth_closeup.read_climate). A player's browser
cannot, so each Earth tile gets its own small files, served from R2 and merged by
viewer/src/closeupBake/pieces.js.

    uv run --extra diffusion python experiments/closeup_pieces.py --out out/closeup_pieces [--tiles gi,gj ...]

For every Earth tile with land (the baked tiles of earth_manifest.json) or a lake or river reach,
this writes <tileId>.lakes.binz, .rivers.binz and .climate.binz (a piece with nothing in it is not
written), the BedMachine ice grids as chunks (below), and one root index, index7.json
(write_index; it never writes or touches an index.json):

    {"version": 7,
     "tiles": {<tileId>: {"pieces": ["lakes", "rivers", "climate"], "ice": bool}},
     "ice": {<region>: {...the chunk grid, below...}},
     "climateGrid": {"west", "north", "dLon", "dLat", "cols", "rows"},
     "ground": {"30": {"folder": "ground30/", "cog": 10, "chunk", "quant", "offsetQ", "sea"}, "90": {"folder": "ground90/", "cog": 30, ...}},
     "depth": {"index": "depth/index.json"}}

`ground` and `depth` are written every time (write_index): the sets themselves are cut by
ground_pieces.py and depth_pieces.py. `cog` is the number in a ground set's tile names
(Copernicus_DSM_COG_<cog>_..., TILE_COG). The four other ground numbers are ground_pieces' CHUNK,
QUANT_M, OFFSET_Q and SEA_VALUE. The browser never fetches a ground set's index.json (8 MB and more);
it fetches one tile's <folder>.entries/<tile name>.json ({"shape", "transform", "chunks", "bytes"},
or {"missing": true}).

`climateGrid` is the CHELSA raster's own grid (its transform's corner and cell size, and its size):
read_climate's window goes round the globe past its -180 / +180 join and stops at its top edge
(83.99986 N), so a reader needs the raster's edges to read as Python does. --climate-grid writes only this key into an existing index7.json.

`pieces` lists the files that exist. Climate pieces are also written for tiles with no land, lake
or river wherever CHELSA has cells (fill_climate; --climate-fill alone): read_climate reads CHELSA
over sea as over land, and a close-up's window reaches tiles with no land in them. `ice` is true where the tile's ground may read BedMachine
(earth_ice.ice_at cover > 0 is possible there): the bounding rectangle, in the grid's projection, of
the cells a read inside the tile can weight holds a cell with a surface (checked on 16 x 16 cell
blocks, so it errs only towards marking). A tile with ice and nothing else is listed with no pieces.
A streams piece (<tid>.streams.binz, the rivers format, ids and down in the streams network of
earth_hydro.load_streams) is cut for every tile a stream touches by --streams alone (cut_streams),
which lists "streams" in each such tile's entry of an existing index7.json and writes nothing else.
With --tiles, only those tiles are (re)written and merged into an existing index7.json; --ice-only
recuts the ice chunks and flags into an existing index and leaves the tile pieces alone.

Ice chunks. earth_ice reads BedMachine by position (a cubic B-spline over the 4 x 4 cells around a
point, no prefilter), not by tile, so each grid (Greenland EPSG:3413, Antarctica EPSG:3031) is cut in
its own projection into square chunks of `chunk` x `chunk` cells, and a bake fetches only the chunks
holding the cells its window's points weight. index7.json "ice" holds per region:

    {"path": "ice/greenland", "crs": "EPSG:3413", "proj": {"lat0": 90, "latTs": 70, "lon0": -45},
     "x0", "y0", "dx", "dy": cell (r, c) sits at (x0 + c*dx, y0 + r*dy) metres (as earth_ice.IceGrid),
     "rows", "cols", "chunk", "chunks": [k, ...] (k = chunkRow * chunkCols + chunkCol, the chunks written),
     "fields": [{"name": "mask", "dtype": "u8"}, {"name": "surface", "dtype": "f16"}, {"name": "bed", "dtype": "f16"}]}

  ice/<region>/<chunkRow>_<chunkCol>.icez   gzip of, for the h x w cells of the chunk (h, w are
                 `chunk` but smaller in the last row and column of chunks), row-major:
                 u8 mask[h*w], then surface as f16 split into byte planes (the low bytes of all cells,
                 then the high bytes), then bed the same way. These are earth_ice's cached arrays as
                 they are (mask classes, float16 metres, NaN for no data): nothing is rounded. Bed
                 is kept only within 3 cells of the sea, the only bed the bake reads (bed_near_sea);
                 elsewhere it is NaN. A chunk with no surface and no kept bed is not written; reading
                 it as all NaN gives the same answers (every read is weighted by a finite surface or bed).

Glaciers (--glaciers, terragrok-9g0). The shares earth_glaciers.py builds from the RGI 7.0 outlines, one file a
1 degree block that holds ice; index7.json "glaciers" is {"path": "ice/glaciers", "cells": 1200, "blocks": [k, ...]},
k = row * 360 + column of the block, rows from the south pole and columns from 180 W.

  ice/glaciers/<row>_<column>.icez   gzip of u8 share[1200 * 1200] (0 none .. 255 all ice), row 0 the south
                 one, column 0 the west one.

Piece formats. Each .binz file is the gzip (level 9, no timestamp) of the bytes below; the extension
is not .gz, which a server may send with Content-Encoding: gzip, so the browser would unzip it before
pieces.js does. Version 2 indexes named the same bytes uncompressed as .bin. All little-endian; every
array starts on a multiple of its element size:

  lakes.bin    u32 magic 'TGLK', u32 nRings, u32 nLakes, u32 nPoints, then
                 i32 ringId[nRings]      global ring index (ascending: a lake's islands follow its shore)
                 i32 ringLake[nRings]    index into lakeId below (the lake the ring belongs to)
                 i32 off[nRings + 1]     ring r is xy[off[r] : off[r + 1]] (points, not floats)
                 f32 bbox[nRings * 4]    west, south, east, north
                 f32 xy[nPoints * 2]     lon, lat
                 i32 lakeId[nLakes]      global lake index (ascending)
                 f32 elev[nLakes], f32 depth[nLakes]
               A ring is in every tile its bbox touches; a lake is in the tile if any of its rings is.
  rivers.bin   u32 magic 'TGRV', u32 nReach, u32 nPoints, then
                 i32 reachId[nReach]     global reach index, as in load_rivers()
                 i32 down[nReach]        global reach index it flows into; -1 at the sea
                 i32 off[nReach + 1]     reach i is xy[off[i] : off[i + 1]], running downstream
                 f32 bbox[nReach * 4]
                 f32 q[nReach]           discharge
                 f32 xy[nPoints * 2]
               A reach is in every tile its bbox touches; `down` may name a reach in another tile.
  climate.bin  u32 magic 'TGCL', u32 nBands (3: bio1, bio12, bio4), then per band a 56 byte record
                 f64 west, f64 north, f64 dLon, f64 dLat   (cell size, positive; row 0 is the north row)
                 u32 w, u32 h, f64 scale, f64 offset
               then each band's i16 raw[h * w], row-major. value = raw * scale + offset.
               The CHELSA window is the tile plus 0.1 degrees, at native resolution. CHELSA stores
               uint16; it is shifted by 32768 into int16 and the offset adjusted, so nothing is lost.
               The reader undoes the shift to scale as earth_closeup.read_climate does, in float32:
               float32(raw + 32768) * float32(scale) + float32(offset - 32768 * scale), the last
               equal to float32 of CHELSA's own offset (checked when cutting).
"""
from __future__ import annotations

import argparse
import json
import struct
import sys
from pathlib import Path
from typing import Callable

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))

from earth_grid import GRID, merc_to_lonlat, tile_id  # noqa: E402

LAKES_MAGIC = 0x4B4C4754  # 'TGLK'
RIVERS_MAGIC = 0x56524754  # 'TGRV'
CLIMATE_MAGIC = 0x4C434754  # 'TGCL'
CLIMATE_BANDS = (("temp", "bio1"), ("precip", "bio12"), ("season", "bio4"))
CLIMATE_PAD_DEG = 0.1
ICE_CHUNK = 256  # cells: see the task 10 report for the size against request count trade-off
ICE_FLAG_BLOCK = 16  # cells: the ice flags test blocks of this size for a surface
ICE_REGIONS = (  # (name, index into earth_ice.load_grids(), the projection's stere parameters)
    ("greenland", 0, {"lat0": 90, "latTs": 70, "lon0": -45}),
    ("antarctica", 1, {"lat0": -90, "latTs": -71, "lon0": 0}),
)
PIECE_EXT = "binz"  # a piece's bytes, gzipped (not .gz: a server may send those with Content-Encoding)
INDEX_VERSION = 7  # the root index is index7.json (6 and older were index.json, with the old Copernicus sets)
MIN_FREE_BYTES = 15 * 10**9  # free disk a cut that writes big files should keep (no cut in this module uses it now)
REPO = Path(__file__).resolve().parent.parent

# read_band(name, west, south, east, north) -> (raw integer array, west, north, dLon, dLat, scale, offset) or None
BandReader = Callable[[str, float, float, float, float], "tuple[np.ndarray, float, float, float, float, float, float] | None"]


def tile_lonlat_bounds(gi: int, gj: int) -> tuple[float, float, float, float]:
    """(west, south, east, north) of an Earth tile."""
    west, north = merc_to_lonlat(gi / GRID, gj / GRID)
    east, south = merc_to_lonlat((gi + 1) / GRID, (gj + 1) / GRID)
    return west, south, east, north


def _tile_ranges(bbox: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Per item (gi0, gi1, gj0, gj1): the tiles its (west, south, east, north) bbox touches. A bbox
    edge exactly on a tile edge touches both tiles. Latitudes clip to +-85, as the bake does."""
    b = np.asarray(bbox, dtype=np.float64)
    eps = 1e-5  # float32 bboxes may sit a hair inside the shape they bound
    u0, u1 = (b[:, 0] - eps + 180.0) / 360.0 * GRID, (b[:, 2] + eps + 180.0) / 360.0 * GRID

    def v(lat):
        lat = np.radians(np.clip(lat, -85.0, 85.0))
        return (0.5 - np.log(np.tan(np.pi / 4.0 + lat / 2.0)) / (2.0 * np.pi)) * GRID

    v0, v1 = v(b[:, 3] + eps), v(b[:, 1] - eps)  # north edge has the smaller v
    last = GRID - 1
    gi0, gi1 = np.clip(np.ceil(u0) - 1, 0, last), np.clip(np.floor(u1), 0, last)
    gj0, gj1 = np.clip(np.ceil(v0) - 1, 0, last), np.clip(np.floor(v1), 0, last)
    return gi0.astype(np.int64), gi1.astype(np.int64), gj0.astype(np.int64), gj1.astype(np.int64)


def items_by_tile(bbox: np.ndarray) -> dict[tuple[int, int], np.ndarray]:
    """{(gi, gj): ascending indices of the items whose bbox touches the tile}."""
    gi0, gi1, gj0, gj1 = _tile_ranges(bbox)
    if len(gi0) == 0:
        return {}
    items, keys = [], []
    for di in range(int((gi1 - gi0).max()) + 1):
        for dj in range(int((gj1 - gj0).max()) + 1):
            idx = np.nonzero((gi0 + di <= gi1) & (gj0 + dj <= gj1))[0]
            items.append(idx)
            keys.append((gi0[idx] + di) * GRID + (gj0[idx] + dj))
    items, keys = np.concatenate(items), np.concatenate(keys)
    order = np.lexsort((items, keys))  # by tile, then by item
    items, keys = items[order], keys[order]
    cuts = np.nonzero(np.diff(keys))[0] + 1
    return {(int(k // GRID), int(k % GRID)): grp for k, grp in zip(keys[np.r_[0, cuts]], np.split(items, cuts))}


def _gather(off: np.ndarray, xy: np.ndarray, sel: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Points of items `sel` (a ring or reach each) joined up: (local int32 offsets, float32 xy)."""
    lo, hi = off[sel], off[sel + 1]
    counts = hi - lo
    new_off = np.zeros(len(sel) + 1, np.int64)
    np.cumsum(counts, out=new_off[1:])
    pos = np.repeat(lo - new_off[:-1], counts) + np.arange(new_off[-1])
    return new_off.astype("<i4"), np.ascontiguousarray(xy[pos], dtype="<f4")


def gzip_piece(blob: bytes) -> bytes:
    """A piece as stored: gzip, level 9, no timestamp (the same bytes on every cut)."""
    import gzip

    return gzip.compress(blob, compresslevel=9, mtime=0)


def pack_lakes(lakes: dict[str, np.ndarray], rings: np.ndarray) -> bytes:
    lake_ids, local = np.unique(lakes["ring_lake"][rings], return_inverse=True)
    off, xy = _gather(lakes["off"], lakes["xy"], rings)
    return b"".join([
        struct.pack("<4I", LAKES_MAGIC, len(rings), len(lake_ids), len(xy)),
        rings.astype("<i4").tobytes(),
        local.astype("<i4").tobytes(),
        off.tobytes(),
        np.ascontiguousarray(lakes["bbox"][rings], dtype="<f4").tobytes(),
        xy.tobytes(),
        lake_ids.astype("<i4").tobytes(),
        lakes["elev"][lake_ids].astype("<f4").tobytes(),
        lakes["depth"][lake_ids].astype("<f4").tobytes(),
    ])


def pack_rivers(rivers: dict[str, np.ndarray], reaches: np.ndarray) -> bytes:
    off, xy = _gather(rivers["off"], rivers["xy"], reaches)
    return b"".join([
        struct.pack("<3I", RIVERS_MAGIC, len(reaches), len(xy)),
        reaches.astype("<i4").tobytes(),
        rivers["down"][reaches].astype("<i4").tobytes(),
        off.tobytes(),
        np.ascontiguousarray(rivers["bbox"][reaches], dtype="<f4").tobytes(),
        rivers["q"][reaches].astype("<f4").tobytes(),
        xy.tobytes(),
    ])


def pack_climate(read_band: BandReader, bounds: tuple[float, float, float, float]) -> bytes | None:
    west, south, east, north = bounds
    records, data = [], []
    for _key, name in CLIMATE_BANDS:
        got = read_band(name, west - CLIMATE_PAD_DEG, south - CLIMATE_PAD_DEG, east + CLIMATE_PAD_DEG, north + CLIMATE_PAD_DEG)
        if got is None or got[0].size == 0:
            return None
        raw, w0, n0, d_lon, d_lat, scale, offset = got
        if raw.dtype != np.uint16:  # the reader assumes the shift below
            raise ValueError(f"climate band {name} is {raw.dtype}; expected CHELSA's uint16")
        shifted = offset + 32768.0 * scale  # lossless: shift into int16
        if np.float32(shifted - 32768.0 * scale) != np.float32(offset):
            raise ValueError(f"climate band {name}: offset {offset} does not survive the shift in float32")
        raw, offset = (raw.astype(np.int32) - 32768).astype("<i2"), shifted
        h, w = raw.shape
        records.append(struct.pack("<4d2I2d", w0, n0, d_lon, d_lat, w, h, scale, offset))
        data.append(np.ascontiguousarray(raw, dtype="<i2").tobytes())
    return struct.pack("<2I", CLIMATE_MAGIC, len(CLIMATE_BANDS)) + b"".join(records) + b"".join(data)


def chelsa_band_reader(cache_dir: Path) -> BandReader:
    """Reads CHELSA windows the way earth_closeup.read_climate does, raw and at native resolution."""
    import rasterio
    from rasterio.windows import Window, from_bounds

    from earth_closeup import CHELSA_URL

    datasets: dict = {}

    def read_band(name, west, south, east, north):
        if name not in datasets:
            url = CHELSA_URL.format(name=name)
            local = cache_dir / "chelsa" / url.rsplit("/", 1)[1]
            datasets[name] = rasterio.open(str(local) if local.exists() else "/vsicurl/" + url)
        ds = datasets[name]
        win = from_bounds(west, south, east, north, ds.transform).round_offsets().round_lengths()
        if win.col_off >= ds.width or win.row_off >= ds.height or win.col_off + win.width <= 0 or win.row_off + win.height <= 0:
            return None  # wholly off the raster (north of its top, at 84 N)
        win = win.intersection(Window(0, 0, ds.width, ds.height))  # the 180 degree join is not wrapped here
        if win.width < 1 or win.height < 1:
            return None
        tr = ds.window_transform(win)
        return ds.read(1, window=win), tr.c, tr.f, tr.a, -tr.e, float(ds.scales[0]), float(ds.offsets[0])

    return read_band


def _tile_cell_rect(grid, gi: int, gj: int, edge_points: int = 65) -> tuple[int, int, int, int] | None:
    """(r0, r1, c0, c1), end exclusive and clipped to the grid: the bounding rectangle of the cells a
    read at a point of tile (gi, gj) can weight. The tile's edge is projected at `edge_points` points a
    side (a parallel is an arc in polar stereographic; between samples it bows by far less than a
    cell), and grown by the READ_REACH cells a read reaches plus one for safety. None when it misses."""
    from rasterio.warp import transform

    import earth_ice

    t = np.linspace(0.0, 1.0, edge_points)
    du = np.concatenate([t, np.ones_like(t), t[::-1], np.zeros_like(t)])
    dv = np.concatenate([np.zeros_like(t), t, np.ones_like(t), t[::-1]])
    lon = (gi + du) / GRID * 360.0 - 180.0
    lat = np.degrees(np.arctan(np.sinh(np.pi * (1.0 - 2.0 * (gj + dv) / GRID))))
    lat_lo, lat_hi = earth_ice._lat_range(grid)
    if lat.max() < lat_lo or lat.min() > lat_hi:
        return None
    xs, ys = transform("EPSG:4326", grid.crs, lon.tolist(), lat.tolist())
    r = (np.asarray(ys) - grid.y0) / grid.dy
    c = (np.asarray(xs) - grid.x0) / grid.dx
    rows, cols = grid.mask.shape
    grow = earth_ice.READ_REACH + 1
    r0, r1 = max(int(np.floor(r.min())) - grow, 0), min(int(np.floor(r.max())) + grow + 1, rows)
    c0, c1 = max(int(np.floor(c.min())) - grow, 0), min(int(np.floor(c.max())) + grow + 1, cols)
    return (r0, r1, c0, c1) if r0 < r1 and c0 < c1 else None


def _surface_blocks(grid, block: int) -> np.ndarray:
    """Per `block` x `block` cell square of the grid: does it hold a cell with a surface?"""
    rows, cols = grid.mask.shape
    br, bc = -(-rows // block), -(-cols // block)
    out = np.zeros((br, bc), dtype=bool)
    step = block * 64
    for a in range(0, rows, step):
        ok = np.isfinite(np.asarray(grid.surface[a : a + step], dtype=np.float32))
        h, w = ok.shape
        ok = np.pad(ok, ((0, -h % block), (0, -w % block)))
        out[a // block : a // block + ok.shape[0] // block] = ok.reshape(ok.shape[0] // block, block, bc, block).any(axis=(1, 3))
    return out


def ice_tile_flags(grids=None, block: int = ICE_FLAG_BLOCK) -> set[tuple[int, int]]:
    """Every tile (gi, gj) whose ground may read BedMachine: its cell rectangle (_tile_cell_rect) meets
    a block holding a cell with a surface. Each tile is tested whole (not sampled), so a patch of
    ice of any size is found."""
    import earth_ice

    grids = earth_ice.load_grids() if grids is None else grids
    flags: set[tuple[int, int]] = set()
    for _name, k, _proj in ICE_REGIONS:
        g = grids[k]
        blocks = _surface_blocks(g, block)
        for gj in range(GRID):
            for gi in range(GRID):
                rect = _tile_cell_rect(g, gi, gj)
                if rect is None:
                    continue
                r0, r1, c0, c1 = rect
                if blocks[r0 // block : (r1 - 1) // block + 1, c0 // block : (c1 - 1) // block + 1].any():
                    flags.add((gi, gj))
    return flags


def pack_ice_chunk(mask: np.ndarray, surface: np.ndarray, bed: np.ndarray) -> bytes | None:
    """One chunk's file (see the docstring), or None when it has no surface and no bed."""
    import gzip

    surface = np.ascontiguousarray(surface, dtype="<f2")
    bed = np.ascontiguousarray(bed, dtype="<f2")
    if not (np.isfinite(surface).any() or np.isfinite(bed).any()):
        return None

    def planes(a: np.ndarray) -> bytes:
        b = a.reshape(-1).view(np.uint8).reshape(-1, 2)
        return b[:, 0].tobytes() + b[:, 1].tobytes()

    raw = np.ascontiguousarray(mask, dtype=np.uint8).tobytes() + planes(surface) + planes(bed)
    return gzip.compress(raw, compresslevel=9, mtime=0)


BED_REACH = 3  # cells: two cells of one 4 x 4 read are at most this far apart, along a row or a column


def bed_near_sea(grid, r0: int, r1: int, c0: int, c1: int) -> np.ndarray:
    """The grid's bed over rows r0:r1, columns c0:c1, kept only within BED_REACH cells (rows and
    columns both) of a sea cell with a surface, and NaN (no data) elsewhere.

    Lossless for the bake: earth_ice.apply_ice reads bed_m only where ocean >= 0.5. A point's ocean
    is the spline weight of the sea cells (with a surface) among the 4 x 4 cells it reads, so
    ocean > 0 needs one of them to be such a sea cell, and every cell that point reads, the bed
    cells of its bed_m included, lies within BED_REACH of it. No other code reads bed_m."""
    from scipy.ndimage import maximum_filter

    import earth_ice

    rows, cols = grid.mask.shape
    h = BED_REACH
    a, b, e, f = max(r0 - h, 0), min(r1 + h, rows), max(c0 - h, 0), min(c1 + h, cols)
    sea = (grid.mask[a:b, e:f] == earth_ice.MASK_OCEAN) & np.isfinite(np.asarray(grid.surface[a:b, e:f], dtype=np.float32))
    near = maximum_filter(sea.astype(np.uint8), size=2 * h + 1, mode="constant", cval=0)
    near = near[r0 - a : r0 - a + min(r1, rows) - r0, c0 - e : c0 - e + min(c1, cols) - c0].astype(bool)
    bed = np.asarray(grid.bed[r0:r1, c0:c1], dtype=np.float16)
    return np.where(near, bed, np.float16(np.nan)).astype(np.float16)


def cut_ice(out_dir: Path, grids=None, chunk: int = ICE_CHUNK) -> dict[str, dict]:
    """Writes every region's chunks under out_dir/ice/<region>/ and returns index7.json's "ice"."""
    from rasterio.crs import CRS

    import earth_ice

    grids = earth_ice.load_grids() if grids is None else grids
    regions: dict[str, dict] = {}
    for name, k, proj in ICE_REGIONS:
        g = grids[k]
        want = f"+proj=stere +lat_0={proj['lat0']} +lat_ts={proj['latTs']} +lon_0={proj['lon0']} +x_0=0 +y_0=0 +datum=WGS84"
        if not CRS.from_string(g.crs).to_proj4().startswith(want):
            raise ValueError(f"{g.crs} is not {want}: ice.js projects with these parameters")
        if earth_ice.STERE[g.crs] != {"lat0": proj["lat0"], "lat_ts": proj["latTs"], "lon0": proj["lon0"]}:
            raise ValueError(f"earth_ice.STERE[{g.crs!r}] is not {proj}")
        rows, cols = g.mask.shape
        folder = out_dir / "ice" / name
        folder.mkdir(parents=True, exist_ok=True)
        for old in folder.glob("*.icez"):
            old.unlink()
        n_cols = -(-cols // chunk)
        written, size = [], 0
        for a in range(0, rows, chunk):
            for b in range(0, cols, chunk):
                bed = bed_near_sea(g, a, a + chunk, b, b + chunk)
                blob = pack_ice_chunk(g.mask[a : a + chunk, b : b + chunk], g.surface[a : a + chunk, b : b + chunk], bed)
                if blob is None:
                    continue
                (folder / f"{a // chunk}_{b // chunk}.icez").write_bytes(blob)
                written.append((a // chunk) * n_cols + b // chunk)
                size += len(blob)
        regions[name] = {
            "path": f"ice/{name}",
            "crs": g.crs,
            "proj": proj,
            "x0": g.x0, "y0": g.y0, "dx": g.dx, "dy": g.dy,
            "rows": rows, "cols": cols, "chunk": chunk,
            "fields": [{"name": "mask", "dtype": "u8"}, {"name": "surface", "dtype": "f16"}, {"name": "bed", "dtype": "f16"}],
            "chunks": written,
        }
        print(f"ice {name}: {len(written)} chunks of {chunk} cells, {size / 1e6:.1f} MB", flush=True)
    return regions


def cut_glaciers(out_dir: Path, shares) -> dict:
    """Writes every block of the glacier shares (earth_glaciers.Shares) under out_dir/ice/glaciers/ and
    returns index7.json's "glaciers"."""
    from earth_glaciers import CELLS

    folder = out_dir / "ice" / "glaciers"
    folder.mkdir(parents=True, exist_ok=True)
    keys = shares.block_keys()
    names = {f"{k // 360}_{k % 360}.icez": k for k in keys}
    size = 0
    for name, k in names.items():
        blob = gzip_piece(shares.window(k // 360 * CELLS, k // 360 * CELLS + CELLS - 1, k % 360 * CELLS, k % 360 * CELLS + CELLS - 1).tobytes())
        (folder / name).write_bytes(blob)
        size += len(blob)
    for old in folder.glob("*.icez"):
        if old.name not in names:
            old.unlink()
    print(f"glaciers: {len(keys)} blocks, {size / 1e6:.1f} MB", flush=True)
    return {"path": "ice/glaciers", "cells": CELLS, "blocks": keys}


def add_glaciers(out_dir: Path, glaciers: dict) -> dict:
    """Puts the glacier blocks into an existing out_dir/index7.json, and leaves the rest of it."""
    index = json.loads((out_dir / "index7.json").read_text())
    index["glaciers"] = glaciers
    write_index(out_dir, index)
    return index


def add_ice(out_dir: Path, regions: dict[str, dict], flags: set[tuple[int, int]]) -> dict:
    """Puts the ice regions and flags into out_dir/index7.json: every tile's `ice` from `flags`, and a
    tile flagged with no pieces of its own listed with none. Returns the whole index."""
    index_path = out_dir / "index7.json"
    old = json.loads(index_path.read_text()) if index_path.exists() else {}
    tiles = old.get("tiles", {})
    for entry in tiles.values():
        entry["ice"] = False
    for gi, gj in flags:
        tiles.setdefault(tile_id(gi, gj), {"pieces": []})["ice"] = True
    index = {"tiles": dict(sorted(tiles.items())), "ice": regions}
    if "climateGrid" in old:  # not recut here (add_climate_grid)
        index["climateGrid"] = old["climateGrid"]
    write_index(out_dir, index)
    return _index7(index)


def cut_pieces(
    out_dir: Path,
    lakes: dict[str, np.ndarray],
    rivers: dict[str, np.ndarray],
    read_band: BandReader,
    land_tiles: list[tuple[int, int]],
    has_ice: Callable[[int, int], bool],
    only: list[tuple[int, int]] | None = None,
) -> dict[str, dict]:
    """Writes the pieces and index7.json under out_dir. Returns the index's tiles."""
    out_dir.mkdir(parents=True, exist_ok=True)
    ring_tiles = items_by_tile(lakes["bbox"])
    reach_tiles = items_by_tile(rivers["bbox"])
    tiles = sorted({tuple(t) for t in land_tiles} | set(ring_tiles) | set(reach_tiles))
    if only is not None:
        wanted = {tuple(o) for o in only}
        for t in sorted(wanted - set(tiles)):
            print(f"warning: tile {t[0]},{t[1]} has no land, lake or river: nothing written", file=sys.stderr)
        tiles = [t for t in tiles if t in wanted]
    index: dict[str, dict] = {}
    sizes: dict[str, int] = {}
    for n, (gi, gj) in enumerate(tiles):
        tid = tile_id(gi, gj)
        blobs = {}
        if (gi, gj) in ring_tiles:
            blobs["lakes"] = pack_lakes(lakes, ring_tiles[(gi, gj)])
        if (gi, gj) in reach_tiles:
            blobs["rivers"] = pack_rivers(rivers, reach_tiles[(gi, gj)])
        climate = pack_climate(read_band, tile_lonlat_bounds(gi, gj))
        if climate is not None:
            blobs["climate"] = climate
        for kind, blob in blobs.items():
            packed = gzip_piece(blob)
            (out_dir / f"{tid}.{kind}.{PIECE_EXT}").write_bytes(packed)
            sizes[f"{tid}.{kind}.{PIECE_EXT}"] = len(packed)
        index[tid] = {"pieces": list(blobs), "ice": bool(has_ice(gi, gj))}
        if (n + 1) % 100 == 0:
            print(f"  {n + 1}/{len(tiles)} tiles", flush=True)
    index_path = out_dir / "index7.json"
    extra = {}
    if index_path.exists():
        old = json.loads(index_path.read_text())
        for key in ("ice", "climateGrid"):  # not recut here (add_ice, add_climate_grid)
            if key in old:
                extra[key] = old[key]
        # streams pieces are cut apart (cut_streams): keep the listing of those still on disk, for recut tiles
        # and, in a full cut, for tiles with nothing else too
        for tid, entry in old["tiles"].items():
            if "streams" not in entry["pieces"] or not (out_dir / f"{tid}.streams.{PIECE_EXT}").exists():
                continue
            if tid in index:
                index[tid]["pieces"] = [*index[tid]["pieces"], "streams"]
            elif only is None:
                index[tid] = {"pieces": ["streams"], "ice": bool(entry.get("ice", False))}
        if only is not None:
            index = {**old["tiles"], **index}
    write_index(out_dir, {"tiles": dict(sorted(index.items())), **extra})
    if sizes:
        big = max(sizes, key=sizes.get)
        print(f"{len(tiles)} tiles, {sum(sizes.values()) / 1e6:.1f} MB in {len(sizes)} pieces; largest {big} {sizes[big] / 1e6:.2f} MB")
    return index


def cut_streams(out_dir: Path, streams: dict[str, np.ndarray], only: list[tuple[int, int]] | None = None) -> dict[str, int]:
    """Writes <tid>.streams.binz (the rivers format, ids and down in the streams network) for every tile
    a stream's bbox touches, and lists "streams" in that tile's out_dir/index7.json entry (once: a tile
    with no entry gets {"pieces": ["streams"], "ice": false}). A full run (`only` None) also clears what an
    older streams network left: every other *.streams.binz in out_dir is deleted and "streams" is taken
    out of every other entry (an entry left with no pieces and no ice, made for its streams, goes). With
    `only`, tiles outside it are left as they are. Nothing else of the index or the folder changes.
    Returns each piece's file name and size."""
    index_path = out_dir / "index7.json"
    index = json.loads(index_path.read_text())
    tiles = index["tiles"]
    by_tile = items_by_tile(streams["bbox"])
    wanted = None if only is None else {tuple(o) for o in only}
    sizes: dict[str, int] = {}
    for t in sorted((wanted or set()) - set(by_tile)):
        print(f"warning: tile {t[0]},{t[1]} has no streams: nothing written", file=sys.stderr)
    for (gi, gj), reaches in sorted(by_tile.items()):
        if wanted is not None and (gi, gj) not in wanted:
            continue
        tid = tile_id(gi, gj)
        packed = gzip_piece(pack_rivers(streams, reaches))
        name = f"{tid}.streams.{PIECE_EXT}"
        (out_dir / name).write_bytes(packed)
        sizes[name] = len(packed)
        entry = tiles.setdefault(tid, {"pieces": [], "ice": False})
        if "streams" not in entry["pieces"]:
            entry["pieces"] = [*entry["pieces"], "streams"]
    if wanted is None:
        # Pieces of a tile that no longer has streams are indexed in an older network: the browser merges
        # streams by id, so one left behind would join wrong reaches
        for stale in sorted(out_dir.glob(f"*.streams.{PIECE_EXT}")):
            if stale.name not in sizes:
                stale.unlink()
                print(f"removed stale {stale.name}")
        for tid in [t for t, e in tiles.items() if "streams" in e["pieces"] and f"{t}.streams.{PIECE_EXT}" not in sizes]:
            entry = tiles[tid]
            entry["pieces"] = [p for p in entry["pieces"] if p != "streams"]
            if entry == {"pieces": [], "ice": False}:
                del tiles[tid]
    index["tiles"] = dict(sorted(tiles.items()))
    write_index(out_dir, index)
    if sizes:
        big = max(sizes, key=sizes.get)
        print(f"{len(sizes)} streams pieces, {sum(sizes.values()) / 1e6:.1f} MB; largest {big} {sizes[big] / 1e6:.2f} MB")
    return sizes


def climate_grid(cache_dir: Path) -> dict:
    """The CHELSA raster's grid, as index7.json's climateGrid (the three bands share it)."""
    import rasterio

    from earth_closeup import CHELSA_URL

    grids = []
    for _key, name in CLIMATE_BANDS:
        url = CHELSA_URL.format(name=name)
        local = cache_dir / "chelsa" / url.rsplit("/", 1)[1]
        with rasterio.open(str(local) if local.exists() else "/vsicurl/" + url) as ds:
            tr = ds.transform
            if tr.b != 0 or tr.d != 0 or tr.e >= 0:
                raise ValueError(f"CHELSA {name} is not a north-up grid: climate.js assumes one")
            grids.append({"west": float(tr.c), "north": float(tr.f), "dLon": float(tr.a), "dLat": float(-tr.e), "cols": ds.width, "rows": ds.height})
    if any(g != grids[0] for g in grids):
        raise ValueError(f"the CHELSA bands do not share a grid: {grids}")
    return grids[0]


def fill_climate(out_dir: Path, read_band: BandReader) -> list[str]:
    """Writes a climate piece for every tile of the grid whose index entry has none and where
    read_band has cells, and lists it in out_dir/index7.json (a new entry: no ice, as add_ice has
    already listed every tile with ice). Returns the tile ids written."""
    index_path = out_dir / "index7.json"
    index = json.loads(index_path.read_text())
    tiles = index["tiles"]
    added, size = [], 0
    for gj in range(GRID):
        for gi in range(GRID):
            tid = tile_id(gi, gj)
            if "climate" in tiles.get(tid, {}).get("pieces", []):
                continue
            blob = pack_climate(read_band, tile_lonlat_bounds(gi, gj))
            if blob is None:
                continue
            packed = gzip_piece(blob)
            (out_dir / f"{tid}.climate.{PIECE_EXT}").write_bytes(packed)
            entry = tiles.setdefault(tid, {"pieces": [], "ice": False})
            entry["pieces"] = [*entry["pieces"], "climate"]
            added.append(tid)
            size += len(packed)
    index["tiles"] = dict(sorted(tiles.items()))
    write_index(out_dir, index)
    print(f"climate filled in for {len(added)} more tiles, {size / 1e6:.1f} MB")
    return added


def add_climate_grid(out_dir: Path, grid: dict) -> dict:
    """Puts climateGrid into out_dir/index7.json. Returns the whole index."""
    index = json.loads((out_dir / "index7.json").read_text())
    index["climateGrid"] = grid
    write_index(out_dir, index)
    return _index7(index)


def _wrap_lons(lo0: int, lo1: int) -> list[int]:
    return list(range(lo0, lo1 + 1)) if lo0 <= lo1 else list(range(lo0, 180)) + list(range(-180, lo1 + 1))


def rect_floors(rects) -> list[tuple[int, int]]:
    """The (latFloor, lonFloor) of every tile in `rects`, sorted, each once."""
    out = {(la, lo) for la0, la1, lo0, lo1 in rects for la in range(la0, la1 + 1) for lo in _wrap_lons(lo0, lo1)}
    return sorted(out)


def floors_to_rects(floors) -> list[list[int]]:
    """Inclusive rectangles [lat0, lat1, lon0, lon1] covering exactly the (lat, lon) floors: a run of
    longitude floors (cyclic: 179 then -180 is one run, lon0 > lon1) per latitude floor, identical runs
    in consecutive latitude floors stacked."""
    rows: dict[int, set[int]] = {}
    for la, lo in floors:
        rows.setdefault(la, set()).add(lo)
    out: list[list[int]] = []
    for la in sorted(rows):
        los = rows[la]
        if len(los) == 360:
            runs = [(-180, 179)]
        else:
            runs = []
            for lo in sorted(l for l in los if (l - 1 if l > -180 else 179) not in los):  # run starts
                end = lo
                while (end + 1 if end < 179 else -180) in los:
                    end = end + 1 if end < 179 else -180
                runs.append((lo, end))
        for lo0, lo1 in runs:
            prev = next((r for r in out if r[1] == la - 1 and r[2] == lo0 and r[3] == lo1), None)
            if prev:
                prev[1] = la
            else:
                out.append([la, la, lo0, lo1])
    return out


# The number in a set's tile names (Copernicus_DSM_COG_<n>_...): index7.json's ground[which]["cog"],
# which the browser builds names from (never from the folder's name)
TILE_COG = {"30": 10, "90": 30}


def _tile_name(which: str, la: int, lo: int) -> str:
    import earth_dateline as edl

    return edl.copernicus_name(la, lo).replace("_COG_10_", f"_COG_{TILE_COG[which]}_")


def _index7(index: dict) -> dict:
    """The root index as written: the version, whichever of tiles, ice, glaciers and climateGrid `index` has, and
    always the ground sets and the depth index. Nothing else of `index` is carried."""
    import ground_pieces as gp  # imports this module, so not at the top

    numbers = {"chunk": gp.CHUNK, "quant": gp.QUANT_M, "offsetQ": gp.OFFSET_Q, "sea": gp.SEA_VALUE}
    return {
        "version": INDEX_VERSION,
        **{k: index[k] for k in ("tiles", "ice", "glaciers", "climateGrid") if k in index},
        "ground": {k: {"folder": f"{folder}/", "cog": TILE_COG[k], **numbers} for k, folder in sorted(gp.GROUND_FOLDERS.items())},
        "depth": {"index": "depth/index.json"},
    }


def write_index(out_dir: Path, index: dict) -> None:
    """Write out_dir/index7.json from `index` (see _index7). An index.json beside it, left by an older
    cut, is not read, written or removed. A first cut has no ice or climateGrid yet, and index7.json is
    then without them until add_ice and add_climate_grid add them: do not deploy it before."""
    (out_dir / "index7.json").write_text(json.dumps(_index7(index), separators=(",", ":")))


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", type=Path, default=REPO / "out" / "closeup_pieces")
    ap.add_argument("--tiles", nargs="*", help="only these tiles, each as gi,gj")
    ap.add_argument("--manifest", type=Path, default=REPO / "viewer" / "public" / "worlds" / "earth_manifest.json")
    ap.add_argument("--ice-only", action="store_true", help="recut only the ice chunks and flags into an existing index7.json")
    ap.add_argument("--ice-chunk", type=int, default=ICE_CHUNK, help="ice chunk side in cells")
    ap.add_argument("--climate-grid", action="store_true", help="write only the CHELSA grid into an existing index7.json")
    ap.add_argument("--climate-fill", action="store_true", help="write only the climate pieces of tiles without land into an existing index7.json")
    ap.add_argument("--glaciers", action="store_true", help="write only the glacier shares into an existing index7.json")
    ap.add_argument("--streams", action="store_true", help="write only the streams pieces into an existing index7.json")
    args = ap.parse_args(argv)
    if args.streams:
        from earth_hydro import load_streams

        only = [tuple(int(x) for x in s.split(",")) for s in args.tiles] if args.tiles else None
        cut_streams(args.out, load_streams(), only)
        return
    if args.glaciers:
        from earth_glaciers import load_shares

        add_glaciers(args.out, cut_glaciers(args.out, load_shares()))
        return
    if args.climate_fill:
        from earth_closeup import CACHE_DIR

        fill_climate(args.out, chelsa_band_reader(CACHE_DIR))
        return
    if args.climate_grid:
        from earth_closeup import CACHE_DIR

        print(add_climate_grid(args.out, climate_grid(CACHE_DIR))["climateGrid"])
        return

    import earth_ice

    grids = earth_ice.load_grids()
    flags = ice_tile_flags(grids)
    print(f"{len(flags)} tiles may read BedMachine", flush=True)
    if not args.ice_only:
        from earth_closeup import CACHE_DIR
        from earth_hydro import load_lakes, load_rivers

        land = [tuple(t) for t in json.loads(args.manifest.read_text())["tiles"]]
        only = [tuple(int(x) for x in s.split(",")) for s in args.tiles] if args.tiles else None
        cut_pieces(args.out, load_lakes(), load_rivers(), chelsa_band_reader(CACHE_DIR), land, lambda gi, gj: (gi, gj) in flags, only)
    add_ice(args.out, cut_ice(args.out, grids, args.ice_chunk), flags)
    if not args.ice_only:
        add_climate_grid(args.out, climate_grid(CACHE_DIR))
        if not args.tiles:
            fill_climate(args.out, chelsa_band_reader(CACHE_DIR))


if __name__ == "__main__":
    main()
