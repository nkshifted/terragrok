"""Region files: which natural region each cell of a map tile is in (experiments/earth_regions.py)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "experiments"))

import earth_polar  # noqa: E402
import earth_regions as er  # noqa: E402
from earth_frame import MercatorFrame, PolarFrame  # noqa: E402
from earth_grid import GRID, WORLD_SPAN_M, merc_to_lonlat  # noqa: E402
from paths import OUT_DIR  # noqa: E402
from tile_pack import unpack_planes  # noqa: E402

SHP = OUT_DIR / "earth_cache" / "ecoregions" / "shp" / "Ecoregions2017.shp"


def box(west: float, south: float, east: float, north: float) -> list:
    """A ring clockwise from the south west, as a shapefile's outer ring goes."""
    return [(west, south), (west, north), (east, north), (east, south), (west, south)]


def at(codes: np.ndarray, lon: float, lat: float) -> int:
    p = codes.shape[1] // 360
    return int(codes[int((90 - lat) * p), int((lon + 180) * p)])


def test_a_shape_gives_its_code_plus_one_inside_and_nothing_outside():
    a = er.draw_regions([({"type": "Polygon", "coordinates": [box(10, 20, 14, 23)]}, 5)], per_degree=4)
    assert a.dtype == np.uint16 and a.shape == (720, 1440)
    assert at(a, 12, 21) == 6 and at(a, 9.5, 21) == 0 and at(a, 12, 23.5) == 0
    assert (a == 6).sum() == 4 * 4 * 3 * 4  # rows run from the north, 4 cells a degree
    assert (a != 0).sum() == (a == 6).sum()


def test_a_hole_stays_empty_until_the_fill():
    shape = {"type": "Polygon", "coordinates": [box(0, 0, 10, 10), box(4, 4, 6, 6)[::-1]]}
    a = er.draw_regions([(shape, 0)], per_degree=4)
    assert at(a, 5, 5) == 0 and at(a, 2, 5) == 1
    assert at(er.fill_coast(a), 5, 5) == 1


def test_the_coast_fill_reaches_12_cells_and_not_13():
    a = np.zeros((60, 100), dtype=np.uint16)
    a[30, 50] = 7
    f = er.fill_coast(a)
    assert f[30, 62] == 7 and f[30, 63] == 0
    assert f[18, 50] == 7 and f[17, 50] == 0
    assert f.dtype == np.uint16 and a.sum() == 7  # the drawing itself is left alone


def test_the_coast_fill_takes_the_nearest_and_wraps_at_180(monkeypatch):
    a = np.zeros((60, 100), dtype=np.uint16)
    a[30, 99], a[30, 20] = 7, 9
    f = er.fill_coast(a)
    assert f[30, 9] == 7 and f[30, 10] == 9  # column 9 is nearer to 99, round the join, than to 20
    assert f[30, 87] == 7 and f[30, 86] == 0
    monkeypatch.setattr(er, "FILL_BAND", 7)  # a large drawing is filled in bands of rows: no seam
    np.testing.assert_array_equal(er.fill_coast(a), f)


