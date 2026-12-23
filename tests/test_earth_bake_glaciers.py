"""The bake's mountain glaciers: the share on a tile's pixels, the ice file, and which tiles bake 18 changes."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import earth_bake as eb  # noqa: E402
import earth_hydro  # noqa: E402
from earth_frame import MercatorFrame, PolarFrame  # noqa: E402
from earth_ice import IceSample  # noqa: E402
from earth_polar import POLE_TILE  # noqa: E402
from tile_pack import unpack_heights, unpack_planes  # noqa: E402

ALPS = MercatorFrame(41, 28)
MID_LON, MID_LAT = ALPS.centre_lonlat()
EVERYWHERE = (-180.0, -90.0, 180.0, 90.0)


class BoxShares:
    """Glacier all over one lon/lat box and nowhere else."""

    def __init__(self, box=None, share=1.0):
        self.box, self.share, self.reads = box, share, 0

    def at(self, lon, lat, footprint_m=None):
        self.reads += 1
        lon, lat = np.broadcast_arrays(lon, lat)
        if self.box is None:
            return np.zeros(lon.shape, dtype=np.float32)
        w, s, e, n = self.box
        return np.where((lon >= w) & (lon < e) & (lat >= s) & (lat < n), self.share, 0.0).astype(np.float32)

    def any_in(self, bounds, footprint_m=None):
        if self.box is None:
            return False
        (w, s, e, n), (w2, s2, e2, n2) = self.box, bounds
        return w <= e2 and w2 <= e and s <= n2 and s2 <= n


class WavyShares(BoxShares):
    """A share that varies with the place and with the width it is averaged over."""

    def __init__(self):
        super().__init__(EVERYWHERE)

    def at(self, lon, lat, footprint_m=None):
        wave = 0.5 + 0.4 * np.sin(np.asarray(lon) * 9.0) * np.cos(np.asarray(lat) * 11.0)
        return (wave + np.asarray(footprint_m) * 1e-5).astype(np.float32)


def _use(monkeypatch, shares):
    monkeypatch.setattr(eb, "load_shares", lambda: shares)
    return shares


def _bedmachine(cover, ice) -> IceSample:
    cover, ice = np.broadcast_arrays(np.asarray(cover, np.float32), np.asarray(ice, np.float32))
    zero = np.zeros(cover.shape, np.float32)
    return IceSample(cover=cover, ice=ice, floating=zero, ocean=zero, surface_m=zero, bed_m=zero)


def _masks(n, margin):
    shape = (n + 2 * margin,) * 2
    return np.ones(shape, dtype=bool), np.zeros(shape, dtype=bool)


def test_sea_and_lake_win(monkeypatch):
    _use(monkeypatch, BoxShares(EVERYWHERE))
    n, margin = 32, 4
    land, lake = _masks(n, margin)
    land[:, :10] = False
    lake[20:25, 20:25] = True
    got = eb.glacier_on_tile(ALPS, n, margin, land, lake, None)
    assert got.shape == land.shape
    np.testing.assert_array_equal(got, (land & ~lake).astype(np.float32))
    assert eb.glacier_on_tile(ALPS, n, margin, ~land & lake, lake, None) is None


def test_bedmachine_wins(monkeypatch):
    _use(monkeypatch, BoxShares(EVERYWHERE))
    n, margin = 32, 4
    land, lake = _masks(n, margin)
    cover = np.full(land.shape, 0.4)
    cover[:, :12] = 1.0
    cover[:, 30:] = np.nan
    got = eb.glacier_on_tile(ALPS, n, margin, land, lake, _bedmachine(cover, 0.0))
    assert (got[:, :12] == 0.0).all() and (got[:, 12:] == 1.0).all()
    assert eb.glacier_on_tile(ALPS, n, margin, land, lake, _bedmachine(np.ones(land.shape), 0.0)) is None


def test_a_tile_far_from_glaciers_is_not_read(monkeypatch):
    shares = _use(monkeypatch, BoxShares((100.0, 0.0, 101.0, 1.0)))
    assert eb.glacier_on_tile(ALPS, 32, 4, *_masks(32, 4), None) is None
    assert shares.reads == 0


def test_codes():
    share = np.zeros((8, 8), np.float32)
    share[:4] = 1.0
    share[4:6, 0] = 1.0  # two pixels of a square of four
    codes = eb.ice_codes(share, None, 4)
    assert codes.shape == (4, 4, 1) and codes.dtype == np.uint8
    assert (codes[:2] == 255).all() and (codes[3] == 1).all()
    assert codes[2, :, 0].tolist() == [128, 1, 1, 1]
    assert eb.ice_codes(None, None, 4) is None
    assert eb.ice_codes(np.zeros((8, 8), np.float32), _bedmachine(np.ones((8, 8)), 1.0), 4) is None


def test_tile_with_both_kinds():
    glacier = np.zeros((8, 8), np.float32)
    glacier[:, 6:] = 1.0
    cover = np.zeros((8, 8), np.float32)
    cover[:, :4] = 1.0
    cover[:, 4:6] = 0.4
    ice = np.zeros((8, 8), np.float32)
    ice[:, :2] = 1.0
    ice[:, 4:6] = 0.4  # under half covered: BedMachine has no say, and there is no glacier
    codes = eb.ice_codes(glacier, _bedmachine(cover, ice), 4)
    assert (codes[..., 0] == [255, 1, 1, 255]).all()


@pytest.mark.parametrize(
    "a, b, south",
    [
        (MercatorFrame(41, 28), MercatorFrame(42, 28), False),
        (MercatorFrame(41, 28), MercatorFrame(41, 29), True),
        (PolarFrame("n", 16, 12), PolarFrame("n", 17, 12), False),
        (PolarFrame("n", 16, 12), PolarFrame("n", 16, 13), True),
    ],
)
def test_neighbours_agree(monkeypatch, a, b, south):
    _use(monkeypatch, WavyShares())
    n, margin = 65, 8

    def read(frame):
        lon, lat = frame.lonlat(n, margin)
        land, lake = np.sin(lon * 7.0) > -0.8, np.cos(lat * 13.0) > 0.9
        cover = 0.5 + 0.5 * np.sin(lat * 5.0 + lon)
        return eb.glacier_on_tile(frame, n, margin, land, lake, _bedmachine(cover, 0.0))

    ga, gb = (read(f).T if south else read(f) for f in (a, b))
    edge = ga[:, margin + n - 1]
    assert (edge > 0.0).any() and (edge == 0.0).any()
    np.testing.assert_array_equal(edge, gb[:, margin])


def _stand_ins(monkeypatch, ground_m=1500.0, land=True):
    """Everything bake_tile reads but the glaciers: flat ground, a cold dry climate, one lake in the west
    of the Alps tile and a big river from west to east through its middle."""
    monkeypatch.setattr(eb, "read_ground", lambda frame, n, margin: (np.full((n + 2 * margin,) * 2, ground_m, np.float32), np.full((n + 2 * margin,) * 2, land)))

    def climate(frame, n=512, margin=16):
        shape = (n + 2 * margin,) * 2
        return {"temp": np.full(shape, 4.0, np.float32), "precip": np.full(shape, 900.0, np.float32), "season": np.full(shape, 600.0, np.float32)}

    monkeypatch.setattr(eb, "read_climate", climate)
    monkeypatch.setattr(MercatorFrame, "ice", lambda self, n, margin, grids=None: None)
    monkeypatch.setattr(PolarFrame, "ice", lambda self, n, margin, grids=None: None)
    x, y = MID_LON - 1.0, MID_LAT + 0.8
    ring = np.array([(x - 0.3, y - 0.3), (x + 0.3, y - 0.3), (x + 0.3, y + 0.3), (x - 0.3, y + 0.3), (x - 0.3, y - 0.3)])
    lakes = {"off": np.array([0, 5]), "xy": ring, "bbox": np.array([[*ring.min(axis=0), *ring.max(axis=0)]]), "ring_lake": np.array([0]), "elev": np.array([1500.0]), "depth": np.array([40.0])}  # fmt: skip
    monkeypatch.setattr(earth_hydro, "load_lakes", lambda: lakes)
    line = np.stack([MID_LON + np.linspace(-2.0, 2.0, 200), np.full(200, MID_LAT)], axis=1)
    net = {**earth_hydro.build_network([line], [900.0], [1], [0]), "drawn_rules": np.zeros(1)}
    monkeypatch.setattr(earth_hydro, "load_map_rivers", lambda: net)


def test_ice_file_and_meta_written(monkeypatch, tmp_path):
    _stand_ins(monkeypatch)
    _use(monkeypatch, BoxShares((MID_LON - 9.0, 30.0, MID_LON, 60.0)))
    n = 128
    meta = eb.bake_tile(ALPS, n=n, worlds_dir=tmp_path)
    assert meta["iceSize"] == 64 and json.loads((tmp_path / f"{ALPS.id}.json").read_text())["iceSize"] == 64
    codes = unpack_planes((tmp_path / f"{ALPS.id}.ice.u8z").read_bytes(), 64, 1)[..., 0]
    masks = unpack_planes((tmp_path / f"{ALPS.id}.masks.u8z").read_bytes(), n)
    lake = masks[..., 1] == 255
    assert lake.any() and (codes[lake[::2, ::2] & lake[1::2, 1::2]] == 1).all()  # the lake stays a lake
    assert (codes[40:, :32] == 255).all() and (codes[:, 32:] == 1).all()
    # The river is drawn and cut off the ice alone
    river, h = masks[..., 0], unpack_heights((tmp_path / f"{ALPS.id}.height.u16z").read_bytes(), n, eb.MAP_HEIGHT_OFFSET, eb.MAP_HEIGHT_STEP)
    assert not river[:, :64].any() and river[:, 66:].max() == 255
    drawn = [x for r in json.loads((tmp_path / f"{ALPS.id}.rivers.json").read_text()) for x, *_ in r["points"]]
    assert drawn and min(drawn) > -0.02 * eb.WORLD_SPAN_M  # x runs from the tile's middle
    assert h[58:70, :64].min() == h[100, 10] and h[58:70, 66:].min() < h[100, 100] - 0.1


@pytest.mark.parametrize("closed", [True, False])
def test_a_river_stays_whole_across_a_pocket_of_sea_the_bake_fills(monkeypatch, tmp_path, closed):
    """The sea in a hollow with no way to the tile's edge is filled as dry ground, and the river crosses it.
    One that reaches the edge stays sea, in the tile beyond too, and hides the river."""
    _stand_ins(monkeypatch)
    _use(monkeypatch, BoxShares())
    n, m = 128, eb.MARGIN_PX

    def read_ground(frame, n, margin):
        land = np.ones((n + 2 * margin,) * 2, bool)
        land[m + 56 : m + 72 if closed else None, m + 36 : m + 76] = False
        return np.where(land, 1500.0, -40.0).astype(np.float32), land

    monkeypatch.setattr(eb, "read_ground", read_ground)
    eb.bake_tile(ALPS, n=n, worlds_dir=tmp_path)
    h = unpack_heights((tmp_path / f"{ALPS.id}.height.u16z").read_bytes(), n, eb.MAP_HEIGHT_OFFSET, eb.MAP_HEIGHT_STEP)
    river = unpack_planes((tmp_path / f"{ALPS.id}.masks.u8z").read_bytes(), n)[..., 0]
    assert (h[60:68, 58:74].min() > 0.0) == closed
    x = [(p[0] / eb.WORLD_SPAN_M + 0.5) * (n - 1) for r in json.loads((tmp_path / f"{ALPS.id}.rivers.json").read_text()) for p in r["points"]]
    drawn = np.histogram(x, bins=np.arange(55.5, 74.0, 2.0))[0]
    assert drawn.all() if closed else not drawn.any()
    assert (river[56:72, 56:74].max(axis=0) > 100).all() if closed else not river[56:72, 56:74].any()


@pytest.mark.parametrize("outside", [np.nan, 0.0])
def test_a_bake_with_both_kinds_of_ice(monkeypatch, tmp_path, outside):
    """From west to east: BedMachine's ice, a glacier beyond its cover, bare ground it covers under the
    same outline, that glacier again, and open ground. The river crosses them all."""
    _stand_ins(monkeypatch)
    _use(monkeypatch, BoxShares((MID_LON - 1.6, 30.0, MID_LON, 60.0)))

    def ice(self, n, margin, grids=None):
        lon, _ = self.lonlat(n, margin)
        sheet, bare = lon < MID_LON - 1.6, (lon >= MID_LON - 1.2) & (lon < MID_LON - 0.2)
        s = _bedmachine(np.where(sheet | bare, 1.0, outside), np.where(sheet, 1.0, np.where(bare, 0.0, outside)))
        s.surface_m = np.full(lon.shape, 1500.0, np.float32)
        return s

    monkeypatch.setattr(MercatorFrame, "ice", ice)
    if np.isnan(outside):  # the heights need numbers (sample_grid gives 0); the ice's readers allow NaN
        monkeypatch.setattr(eb, "apply_ice", lambda elev_m, s: (elev_m, np.zeros(elev_m.shape, dtype=bool)))
    n = 128
    meta = eb.bake_tile(ALPS, n=n, worlds_dir=tmp_path)
    codes = unpack_planes((tmp_path / f"{ALPS.id}.ice.u8z").read_bytes(), meta["iceSize"], 1)[..., 0]
    south = codes[40:]  # clear of the lake
    assert (south[:, :14] == 255).all() and (south[:, 16:28] == 1).all()  # 14.8 and 28.9 are the bare ground's ends
    assert (south[:, 30:31] == 255).all() and (south[:, 32:] == 1).all()
    river = unpack_planes((tmp_path / f"{ALPS.id}.masks.u8z").read_bytes(), n)[..., 0]
    assert not river[:, :29].any() and not river[:, 59:63].any()
    assert river[:, 32:56].max() == 255 and river[:, 66:].max() == 255
    drawn = [x for r in json.loads((tmp_path / f"{ALPS.id}.rivers.json").read_text()) for x, *_ in r["points"]]
    col = np.array(drawn) / eb.WORLD_SPAN_M * (n - 1) + (n - 1) / 2.0
    on_bare, on_open = (col > 28.5) & (col < 59.0), col > 62.5
    assert on_bare.any() and on_open.any() and (on_bare | on_open).all()


def test_the_full_size_is_1024():
    codes = eb.ice_codes(np.ones((eb.TILE_PX,) * 2, np.float32), None)
    assert codes.shape == (1024, 1024, 1)


def test_stale_ice_file_removed(monkeypatch, tmp_path):
    _stand_ins(monkeypatch)
    _use(monkeypatch, BoxShares())
    stale = tmp_path / f"{ALPS.id}.ice.u8z"
    stale.write_bytes(b"old")
    meta = eb.bake_tile(ALPS, n=128, worlds_dir=tmp_path)
    assert not stale.exists() and "iceSize" not in meta


def test_the_flat_sea_at_a_pole_has_no_ice_file(monkeypatch, tmp_path):
    _stand_ins(monkeypatch, ground_m=-4000.0, land=False)
    _use(monkeypatch, BoxShares(EVERYWHERE))
    pole = PolarFrame("n", POLE_TILE, POLE_TILE)
    stale = tmp_path / f"{pole.id}.ice.u8z"
    stale.write_bytes(b"old")
    meta = eb.bake_tile(pole, n=128, worlds_dir=tmp_path)
    assert (tmp_path / f"{pole.id}.json").exists() and not stale.exists() and "iceSize" not in meta


def test_changed_since_17(monkeypatch):
    n, margin = 128, 16
    west, south, east, north = ALPS.bounds(n, margin)
    inner_west = ALPS.bounds(n, 0)[0]
    none = {"changed_bbox": np.zeros((0, 4))}
    monkeypatch.setattr(eb, "load_map_rivers", lambda: none)
    _use(monkeypatch, BoxShares())
    assert not eb.changed_since_17(ALPS, n, margin)
    # In the margin alone, whatever the ground there is
    _use(monkeypatch, BoxShares((west - 1.0, south, (west + inner_west) / 2.0, north)))
    assert eb.changed_since_17(ALPS, n, margin)
    # A block with ice beside the tile, but none on it
    beside = BoxShares((west - 1.0, south, west - 0.01, north))
    beside.any_in = lambda *a, **k: True
    _use(monkeypatch, beside)
    assert not eb.changed_since_17(ALPS, n, margin)
    # A river the glaciers change, reaching into the margin; and one that does not
    monkeypatch.setattr(eb, "load_map_rivers", lambda: {"changed_bbox": np.array([[west - 1.0, south, west + 0.01, north]])})
    assert eb.changed_since_17(ALPS, n, margin)
    monkeypatch.setattr(eb, "load_map_rivers", lambda: {"changed_bbox": np.array([[east + 0.01, south, east + 1.0, north]])})
    assert not eb.changed_since_17(ALPS, n, margin)


def _overview(monkeypatch, tmp_path, name, shares, land=True):
    """The overview's pixels, all lowland (or sea), with no lakes, no BedMachine and no climate files."""
    from PIL import Image

    _use(monkeypatch, shares)
    monkeypatch.setattr(eb, "CACHE_DIR", tmp_path / "none")
    monkeypatch.setattr(eb.earth_source, "ground", lambda which="90": None)
    monkeypatch.setattr(eb.earth_source, "depth", lambda: None)
    monkeypatch.setattr(eb.earth_source, "sample", lambda lon, lat, *_: (np.full(len(lon), 100.0 if land else -100.0, np.float32), np.full(len(lon), land)))
    monkeypatch.setattr(eb, "ice_at", lambda u, v: None)
    monkeypatch.setattr(eb.earth_ice, "ice_at_lonlat", lambda lon, lat: None)
    monkeypatch.setattr(earth_hydro, "load_lakes", lambda: {"bbox": np.zeros((0, 4))})
    path = eb.write_overview(tmp_path, 256) if name == "mercator" else eb.write_polar_overview(name, tmp_path, 128)
    with Image.open(path) as img:
        return np.asarray(img).astype(int)


