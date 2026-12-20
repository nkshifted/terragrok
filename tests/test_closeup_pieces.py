import json
import struct
import sys
from pathlib import Path

import numpy as np
import pytest
from gzip import decompress as gunzip

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import closeup_pieces as cp  # noqa: E402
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
    written = json.loads((tmp_path / "index7.json").read_text())
    assert written["version"] == cp.INDEX_VERSION and written["tiles"] == index and {"ground", "depth"} <= set(written)
    # the far-away stream's tile has a river piece and, with no climate raster there, nothing else
    far = [t for t in index if t not in (tile_id(*A), tile_id(*B))]
    assert len(far) == 2 and all(index[t]["pieces"] == ["rivers"] for t in far)  # it straddles the equator


def test_only_rewrites_the_named_tiles_and_merges_the_index(tmp_path):
    cut(tmp_path)
    (tmp_path / f"{tile_id(*A)}.lakes.binz").unlink()
    cut(tmp_path, only=[B])
    assert not (tmp_path / f"{tile_id(*A)}.lakes.binz").exists()
    assert tile_id(*A) in json.loads((tmp_path / "index7.json").read_text())["tiles"]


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
    assert json.loads((tmp_path / "index7.json").read_text())["ice"] == {"greenland": {"chunk": 256}}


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
    assert index["version"] == cp.INDEX_VERSION == 7 and index["climateGrid"] == GRID
    cut(tmp_path, only=[B])
    cp.add_ice(tmp_path, {}, set())
    index = json.loads((tmp_path / "index7.json").read_text())
    assert index["climateGrid"] == GRID and index["version"] == 7 and {"ground", "depth"} <= set(index)


def test_fill_climate_gives_every_tile_chelsa_covers_a_climate_piece(tmp_path):
    cut(tmp_path)
    cp.add_climate_grid(tmp_path, GRID)
    before = json.loads((tmp_path / "index7.json").read_text())
    a_bytes = (tmp_path / f"{tile_id(*A)}.climate.binz").read_bytes()
    added = cp.fill_climate(tmp_path, read_band)
    index = json.loads((tmp_path / "index7.json").read_text())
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


def test_index7_names_tiles_as_the_cutter_does():
    # The browser builds a tile's name from ground[which]["cog"], never from the folder's name
    for which, cog in (("30", 10), ("90", 30)):
        assert cp.TILE_COG[which] == cog
        assert cp._tile_name(which, 61, -7) == f"Copernicus_DSM_COG_{cog}_N61_00_W007_00_DEM"

def test_write_index_writes_only_index7(tmp_path):
    cp.write_index(tmp_path, {"tiles": {"earth_x01_y02": {"pieces": ["lakes"], "ice": False}}, "ice": {}, "climateGrid": {"cols": 4}})
    got = json.loads((tmp_path / "index7.json").read_text())
    assert got["version"] == 7 == cp.INDEX_VERSION
    assert got["tiles"] == {"earth_x01_y02": {"pieces": ["lakes"], "ice": False}} and got["climateGrid"] == {"cols": 4}
    assert got["ground"]["30"] == {"folder": "ground30/", "cog": 10, "chunk": 256, "quant": 0.25, "offsetQ": 12000, "sea": -32768}
    assert got["ground"]["90"] == {**got["ground"]["30"], "folder": "ground90/", "cog": 30}
    assert got["depth"] == {"index": "depth/index.json"}
    assert not (tmp_path / "index.json").exists()


def test_write_index_leaves_an_old_index_json_alone(tmp_path):
    (tmp_path / "index.json").write_text('{"version":6}')
    cp.write_index(tmp_path, {"tiles": {}, "ice": {}, "climateGrid": {}})
    assert (tmp_path / "index.json").read_text() == '{"version":6}'


def test_partial_recut_keeps_the_index_whole(tmp_path):
    cut(tmp_path)
    cp.add_climate_grid(tmp_path, GRID)
    cp.add_ice(tmp_path, {"greenland": {"chunk": 256}}, {A})
    keys = {"version", "tiles", "ice", "climateGrid", "ground", "depth"}
    assert set(json.loads((tmp_path / "index7.json").read_text())) == keys
    cp.add_climate_grid(tmp_path, GRID)
    assert set(json.loads((tmp_path / "index7.json").read_text())) == keys
    got = cp.add_ice(tmp_path, {"greenland": {"chunk": 256}}, {B})
    assert set(got) == keys and got["climateGrid"] == GRID and len(got["tiles"]) >= 2
    cut(tmp_path, only=[B])
    again = json.loads((tmp_path / "index7.json").read_text())
    assert set(again) == keys and again["ice"] == {"greenland": {"chunk": 256}} and again["climateGrid"] == GRID
    assert not (tmp_path / "index.json").exists()


