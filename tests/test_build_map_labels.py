"""The Earth map's name layers (experiments/build_map_labels.py): what is kept and how it is packed."""

import math
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "experiments"))

import build_map_labels as bml  # noqa: E402
import earth_grid  # noqa: E402


def test_mercator_matches_the_earth_grid():
    for lon, lat in [(0.0, 0.0), (-64.78, 32.3), (139.7, 35.7), (-179.5, -60.0), (10.0, 84.0)]:
        u, v = bml.lonlat_to_merc(lon, lat)
        gu, gv = earth_grid.lonlat_to_merc(lon, lat)
        assert math.isclose(u, gu, abs_tol=1e-12) and math.isclose(v, gv, abs_tol=1e-12)
        back = bml.merc_to_lonlat(u, v)
        assert math.isclose(back[0], lon, abs_tol=1e-9) and math.isclose(back[1], lat, abs_tol=1e-9)
    # 180 E stays at the right-hand edge, so a shape that ends there does not wrap to the left
    assert bml.lonlat_to_merc(180.0, 0.0)[0] == 1.0
    assert bml.CELLS == 2 * earth_grid.GRID


def test_country_names_are_the_english_ones_with_a_few_put_right():
    assert bml.country_name({"NAME_EN": "Bermuda", "NAME_LONG": "Bermuda"}) == "Bermuda"
    assert bml.country_name({"NAME_EN": "People's Republic of China", "NAME_LONG": "China"}) == "China"
    assert bml.country_name({"NAME_EN": "Wake Island", "NAME_LONG": "Spratly Islands"}) == "Spratly Islands"
    assert bml.country_name({"NAME_EN": None, "NAME_LONG": "Somewhere"}) == "Somewhere"


def test_cities_keep_the_major_ones_and_every_capital():
    place = {"featurecla": "Populated place", "name": "Lyon", "scalerank": 3, "longitude": 4.83, "latitude": 45.77}
    assert bml.city_entry(place) == ("Lyon", 3, 4.83, 45.77)
    assert bml.city_entry({**place, "scalerank": bml.CITY_MAX_SCALERANK + 1}) is None
    capital = {**place, "featurecla": "Admin-0 capital", "name": "Funafuti", "scalerank": 8}
    assert bml.city_entry(capital) == ("Funafuti", 8 - bml.CAPITAL_BONUS, 4.83, 45.77)
    assert bml.city_entry({**place, "featurecla": "Scientific station", "scalerank": 2}) is None
    assert bml.city_entry({**place, "name": None}) is None


def test_pack_sorts_by_rank_rounds_and_drops_repeats():
    packed = bml.pack(
        [
            ("Zed", 5, [(1.23456, 2.34567)]),
            ("Ay", 1, [(10.001, 20.001), (10.004, 20.004), (11.0, 21.0)]),
            ("Empty", 0, []),
        ]
    )
    assert packed == {"v": 1, "labels": [["Ay", 1, [10.0, 20.0, 11.0, 21.0]], ["Zed", 5, [1.23, 2.35]]]}


def test_cell_range_covers_the_cells_a_span_touches():
    side = 1.0 / bml.CELLS
    assert list(bml.cell_range(0.0, side)) == [0]
    assert list(bml.cell_range(side * 2.5, side * 4.5)) == [2, 3, 4]
    assert list(bml.cell_range(-1.0, 2.0)) == list(range(bml.CELLS))


def test_a_big_shape_is_named_in_each_cell_it_fills_and_a_river_where_it_runs_long():
    shapely = pytest.importorskip("shapely")
    side = 1.0 / bml.CELLS
    # Three cells wide, one tall, plus a sliver into a fourth
    block = shapely.box(10 * side, 20 * side, 13.05 * side, 21 * side)
    points = bml.area_cell_points(block, 0.12)
    assert len(points) == 3
    cells = sorted(int(bml.lonlat_to_merc(lon, lat)[0] * bml.CELLS) for lon, lat in points)
    assert cells == [10, 11, 12]
    assert bml.area_cell_points(shapely.Polygon(), 0.12) == []

    river = shapely.LineString([(10.1 * side, 20.5 * side), (12.2 * side, 20.5 * side)])
    found = bml.line_cell_points(river, 0.45)
    assert sorted(found) == [(10, 20), (11, 20)]  # the 0.2-cell tail in the third cell is too short
    lon, lat = found[(11, 20)][1]
    assert math.isclose(bml.lonlat_to_merc(lon, lat)[0], 11.5 * side, abs_tol=1e-9)
    assert bml.line_cell_points(shapely.LineString(), 0.45) == {}
