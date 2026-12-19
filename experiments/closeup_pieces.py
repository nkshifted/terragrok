"""Cut the Earth close-up bake's local sources into per-Earth-tile pieces a browser can fetch.

The Python bake (earth_closeup.py) reads ~15 GB of local files: HydroLAKES, HydroRIVERS (through
earth_hydro.load_lakes / load_rivers) and CHELSA (earth_closeup.read_climate). A player's browser
cannot, so each Earth tile gets its own small files, served from R2 and merged by
viewer/src/closeupBake/pieces.js.

    uv run --extra diffusion python experiments/closeup_pieces.py --out out/closeup_pieces [--tiles gi,gj ...]

For every Earth tile with land (the baked tiles of earth_manifest.json) or a lake or river reach,
this writes <tileId>.lakes.binz, .rivers.binz and .climate.binz (a piece with nothing in it is not
written), the BedMachine ice grids as chunks (below), and one index.json:

    {"version": 6,
     "tiles": {<tileId>: {"pieces": ["lakes", "rivers", "climate"], "ice": bool}},
     "ice": {<region>: {...the chunk grid, below...}},
     "climateGrid": {"west", "north", "dLon", "dLat", "cols", "rows"},
     "defects": [[west, south, east, north], ...], "copernicus": {...the chunk sets, below...},   (after --copernicus)
     "dry": {"piece": "dry.binz", "size": <SIZE>, "version": <VERSION>}}   (earth_ocean's dry basins)

`climateGrid` is the CHELSA raster's own grid (its transform's corner and cell size, and its size):
read_climate's window is clipped to it by rasterio, which keeps the window's unclipped corner as its
transform, so a reader needs the raster's edges to read as Python does (the top edge, 83.99986 N,
and the -180 / +180 join). --climate-grid writes only this key into an existing index.

`dry` is earth_ocean's dry-basin field (ground below sea level the sea cannot reach), the whole
planet in one piece (cut_dry; --dry alone): uint32 count, then count uint16 rows, count uint16
columns and count uint8 weights (0..255) of the cells of its SIZE x SIZE Mercator grid that lie in
or beside a dry basin, little-endian, sorted by row. A reader without it bakes as before the key.

index7.json is the root index of the next site version, written beside index.json (which stays
version 6 for the live site) from it every time index.json is written (write_index; --index7 alone
rewrites it from the existing index.json):

    {"version": 7, "tiles": ..., "ice": ..., "climateGrid": ...,        (copied from index.json)
     "ground": {"30": {"folder": "ground30/", "cog": 10, "chunk", "quant", "offsetQ", "sea"}, "90": {"folder": "ground90/", "cog": 30, ...}},
     "depth": {"index": "depth/index.json"}}

No defects, copernicus or dry. `cog` is the number in the set's tile names (Copernicus_DSM_COG_<cog>_...,
TILE_COG). The four other ground numbers are ground_pieces' CHUNK, QUANT_M, OFFSET_Q and SEA_VALUE. The browser never fetches a ground set's index.json (8 MB and more); it fetches one tile's
<folder>.entries/<tile name>.json ({"shape", "transform", "chunks", "bytes"}, or {"missing": true}).

`pieces` lists the files that exist. Climate pieces are also written for tiles with no land, lake
or river wherever CHELSA has cells (fill_climate; --climate-fill alone): read_climate reads CHELSA
over sea as over land, and a close-up's window reaches tiles with no land in them. `ice` is true where the tile's ground may read BedMachine
(earth_ice.ice_at cover > 0 is possible there): the bounding rectangle, in the grid's projection, of
the cells a read inside the tile can weight holds a cell with a surface (checked on 16 x 16 cell
blocks, so it errs only towards marking). A tile with ice and nothing else is listed with no pieces.
With --tiles, only those tiles are (re)written and merged into an existing index.json; --ice-only
recuts the ice chunks and flags into an existing index and leaves the tile pieces alone; --dateline
cuts only the strip's Copernicus tiles below into an existing index.

Copernicus chunks (--copernicus 30|90, and --dateline for the strip alone). Map tiles and close-ups
read Copernicus DEM instead of AWS Terrarium north of 60 N and inside the bad boxes (earth_copernicus),
and near 180 degrees (earth_dateline). A browser cannot read the Copernicus buckets (no CORS), so
the 1 x 1 degree tiles are cut into square chunks served from R2, and a bake fetches the chunks
holding the rows and columns it reads. Two sets, each its own folder and sub-index:

  "30"  copernicus/index.json    GLO-30 (earth_dateline.copernicus_tile, its cache and `.missing` markers)
  "90"  copernicus90/index.json  GLO-90 (earth_copernicus.copernicus90_tile), the coarse reads

index.json (version 6) points at them, and lists the bad boxes the sets were cut for:

    "defects": [[west, south, east, north], ...]            (earth_copernicus.load_boxes(), in file order)
    "copernicus": {"30": {"index": "copernicus/index.json"}, "90": {"index": "copernicus90/index.json"}}

(version 5 had "dateline": {"index", "tiles"}: that key is gone, its tiles are in the "30" set.)
Each sub-index:

    {"chunk": 256, "asked": [[latFloor0, latFloor1, lonFloor0, lonFloor1], ...],
     "tiles": {<name>: {"shape": [h, w], "transform": [a, b, c, d, e, f],
                        "dtype": "f32" | "i16", "chunks": [k, ...], "bytes": [size of chunk k's file, ...]}}}

`asked` lists the 1 x 1 degree tiles that were looked for, as inclusive rectangles of floors (a
rectangle with lonFloor0 > lonFloor1 wraps through 179 and -180). A tile in `asked` and not in `tiles`
does not exist (a 404, open ocean: read as None, adding nothing). A tile outside `asked` was not
looked for, and a reader must not take it as ocean. `name` is earth_dateline.copernicus_name (GLO-30:
...COG_10...) or the same with COG_30 (GLO-90, as in the bucket). `transform` is the tile's rasterio
Affine (the six numbers, exact). A listed tile has every chunk k = chunkRow * ceil(w / chunk) +
chunkCol not in "chunks" equal to zero in every pixel (such chunks are not written).

What is asked (asked_rects), from the tiles whose area the bake's weight can reach:
  north  latitude floors 59..85 (the ramp starts at 59.5 N; the map stops at 85.06 N), every longitude
         floor -180..179; in both sets;
  boxes  every floor each bad box plus its BOX_BLEND_DEG blend touches; in both sets; in "90" also
         what earth_copernicus.FAKE_TEST_REACH_DEG beyond that touches (the sea's fake-land rim);
  strip  latitude floors -86..85 at DATELINE_LON_FLOORS (178, 179, -180, -179: all the dateline blend
         can reach); the "30" set only.
A tile name appears once per set. dtype follows the tile's longitude floor: in the "30" set a tile at
a strip longitude floor is f32, every other tile i16; the "90" set holds only i16.

  <folder>/<name>/<chunkRow>_<chunkCol>.binz   gzip (level 9, no timestamp) of the chunk's h x w pixels
                 (`chunk`, smaller in the last row and column of chunks), row-major, split into byte
                 planes: byte 0 of every pixel, then byte 1 (then 2 and 3 for f32).
    f32  the pixels as float32 little-endian, exactly as earth_dateline reads them (nodata 0). Cut as
         before: the strip reader reads these raw.
    i16  round(h / QUANT_M) as int16 little-endian (QUANT_M = 0.25 m), of heights already quantised
         by earth_copernicus.quantised, so height = int16 * QUANT_M exactly (the packer refuses what
         would not round-trip, or leave int16). All-zero chunks are not written.
  A reader of the new areas quantises an f32 tile with QUANT_M, half to even, as earth_copernicus.quantised
  does: float32(round(h / QUANT_M) * QUANT_M), because the strip reads raw GLO-30 and the new areas
  read quantised GLO-30, and where a strip tile is also a north tile only the f32 form exists.

Cutting (cut_copernicus) is resumable: each tile's entry is written to <folder>/.entries/<name>.json
as soon as its chunks are (a tile that does not exist gets {"missing": true}), tiles with an entry are
skipped (unless --force; --drop-source still deletes their GeoTIFFs), and the sub-index is merged from
ALL the entries in the folder at the end, so batches (--floors) and --dateline after a full cut add up:
`asked` is every tile looked for so far (a tile with no entry is incomplete: its folder is recut).
cut_copernicus sets index.json's version to 6 (it refuses an index below 5: no climateGrid) and is the
only writer of "defects"; the other writers keep it. It
stops with a message when free disk falls below MIN_FREE_BYTES (15 GB; checked between tiles).
--drop-source deletes each GLO-30 GeoTIFF once its chunks are written, except tiles at the strip's
longitude floors; it never touches the 90m cache. --floors LAT0,LAT1,LON0,LON1 (inclusive, repeatable)
cuts only the asked tiles inside it, and then `asked` lists only the floors cut so far (a reader
would take any other asked tile as ocean). Files are written under --out only.

Ice chunks. earth_ice reads BedMachine by position (a cubic B-spline over the 4 x 4 cells around a
point, no prefilter), not by tile, so each grid (Greenland EPSG:3413, Antarctica EPSG:3031) is cut in
its own projection into square chunks of `chunk` x `chunk` cells, and a bake fetches only the chunks
holding the cells its window's points weight. index.json "ice" holds per region:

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
import os
import re
import shutil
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
INDEX_VERSION = 6  # 3: tile pieces gzipped as .binz; 4: the dateline's Copernicus chunks; 5: climateGrid; 6: defects and copernicus sets (no dateline)
COPERNICUS_CHUNK = 256  # pixels: see the task 11 report for the size against fetch trade-off
# The Copernicus tile columns earth_dateline's blend can read: the strip plus the blend reaches
# 180 - STRIP_DEG - BLEND_DEG = 178.49 degrees, and a box's half width plus TILE_SLACK_DEG is < 0.02
DATELINE_LON_FLOORS = (178, 179, -180, -179)
DATELINE_LAT_FLOORS = (-86, 85)  # a close-up's window stays within +-85.06 degrees
NORTH_LAT_FLOORS = (59, 85)  # the weight ramp starts at 59.5 N; the map stops at 85.06 N
MIN_FREE_BYTES = 15 * 10**9  # a Copernicus cut stops below this much free disk
WINDOW_M, WINDOW_PX = 400_000.0, 2047  # the widest close-up window and its size: a box's reach past its blend
COPERNICUS_FOLDERS = {"30": "copernicus", "90": "copernicus90"}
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
    """Writes every region's chunks under out_dir/ice/<region>/ and returns index.json's "ice"."""
    from rasterio.crs import CRS

    import earth_ice

    grids = earth_ice.load_grids() if grids is None else grids
    regions: dict[str, dict] = {}
    for name, k, proj in ICE_REGIONS:
        g = grids[k]
        want = f"+proj=stere +lat_0={proj['lat0']} +lat_ts={proj['latTs']} +lon_0={proj['lon0']} +x_0=0 +y_0=0 +datum=WGS84"
        if not CRS.from_string(g.crs).to_proj4().startswith(want):
            raise ValueError(f"{g.crs} is not {want}: ice.js projects with these parameters")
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


def add_ice(out_dir: Path, regions: dict[str, dict], flags: set[tuple[int, int]]) -> dict:
    """Puts the ice regions and flags into out_dir/index.json: every tile's `ice` from `flags`, and a
    tile flagged with no pieces of its own listed with none. Returns the whole index."""
    index_path = out_dir / "index.json"
    tiles = json.loads(index_path.read_text())["tiles"] if index_path.exists() else {}
    for entry in tiles.values():
        entry["ice"] = False
    for gi, gj in flags:
        tiles.setdefault(tile_id(gi, gj), {"pieces": []})["ice"] = True
    old = json.loads(index_path.read_text()) if index_path.exists() else {}
    version = old.get("version", INDEX_VERSION)  # --ice-only keeps the tile pieces' version
    index = {"version": version, "tiles": dict(sorted(tiles.items())), "ice": regions}
    for key in ("climateGrid", "defects", "copernicus", "dry"):  # not recut here (add_climate_grid, cut_copernicus, cut_dry)
        if key in old:
            index[key] = old[key]
    write_index(out_dir, index)
    return index


def cut_pieces(
    out_dir: Path,
    lakes: dict[str, np.ndarray],
    rivers: dict[str, np.ndarray],
    read_band: BandReader,
    land_tiles: list[tuple[int, int]],
    has_ice: Callable[[int, int], bool],
    only: list[tuple[int, int]] | None = None,
) -> dict[str, dict]:
    """Writes the pieces and index.json under out_dir. Returns the index's tiles."""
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
    index_path = out_dir / "index.json"
    extra = {}
    if index_path.exists():
        old = json.loads(index_path.read_text())
        for key in ("ice", "climateGrid", "defects", "copernicus", "dry"):  # not recut here (add_ice, add_climate_grid, cut_copernicus, cut_dry)
            if key in old:
                extra[key] = old[key]
        if only is not None:
            index = {**old["tiles"], **index}
    write_index(out_dir, {"version": INDEX_VERSION, "tiles": dict(sorted(index.items())), **extra})
    if sizes:
        big = max(sizes, key=sizes.get)
        print(f"{len(tiles)} tiles, {sum(sizes.values()) / 1e6:.1f} MB in {len(sizes)} pieces; largest {big} {sizes[big] / 1e6:.2f} MB")
    return index