@pytest.mark.parametrize(
    "name, box, inside, outside",
    [
        ("mercator", (0.0, 40.0, 30.0, 60.0), (90, 138), (90, 100)),  # rows, columns of 256
        ("n", (80.0, 80.0, 100.0, 89.0), (64, 110), (64, 20)),  # 90 E is +x on the polar maps
        ("s", (80.0, -89.0, 100.0, -80.0), (64, 110), (64, 20)),
    ],
)
def test_overviews_show_the_glaciers(monkeypatch, tmp_path, name, box, inside, outside):
    img = _overview(monkeypatch, tmp_path, name, BoxShares(box))
    assert img[inside].min() > 220 and img[outside].max() < 180
    sea = _overview(monkeypatch, tmp_path, name, BoxShares(box), land=False)
    assert sea[inside].max() < 200


def test_an_overview_pixel_averages_the_ice_in_it(monkeypatch):
    size = 360  # a degree a pixel
    at = lambda x, y: (x - 180.0, 90.0 - y / 2.0)  # noqa: E731
    lon2, lat2 = at(*np.meshgrid(np.arange(size) + 0.5, np.arange(size) + 0.5))
    _use(monkeypatch, BoxShares((10.0, 20.0, 11.25, 21.0)))
    got = eb.glacier_cover(lon2, lat2, at)
    assert got.shape == (size, size)
    assert (got[138:140, 190] == 1.0).all() and (got[138:140, 191] == 0.25).all()
    assert got.sum() == 2.5


