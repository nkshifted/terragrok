import json
import struct
import sys
from pathlib import Path

import numpy as np
import pytest
from gzip import decompress as gunzip

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import closeup_pieces as cp  # noqa: E402
import earth_copernicus  # noqa: E402
from earth_grid import tile_id  # noqa: E402

FIXTURE_DIR = Path(__file__).resolve().parent.parent / "viewer" / "tests" / "fixtures" / "closeup" / "pieces"
A, B = (40, 30), (41, 30)  # two adjacent tiles, sharing the meridian at 4.5 degrees east
WEST, SOUTH, EAST, NORTH = cp.tile_lonlat_bounds(*A)[0], cp.tile_lonlat_bounds(*A)[1], cp.tile_lonlat_bounds(*B)[2], cp.tile_lonlat_bounds(*A)[3]
EDGE = cp.tile_lonlat_bounds(*B)[0]
MID_LAT = 0.5 * (SOUTH + NORTH)


def _ring(cx, cy, r):
    t = np.linspace(0, 2 * np.pi, 9)[:-1]
    pts = np.stack([cx + r * np.cos(t), cy + r * np.sin(t)], axis=1)
    return np.vstack([pts, pts[:1]]).astype(np.float32)


def _pack(shapes):
    off = np.concatenate([[0], np.cumsum([len(s) for s in shapes])]).astype(np.int64)
    xy = np.vstack(shapes).astype(np.float32)
    bbox = np.array([[s[:, 0].min(), s[:, 1].min(), s[:, 0].max(), s[:, 1].max()] for s in shapes], np.float32)
    return off, xy, bbox


def synthetic_lakes():
    # lake 0 in A only; lake 1 straddles the edge, with an island that does too (rings 1, 2); lake 2 in B only
    rings = [
        _ring(EDGE - 2.0, MID_LAT, 0.3),
        _ring(EDGE, MID_LAT + 0.5, 0.8),
        _ring(EDGE - 0.05, MID_LAT + 0.5, 0.1),
        _ring(EDGE + 2.0, MID_LAT - 0.5, 0.3),
    ]
    off, xy, bbox = _pack(rings)
    return {
        "off": off, "xy": xy, "bbox": bbox,
        "ring_lake": np.array([0, 1, 1, 2], np.int32),
        "elev": np.array([100.0, 250.5, 90.0], np.float32),
        "depth": np.array([3.0, 12.25, 1.0], np.float32),
    }


def synthetic_rivers():
    # reach 0 (A) -> reach 1 (crosses the edge) -> reach 2 (B) -> sea; reach 3 is a far-away stream
    lat = MID_LAT - 1.0
    shapes = [
        np.array([[EDGE - 3.0, lat], [EDGE - 1.5, lat]], np.float32),
        np.array([[EDGE - 1.5, lat], [EDGE + 1.0, lat - 0.2]], np.float32),
        np.array([[EDGE + 1.0, lat - 0.2], [EDGE + 3.0, lat - 0.4]], np.float32),
        np.array([[EDGE + 50.0, 0.0], [EDGE + 50.5, 0.1]], np.float32),
    ]
    off, xy, bbox = _pack(shapes)
    return {
        "off": off, "xy": xy, "bbox": bbox,
        "q": np.array([1.5, 4.0, 9.0, 0.5], np.float32),
        "down": np.array([1, 2, -1, -1], np.int64),
    }


RASTER = {}  # name -> (raw uint16, west, north, d, scale, offset)


def synthetic_climate():
    d = 0.05
    west, north = WEST - 1.0, NORTH + 1.0
    w, h = int((EAST - WEST + 2.0) / d), int((NORTH - SOUTH + 2.0) / d)
    rr, cc = np.mgrid[0:h, 0:w]
    RASTER["bio1"] = ((2830 + cc * 3 + rr) % 65536).astype(np.uint16), west, north, d, 0.1, -273.15
    RASTER["bio12"] = ((cc * 40 + rr * 7) % 65536).astype(np.uint16), west, north, d, 0.1, 0.0
    RASTER["bio4"] = ((60000 + cc + rr * 2) % 65536).astype(np.uint16), west, north, d, 0.1, 0.0  # past int16's top


def read_band(name, w, s, e, n):
    raw, west, north, d, scale, offset = RASTER[name]
    c0, c1 = max(0, int(np.floor((w - west) / d))), min(raw.shape[1], int(np.ceil((e - west) / d)))
    r0, r1 = max(0, int(np.floor((north - n) / d))), min(raw.shape[0], int(np.ceil((north - s) / d)))
    return raw[r0:r1, c0:c1], west + c0 * d, north - r0 * d, d, d, scale, offset


# ---- A reader for the formats in closeup_pieces' docstring

def _arr(buf, pos, dtype, n):
    a = np.frombuffer(buf, dtype=dtype, count=n, offset=pos)
    return a, pos + a.nbytes


def read_lakes(buf):
    magic, n_rings, n_lakes, n_pts = struct.unpack_from("<4I", buf, 0)
    assert magic == cp.LAKES_MAGIC
    pos = 16
    ring_id, pos = _arr(buf, pos, "<i4", n_rings)
    ring_lake, pos = _arr(buf, pos, "<i4", n_rings)
    off, pos = _arr(buf, pos, "<i4", n_rings + 1)
    bbox, pos = _arr(buf, pos, "<f4", n_rings * 4)
    xy, pos = _arr(buf, pos, "<f4", n_pts * 2)
    lake_id, pos = _arr(buf, pos, "<i4", n_lakes)
    elev, pos = _arr(buf, pos, "<f4", n_lakes)
    depth, pos = _arr(buf, pos, "<f4", n_lakes)
    assert pos == len(buf)
    return dict(ring_id=ring_id, ring_lake=ring_lake, off=off, bbox=bbox.reshape(-1, 4), xy=xy.reshape(-1, 2),
                lake_id=lake_id, elev=elev, depth=depth)