@pytest.mark.parametrize("argv", [["--copernicus", "30"], ["--dateline"], ["--drop-source"], ["--force"], ["--index-only"], ["--floors", "1,2,3,4"], ["--dry"], ["--index7"]])
def test_no_old_flags(argv):
    with pytest.raises(SystemExit):
        cp.main(argv)


def test_index_json_is_written_nowhere():
    import inspect

    src = inspect.getsource(cp)
    assert "index_path.write_text(" not in src and '"index.json").write_text(' not in src


# ---- Streams pieces: the same format as rivers, cut from the streams network into an existing index7.json

def synthetic_streams():
    # stream 0 in A, stream 1 in B, stream 2 crosses the edge; stream 0 flows into stream 2 and the rest into a drawn river (-1)
    lat = MID_LAT + 1.0
    shapes = [
        np.array([[EDGE - 3.0, lat], [EDGE - 1.5, lat]], np.float32),
        np.array([[EDGE + 1.0, lat], [EDGE + 3.0, lat]], np.float32),
        np.array([[EDGE - 1.5, lat], [EDGE + 0.5, lat]], np.float32),
    ]
    off, xy, bbox = _pack(shapes)
    return {"off": off, "xy": xy, "bbox": bbox, "q": np.array([0.1, 0.2, 0.3], np.float32), "down": np.array([2, -1, -1], np.int64)}


def test_cut_streams_writes_pieces_and_lists_them(tmp_path):
    before = cut(tmp_path)
    sizes = cp.cut_streams(tmp_path, synthetic_streams())
    names = {f"{tile_id(*A)}.streams.binz", f"{tile_id(*B)}.streams.binz"}
    assert set(sizes) == names and all(sizes[n] == (tmp_path / n).stat().st_size for n in names)
    a = read_rivers(gunzip((tmp_path / f"{tile_id(*A)}.streams.binz").read_bytes()))
    b = read_rivers(gunzip((tmp_path / f"{tile_id(*B)}.streams.binz").read_bytes()))
    assert a["reach_id"].tolist() == [0, 2] and b["reach_id"].tolist() == [1, 2]  # ids of the streams network
    assert a["down"].tolist() == [2, -1] and a["q"].tolist() == pytest.approx([0.1, 0.3])
    written = json.loads((tmp_path / "index7.json").read_text())
    for tile in (A, B):
        assert written["tiles"][tile_id(*tile)]["pieces"] == [*before[tile_id(*tile)]["pieces"], "streams"]
        assert written["tiles"][tile_id(*tile)]["ice"] == before[tile_id(*tile)]["ice"]
    assert {k: v for k, v in written["tiles"].items() if k not in names and k not in (tile_id(*A), tile_id(*B))} == {
        k: v for k, v in before.items() if k not in (tile_id(*A), tile_id(*B))}
    assert {k: v for k, v in written.items() if k != "tiles"}.keys() >= {"version", "ground", "depth"}


def test_cut_streams_twice_lists_once(tmp_path):
    cut(tmp_path)
    cp.cut_streams(tmp_path, synthetic_streams())
    first = (tmp_path / "index7.json").read_text()
    cp.cut_streams(tmp_path, synthetic_streams())
    assert (tmp_path / "index7.json").read_text() == first
    assert json.loads(first)["tiles"][tile_id(*A)]["pieces"].count("streams") == 1


def test_a_tile_with_streams_only_gets_its_own_entry(tmp_path):
    cut(tmp_path)
    far = {"off": np.array([0, 2], np.int64), "xy": np.array([[EDGE + 50.0, 20.0], [EDGE + 50.5, 20.1]], np.float32),
           "bbox": np.array([[EDGE + 50.0, 20.0, EDGE + 50.5, 20.1]], np.float32), "q": np.array([1.0], np.float32), "down": np.array([-1], np.int64)}
    cp.cut_streams(tmp_path, far)
    tiles = json.loads((tmp_path / "index7.json").read_text())["tiles"]
    new = [t for t in tiles if t not in (tile_id(*A), tile_id(*B))]
    assert any(tiles[t] == {"pieces": ["streams"], "ice": False} for t in new)