def test_no_glacier_white_on_sea_that_stands_above_zero(monkeypatch, tmp_path):
    """Thin BedMachine cover can lift a sea pixel's height over 0; the land mask still says sea."""
    monkeypatch.setattr(eb, "CACHE_DIR", tmp_path / "none")
    land = np.zeros((8, 8), dtype=bool)
    land[:, 4:] = True
    zero, sample = np.zeros((8, 8)), _bedmachine(np.full((8, 8), 0.4), 0.4)
    img, bare = (eb._relief_colours(np.full((8, 8), 50.0), land, zero, sample, g, zero, zero, 900.0) for g in (np.ones((8, 8)), zero))
    np.testing.assert_array_equal(img[:, :4], bare[:, :4])
    assert (img[:, 4:] > 230).all()


def test_the_overviews_ice_leaves_bedmachines_ground_alone(monkeypatch, tmp_path):
    monkeypatch.setattr(eb, "CACHE_DIR", tmp_path / "none")
    rgb = np.full((8, 8, 3), 100.0)
    cover = np.zeros((8, 8))
    cover[:, :4] = 1.0
    zero = np.zeros((8, 8))
    got = eb._tint_permanent_ice(rgb, np.full((8, 8), 50.0), 8, _bedmachine(cover, 0.0), np.ones((8, 8)), zero, zero)
    assert (got[:, :4] == 100.0).all() and (got[:, 4:] > 230.0).all()