def read_rivers(buf):
    magic, n, n_pts = struct.unpack_from("<3I", buf, 0)
    assert magic == cp.RIVERS_MAGIC
    pos = 12
    reach_id, pos = _arr(buf, pos, "<i4", n)
    down, pos = _arr(buf, pos, "<i4", n)
    off, pos = _arr(buf, pos, "<i4", n + 1)
    bbox, pos = _arr(buf, pos, "<f4", n * 4)
    q, pos = _arr(buf, pos, "<f4", n)
    xy, pos = _arr(buf, pos, "<f4", n_pts * 2)
    assert pos == len(buf)
    return dict(reach_id=reach_id, down=down, off=off, bbox=bbox.reshape(-1, 4), q=q, xy=xy.reshape(-1, 2))


def read_climate(buf):
    magic, bands = struct.unpack_from("<2I", buf, 0)
    assert magic == cp.CLIMATE_MAGIC and bands == 3
    recs = [struct.unpack_from("<4d2I2d", buf, 8 + 56 * i) for i in range(bands)]
    pos, out = 8 + 56 * bands, []
    for west, north, d_lon, d_lat, w, h, scale, offset in recs:
        raw, pos = _arr(buf, pos, "<i2", w * h)
        out.append(dict(west=west, north=north, d_lon=d_lon, d_lat=d_lat, w=w, h=h,
                        value=raw.reshape(h, w).astype(np.float64) * scale + offset, scale=scale))
    assert pos == len(buf)
    return out


def cut(tmp_path, only=None):
    synthetic_climate()
    return cp.cut_pieces(tmp_path, synthetic_lakes(), synthetic_rivers(), read_band, [A], lambda gi, gj: gi == B[0], only)


def test_lake_across_the_edge_is_in_both_tiles_with_global_ids(tmp_path):
    cut(tmp_path)
    a = read_lakes(gunzip((tmp_path / f"{tile_id(*A)}.lakes.binz").read_bytes()))
    b = read_lakes(gunzip((tmp_path / f"{tile_id(*B)}.lakes.binz").read_bytes()))
    assert a["ring_id"].tolist() == [0, 1, 2]
    assert b["ring_id"].tolist() == [1, 2, 3]
    assert a["lake_id"].tolist() == [0, 1] and b["lake_id"].tolist() == [1, 2]
    # the island follows its shore, in both pieces; the lake's numbers travel with it
    assert a["ring_lake"].tolist() == [0, 1, 1] and b["ring_lake"].tolist() == [0, 0, 1]
    assert a["elev"][1] == b["elev"][0] == np.float32(250.5)
    assert a["depth"][1] == b["depth"][0] == np.float32(12.25)
    src = synthetic_lakes()
    for piece, rings in ((a, [0, 1, 2]), (b, [1, 2, 3])):
        for local, r in enumerate(rings):
            got = piece["xy"][piece["off"][local] : piece["off"][local + 1]]
            assert np.array_equal(got, src["xy"][src["off"][r] : src["off"][r + 1]])
            assert np.array_equal(piece["bbox"][local], src["bbox"][r])


def test_rivers_keep_global_ids_and_down(tmp_path):
    cut(tmp_path)
    a = read_rivers(gunzip((tmp_path / f"{tile_id(*A)}.rivers.binz").read_bytes()))
    b = read_rivers(gunzip((tmp_path / f"{tile_id(*B)}.rivers.binz").read_bytes()))
    assert a["reach_id"].tolist() == [0, 1] and b["reach_id"].tolist() == [1, 2]
    # reach 1 flows into 2 (only in B), as A's piece says; B's last reach reaches the sea
    assert a["down"].tolist() == [1, 2] and b["down"].tolist() == [2, -1]
    assert a["q"].tolist() == [1.5, 4.0] and b["q"].tolist() == [4.0, 9.0]
    assert np.array_equal(a["xy"][a["off"][1] : a["off"][2]], b["xy"][b["off"][0] : b["off"][1]])


def test_climate_round_trips_within_one_step(tmp_path):
    cut(tmp_path)
    for tile in (A, B):
        bands = read_climate(gunzip((tmp_path / f"{tile_id(*tile)}.climate.binz").read_bytes()))
        west, south, east, north = cp.tile_lonlat_bounds(*tile)
        for band, name in zip(bands, ("bio1", "bio12", "bio4")):
            raw, rwest, rnorth, d, scale, offset = RASTER[name]
            # covers the tile plus 0.1 degrees, at the raster's own resolution
            tol = 1e-9
            assert band["west"] <= west - 0.1 + tol and band["west"] + band["w"] * band["d_lon"] >= east + 0.1 - tol
            assert band["north"] >= north + 0.1 - tol and band["north"] - band["h"] * band["d_lat"] <= south - 0.1 + tol
            assert band["d_lon"] == d and band["d_lat"] == d
            c0, r0 = round((band["west"] - rwest) / d), round((rnorth - band["north"]) / d)
            want = raw[r0 : r0 + band["h"], c0 : c0 + band["w"]].astype(np.float64) * scale + offset
            assert np.abs(band["value"] - want).max() <= scale  # one int16 step; here it is exact


def test_index_lists_pieces_and_ice(tmp_path):
    index = cut(tmp_path)
    assert index[tile_id(*A)] == {"pieces": ["lakes", "rivers", "climate"], "ice": False}
    assert index[tile_id(*B)]["ice"] is True
    assert json.loads((tmp_path / "index.json").read_text()) == {"version": cp.INDEX_VERSION, "tiles": index}
    # the far-away stream's tile has a river piece and, with no climate raster there, nothing else
    far = [t for t in index if t not in (tile_id(*A), tile_id(*B))]
    assert len(far) == 2 and all(index[t]["pieces"] == ["rivers"] for t in far)  # it straddles the equator