def test_tiles_read_the_cell_middles_wherever_they_lie():
    # A code for every half-degree square, on a drawing of 60 cells a degree (kept to two values a
    # byte's worth): any slip in where a cell is read shows as a wrong code at some square's edge
    p = 60
    rows, cols = np.arange(180 * p) // 30, np.arange(360 * p) // 30
    codes = ((rows[:, None] * 31 + cols[None, :]) % 251 + 1).astype(np.uint16)

    def expected(lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        return codes[np.floor((90 - lat) * p).astype(int), np.floor((lon + 180) * p).astype(int) % (360 * p)]

    mid = (np.arange(256) + 0.5) / 256
    # Neighbouring Mercator tiles, the second pair across the 180 degree line
    for gi, gj in ((40, 10), (41, 10), (79, 10), (0, 10)):
        lon = np.array([merc_to_lonlat((gi + f) / GRID, 0.5)[0] for f in mid])
        lat = np.array([merc_to_lonlat(0.5, (gj + f) / GRID)[1] for f in mid])
        np.testing.assert_array_equal(er.tile_regions(codes, MercatorFrame(gi, gj)), expected(lon[None, :], lat[:, None]))
    # A polar tile: the same places read the same codes, whichever map asks
    i, j = earth_polar.tile_at("n", 30.0, 82.0)
    x = (i - earth_polar.POLE_TILE - 0.5 + mid) * WORLD_SPAN_M
    z = (j - earth_polar.POLE_TILE - 0.5 + mid) * WORLD_SPAN_M
    lon, lat = earth_polar.xz_to_lonlat("n", *np.meshgrid(x, z))
    np.testing.assert_array_equal(er.tile_regions(codes, PolarFrame("n", i, j)), expected(lon, lat))


def test_only_a_tile_of_two_or_more_codes_has_a_file(tmp_path):
    # Region 300 west of the middle of tile 40, region 5 east of it and in all of tile 41
    lon = merc_to_lonlat(40.5 / GRID, 0.5)[0]
    codes = er.draw_regions(
        [({"type": "Polygon", "coordinates": [box(lon - 20, -10, lon, 80)]}, 299),
         ({"type": "Polygon", "coordinates": [box(lon, -10, lon + 30, 80)]}, 4)], per_degree=8)
    biomes = [0] * 848
    frames = [MercatorFrame(40, 30), MercatorFrame(41, 30), MercatorFrame(0, 30)]
    er.write_tiles(codes, biomes, frames, tmp_path)
    index = json.loads((tmp_path / "index.json").read_text())
    assert index == {"version": 1, "n": 256, "biomes": biomes,
                     "tiles": {"earth_x40_y30": [5, 300], "earth_x41_y30": [5]}}
    assert sorted(f.name for f in tmp_path.iterdir()) == ["earth_x40_y30.u8z", "index.json"]
    plane = unpack_planes((tmp_path / "earth_x40_y30.u8z").read_bytes(), 256, 1)[..., 0]
    np.testing.assert_array_equal(np.array([5, 300])[plane], er.tile_regions(codes, frames[0]))

    # Made again from another drawing, a few tiles at a time: the others stay, stale files go
    er.write_tiles(np.zeros_like(codes), biomes, frames[:1], tmp_path, keep=True)
    assert json.loads((tmp_path / "index.json").read_text())["tiles"] == {"earth_x41_y30": [5]}
    assert [f.name for f in tmp_path.iterdir()] == ["index.json"]


def test_every_tile_of_the_three_maps_is_made():
    ids = [f.id for f in er.all_frames()]
    assert len(ids) == len(set(ids)) == 80 * 80 + 2 * 35 * 35
    assert [er.frame_of(i).id for i in ("earth_x42_y10", "earth_n_x17_y17", "earth_s_x00_y34")] == [
        "earth_x42_y10", "earth_n_x17_y17", "earth_s_x00_y34"]
    with pytest.raises(SystemExit):
        er.frame_of("earth_closeup_muir")


@pytest.mark.skipif(not SHP.exists(), reason="the Ecoregions 2017 shapefile is not here")
def test_known_places_are_in_their_regions():
    places = {(42.0, -93.5): 389, (-36.0, -61.0): 577, (37.9, -122.6): 360, (25.6, -80.9): 582, (-17.5, -57.0): 585}
    shapes, biomes = er.read_shapes(SHP)
    assert len(biomes) == 848 and biomes[0] == 0 and biomes[1] == 11  # code 1 is Rock and Ice
    near = []  # only the shapes whose box holds one of the places, to be quick
    for shape, eco in shapes:
        x, y = zip(*(q for part in ([shape["coordinates"]] if shape["type"] == "Polygon" else shape["coordinates"]) for q in part[0]))
        if any(min(x) <= lon <= max(x) and min(y) <= lat <= max(y) for lat, lon in places):
            near.append((shape, eco))
    codes = er.draw_regions(near)
    assert {k: at(codes, k[1], k[0]) for k in places} == places  # stored codes: ECO_ID + 1
