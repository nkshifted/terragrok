"""Cut the Earth close-up bake's local sources into per-Earth-tile pieces a browser can fetch.

The Python bake (earth_closeup.py) reads ~15 GB of local files: HydroLAKES, HydroRIVERS (through
earth_hydro.load_lakes / load_rivers) and CHELSA (earth_closeup.read_climate). A player's browser
cannot, so each Earth tile gets its own small files, served from R2 and merged by
viewer/src/closeupBake/pieces.js.

    uv run --extra diffusion python experiments/closeup_pieces.py --out out/closeup_pieces [--tiles gi,gj ...]

For every Earth tile with land (the baked tiles of earth_manifest.json) or a lake or river reach,
this writes <tileId>.lakes.bin, .rivers.bin and .climate.bin (a piece with nothing in it is not
written), and one index.json:

    {"version": 1, "tiles": {<tileId>: {"pieces": ["lakes", "rivers", "climate"], "ice": bool}}}

`pieces` lists the files that exist. `ice` is true where BedMachine gives any cover over the tile:
those tiles need ice pieces, which a later task adds. It is sampled on a 64 x 64 grid per tile
(samples 4-8 km apart), so a patch of ice smaller than that, lying between samples, can be
missed. With --tiles, only those tiles are (re)written and merged into an existing index.json.

Piece formats (all little-endian; every array starts on a multiple of its element size):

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
ICE_SAMPLES = 64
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
        if win.col_off >= ds.width or win.row_off >= ds.height:
            return None
        win = win.intersection(Window(0, 0, ds.width, ds.height))  # the 180 degree join is not wrapped here
        if win.width < 1 or win.height < 1:
            return None
        tr = ds.window_transform(win)
        return ds.read(1, window=win), tr.c, tr.f, tr.a, -tr.e, float(ds.scales[0]), float(ds.offsets[0])

    return read_band


def ice_flag_reader() -> Callable[[int, int], bool]:
    """True where BedMachine has any cover on a coarse grid of the tile."""
    import earth_ice

    grids = earth_ice.load_grids()

    def has_ice(gi: int, gj: int) -> bool:
        u = (gi + (np.arange(ICE_SAMPLES) + 0.5) / ICE_SAMPLES) / GRID
        v = (gj + (np.arange(ICE_SAMPLES) + 0.5) / ICE_SAMPLES) / GRID
        return earth_ice.ice_at(u, v, grids) is not None

    return has_ice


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
            (out_dir / f"{tid}.{kind}.bin").write_bytes(blob)
            sizes[f"{tid}.{kind}.bin"] = len(blob)
        index[tid] = {"pieces": list(blobs), "ice": bool(has_ice(gi, gj))}
        if (n + 1) % 100 == 0:
            print(f"  {n + 1}/{len(tiles)} tiles", flush=True)
    index_path = out_dir / "index.json"
    if only is not None and index_path.exists():
        index = {**json.loads(index_path.read_text())["tiles"], **index}
    index_path.write_text(json.dumps({"version": 1, "tiles": dict(sorted(index.items()))}, separators=(",", ":")))
    if sizes:
        big = max(sizes, key=sizes.get)
        print(f"{len(tiles)} tiles, {sum(sizes.values()) / 1e6:.1f} MB in {len(sizes)} pieces; largest {big} {sizes[big] / 1e6:.2f} MB")
    return index


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", type=Path, default=REPO / "out" / "closeup_pieces")
    ap.add_argument("--tiles", nargs="*", help="only these tiles, each as gi,gj")
    ap.add_argument("--manifest", type=Path, default=REPO / "viewer" / "public" / "worlds" / "earth_manifest.json")
    args = ap.parse_args()

    from earth_closeup import CACHE_DIR
    from earth_hydro import load_lakes, load_rivers

    land = [tuple(t) for t in json.loads(args.manifest.read_text())["tiles"]]
    only = [tuple(int(x) for x in s.split(",")) for s in args.tiles] if args.tiles else None
    cut_pieces(args.out, load_lakes(), load_rivers(), chelsa_band_reader(CACHE_DIR), land, ice_flag_reader(), only)


if __name__ == "__main__":
    main()