def test_only_rewrites_the_named_tiles_and_merges_the_index(tmp_path):
    cut(tmp_path)
    (tmp_path / f"{tile_id(*A)}.lakes.binz").unlink()
    cut(tmp_path, only=[B])
    assert not (tmp_path / f"{tile_id(*A)}.lakes.binz").exists()
    assert tile_id(*A) in json.loads((tmp_path / "index.json").read_text())["tiles"]


def test_writes_the_fixture_for_the_js_reader():
    """viewer/tests/closeupPieces.test.mjs reads these."""
    if FIXTURE_DIR.exists():
        for p in FIXTURE_DIR.iterdir():
            p.unlink()
    index = cut(FIXTURE_DIR)
    assert set(index) >= {tile_id(*A), tile_id(*B)}


def test_climate_refuses_a_raster_the_reader_would_scale_wrongly():
    # pieces.js undoes the uint16 shift to scale in float32 as read_climate does: anything else is refused
    def int16_band(name, w, s, e, n):
        return np.zeros((4, 4), np.int16), 7.5, 46.5, 0.05, 0.05, 0.1, 0.0

    with pytest.raises(ValueError, match="uint16"):
        cp.pack_climate(int16_band, (7.5, 45.5, 8.0, 46.5))


def _ice_grid():
    """A small BedMachine-like grid: sea, ice, bare rock and a hole with no data."""
    import earth_ice

    rows, cols = 300, 520
    mask = np.zeros((rows, cols), np.uint8)
    mask[:, 200:] = earth_ice.MASK_GROUNDED
    mask[100:120, 300:340] = earth_ice.MASK_FREE_LAND
    surface = np.where(mask == 0, 0.0, 1000.0 + np.arange(cols)[None, :] * 0.37).astype(np.float16)
    bed = (-300.0 + np.arange(rows)[:, None] * 0.11 + np.zeros((1, cols))).astype(np.float16)
    surface[:, 480:] = np.nan  # past the data
    bed[:, 480:] = np.nan
    return earth_ice.IceGrid("EPSG:3413", -2e5, -2e6, 150.0, -150.0, mask, surface, bed)


def _no_south():
    """An Antarctic grid of one cell with no data."""
    import earth_ice

    nan = np.full((1, 1), np.nan, np.float16)
    return earth_ice.IceGrid("EPSG:3031", 0.0, 0.0, 500.0, -500.0, np.zeros((1, 1), np.uint8), nan, nan)


def read_ice_chunk(path, h, w):
    import gzip

    raw = np.frombuffer(gzip.decompress(path.read_bytes()), np.uint8)
    assert len(raw) == 5 * h * w
    n = h * w

    def f16(a):
        return (raw[a : a + n].astype(np.uint16) | (raw[a + n : a + 2 * n].astype(np.uint16) << 8)).view(np.float16).reshape(h, w)

    return raw[:n].reshape(h, w), f16(n), f16(3 * n)


def test_ice_chunks_round_trip_and_skip_empty_ones(tmp_path):
    g = _ice_grid()
    regions = cp.cut_ice(tmp_path, [g, _no_south()], chunk=128)
    assert regions["antarctica"]["chunks"] == []
    reg = regions["greenland"]
    assert reg["proj"] == {"lat0": 90, "latTs": 70, "lon0": -45}
    assert (reg["rows"], reg["cols"], reg["chunk"]) == (300, 520, 128)
    assert (reg["x0"], reg["y0"], reg["dx"], reg["dy"]) == (-2e5, -2e6, 150.0, -150.0)
    chunk_cols = 5  # 520 / 128, rounded up
    # the last column of chunks (cells 512..519) is all no data: not written
    assert reg["chunks"] == [r * chunk_cols + c for r in range(3) for c in range(4)]
    for key in reg["chunks"]:
        r, c = divmod(key, chunk_cols)
        h, w = min(128, 300 - r * 128), min(128, 520 - c * 128)
        mask, surface, bed = read_ice_chunk(tmp_path / "ice" / "greenland" / f"{r}_{c}.icez", h, w)
        sl = np.s_[r * 128 : r * 128 + h, c * 128 : c * 128 + w]
        assert np.array_equal(mask, g.mask[sl])
        assert np.array_equal(surface, g.surface[sl], equal_nan=True)
        assert np.array_equal(bed, cp.bed_near_sea(g, r * 128, r * 128 + h, c * 128, c * 128 + w), equal_nan=True)


def test_bed_is_kept_near_the_sea_and_apply_ice_cannot_tell():
    import earth_ice

    g = _ice_grid()
    bed = cp.bed_near_sea(g, 0, 300, 0, 520)
    near = np.isfinite(bed)
    assert near[:, :200 + cp.BED_REACH].all() and not near[:, 200 + cp.BED_REACH:].any()
    # a read anywhere over the grid: apply_ice gives the same heights with the whole bed or the kept bed
    cut = earth_ice.IceGrid(g.crs, g.x0, g.y0, g.dx, g.dy, g.mask, g.surface, bed)
    from rasterio.warp import transform

    lon, lat = transform(g.crs, "EPSG:4326", [g.x0 + 60 * g.dx, g.x0 + 500 * g.dx], [g.y0 + 290 * g.dy, g.y0 + 10 * g.dy])
    from earth_grid import lonlat_to_merc

    (ua, va), (ub, vb) = lonlat_to_merc(lon[0], lat[0]), lonlat_to_merc(lon[1], lat[1])
    u, v = np.linspace(min(ua, ub), max(ua, ub), 300), np.linspace(min(va, vb), max(va, vb), 200)
    elev = np.random.default_rng(3).uniform(-500, 1500, (200, 300)).astype(np.float32)
    whole, kept = earth_ice.ice_at(u, v, [g]), earth_ice.ice_at(u, v, [cut])
    assert (whole.ocean >= 0.5).any() and (whole.ice >= 0.5).any()
    assert np.array_equal(earth_ice.apply_ice(elev, whole)[0], earth_ice.apply_ice(elev, kept)[0])