def climate_grid(cache_dir: Path) -> dict:
    """The CHELSA raster's grid, as index.json's climateGrid (the three bands share it)."""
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
    read_band has cells, and lists it in out_dir/index.json (a new entry: no ice, as add_ice has
    already listed every tile with ice). Returns the tile ids written."""
    index_path = out_dir / "index.json"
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
    """Puts climateGrid into out_dir/index.json (version 3 or later: .binz pieces) and makes it
    version INDEX_VERSION. Returns the whole index."""
    index_path = out_dir / "index.json"
    index = json.loads(index_path.read_text())
    if index.get("version", 0) < 3:
        raise ValueError(f"index.json is version {index.get('version')}: cut the pieces again first")
    index["climateGrid"] = grid
    index["version"] = INDEX_VERSION
    write_index(out_dir, index)
    return index


def pack_copernicus_chunk(block: np.ndarray) -> bytes | None:
    """One Copernicus chunk's file (see the docstring), or None when every pixel is +0.0."""
    a = np.ascontiguousarray(block, dtype="<f4")
    if not a.view(np.uint32).any():
        return None
    return gzip_piece(np.ascontiguousarray(a.reshape(-1).view(np.uint8).reshape(-1, 4).T).tobytes())


def pack_copernicus_chunk_i16(block: np.ndarray) -> bytes | None:
    """One i16 Copernicus chunk's file (see the docstring), or None when every pixel is zero.
    `block` is quantised heights; ValueError where round(h / QUANT_M) * QUANT_M would not give h back
    exactly or the integer leaves int16."""
    import earth_copernicus as ec

    a = np.asarray(block, dtype=np.float32)
    k = np.round(a.astype(np.float64) / ec.QUANT_M)
    if not (np.abs(k) <= 32767).all() or not (np.float32(k * ec.QUANT_M) == a).all():  # also refuses NaN
        raise ValueError("a height is not a multiple of QUANT_M within int16")
    if not k.any():
        return None
    i = np.ascontiguousarray(k.astype("<i2"))
    return gzip_piece(np.ascontiguousarray(i.reshape(-1).view(np.uint8).reshape(-1, 2).T).tobytes())