def _stream_tiles(tmp_path):
    cut(tmp_path)
    far = {"off": np.array([0, 2], np.int64), "xy": np.array([[EDGE + 50.0, 20.0], [EDGE + 50.5, 20.1]], np.float32),
           "bbox": np.array([[EDGE + 50.0, 20.0, EDGE + 50.5, 20.1]], np.float32), "q": np.array([1.0], np.float32), "down": np.array([-1], np.int64)}
    both = {k: np.concatenate([synthetic_streams()[k][:-1] if k == "off" else synthetic_streams()[k], far[k]]) for k in ("xy", "bbox", "q", "down")}
    both["off"] = np.concatenate([synthetic_streams()["off"], [synthetic_streams()["off"][-1] + 2]])
    cp.cut_streams(tmp_path, both)
    return json.loads((tmp_path / "index7.json").read_text())["tiles"]


def test_a_full_recut_keeps_streams_and_streams_only_tiles(tmp_path):
    before = _stream_tiles(tmp_path)
    only_streams = [t for t, v in before.items() if v["pieces"] == ["streams"]]
    assert only_streams
    cut(tmp_path)  # lakes, rivers and climate again, over the same folder
    after = json.loads((tmp_path / "index7.json").read_text())["tiles"]
    assert after[tile_id(*A)]["pieces"] == ["lakes", "rivers", "climate", "streams"]
    assert all(after[t] == before[t] for t in only_streams)


def test_a_tiles_recut_keeps_streams_in_the_recut_tile(tmp_path):
    before = _stream_tiles(tmp_path)
    cut(tmp_path, only=[A])
    after = json.loads((tmp_path / "index7.json").read_text())["tiles"]
    assert after == before


def test_streams_are_listed_only_while_their_file_exists(tmp_path):
    _stream_tiles(tmp_path)
    (tmp_path / f"{tile_id(*A)}.streams.binz").unlink()
    cut(tmp_path)
    assert "streams" not in json.loads((tmp_path / "index7.json").read_text())["tiles"][tile_id(*A)]["pieces"]


def test_cut_streams_warns_for_a_tile_without_streams(tmp_path, capsys):
    cut(tmp_path)
    assert cp.cut_streams(tmp_path, synthetic_streams(), only=[(1, 1)]) == {}
    assert "tile 1,1 has no streams" in capsys.readouterr().err


def _a_only():
    # stream 0 of synthetic_streams alone: it touches tile A only
    s = synthetic_streams()
    return {"off": s["off"][:2], "xy": s["xy"][: s["off"][1]], "bbox": s["bbox"][:1], "q": s["q"][:1], "down": np.array([-1], np.int64)}


def test_a_full_streams_recut_clears_tiles_that_no_longer_have_streams(tmp_path):
    before = _stream_tiles(tmp_path)
    only_streams = [t for t, v in before.items() if v["pieces"] == ["streams"]]
    assert only_streams
    stray = tmp_path / "x9_9.streams.binz"  # a streams piece the index never listed
    stray.write_bytes(b"old")
    sizes = cp.cut_streams(tmp_path, _a_only())
    assert set(sizes) == {f"{tile_id(*A)}.streams.binz"}
    assert sorted(p.name for p in tmp_path.glob("*.streams.binz")) == [f"{tile_id(*A)}.streams.binz"]
    after = json.loads((tmp_path / "index7.json").read_text())["tiles"]
    assert after[tile_id(*A)] == before[tile_id(*A)]
    # B keeps its other pieces and its ice flag; the tiles made for their streams alone go
    assert after[tile_id(*B)] == {**before[tile_id(*B)], "pieces": [p for p in before[tile_id(*B)]["pieces"] if p != "streams"]}
    assert all(t not in after for t in only_streams)
    assert {t: v for t, v in after.items() if t not in (tile_id(*B),)} == {
        t: v for t, v in before.items() if t not in (tile_id(*B), *only_streams)}


def test_a_streams_only_entry_with_ice_keeps_its_entry(tmp_path):
    _stream_tiles(tmp_path)
    index = json.loads((tmp_path / "index7.json").read_text())
    tid = next(t for t, v in index["tiles"].items() if v["pieces"] == ["streams"])
    index["tiles"][tid]["ice"] = True
    (tmp_path / "index7.json").write_text(json.dumps(index))
    cp.cut_streams(tmp_path, _a_only())
    assert json.loads((tmp_path / "index7.json").read_text())["tiles"][tid] == {"pieces": [], "ice": True}


def test_a_streams_recut_of_some_tiles_leaves_the_others(tmp_path):
    before = _stream_tiles(tmp_path)
    files = sorted(p.name for p in tmp_path.glob("*.streams.binz"))
    cp.cut_streams(tmp_path, _a_only(), only=[A])
    assert sorted(p.name for p in tmp_path.glob("*.streams.binz")) == files
    assert json.loads((tmp_path / "index7.json").read_text())["tiles"] == before