def test_pack_ice_chunk_keeps_a_chunk_with_a_bed_and_no_surface():
    nan = np.full((4, 4), np.nan, np.float16)
    assert cp.pack_ice_chunk(np.zeros((4, 4), np.uint8), nan, nan) is None
    assert cp.pack_ice_chunk(np.zeros((4, 4), np.uint8), nan, np.zeros((4, 4), np.float16)) is not None


def test_add_ice_flags_tiles_and_lists_ice_only_ones(tmp_path):
    cut(tmp_path)
    index = cp.add_ice(tmp_path, {"greenland": {"chunk": 256}}, {A, (5, 5)})
    assert index["version"] == cp.INDEX_VERSION and index["ice"] == {"greenland": {"chunk": 256}}
    assert index["tiles"][tile_id(*A)]["ice"] is True
    assert index["tiles"][tile_id(*B)]["ice"] is False  # flags come from add_ice alone now
    assert index["tiles"][tile_id(5, 5)] == {"pieces": [], "ice": True}
    cut(tmp_path, only=[B])  # recutting tiles keeps the ice regions
    assert json.loads((tmp_path / "index.json").read_text())["ice"] == {"greenland": {"chunk": 256}}


def test_ice_flags_mark_every_tile_a_read_can_reach():
    """Dense flags: every tile with a point whose read has cover > 0 is marked."""
    import earth_ice
    from earth_grid import GRID

    g = _ice_grid()
    flags = cp.ice_tile_flags([g, _no_south()])
    assert flags
    # sample every tile near the grid densely and compare
    for gj in range(GRID):
        for gi in range(GRID):
            u = (gi + (np.arange(24) + 0.5) / 24) / GRID
            v = (gj + (np.arange(24) + 0.5) / 24) / GRID
            lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * v))))
            if lat.min() < 50:
                continue
            if earth_ice.ice_at(u, v, [g]) is not None:
                assert (gi, gj) in flags, (gi, gj)


# The dateline's Copernicus tiles: float32 chunks, byte planes, gzip; absent tile = open ocean


def _cop_tile(la, lo, h=300, w=520):
    """A synthetic GLO-30 tile: land in one corner, the rest +0.0 (and one -0.0 pixel)."""
    from rasterio.transform import Affine

    heights = np.zeros((h, w), np.float32)
    heights[:40, :70] = np.linspace(0.25, 900.75, 40 * 70, dtype=np.float32).reshape(40, 70)
    heights[290, 300] = -0.0
    return heights, Affine(1.0 / w, 0.0, lo - 0.5 / w, 0.0, -1.0 / h, la + 1 + 0.5 / h)


def _unchunk(raw: bytes, h: int, w: int) -> np.ndarray:
    planes = np.frombuffer(raw, np.uint8).reshape(4, h * w)
    return np.ascontiguousarray(planes.T).view("<f4").reshape(h, w)


def test_copernicus_chunk_is_byte_planes_and_bitwise_zero_is_omitted():
    a = np.array([[1.5, -2.25], [0.0, 3.0e5]], np.float32)
    raw = gunzip(cp.pack_copernicus_chunk(a))
    assert np.array_equal(_unchunk(raw, 2, 2), a)
    assert raw[:4] == bytes([a.view(np.uint8).reshape(-1, 4)[i, 0] for i in range(4)])  # the low bytes first
    assert cp.pack_copernicus_chunk(np.zeros((3, 3), np.float32)) is None
    assert cp.pack_copernicus_chunk(np.full((3, 3), -0.0, np.float32)) is not None  # -0.0 is not +0.0's bits


def test_cut_dateline_writes_present_tiles_only_and_indexes_them(tmp_path):
    cut(tmp_path)
    present = {(-17, 179), (-17, -180)}
    asked = []

    def reader(la, lo):
        asked.append((la, lo))
        return _cop_tile(la, lo) if (la, lo) in present else None

    sub = cp.cut_dateline(tmp_path, reader, chunk=256)
    assert sorted(asked) == sorted((la, lo) for la in range(-86, 86) for lo in cp.DATELINE_LON_FLOORS)
    assert sub["asked"] == [[-86, 85, 178, -179]]
    from earth_dateline import copernicus_name

    name = copernicus_name(-17, 179)
    assert set(sub["tiles"]) == {copernicus_name(*t) for t in present}
    assert sub["chunk"] == 256 and set(sub) == {"chunk", "lonFloors", "latFloors", "asked", "tiles"}
    assert sub["lonFloors"] == [178, 179, -180, -179] and sub["latFloors"] == [-86, 85]  # what v5 wrote
    entry = sub["tiles"][name]
    assert entry["dtype"] == "f32"
    heights, tr = _cop_tile(-17, 179)
    assert entry["shape"] == [300, 520] and entry["transform"] == list(tr)[:6]
    # 2 x 3 chunks; land only in chunk 0, the -0.0 pixel in chunk (1, 1); the rest are +0.0 and omitted
    assert entry["chunks"] == [0, 4]
    files = sorted(p.name for p in (tmp_path / "copernicus" / name).iterdir())
    assert files == ["0_0.binz", "1_1.binz"]
    assert entry["bytes"] == [(tmp_path / "copernicus" / name / f).stat().st_size for f in files]
    got = _unchunk(gunzip((tmp_path / "copernicus" / name / "1_1.binz").read_bytes()), 300 - 256, 256)
    assert np.array_equal(got.view(np.uint32), heights[256:, 256:512].view(np.uint32))
    assert json.loads((tmp_path / "copernicus" / "index.json").read_text()) == sub
    index = json.loads((tmp_path / "index.json").read_text())
    assert index["version"] == cp.INDEX_VERSION == 6
    assert "dateline" not in index and index["copernicus"]["30"] == {"index": "copernicus/index.json"}
    assert index["defects"] == [list(b) for b in earth_copernicus.load_boxes()]
    # recutting tiles or ice keeps the Copernicus sets
    cut(tmp_path, only=[B])
    assert json.loads((tmp_path / "index.json").read_text())["copernicus"]["30"]["index"] == "copernicus/index.json"
    cp.add_ice(tmp_path, {}, set())
    assert json.loads((tmp_path / "index.json").read_text())["copernicus"]["30"]["index"] == "copernicus/index.json"