def _wrap_lons(lo0: int, lo1: int) -> list[int]:
    return list(range(lo0, lo1 + 1)) if lo0 <= lo1 else list(range(lo0, 180)) + list(range(-180, lo1 + 1))


def _wrap_floor(lon: float) -> int:
    return int(np.floor(lon + 180.0) % 360) - 180


def asked_rects(which: str, boxes=None) -> list[list[int]]:
    """The 1 x 1 degree tiles set `which` ("30" or "90") asks for, as [latFloor0, latFloor1, lonFloor0,
    lonFloor1] (inclusive, lonFloor0 > lonFloor1 wraps): north, one rectangle per bad box (the box plus
    its BOX_BLEND_DEG), and for "30" the strip."""
    import earth_copernicus as ec

    boxes = ec.load_boxes() if boxes is None else boxes
    rects = [[NORTH_LAT_FLOORS[0], NORTH_LAT_FLOORS[1], -180, 179]]
    import earth_dateline as edl

    # the widest half footprint a bake uses (400 km over 2047 px, as the dateline's reach) plus the tile slack
    half_lat = WINDOW_M / WINDOW_PX / 2.0 / edl.M_PER_DEG + edl.TILE_SLACK_DEG
    for west, south, east, north in boxes:
        d = ec.BOX_BLEND_DEG + half_lat
        d_lon = ec.BOX_BLEND_DEG + (half_lat - edl.TILE_SLACK_DEG) / np.cos(np.radians(min(max(abs(south), abs(north)), 85.06))) + edl.TILE_SLACK_DEG
        if which == "90":  # the sea's fake-land rim reads GLO-90 a few zoom-6 pixels further (earth_copernicus.area_sea)
            d, d_lon = d + ec.FAKE_TEST_REACH_DEG, d_lon + ec.FAKE_TEST_REACH_DEG
        rects.append([max(int(np.floor(south - d)), -90), min(int(np.floor(north + d)), 89), _wrap_floor(west - d_lon), _wrap_floor(east + d_lon)])
    if which == "30":
        rects.append([DATELINE_LAT_FLOORS[0], DATELINE_LAT_FLOORS[1], DATELINE_LON_FLOORS[0], DATELINE_LON_FLOORS[-1]])
    elif which != "90":
        raise ValueError(f"unknown set {which!r}")
    return rects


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


