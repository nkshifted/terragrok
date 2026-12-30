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


def test_seas_lake_ranks_and_the_fine_split():
    assert bml.sea_name({"name": "SOUTHERN OCEAN"}) == "Southern Ocean"
    assert bml.sea_name({"name": "Black Sea"}) == "Black Sea"
    assert bml.sea_name({"name": None}) == ""
    assert bml.lake_rank(377000) == 0 and bml.lake_rank(580) == 5 and bml.lake_rank(48) == 9
    assert bml.lake_rank(12) == bml.FINE_RANK and bml.lake_rank(1.2) == 12
    assert [bml.lake_rank(a) for a in (30000, 900, 90, 9, 1)] == sorted(bml.lake_rank(a) for a in (30000, 900, 90, 9, 1))
    main, fine = bml.split_fine(
        [("Pond", 11, [(1.0, 2.0)]), ("Big Lake", 3, [(3.0, 4.0)]), ("Small Bay", 12, [(5.0, 6.0)], "s")]
    )
    assert main == {"v": 1, "labels": [["Big Lake", 3, [3.0, 4.0]], ["Small Bay", 12, [5.0, 6.0], "s"]]}
    assert fine == {"v": 1, "labels": [["Pond", 11, [1.0, 2.0]]]}


def test_a_lake_in_both_sources_is_named_once_and_a_sea_is_not_a_lake():
    pytest.importorskip("shapely")

    def ne(name, rank, lon, lat, d=0.2):
        ring = [[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]
        return {"properties": {"name": name, "featurecla": "Lake", "scalerank": rank}, "geometry": {"type": "Polygon", "coordinates": [ring]}}

    hydro = [
        {"name": "Geneva", "area": 580.0, "points": [(6.5, 46.45)], "bbox": (6.1, 46.2, 6.95, 46.55)},
        {"name": "Thunersee", "area": 48.0, "points": [(7.72, 46.7)], "bbox": (7.6, 46.6, 7.85, 46.75)},
        {"name": "Caspian Sea", "area": 377000.0, "points": [(50.0, 42.0)], "bbox": (46.7, 36.5, 54.1, 47.2)},
        {"name": "Outlet Only", "area": 30.0, "points": [(1.0, 1.0)], "bbox": None},
    ]
    lakes = [ne("Lake Geneva", 4, 6.53, 46.42, 0.05), ne("Lake Geneva", 4, 6.53, 46.42, 0.05), ne("Lake Nowhere", 7, 20.0, 20.0)]
    got = {name: (rank, points[0]) for name, rank, points in bml.build_lakes(lakes, hydro, {"caspian sea"})}
    # Natural Earth's name and rank, HydroLAKES's place; the others each from their one source
    assert got["Lake Geneva"] == (4, (6.5, 46.45))
    assert got["Thunersee"] == (9, (7.72, 46.7))
    assert got["Outlet Only"][0] == 9
    assert got["Lake Nowhere"][0] == 7
    assert "Geneva" not in got and "Caspian Sea" not in got and len(got) == 4


def test_a_state_country_keeps_its_own_name_to_its_edges_and_names_its_states():
    shapely = pytest.importorskip("shapely")
    side = 1.0 / bml.CELLS
    # A country six cells square: points down its middle row, from the west edge inwards
    land = shapely.box(40 * side, 40 * side, 46 * side, 46 * side)
    points = [bml.merc_to_lonlat((40 + d) * side, 43 * side) for d in (0.3, 0.7, 1.5, 3.0, 5.6)]
    kept = bml.near_edge(points, land, 0.8)
    assert kept == [points[0], points[1], points[4]]
    # Never left with no name at all
    assert bml.near_edge([points[3]], land, 0.8) == [points[3]]

    def state(name, adm0, ci):
        west, north = bml.merc_to_lonlat(ci * side, 40 * side)
        east, south = bml.merc_to_lonlat((ci + 4) * side, 41 * side)
        ring = [[west, south], [east, south], [east, north], [west, north], [west, south]]
        return {"properties": {"name": name, "name_en": name, "adm0_a3": adm0}, "geometry": {"type": "Polygon", "coordinates": [ring]}}

    got = bml.build_states([state("Kansas", "USA", 40), state("Alberta", "CAN", 46), state("Bahia", "BRA", 52)])
    assert [(name, rank, kind) for name, rank, _, kind in got] == [("Kansas", bml.STATE_RANK, "a"), ("Alberta", bml.STATE_RANK, "a")]
    assert len(got[0][2]) >= 3  # four cells wide: named across it, not once
    assert bml.STATE_COUNTRIES == ("USA", "CAN")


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


def river(name, x0, x1, row, rank=5, kind="River"):
    """A record of Natural Earth's: a river along a row of the old label cells, between two columns."""
    side = 1.0 / bml.CELLS
    ends = [bml.merc_to_lonlat(x * side, (row + 0.4) * side) for x in (x0, x1)]  # off the finer cells' edges
    return {"properties": {"name": name, "scalerank": rank, "featurecla": kind}, "geometry": {"type": "LineString", "coordinates": [list(p) for p in ends]}}


def test_a_river_is_named_in_cells_of_its_own_a_quarter_the_width_of_the_others():
    pytest.importorskip("shapely")
    assert bml.RIVER_CELLS == 8 * earth_grid.GRID
    assert bml.OLD_RIVER_GRID == (bml.CELLS, 0.45)
    # One old cell long: the old way names it once, the new way in each of its four cells
    record = river("Long", 10.0, 11.0, 20)
    old = bml.build_rivers([record], *bml.OLD_RIVER_GRID, english={}, kinds=bml.RIVER_KINDS)
    assert [(name, rank, len(points)) for name, rank, points, *_ in old] == [("Long", 5, 1)]
    new = bml.build_rivers([record])
    assert [(name, rank, len(points)) for name, rank, points, *_ in new] == [("Long", 5, 4)]
    side = 1.0 / bml.RIVER_CELLS
    columns = sorted(int(bml.lonlat_to_merc(lon, lat)[0] / side) for lon, lat in new[0][2])
    assert columns == [40, 41, 42, 43]
    # A stub a tenth of an old cell long is named by neither
    assert bml.build_rivers([river("Stub", 10.0, 10.05, 20)]) == []


def test_a_river_the_world_knows_by_another_name_takes_it_and_its_stretches_become_one():
    pytest.importorskip("shapely")
    assert bml.ENGLISH_RIVERS["El Bahr el Abyad"] == "White Nile" and bml.ENGLISH_RIVERS["Abay"] == "Blue Nile"
    records = [river("El Bahr el Abyad", 10.0, 11.0, 20, rank=1), river("Bahr el Jebel", 11.0, 12.0, 20, rank=4), river("Volga", 10.0, 11.0, 30, rank=3)]
    built = {name: (rank, len(points)) for name, rank, points, *_ in bml.build_rivers(records)}
    assert built == {"White Nile": (1, 8), "Volga": (3, 4)}
    kept = {name for name, *_ in bml.build_rivers(records, english={})}
    assert kept == {"El Bahr el Abyad", "Bahr el Jebel", "Volga"}


def test_the_rivers_alone_are_replaced_in_the_water_files():
    pytest.importorskip("shapely")
    records = [river("Big", 10.0, 11.0, 20, rank=3), river("Small", 10.0, 11.0, 30, rank=11)]
    # Files from before rivers were marked: a river is an entry of three, like a lake
    old = [e[:3] for e in bml.build_rivers(records, *bml.OLD_RIVER_GRID, english={}, kinds=bml.RIVER_KINDS)]
    sea = ("Some Sea", 2, [(10.0, 10.0)], "s")
    lake = ("Big", 3, [(55.5, 44.25)])  # a lake of a river's name and rank, somewhere else: not a river
    pond = ("Pond", 12, [(1.0, 2.0)])
    main, fine = bml.split_fine([sea, lake, pond, *old])
    assert sorted(e[0] for e in fine["labels"]) == ["Pond", "Small"]  # a small river is not a sea: it goes with the small waters
    new = bml.build_rivers(records)
    main2, fine2, taken = bml.replace_rivers([main, fine], old, new)
    assert taken == 2
    assert ["Some Sea", 2, [10.0, 10.0], "s"] in main2["labels"] and ["Big", 3, [55.5, 44.25]] in main2["labels"]
    assert ["Pond", 12, [1.0, 2.0]] in fine2["labels"]
    rivers = lambda data: sorted((e[0], len(e[2]) // 2) for e in data["labels"] if e[3:] == ["r"])  # noqa: E731
    assert rivers(main2) == [("Big", 4)] and rivers(fine2) == [("Small", 4)]
    # Again, on its own result: the marked rivers are taken out, whatever `old` says, and nothing is doubled
    main3, fine3, taken = bml.replace_rivers([main2, fine2], [], new)
    assert taken == 2 and main3 == main2 and fine3 == fine2


def test_a_river_keeps_its_name_through_a_lake():
    pytest.importorskip("shapely")
    records = [river("Volga", 10.0, 11.0, 20), river("Volga", 11.0, 12.0, 20, kind="Lake Centerline"), river("Ditch", 10.0, 11.0, 30, kind="Ditch")]
    assert [(name, len(points)) for name, _, points, *_ in bml.build_rivers(records)] == [("Volga", 8)]
    # The old way left the lake out
    assert [(name, len(points)) for name, _, points, *_ in bml.build_rivers(records, *bml.OLD_RIVER_GRID, english={}, kinds=bml.RIVER_KINDS)] == [("Volga", 1)]


def test_geonames_lakes_are_read_from_the_archive_without_the_rest(tmp_path):
    import zipfile

    def row(name, lat, lon, cls, code, alt=""):
        return "\t".join(["1", name, name, alt, str(lat), str(lon), cls, code, "XX", "", "", "", "", "", "0", "", "", "UTC", "2020-01-01"])

    rows = [
        row("Lake Como", 46.0, 9.26, "H", "LK", "Lario,Comer See"),
        row("Como", 45.81, 9.08, "P", "PPL"),  # a town
        row("Some Stream", 46.1, 9.3, "H", "STM"),  # running water
        row("Lake 17", 50.0, 10.0, "H", "LK"),  # a number is not a name
        row("Big Dam Reservoir", 40.0, 10.0, "H", "RSV"),
        row("Scotts Lake (historical)", 42.0, 10.0, "H", "LK"),
        row("", 41.0, 10.0, "H", "LK"),
    ]
    archive = tmp_path / "allCountries.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("allCountries.txt", "\n".join(rows) + "\n")
    found = bml.geonames_lakes(archive)
    assert [(name, lon, lat) for name, lon, lat, _ in found] == [("Lake Como", 9.26, 46.0), ("Big Dam Reservoir", 10.0, 40.0)]
    assert found[0][3] > found[1][3]  # a lake's name before a reservoir's


def test_an_unnamed_drawn_lake_takes_the_best_geonames_name_in_it():
    shapely = pytest.importorskip("shapely")
    box = lambda lon, lat, w: shapely.box(lon, lat, lon + w, lat + w)  # noqa: E731
    shapes = [box(10.0, 50.0, 0.1), box(20.0, 50.0, 0.1), box(30.0, 50.0, 0.1), None, box(40.0, 50.0, 0.01), box(50.0, 50.0, 0.1)]
    areas = [50.0, 50.0, 50.0, 0.0, 1.0, 50.0]
    places = [
        ("Reservoir Name", 10.05, 50.05, 2001),
        ("Lake Name", 10.02, 50.02, 9003),  # the same lake: a lake's name wins
        ("Named Already", 20.05, 50.05, 9001),
        ("On The Shore", 30.1002, 50.05, 9001),  # 20 m off the third lake's edge
        ("Far Away", 35.0, 50.0, 9001),
        ("Pond", 40.005, 50.005, 9001),  # in a lake too small to name
        ("Shore Name", 50.1002, 50.05, 9050),
        ("Inside Name", 50.05, 50.05, 9001),  # in the lake beats on its shore, whatever the weight
    ]
    # The second lake is named already, by a point just off its shore (a rounded point, or another outline)
    entries = bml.build_geonames_lakes(shapes, areas, [(20.105, 50.05)], places, 4.0)
    assert sorted((name, rank, kind) for name, rank, _, kind in entries) == [("Inside Name", 9, "g"), ("Lake Name", 9, "g"), ("On The Shore", 9, "g")]
    for _, _, points, _ in entries:
        assert len(points) >= 1


def test_marked_names_are_replaced_and_the_rest_left():
    main, fine = bml.split_fine([("Sea", 1, [(1.0, 1.0)], "s"), ("River", 2, [(2.0, 2.0)], "r"), ("Lake", 3, [(3.0, 3.0)]), ("Old Extra", 11, [(4.0, 4.0)], "g")])
    main2, fine2, taken = bml.replace_marked([main, fine], "g", [("New Extra", 5, [(5.0, 5.0)], "g"), ("Small Extra", 11, [(6.0, 6.0)], "g")])
    assert taken == 1
    assert [e[0] for e in main2["labels"]] == ["Sea", "River", "Lake", "New Extra"]
    assert [e[0] for e in fine2["labels"]] == ["Small Extra"]