def test_dateline_columns_cover_every_tile_the_blend_can_read():
    import earth_dateline as ed

    edge = 180.0 - ed.STRIP_DEG - ed.BLEND_DEG
    reach = 400_000.0 / 2047 / 2 / ed.M_PER_DEG / np.cos(np.radians(85.06)) + ed.TILE_SLACK_DEG  # widest half box
    assert np.floor(edge - reach) == 178 and np.floor(-edge + reach) == -179


GRID = {"west": -180.0, "north": 84.0, "dLon": 0.5, "dLat": 0.5, "cols": 720, "rows": 348}


def test_climate_grid_is_the_chelsa_rasters_own(tmp_path, monkeypatch):
    import rasterio
    from rasterio.transform import from_origin

    import earth_closeup

    (tmp_path / "chelsa").mkdir()
    for name in ("bio1", "bio12", "bio4"):
        with rasterio.open(tmp_path / "chelsa" / f"{name}.tif", "w", driver="GTiff", height=6, width=8, count=1,
                           dtype="uint16", crs="EPSG:4326", transform=from_origin(-180.0, 83.99986, 45.0, 0.25)) as dst:
            dst.write(np.zeros((6, 8), np.uint16), 1)
    monkeypatch.setattr(earth_closeup, "CHELSA_URL", "https://example.invalid/{name}.tif")
    assert cp.climate_grid(tmp_path) == {"west": -180.0, "north": 83.99986, "dLon": 45.0, "dLat": 0.25, "cols": 8, "rows": 6}


def test_the_climate_grid_is_kept_by_every_writer(tmp_path):
    cut(tmp_path)
    index = cp.add_climate_grid(tmp_path, GRID)
    assert index["version"] == cp.INDEX_VERSION == 6 and index["climateGrid"] == GRID
    cut(tmp_path, only=[B])
    cp.add_ice(tmp_path, {}, set())
    cp.cut_dateline(tmp_path, lambda la, lo: None, chunk=256)
    index = json.loads((tmp_path / "index.json").read_text())
    assert index["climateGrid"] == GRID and index["version"] == 6 and "copernicus" in index


def test_cut_copernicus_upgrades_a_v5_index_and_refuses_older(tmp_path):
    (tmp_path / "index.json").write_text(json.dumps({"version": 5, "tiles": {}, "dateline": {"index": "copernicus/index.json", "tiles": 2}}))
    cp.cut_dateline(tmp_path, lambda la, lo: None, chunk=256)
    index = json.loads((tmp_path / "index.json").read_text())
    assert index["version"] == 6 and "dateline" not in index and "copernicus" in index
    (tmp_path / "index.json").write_text(json.dumps({"version": 2, "tiles": {}}))
    with pytest.raises(ValueError, match="version 2"):
        cp.cut_dateline(tmp_path, lambda la, lo: None, chunk=256)
    with pytest.raises(ValueError, match="version 2"):
        cp.add_climate_grid(tmp_path, GRID)


def test_other_writers_keep_the_defects_they_find(tmp_path):
    cut(tmp_path)
    cp.cut_dateline(tmp_path, lambda la, lo: None, chunk=256)
    p = tmp_path / "index.json"
    index = json.loads(p.read_text())
    index["defects"] = [[1.0, 2.0, 3.0, 4.0]]
    p.write_text(json.dumps(index))
    cut(tmp_path, only=[B])
    cp.add_climate_grid(tmp_path, GRID)
    cp.add_ice(tmp_path, {}, set())
    assert json.loads(p.read_text())["defects"] == [[1.0, 2.0, 3.0, 4.0]]


def test_fill_climate_gives_every_tile_chelsa_covers_a_climate_piece(tmp_path):
    cut(tmp_path)
    cp.add_climate_grid(tmp_path, GRID)
    before = json.loads((tmp_path / "index.json").read_text())
    a_bytes = (tmp_path / f"{tile_id(*A)}.climate.binz").read_bytes()
    added = cp.fill_climate(tmp_path, read_band)
    index = json.loads((tmp_path / "index.json").read_text())
    # the raster reaches a degree past A and B: their neighbours (no land, lake or river) get climate
    west = (A[0] - 1, A[1])
    assert tile_id(*west) in added and index["tiles"][tile_id(*west)] == {"pieces": ["climate"], "ice": False}
    assert (tmp_path / f"{tile_id(*west)}.climate.binz").exists()
    assert (tmp_path / f"{tile_id(*A)}.climate.binz").read_bytes() == a_bytes and tile_id(*A) not in added
    # the far stream's tiles have no CHELSA here: still rivers only
    far = [t for t in before["tiles"] if t not in (tile_id(*A), tile_id(*B))]
    assert all(index["tiles"][t]["pieces"] == ["rivers"] for t in far)
    assert index["climateGrid"] == GRID and index["version"] == cp.INDEX_VERSION
    assert {k: v for k, v in index["tiles"].items() if k in before["tiles"]} == before["tiles"]