def restrict_rects(rects, floors) -> list[list[int]]:
    """The tiles of `rects` inside any of the (lat0, lat1, lon0, lon1) `floors`, as rectangles."""
    return floors_to_rects(set(rect_floors(rects)) & set(rect_floors([list(f) for f in floors])))


def defects_list() -> list[list[float]]:
    import earth_copernicus as ec

    return [list(b) for b in ec.load_boxes()]


# The number in a set's tile names (Copernicus_DSM_COG_<n>_...): index7.json's ground[which]["cog"],
# which the browser builds names from (never from the folder's name)
TILE_COG = {"30": 10, "90": 30}


def _tile_name(which: str, la: int, lo: int) -> str:
    import earth_dateline as edl

    return edl.copernicus_name(la, lo).replace("_COG_10_", f"_COG_{TILE_COG[which]}_")


def _cut_tile(folder: Path, name: str, heights: np.ndarray, tr, dtype: str, chunk: int) -> dict:
    tile_dir = folder / name
    if tile_dir.exists():
        shutil.rmtree(tile_dir)
    tile_dir.mkdir()
    pack = pack_copernicus_chunk if dtype == "f32" else pack_copernicus_chunk_i16
    h, w = heights.shape
    n_cols = -(-w // chunk)
    keys, sizes = [], []
    for a in range(0, h, chunk):
        for b in range(0, w, chunk):
            blob = pack(heights[a : a + chunk, b : b + chunk])
            if blob is None:
                continue
            (tile_dir / f"{a // chunk}_{b // chunk}.{PIECE_EXT}").write_bytes(blob)
            keys.append((a // chunk) * n_cols + b // chunk)
            sizes.append(len(blob))
    return {"shape": [h, w], "transform": [float(x) for x in list(tr)[:6]], "dtype": dtype, "chunks": keys, "bytes": sizes}


def cut_copernicus(
    out_dir: Path,
    which: str,
    rects,
    tile_reader=None,
    drop_source: bool = False,
    chunk: int = COPERNICUS_CHUNK,
    force: bool = False,
    floors=None,
) -> dict:
    """Cuts the tiles in `rects` into set `which` ("30" or "90"; see the docstring) under
    out_dir/copernicus[90]/, writes its index.json, and points out_dir/index.json at it (with the
    defects). `tile_reader(lat_floor, lon_floor)` is GLO-30 (earth_dateline.copernicus_tile) or GLO-90
    (earth_copernicus.copernicus90_tile) by default, as the set says. Resumable (see the docstring);
    `floors` limits the cut and `asked`. Returns the sub-index's contents."""
    import earth_copernicus as ec
    import earth_dateline as edl

    if which not in COPERNICUS_FOLDERS:
        raise ValueError(f"unknown set {which!r}")
    rects = [list(r) for r in rects]
    if floors is not None:
        rects = restrict_rects(rects, floors)
    index_path = out_dir / "index.json"
    index = json.loads(index_path.read_text()) if index_path.exists() else {"tiles": {}}
    if index.get("version", INDEX_VERSION) < 5:
        raise ValueError(f"index.json is version {index.get('version')}: cut the pieces again first (version 5 or later has climateGrid)")
    reader = tile_reader or (edl.copernicus_tile if which == "30" else ec.copernicus90_tile)
    quant = ec.quantised(reader)
    folder = out_dir / COPERNICUS_FOLDERS[which]
    entries = folder / ".entries"
    entries.mkdir(parents=True, exist_ok=True)
    todo = rect_floors(rects)
    size, cut_n, done_n = 0, 0, 0
    for n, (la, lo) in enumerate(todo):
        name = _tile_name(which, la, lo)
        entry_path = entries / f"{name}.json"
        strip = which == "30" and lo in DATELINE_LON_FLOORS
        drop = drop_source and which == "30" and not strip
        if entry_path.exists() and not force:
            done_n += 1
            if drop:
                (edl.COPERNICUS_DIR / f"{edl.copernicus_name(la, lo)}.tif").unlink(missing_ok=True)
            continue
        free = shutil.disk_usage(out_dir).free
        if free < MIN_FREE_BYTES:
            raise SystemExit(f"stopping: {free / 1e9:.1f} GB free is under 15 GB; make room and run again (the cut resumes), {done_n + cut_n}/{len(todo)} tiles done")
        got = (reader if strip else quant)(la, lo)
        if got is None:
            entry = {"missing": True}  # open ocean (cached as .missing by the reader): looked for, not there
        else:
            heights, tr = got
            entry = _cut_tile(folder, name, heights, tr, "f32" if strip else "i16", chunk)
            size += sum(entry["bytes"])
            print(f"  [{n + 1}/{len(todo)}] {name}: {len(entry['chunks'])} chunks, {sum(entry['bytes']) / 1e6:.1f} MB; total {size / 1e6:.0f} MB, {shutil.disk_usage(out_dir).free / 1e9:.0f} GB free", flush=True)
        tmp = entry_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(entry, separators=(",", ":")))
        os.replace(tmp, entry_path)
        cut_n += 1
        if drop:
            (edl.COPERNICUS_DIR / f"{edl.copernicus_name(la, lo)}.tif").unlink(missing_ok=True)
    # the sub-index is every entry in the folder, so batches (--floors, --dateline after a full cut) add up
    asked_floors, tiles = [], {}
    for path in sorted(entries.glob("*.json")):
        m = re.search(r"_(N|S)(\d+)_00_(E|W)(\d+)_00_DEM", path.stem)
        la = int(m.group(2)) * (1 if m.group(1) == "N" else -1)
        lo = int(m.group(4)) * (1 if m.group(3) == "E" else -1)
        asked_floors.append((la, lo))
        entry = json.loads(path.read_text())
        if not entry.get("missing"):
            tiles[path.stem] = entry
    sub = {"chunk": chunk, "asked": floors_to_rects(asked_floors), "tiles": tiles}
    if which == "30":  # what version 5 wrote and its strip reader needs: old site code keeps working against this index
        sub = {"chunk": chunk, "lonFloors": list(DATELINE_LON_FLOORS), "latFloors": list(DATELINE_LAT_FLOORS), **sub}
    (folder / "index.json").write_text(json.dumps(sub, separators=(",", ":")))
    index["version"] = INDEX_VERSION  # an older index keeps its pieces, but its layout is now this one
    index.pop("dateline", None)
    index["defects"] = defects_list()
    index.setdefault("copernicus", {})[which] = {"index": f"{COPERNICUS_FOLDERS[which]}/index.json"}
    write_index(out_dir, index)
    print(f"copernicus {which}: {len(tiles)} tiles of {len(asked_floors)} asked ({cut_n} done now), {sum(sum(t['bytes']) for t in tiles.values()) / 1e6:.1f} MB")
    return sub


def cut_dateline(out_dir: Path, tile_reader=None, chunk: int = COPERNICUS_CHUNK) -> dict:
    """The strip's tiles alone (f32, as always) into the "30" set. Returns copernicus/index.json's contents."""
    rects = [[DATELINE_LAT_FLOORS[0], DATELINE_LAT_FLOORS[1], DATELINE_LON_FLOORS[0], DATELINE_LON_FLOORS[-1]]]
    return cut_copernicus(out_dir, "30", rects, tile_reader, chunk=chunk)


def pack_dry(field: dict) -> bytes:
    """earth_ocean's dry-basin cells as the `dry` piece (see the module docstring)."""
    rows, cols, weight = (np.asarray(field[k]) for k in ("rows", "cols", "weight"))
    head = np.array([len(weight)], dtype="<u4").tobytes()
    return gzip_piece(head + rows.astype("<u2").tobytes() + cols.astype("<u2").tobytes() + weight.astype(np.uint8).tobytes())


def cut_dry(out_dir: Path) -> dict:
    """Write dry.binz and its `dry` key into an existing index."""
    import earth_ocean

    field = earth_ocean.load()
    blob = pack_dry(field)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / f"dry.{PIECE_EXT}").write_bytes(blob)
    index_path = out_dir / "index.json"
    index = json.loads(index_path.read_text()) if index_path.exists() else {"tiles": {}}
    index.setdefault("version", INDEX_VERSION)
    index["dry"] = {"piece": f"dry.{PIECE_EXT}", "size": int(earth_ocean.SIZE), "version": int(earth_ocean.VERSION)}
    write_index(out_dir, index)
    print(f"dry basins: {len(field['weight'])} cells, {len(blob) / 1e3:.0f} KB")
    return index["dry"]


INDEX7_FROM = ("tiles", "ice", "climateGrid")  # the keys index7.json copies from index.json


def write_index(out_dir: Path, index: dict) -> None:
    """Write out_dir/index.json, and index7.json beside it from the same contents, so index7 can never
    lag a recut. An index without all of INDEX7_FROM (a first cut, before add_ice and add_climate_grid)
    cannot make one: a stale index7.json is then removed rather than left to be deployed."""
    (out_dir / "index.json").write_text(json.dumps(index, separators=(",", ":")))
    if all(k in index for k in INDEX7_FROM):
        _write_index7(out_dir, index)
    elif (out_dir / "index7.json").exists():
        (out_dir / "index7.json").unlink()
        print("index7.json removed: index.json has no ice or climateGrid yet; it is written again once it has", flush=True)


def _write_index7(out_dir: Path, old: dict) -> dict:
    import ground_pieces as gp  # imports this module, so not at the top

    numbers = {"chunk": gp.CHUNK, "quant": gp.QUANT_M, "offsetQ": gp.OFFSET_Q, "sea": gp.SEA_VALUE}
    index = {
        "version": 7,
        **{k: old[k] for k in INDEX7_FROM},
        "ground": {k: {"folder": f"{folder}/", "cog": TILE_COG[k], **numbers} for k, folder in sorted(gp.GROUND_FOLDERS.items())},
        "depth": {"index": "depth/index.json"},
    }
    (out_dir / "index7.json").write_text(json.dumps(index, separators=(",", ":")))
    return index


def write_index7(out_dir: Path) -> dict:
    """Write out_dir/index7.json from index.json (see the docstring) and return it. Every writer of
    index.json (write_index) already does this; --index7 alone redoes it."""
    return _write_index7(out_dir, json.loads((out_dir / "index.json").read_text()))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", type=Path, default=REPO / "out" / "closeup_pieces")
    ap.add_argument("--tiles", nargs="*", help="only these tiles, each as gi,gj")
    ap.add_argument("--manifest", type=Path, default=REPO / "viewer" / "public" / "worlds" / "earth_manifest.json")
    ap.add_argument("--ice-only", action="store_true", help="recut only the ice chunks and flags into an existing index")
    ap.add_argument("--ice-chunk", type=int, default=ICE_CHUNK, help="ice chunk side in cells")
    ap.add_argument("--dateline", action="store_true", help="cut only the Copernicus tiles near 180 degrees into an existing index")
    ap.add_argument("--copernicus", choices=("30", "90"), help="cut the north's and the bad boxes' Copernicus chunks (and for 30 the strip) into --out")
    ap.add_argument("--drop-source", action="store_true", help="with --copernicus 30: delete each GLO-30 GeoTIFF once cut, except the strip's tiles")
    ap.add_argument("--force", action="store_true", help="with --copernicus: recut tiles already cut")
    ap.add_argument("--index-only", action="store_true", help="with --copernicus: cut nothing, only rewrite the sub-index from the existing .entries")
    ap.add_argument("--floors", action="append", metavar="LAT0,LAT1,LON0,LON1", help="with --copernicus: only the asked tiles inside these floors (inclusive; repeatable)")
    ap.add_argument("--climate-grid", action="store_true", help="write only the CHELSA grid into an existing index")
    ap.add_argument("--climate-fill", action="store_true", help="write only the climate pieces of tiles without land into an existing index")
    ap.add_argument("--dry", action="store_true", help="write only the dry-basin piece into an existing index")
    ap.add_argument("--index7", action="store_true", help="write only index7.json (the next site version's root index) from the existing index.json")
    args = ap.parse_args()
    if args.index7:
        write_index7(args.out)
        return
    if args.dry:
        cut_dry(args.out)
        return
    if args.copernicus:
        floors = [tuple(int(x) for x in f.split(",")) for f in args.floors] if args.floors else None
        cut_copernicus(args.out, args.copernicus, [] if args.index_only else asked_rects(args.copernicus), drop_source=args.drop_source, force=args.force, floors=floors)
        return
    if args.dateline:
        cut_dateline(args.out)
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
        cut_dry(args.out)


if __name__ == "__main__":
    main()