def test_dry_piece_holds_the_field_cells_in_order():
    field = {
        "rows": np.array([3, 3, 900], dtype=np.uint16),
        "cols": np.array([7, 8, 16000], dtype=np.uint16),
        "weight": np.array([255, 128, 1], dtype=np.uint8),
    }
    raw = gunzip(cp.pack_dry(field))
    (count,) = struct.unpack_from("<I", raw, 0)
    assert count == 3 and len(raw) == 4 + 3 * 5
    rows = np.frombuffer(raw, "<u2", 3, 4)
    cols = np.frombuffer(raw, "<u2", 3, 10)
    weight = np.frombuffer(raw, np.uint8, 3, 16)
    assert rows.tolist() == [3, 3, 900] and cols.tolist() == [7, 8, 16000] and weight.tolist() == [255, 128, 1]


# Copernicus chunk sets: "30" (GLO-30: strip f32, the rest i16) and "90" (GLO-90, i16 only)


def _unchunk16(raw: bytes, h: int, w: int) -> np.ndarray:
    planes = np.frombuffer(raw, np.uint8).reshape(2, h * w)
    return np.ascontiguousarray(planes.T).view("<i2").reshape(h, w)


def test_i16_chunk_round_trips():
    q = np.float32(np.round(np.array([[-8191.75, -0.25, 0.0], [0.25, 1234.5, 8191.75]]) / 0.25) * 0.25)
    raw = gunzip(cp.pack_copernicus_chunk_i16(q))
    got = _unchunk16(raw, 2, 3)
    assert np.array_equal(got.astype(np.float64) * 0.25, q.astype(np.float64))
    assert raw[:6] == bytes(int(v) & 255 for v in got.reshape(-1))  # the low bytes first
    assert cp.pack_copernicus_chunk_i16(np.zeros((3, 3), np.float32)) is None
    with pytest.raises(ValueError):
        cp.pack_copernicus_chunk_i16(np.array([[0.1]], np.float32))  # not a multiple of QUANT_M
    with pytest.raises(ValueError):
        cp.pack_copernicus_chunk_i16(np.array([[9000.0]], np.float32))  # beyond int16
    with pytest.raises(ValueError):
        cp.pack_copernicus_chunk_i16(np.array([[np.nan]], np.float32))


def _floors(rects):
    out = set()
    for la0, la1, lo0, lo1 in rects:
        los = list(range(lo0, lo1 + 1)) if lo0 <= lo1 else list(range(lo0, 180)) + list(range(-180, lo1 + 1))
        out |= {(la, lo) for la in range(la0, la1 + 1) for lo in los}
    return out


def test_asked_rects_cover_north_boxes_and_strip():
    boxes = [(154.9751, 54.9805, 155.0261, 56.0208), (179.98, -3.2, 180.0, -3.1), (-70.0, 10.0, -69.0, 11.0)]
    r30, r90 = cp.asked_rects("30", boxes), cp.asked_rects("90", boxes)
    f30, f90 = _floors(r30), _floors(r90)
    north = {(la, lo) for la in range(59, 86) for lo in range(-180, 180)}
    strip = {(la, lo) for la in range(-86, 86) for lo in (178, 179, -180, -179)}
    box_floors = ({(la, 154) for la in (54, 55, 56)} | {(la, 155) for la in (54, 55, 56)}
                  | {(la, lo) for la in (-4,) for lo in (179, -180)}
                  | {(la, lo) for la in (9, 10, 11) for lo in (-71, -70, -69)})
    # GLO-90 reaches FAKE_TEST_REACH_DEG further (the sea's fake-land rim): -3.1 S + 0.05 + 0.13 is in floor -3
    assert f90 == north | box_floors | {(-3, 179), (-3, -180)}
    assert f30 == north | box_floors | strip
    assert [-86, 85, 178, -179] in r30
    # the blend reaches: 59.5 N ramp starts in floor 59; a box edge at 155.0261 + 0.05 stays in 155
    assert (59, 0) in f90 and (58, 0) not in f90


def _tile30(la, lo):
    return _cop_tile(la, lo, 300, 520)


def _quant_tile(la, lo):
    heights, tr = _cop_tile(la, lo, 300, 520)
    return np.float32(np.round(heights / 0.25) * 0.25), tr


def test_strip_tiles_stay_float32(tmp_path):
    from earth_dateline import copernicus_name

    reader = lambda la, lo: _cop_tile(la, lo)  # noqa: E731
    rects = [[-17, -17, 179, 179], [60, 60, 100, 100]]
    sub = cp.cut_copernicus(tmp_path, "30", rects, reader, chunk=256)
    strip, north = copernicus_name(-17, 179), copernicus_name(60, 100)
    assert sub["tiles"][strip]["dtype"] == "f32" and sub["tiles"][north]["dtype"] == "i16"
    # the strip tile is today's bytes
    heights, _ = _cop_tile(-17, 179)
    got = _unchunk(gunzip((tmp_path / "copernicus" / strip / "0_0.binz").read_bytes()), 256, 256)
    assert np.array_equal(got.view(np.uint32), heights[:256, :256].view(np.uint32))
    assert (tmp_path / "copernicus" / strip / "0_0.binz").read_bytes() == cp.pack_copernicus_chunk(heights[:256, :256])
    # the north tile is quantised (half to even) then i16
    q, _ = _quant_tile(60, 100)
    got16 = _unchunk16(gunzip((tmp_path / "copernicus" / north / "0_0.binz").read_bytes()), 256, 256)
    assert np.array_equal(np.float32(got16 * 0.25), q[:256, :256])
    assert sub["tiles"][north]["bytes"] == [(tmp_path / "copernicus" / north / f"{k // 3}_{k % 3}.binz").stat().st_size for k in sub["tiles"][north]["chunks"]]


def test_the_90_set_holds_only_i16_even_at_strip_longitudes(tmp_path):
    from earth_dateline import copernicus_name

    sub = cp.cut_copernicus(tmp_path, "90", [[-17, -17, 179, 179]], lambda la, lo: _cop_tile(la, lo), chunk=256)
    name = copernicus_name(-17, 179).replace("_COG_10_", "_COG_30_")
    assert {e["dtype"] for e in sub["tiles"].values()} == {"i16"} and name in sub["tiles"]
    assert (tmp_path / "copernicus90" / name / "0_0.binz").exists()
    assert json.loads((tmp_path / "index.json").read_text())["copernicus"]["90"] == {"index": "copernicus90/index.json"}


def test_drop_source_deletes_geotiff_after_cutting(tmp_path, monkeypatch):
    import earth_dateline as ed

    src = tmp_path / "src"
    src.mkdir()
    monkeypatch.setattr(ed, "COPERNICUS_DIR", src)
    for la, lo in ((60, 100), (60, 179), (60, 5)):
        (src / f"{ed.copernicus_name(la, lo)}.tif").write_bytes(b"x")
    rects = [[60, 60, 100, 100], [60, 60, 179, 179], [60, 60, 5, 5]]
    out = tmp_path / "out"
    cp.cut_copernicus(out, "30", rects, lambda la, lo: _cop_tile(la, lo), drop_source=True, chunk=256)
    assert not (src / f"{ed.copernicus_name(60, 100)}.tif").exists()
    assert not (src / f"{ed.copernicus_name(60, 5)}.tif").exists()
    assert (src / f"{ed.copernicus_name(60, 179)}.tif").exists()  # the strip's longitude: kept
    # never touches the 90m cache
    cache90 = tmp_path / "c90"
    cache90.mkdir()
    monkeypatch.setattr(earth_copernicus, "COP90_DIR", cache90)
    (cache90 / "x.tif").write_bytes(b"x")
    cp.cut_copernicus(out, "90", [[60, 60, 100, 100]], lambda la, lo: _cop_tile(la, lo), drop_source=True, chunk=256)
    assert (cache90 / "x.tif").exists()


def test_cut_is_resumable_and_force_recuts(tmp_path):
    calls = []

    def make():  # a new reader each time: earth_copernicus.quantised caches per reader
        def reader(la, lo):
            calls.append((la, lo))
            return _cop_tile(la, lo)

        return reader

    rects = [[60, 60, 100, 101]]
    cp.cut_copernicus(tmp_path, "30", rects, make(), chunk=256)
    assert sorted(calls) == [(60, 100), (60, 101)]
    # an interrupted run: one tile's entry, no merged index
    (tmp_path / "copernicus" / "index.json").unlink()
    from earth_dateline import copernicus_name

    entry = tmp_path / "copernicus" / ".entries" / f"{copernicus_name(60, 101)}.json"
    entry.unlink()
    calls.clear()
    sub = cp.cut_copernicus(tmp_path, "30", rects, make(), chunk=256)
    assert calls == [(60, 101)] and len(sub["tiles"]) == 2
    calls.clear()
    cp.cut_copernicus(tmp_path, "30", rects, make(), chunk=256, force=True)
    assert sorted(calls) == [(60, 100), (60, 101)]


def test_floors_limit_the_cut_and_asked_lists_what_was_cut(tmp_path):
    calls = []

    def reader(la, lo):
        calls.append((la, lo))
        return _cop_tile(la, lo)

    sub = cp.cut_copernicus(tmp_path, "90", [[59, 61, -180, 179]], reader, chunk=256, floors=[(60, 60, 10, 11), (61, 61, 5, 5)])
    assert sorted(calls) == [(60, 10), (60, 11), (61, 5)]
    assert _floors(sub["asked"]) == {(60, 10), (60, 11), (61, 5)}
    assert cp.restrict_rects([[59, 61, 179, -180]], [(60, 60, -180, -180)]) == [[60, 60, -180, -180]]


def test_index_only_rewrites_the_sub_index_from_the_entries(tmp_path):
    sub = cp.cut_copernicus(tmp_path, "30", [[60, 60, 100, 101]], lambda la, lo: _cop_tile(la, lo), chunk=256)
    (tmp_path / "copernicus" / "index.json").unlink()
    again = cp.cut_copernicus(tmp_path, "30", [], lambda la, lo: pytest.fail("cut nothing"), chunk=256)
    assert again == sub and again["lonFloors"] == [178, 179, -180, -179] and again["latFloors"] == [-86, 85]
    assert json.loads((tmp_path / "copernicus" / "index.json").read_text()) == sub


def test_stops_when_disk_is_nearly_full(tmp_path, monkeypatch):
    monkeypatch.setattr(cp.shutil, "disk_usage", lambda p: type("U", (), {"free": 10 * 10**9})())
    with pytest.raises(SystemExit, match="15 GB"):
        cp.cut_copernicus(tmp_path, "90", [[60, 60, 100, 100]], lambda la, lo: _cop_tile(la, lo), chunk=256)


def test_batches_add_up_and_ocean_counts_as_asked(tmp_path):
    from earth_dateline import copernicus_name

    def make():
        return lambda la, lo: _cop_tile(la, lo) if (la, lo) != (60, 11) else None

    cp.cut_copernicus(tmp_path, "30", [[60, 60, 10, 12]], make(), chunk=256, floors=[(60, 60, 10, 11)])
    sub = cp.cut_copernicus(tmp_path, "30", [[60, 60, 10, 12]], make(), chunk=256, floors=[(60, 60, 12, 12)])
    assert sub["asked"] == [[60, 60, 10, 12]] and set(sub["tiles"]) == {copernicus_name(60, 10), copernicus_name(60, 12)}
    # a strip cut after a full one does not shrink it; a floors range matching nothing changes nothing
    cp.cut_dateline(tmp_path, lambda la, lo: None, chunk=256)
    sub = cp.cut_copernicus(tmp_path, "30", [[60, 60, 10, 12]], make(), chunk=256, floors=[(0, 0, 0, 0)])
    assert [60, 60, 10, 12] in sub["asked"] and [-86, 85, 178, -179] in sub["asked"] and len(sub["tiles"]) == 2
    assert not list((tmp_path / "copernicus" / ".entries").glob("*.tmp"))


def test_drop_source_also_deletes_the_source_of_a_resumed_tile(tmp_path, monkeypatch):
    import earth_dateline as ed

    src = tmp_path / "src"
    src.mkdir()
    monkeypatch.setattr(ed, "COPERNICUS_DIR", src)
    out = tmp_path / "out"
    cp.cut_copernicus(out, "30", [[60, 60, 100, 100]], lambda la, lo: _cop_tile(la, lo), chunk=256)
    tif = src / f"{ed.copernicus_name(60, 100)}.tif"
    tif.write_bytes(b"x")
    cp.cut_copernicus(out, "30", [[60, 60, 100, 100]], lambda la, lo: _cop_tile(la, lo), drop_source=True, chunk=256)
    assert not tif.exists()


def test_glo90_box_rects_reach_the_fake_land_rim():
    # The Gulf of Aden box's west edge, 50.07 E: blended to 50.02, in floor 50 for "30"; the sea's
    # fake-land test reads GLO-90 up to FAKE_TEST_REACH_DEG (6 zoom-6 pixels) further, into floor 49
    import earth_copernicus as ec

    box = [(50.07, 14.9564, 50.4253, 15.0074)]
    assert ec.FAKE_TEST_REACH_DEG == 6 * 360.0 / 16384
    assert cp.asked_rects("30", box)[1] == [14, 15, 50, 50]
    assert cp.asked_rects("90", box)[1] == [14, 15, 49, 50]


def test_box_rects_include_the_widest_footprint_and_slack():
    # a box edge 0.0005 degrees short of the floor once blended (0.05): the half footprint and slack reach it
    r = cp.asked_rects("90", [(10.5, 20.5, 11.9495, 21.9495)])[-1]
    assert r == [20, 22, 10, 12]


def test_index7_names_the_ground_and_depth_sets_and_drops_the_old_keys(tmp_path):
    (tmp_path / "index.json").write_text(json.dumps({"version": 6, "tiles": {"earth_x01_y02": {"lakes": 1}}, "ice": {}, "climateGrid": {"cols": 4},
                                                     "defects": [[0, 0, 1, 1]], "copernicus": {"30": {}}, "dry": {"piece": "dry.binz"}}))
    got = cp.write_index7(tmp_path)
    assert got == json.loads((tmp_path / "index7.json").read_text())
    assert got["version"] == 7 and got["tiles"] == {"earth_x01_y02": {"lakes": 1}} and got["climateGrid"] == {"cols": 4}
    assert got["ground"]["30"] == {"folder": "ground30/", "cog": 10, "chunk": 256, "quant": 0.25, "offsetQ": 12000, "sea": -32768}
    assert got["ground"]["90"] == {**got["ground"]["30"], "folder": "ground90/", "cog": 30}
    assert got["depth"] == {"index": "depth/index.json"}
    assert not {"defects", "copernicus", "dry"} & set(got)
    assert json.loads((tmp_path / "index.json").read_text())["version"] == 6  # untouched


def test_index7_names_tiles_as_the_cutter_does():
    # The browser builds a tile's name from ground[which]["cog"], never from the folder's name
    for which, cog in (("30", 10), ("90", 30)):
        assert cp.TILE_COG[which] == cog
        assert cp._tile_name(which, 61, -7) == f"Copernicus_DSM_COG_{cog}_N61_00_W007_00_DEM"


def test_every_index_json_writer_rewrites_index7(tmp_path):
    def same():
        index, index7 = (json.loads((tmp_path / n).read_text()) for n in ("index.json", "index7.json"))
        assert {k: index7[k] for k in ("tiles", "ice", "climateGrid")} == {k: index[k] for k in ("tiles", "ice", "climateGrid")}
        assert index7["version"] == 7

    cut(tmp_path)
    assert not (tmp_path / "index7.json").exists()  # no ice or climateGrid yet: nothing to write
    cp.add_ice(tmp_path, {"greenland": {"chunk": 256}}, {A})
    assert not (tmp_path / "index7.json").exists()
    cp.add_climate_grid(tmp_path, GRID)
    same()
    cut(tmp_path, only=[B])
    same()
    cp.add_ice(tmp_path, {}, set())
    same()
    cp.fill_climate(tmp_path, read_band)
    same()
    cp.cut_dateline(tmp_path, lambda la, lo: None, chunk=256)
    same()


def test_an_index_that_cannot_make_index7_removes_a_stale_one(tmp_path):
    (tmp_path / "index7.json").write_text("{}")
    cut(tmp_path)  # a fresh index: no ice, no climateGrid
    assert not (tmp_path / "index7.json").exists()


def test_index_json_is_written_in_one_place():
    import inspect

    src = inspect.getsource(cp)
    assert "index_path.write_text(" not in src and src.count('out_dir / "index.json").write_text(') == 1  # write_index's own
