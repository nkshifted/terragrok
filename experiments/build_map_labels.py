"""Build the Earth map's name layers: countries, major cities, and water (seas, lakes, rivers).

    uv run --with shapely --with pyshp python experiments/build_map_labels.py

Sources:
- Natural Earth 1:10m and 1:50m (naturalearthdata.com), public domain: countries, cities,
  seas, and its lakes and rivers with their regional supplements (Europe, North America,
  Australia). Downloaded once into out/natural_earth/.
- HydroLAKES v1.0 (hydrosheds.org, CC BY 4.0, credited in the help screen): the names of the
  lakes the Earth tiles draw. Only about 2,600 of its 185,000 lakes of 1 km2 or more carry a
  name. The attribute table comes from its "points" download (79 MB, into
  out/hydrolakes_points/); where each lake is comes from the bake's own outline cache
  (out/earth_cache/hydro/lakes_index.npz, see earth_hydro.py), or, without it, the lake's outlet.
  HydroRIVERS, which the tiles' rivers come from, has no names at all.
- GeoNames (CC BY 4.0, geonames.org) names the drawn lakes of 4 km2 or more that those two leave
  unnamed (`--only lake-names`; a full rebuild of the water layer leaves them out, so run that after it).

Small JSON files are written to viewer/public/labels/, which the explorer loads when a layer is
first turned on (viewer/src/mapLabels.js reads them; the format is described there too).

A name is a point, not an outline. The isometric view shows a few hundred kilometres at most,
so a large country, lake or river would rarely have its one label on screen. Each is therefore
named again in every map cell it covers enough of (a cell is half an Earth tile each way);
the explorer shows one of a name's points at a time.

Each file is {"v": 1, "labels": [[name, rank, [lon, lat, lon, lat, ...]], ...]}: rank is
Natural Earth's (0 the most important), cities carry 100 less when they are a capital, and the
first point of a country, sea or lake is its main one. A sea's entry has a fourth item, "s";
a state's or province's (in countries.json, for the countries in STATE_COUNTRIES) has "a".
Water is two files: water.json (seas, and lakes and rivers of rank 9 or better) and
water_fine.json (the small ones, fetched only when the view is close enough to show them).
"""

from __future__ import annotations

import argparse
import json
import math
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE_DIR = ROOT / "out" / "natural_earth"
OUT_DIR = ROOT / "viewer" / "public" / "labels"
SOURCE_URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/{name}.geojson"
SOURCES = {
    "countries": "ne_10m_admin_0_countries",
    "countries_coarse": "ne_50m_admin_0_countries",
    "cities": "ne_10m_populated_places_simple",
    "lakes": "ne_10m_lakes",
    "rivers": "ne_10m_rivers_lake_centerlines",
    "marine": "ne_10m_geography_marine_polys",
    "states": "ne_50m_admin_1_states_provinces",
}
# Countries named by their states or provinces inside, and by their own name only near their
# borders and coasts. Keyed by Natural Earth's ADM0_A3. To add one, add its code: the 1:50m
# states file also has AUS, BRA, CHN, IND, IDN, RUS and ZAF (any other country needs the 1:10m file).
STATE_COUNTRIES = ("USA", "CAN")
STATE_RANK = 3
STATE_CELL_SHARE = 0.01  # low, so each of a state's islands of any size has the name (Oahu, Kauai)
EDGE_CELLS = 0.8  # such a country's own name stays within this many cells of its border or coast
REGIONAL_LAKES = ("ne_10m_lakes_europe", "ne_10m_lakes_north_america", "ne_10m_lakes_australia")
REGIONAL_RIVERS = ("ne_10m_rivers_europe", "ne_10m_rivers_north_america", "ne_10m_rivers_australia")
HYDROLAKES_DIR = ROOT / "out" / "hydrolakes_points"
HYDROLAKES_URL = "https://data.hydrosheds.org/file/hydrolakes/HydroLAKES_points_v10_shp.zip"
LAKES_INDEX = Path("out") / "earth_cache" / "hydro" / "lakes_index.npz"
LAKE_MIN_KM2 = 1.0  # as earth_hydro.LAKE_MIN_KM2: smaller lakes are not drawn (or indexed)

# The Earth world's map (experiments/earth_grid.py): the Mercator square, 80 tiles a side.
GRID = 80
CELLS = GRID * 2  # label cells: half a tile each way
MAX_LAT_DEG = math.degrees(math.atan(math.sinh(math.pi)))

CAPITAL_BONUS = 100
CITY_MAX_SCALERANK = 6  # Natural Earth's 0..10; 6 keeps about 2,500 places
CITY_KINDS = ("Admin-0 capital", "Admin-1 capital", "Admin-1 region capital", "Admin-0 region capital", "Populated place")
COUNTRY_CELL_SHARE = 0.04  # a country is named again in a cell it fills this much of (low: islands and coasts)
LAKE_CELL_SHARE = 0.08
# A river is followed close in, where a label cell is several screens wide: it has cells of its own, a
# quarter of a tile each way (about 1.1 degrees), and is named in each it runs this far through (in cell
# widths). Until 2026-12-29 it shared the half-tile cells, at a reach of 0.45: OLD_RIVER_GRID below.
RIVER_CELLS = GRID * 8
RIVER_CELL_REACH = 0.35
OLD_RIVER_GRID = (GRID * 2, 0.45)
# Natural Earth names a river as it is called where it flows. These are known the world over by another
# name, which a reader looks for: taken by hand from its name_en, which is not good enough to take whole
# ("Glma" for the Glomma, the Lower Tunguska in Russian). Stretches that share a name become one river.
ENGLISH_RIVERS = {
    "Bahr el Jebel": "White Nile",
    "El Bahr el Abyad": "White Nile",
    "El Bahr el Azraq": "Blue Nile",
    "Abay": "Blue Nile",
    "Chang Jiang": "Yangtze",
    "Jinsha": "Yangtze",
    "Huang": "Yellow River",
    "Heilong Jiang": "Amur",
    "Lancang": "Mekong",
    "Nu": "Salween",
    "Ayeyarwady": "Irrawaddy",
    "Hong": "Red River",
    "Da": "Black River",
    "Ertix": "Irtysh",
    "Donau": "Danube",
    "Dnipro": "Dnieper",
    "Dnepr": "Dnieper",
    "Rhin": "Rhine",
    "Rhein": "Rhine",
    "Tejo": "Tagus",
    "Tevere": "Tiber",
    "Mouhoun": "Black Volta",
    "Nakanbé": "White Volta",
}
SEA_CELL_SHARE = 0.3
SEA_NEAR_LAND_CELLS = 2  # a sea is named again only this near land: there are no tiles of open ocean
LAKE_KINDS = ("Lake", "Reservoir", "Alkaline Lake", "Lake (Intermittent)")
# GeoNames (CC BY 4.0) names the lakes Natural Earth and HydroLAKES leave unnamed. Its feature codes for
# standing water, each with how much a name of that kind is preferred for a lake.
GEONAMES_DIR = ROOT / "out" / "geonames"
GEONAMES_URL = "https://download.geonames.org/export/dump/allCountries.zip"
GEONAMES_LAKE_CODES = {"LK": 9, "LKN": 9, "LKO": 8, "LKC": 8, "LKI": 7, "LKNI": 7, "LKOI": 7, "LKS": 6, "LKSN": 6, "LKSC": 6, "LKSI": 5, "LGN": 4, "LGNS": 3, "RSV": 2, "RSVI": 2}
GEONAMES_NAME_MAX = 40
GEONAMES_NEAR_DEG = 0.003  # about 300 m: GeoNames often puts a lake's point on its shore
NAMED_NEAR_DEG = 0.01  # a lake with a name this near (about 1 km) has it, and takes no second one
GEONAMES_MIN_KM2 = 4.0  # smaller lakes stay unnamed: there are 140,000 of them, and the files are sent whole

RIVER_KINDS = ("River", "Intermittent River", "River (Intermittent)", "Canal")
# A river's course through a lake. Left out until 2026-12-29, which left the Volga unnamed down its chain
# of reservoirs, and at the Kama's mouth
RIVER_KINDS_IN_LAKES = (*RIVER_KINDS, "Lake Centerline")
FINE_RANK = 10  # water of this rank or worse goes in water_fine.json

# Natural Earth's English names, except where they are long-winded or wrong
COUNTRY_NAMES = {
    "People's Republic of China": "China",
    "Turkish Republic of Northern Cyprus": "Northern Cyprus",
    "Dhekelia Cantonment": "Dhekelia",
    "Akrotiri Sovereign Base Area": "Akrotiri",
    "United Nations Buffer Zone in Cyprus": "Cyprus U.N. Buffer Zone",
    "Australian Indian Ocean Territories": "Indian Ocean Territories",
}


def lonlat_to_merc(lon_deg: float, lat_deg: float) -> tuple[float, float]:
    """As earth_grid.lonlat_to_merc, but 180 E stays at the right-hand edge (u = 1)."""
    lat = math.radians(max(-MAX_LAT_DEG, min(MAX_LAT_DEG, lat_deg)))
    u = (lon_deg + 180.0) / 360.0
    v = 0.5 - math.log(math.tan(math.pi / 4.0 + lat / 2.0)) / (2.0 * math.pi)
    return u, v


def merc_to_lonlat(u: float, v: float) -> tuple[float, float]:
    return u * 360.0 - 180.0, math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * v))))


def country_name(props: dict) -> str:
    """The name shown for a Natural Earth country record."""
    english = props.get("NAME_EN") or ""
    # Natural Earth's English name for the Spratly Islands record is another place's
    if props.get("NAME_LONG") == "Spratly Islands":
        return "Spratly Islands"
    return COUNTRY_NAMES.get(english, english or props.get("NAME_LONG") or props.get("NAME") or "")


def city_entry(props: dict) -> tuple[str, int, float, float] | None:
    """(name, rank, lon, lat) for a populated place worth showing, else None."""
    kind = props.get("featurecla") or ""
    capital = kind.startswith("Admin-0 capital")
    if not capital and (kind not in CITY_KINDS or props.get("scalerank", 99) > CITY_MAX_SCALERANK):
        return None
    name = props.get("name")
    if not name:
        return None
    rank = int(props.get("scalerank", 10)) - (CAPITAL_BONUS if capital else 0)
    return name, rank, float(props["longitude"]), float(props["latitude"])


def lake_rank(area_km2: float) -> int:
    """A rank on Natural Earth's scale for a lake known only by its area."""
    for rank, least in ((0, 20000), (1, 8000), (2, 4000), (3, 2000), (4, 1000), (5, 500), (6, 250), (7, 120), (8, 60), (9, 25), (10, 10), (11, 4)):
        if area_km2 >= least:
            return rank
    return 12


def sea_name(props: dict) -> str:
    """A marine area's name: Natural Earth writes two of its oceans in capitals."""
    name = (props.get("name") or "").strip()
    return name.title() if name.isupper() else name


def pack(entries: list[tuple]) -> dict:
    """The file's contents: names sorted by rank then name, points rounded to 0.01 degrees.
    An entry is (name, rank, points) or (name, rank, points, kind)."""
    labels = []
    for name, rank, points, *kind in sorted(entries, key=lambda e: (e[1], e[0])):
        flat: list[float] = []
        seen = set()
        for lon, lat in points:
            p = (round(lon, 2), round(lat, 2))
            if p in seen:
                continue
            seen.add(p)
            flat.extend(p)
        if flat:
            labels.append([name, rank, flat, *kind])
    return {"v": 1, "labels": labels}


def cell_range(lo: float, hi: float, cells: int = CELLS) -> range:
    return range(max(0, int(math.floor(lo * cells))), min(cells - 1, int(math.floor(hi * cells - 1e-9))) + 1)


def to_merc(geom):
    """A lon/lat shapely geometry on the Mercator square."""
    import numpy as np
    import shapely

    def project(coords):
        lat = np.radians(np.clip(coords[:, 1], -MAX_LAT_DEG, MAX_LAT_DEG))
        u = (coords[:, 0] + 180.0) / 360.0
        v = 0.5 - np.log(np.tan(np.pi / 4.0 + lat / 2.0)) / (2.0 * np.pi)
        return np.column_stack([u, v])

    return shapely.transform(geom, project)


def inner_point(poly):
    """A point well inside a polygon: its centroid if that is inside, else shapely's pick."""
    c = poly.centroid
    return c if poly.contains(c) else poly.representative_point()


def largest(geom):
    parts = getattr(geom, "geoms", [geom])
    parts = [p for p in parts if not p.is_empty and p.geom_type in ("Polygon", "LineString")]
    if not parts:
        return None
    return max(parts, key=lambda p: p.area if p.geom_type == "Polygon" else p.length)


def area_cell_points(geom_merc, share: float) -> list[tuple[float, float]]:
    """One (lon, lat) in every cell the shape fills at least `share` of."""
    import shapely

    if geom_merc.is_empty:
        return []
    if not geom_merc.is_valid:
        geom_merc = shapely.make_valid(geom_merc)
    shapely.prepare(geom_merc)
    side = 1.0 / CELLS
    minx, miny, maxx, maxy = geom_merc.bounds
    out = []
    for cj in cell_range(miny, maxy):
        for ci in cell_range(minx, maxx):
            box = shapely.box(ci * side, cj * side, (ci + 1) * side, (cj + 1) * side)
            if not geom_merc.intersects(box):
                continue
            inter = geom_merc.intersection(box)
            if inter.area < share * side * side:
                continue
            part = largest(inter)
            if part is None or part.geom_type != "Polygon":
                continue
            p = inner_point(part)
            out.append(merc_to_lonlat(p.x, p.y))
    return out


def line_cell_points(geom_merc, reach: float, cells: int = CELLS) -> dict[tuple[int, int], tuple[float, tuple[float, float]]]:
    """{cell: (length, (lon, lat))}: the middle of the line's longest run through each cell
    where that run is at least `reach` cell widths long. There are `cells` cells each way."""
    import shapely

    side = 1.0 / cells
    out = {}
    if geom_merc.is_empty:
        return out
    minx, miny, maxx, maxy = geom_merc.bounds
    for cj in cell_range(miny, maxy, cells):
        for ci in cell_range(minx, maxx, cells):
            box = shapely.box(ci * side, cj * side, (ci + 1) * side, (cj + 1) * side)
            if not geom_merc.intersects(box):
                continue
            part = largest(geom_merc.intersection(box))
            if part is None or part.geom_type != "LineString" or part.length < reach * side:
                continue
            p = part.interpolate(0.5, normalized=True)
            out[(ci, cj)] = (part.length, merc_to_lonlat(p.x, p.y))
    return out


def near_edge(points: list[tuple[float, float]], outline_merc, reach_cells: float) -> list[tuple[float, float]]:
    """The points within `reach_cells` of a shape's edge (its borders and coasts); the nearest
    one if none is."""
    from shapely.geometry import Point

    edge = outline_merc.boundary
    far = [(edge.distance(Point(*lonlat_to_merc(lon, lat))) * CELLS, (lon, lat)) for lon, lat in points]
    kept = [pt for d, pt in far if d <= reach_cells]
    return kept or [min(far)[1]]


def build_states(states: list[dict]) -> list[tuple]:
    """The states and provinces of STATE_COUNTRIES, each named in every cell it has land in."""
    from shapely.geometry import shape

    entries = []
    for f in states:
        p = f["properties"]
        name = (p.get("name_en") or p.get("name") or "").strip()
        if p.get("adm0_a3") not in STATE_COUNTRIES or not name or f.get("geometry") is None:
            continue
        points = shape_points(to_merc(shape(f["geometry"])), STATE_CELL_SHARE)
        if points:
            entries.append((name, STATE_RANK, points, "a"))
    return entries


def build_countries(fine: list[dict], coarse: list[dict], states: list[dict] | None = None) -> dict:
    from shapely.geometry import shape

    coarse_by_id = {f["properties"]["ADM0_A3"]: f for f in coarse}
    entries = []
    for f in fine:
        p = f["properties"]
        name = country_name(p)
        if not name:
            continue
        main = (float(p["LABEL_X"]), float(p["LABEL_Y"]))
        points = [main]
        # The coarser outline is plenty for "which cells does it cover", and far quicker
        outline = coarse_by_id.get(p["ADM0_A3"])
        if outline is not None:
            mu, mv = lonlat_to_merc(*main)
            for lon, lat in area_cell_points(to_merc(shape(outline["geometry"])), COUNTRY_CELL_SHARE):
                u, v = lonlat_to_merc(lon, lat)
                # Not right beside the main label
                if math.hypot(u - mu, v - mv) * CELLS > 0.6:
                    points.append((lon, lat))
            if p["ADM0_A3"] in STATE_COUNTRIES:
                # Its states name the inside; its own name is for the edges, the main point too
                points = near_edge(points, to_merc(shape(outline["geometry"])), EDGE_CELLS)
        entries.append((name, int(p.get("LABELRANK", 6)), points))
    return pack(entries + build_states(states or []))


def build_cities(features: list[dict]) -> dict:
    best: dict[tuple[str, float, float], tuple[str, int, list]] = {}
    for f in features:
        e = city_entry(f["properties"])
        if e is None:
            continue
        name, rank, lon, lat = e
        key = (name, round(lon, 1), round(lat, 1))
        if key not in best or rank < best[key][1]:
            best[key] = (name, rank, [(lon, lat)])
    return pack(list(best.values()))


def land_cells(coarse: list[dict], grow: int) -> set[tuple[int, int]]:
    """The label cells any country touches, and those within `grow` cells of one."""
    import shapely
    from shapely.geometry import shape

    side = 1.0 / CELLS
    touched = set()
    for f in coarse:
        geom = to_merc(shape(f["geometry"]))
        if geom.is_empty:
            continue
        if not geom.is_valid:
            geom = shapely.make_valid(geom)
        shapely.prepare(geom)
        minx, miny, maxx, maxy = geom.bounds
        for cj in cell_range(miny, maxy):
            for ci in cell_range(minx, maxx):
                if geom.intersects(shapely.box(ci * side, cj * side, (ci + 1) * side, (cj + 1) * side)):
                    touched.add((ci, cj))
    out = set()
    for ci, cj in touched:
        for dj in range(-grow, grow + 1):
            for di in range(-grow, grow + 1):
                if 0 <= cj + dj < CELLS:
                    out.add(((ci + di) % CELLS, cj + dj))
    return out


def cell_of(lon: float, lat: float) -> tuple[int, int]:
    u, v = lonlat_to_merc(lon, lat)
    return min(CELLS - 1, int(u * CELLS)), min(CELLS - 1, max(0, int(v * CELLS)))


def shape_points(merc, share: float) -> list[tuple[float, float]]:
    """A shape's name points: one well inside its largest part, then one per cell it fills."""
    part = largest(merc)
    if part is None or part.geom_type != "Polygon":
        return []
    main = inner_point(part)
    points = [merc_to_lonlat(main.x, main.y)]
    for lon, lat in area_cell_points(merc, share):
        u, v = lonlat_to_merc(lon, lat)
        if math.hypot(u - main.x, v - main.y) * CELLS > 0.6:
            points.append((lon, lat))
    return points


def build_seas(marine: list[dict], near_land: set[tuple[int, int]]) -> list[tuple]:
    """Oceans, seas, gulfs, bays and straits. A big one is named again in each cell near land."""
    from shapely.geometry import shape

    by_name: dict[str, tuple[int, list]] = {}
    for f in marine:
        p = f["properties"]
        name = sea_name(p)
        if not name or f.get("geometry") is None:
            continue
        points = shape_points(to_merc(shape(f["geometry"])), SEA_CELL_SHARE)
        if not points:
            continue
        # Every other cell, chequerboard fashion: any tile-sized view still holds two of them,
        # for half the data
        points = points[:1] + [pt for pt in points[1:] if cell_of(*pt) in near_land and sum(cell_of(*pt)) % 2 == 0]
        rank = int(p.get("scalerank", 9))
        if name in by_name:  # one name in several pieces (the Great Barrier Reef)
            rank = min(rank, by_name[name][0])
            points = by_name[name][1] + points
        by_name[name] = (rank, points)
    return [(name, rank, points, "s") for name, (rank, points) in by_name.items()]


def hydrolakes_named(index_path: Path | None) -> list[dict]:
    """HydroLAKES's named lakes of LAKE_MIN_KM2 or more: {name, area, points, bbox}. Each lake's
    place is read from the bake's outline cache when there is one, else it is the outlet."""
    import numpy as np
    import shapefile  # pyshp
    from shapely.geometry import Polygon

    dbf = next(HYDROLAKES_DIR.glob("**/HydroLAKES_points_v10.dbf"), None)
    if dbf is None:
        HYDROLAKES_DIR.mkdir(parents=True, exist_ok=True)
        archive = HYDROLAKES_DIR / "points.zip"
        print("downloading HydroLAKES points (79 MB)")
        urllib.request.urlretrieve(HYDROLAKES_URL, archive)  # noqa: S310 (fixed https URL)
        with zipfile.ZipFile(archive) as z:
            z.extractall(HYDROLAKES_DIR)
        dbf = next(HYDROLAKES_DIR.glob("**/HydroLAKES_points_v10.dbf"))
    index = np.load(index_path) if index_path else None
    if index is None:
        print("no lakes_index.npz: HydroLAKES names sit at each lake's outlet")
    else:
        # A lake's rings, without scanning all 380,000 for each lake
        order = np.argsort(index["ring_lake"], kind="stable")
        starts = np.searchsorted(index["ring_lake"][order], np.arange(len(index["elev"]) + 1))
    reader = shapefile.Reader(str(dbf.with_suffix("")), encoding="cp1252", encodingErrors="replace")
    out = []
    k = -1  # the lake's place in the index: its rank among the lakes of LAKE_MIN_KM2 or more
    for rec in reader.iterRecords(fields=["Lake_name", "Lake_area", "Pour_long", "Pour_lat"]):
        if rec["Lake_area"] < LAKE_MIN_KM2:
            continue
        k += 1
        name = (rec["Lake_name"] or "").strip()
        if not name or "?" in name or "\ufffd" in name:
            continue
        points = [(float(rec["Pour_long"]), float(rec["Pour_lat"]))]
        bbox = None
        if index is not None:
            rings = order[starts[k] : starts[k + 1]]
            if len(rings):
                big = max(rings, key=lambda r: index["off"][r + 1] - index["off"][r])
                ring = index["xy"][index["off"][big] : index["off"][big + 1]].astype(float)
                boxes = index["bbox"][rings]
                bbox = (boxes[:, 0].min(), boxes[:, 1].min(), boxes[:, 2].max(), boxes[:, 3].max())
                poly = Polygon(ring)
                if not poly.is_valid:
                    poly = poly.buffer(0)
                found = shape_points(to_merc(poly), LAKE_CELL_SHARE) if not poly.is_empty else []
                points = found or points
        out.append({"name": name, "area": float(rec["Lake_area"]), "points": points, "bbox": bbox})
    return out


def build_lakes(ne_lakes: list[dict], hydro: list[dict], taken: set[str]) -> list[tuple]:
    """Lakes: HydroLAKES's named ones, placed on the lakes the tiles draw, under Natural Earth's
    name where it has the same lake; then Natural Earth's lakes HydroLAKES does not name.
    `taken` are names already used (the Caspian Sea is a sea here, and named once)."""
    from shapely.geometry import shape

    # Natural Earth's lakes: name, rank, and a point inside
    ne = []
    seen = set()
    for f in ne_lakes:
        p = f["properties"]
        name = (p.get("name") or "").strip()
        if not name or p.get("featurecla") not in LAKE_KINDS or f.get("geometry") is None:
            continue
        points = shape_points(to_merc(shape(f["geometry"])), LAKE_CELL_SHARE)
        if not points:
            continue
        key = (name, round(points[0][0], 1), round(points[0][1], 1))
        if key in seen:  # the regional sets repeat some of the main set's lakes
            continue
        seen.add(key)
        ne.append({"name": name, "rank": int(p.get("scalerank", 9)), "points": points, "used": False})

    by_cell: dict[tuple[int, int], list[dict]] = {}
    for lake in ne:
        by_cell.setdefault((math.floor(lake["points"][0][0]), math.floor(lake["points"][0][1])), []).append(lake)

    entries = []
    for h in hydro:
        name, rank = h["name"], lake_rank(h["area"])
        if h["bbox"] is not None:
            west, south, east, north = h["bbox"]
            inside = [
                lake
                for i in range(math.floor(west), math.floor(east) + 1)
                for j in range(math.floor(south), math.floor(north) + 1)
                for lake in by_cell.get((i, j), [])
                if west <= lake["points"][0][0] <= east and south <= lake["points"][0][1] <= north
            ]
            if inside:
                # The same lake in both: Natural Earth's name and rank, on HydroLAKES's outline
                match = min(inside, key=lambda lake: lake["rank"])
                name, rank = match["name"], min(rank, match["rank"])
                for lake in inside:
                    lake["used"] = True
        if name.lower() not in taken:
            entries.append((name, rank, h["points"]))
    for lake in ne:
        if not lake["used"] and lake["name"].lower() not in taken:
            entries.append((lake["name"], lake["rank"], lake["points"]))
    return entries


def build_rivers(
    rivers: list[dict], cells: int = RIVER_CELLS, reach: float = RIVER_CELL_REACH, english: dict | None = None, kinds: tuple = RIVER_KINDS_IN_LAKES
) -> list[tuple]:
    """A river is many records; name it once in each of its cells, where it runs longest. `english`
    (ENGLISH_RIVERS unless given) renames those the world knows by another name."""
    from shapely.geometry import shape

    english = ENGLISH_RIVERS if english is None else english
    by_name: dict[str, dict] = {}
    for f in rivers:
        p = f["properties"]
        name = (p.get("name") or "").strip()
        name = english.get(name, name)
        if not name or p.get("featurecla") not in kinds or f.get("geometry") is None:
            continue
        river = by_name.setdefault(name, {"rank": 99, "cells": {}})
        river["rank"] = min(river["rank"], int(p.get("scalerank", 9)))
        for cell, found in line_cell_points(to_merc(shape(f["geometry"])), reach, cells).items():
            if cell not in river["cells"] or found[0] > river["cells"][cell][0]:
                river["cells"][cell] = found
    entries = []
    for name, river in by_name.items():
        points = [pt for _, pt in sorted(river["cells"].values(), key=lambda c: -c[0])]
        if points:
            entries.append((name, river["rank"], points, "r"))
    return entries


def split_fine(entries: list[tuple]) -> tuple[dict, dict]:
    """(water.json, water_fine.json): seas and the bigger lakes and rivers; the small ones."""
    sea = lambda e: tuple(e[3:]) == ("s",)  # noqa: E731
    main = [e for e in entries if sea(e) or e[1] < FINE_RANK]
    fine = [e for e in entries if not (sea(e) or e[1] < FINE_RANK)]
    return pack(main), pack(fine)


def replace_rivers(files: list[dict], old: list[tuple], new: list[tuple]) -> tuple[dict, dict, int]:
    """The water files with their rivers taken out and `new` put in; seas and lakes stay as they are, so
    their sources are not needed. A river is marked "r" in a file. Files from before 2026-12-29 have no
    mark: there the rivers are those of `old` (the rivers built the way they then were), each known by its
    name, rank and points all being the same. Also how many rivers were taken out."""
    marked = any(tuple(entry[3:]) == ("r",) for data in files for entry in data["labels"])
    gone = set() if marked else {json.dumps(entry[:3], ensure_ascii=False) for entry in pack(old)["labels"]}
    kept, taken = [], 0
    for data in files:
        for entry in data["labels"]:
            text = json.dumps(entry, ensure_ascii=False)
            if tuple(entry[3:]) == ("r",) or text in gone:
                gone.discard(text)
                taken += 1
            else:
                name, rank, flat, *kind = entry
                kept.append((name, rank, list(zip(flat[0::2], flat[1::2])), *kind))
    main, fine = split_fine(kept + new)
    return main, fine, taken


def geonames_lakes(archive: Path) -> list[tuple[str, float, float, int]]:
    """GeoNames's lakes and reservoirs, read from its allCountries.zip without unpacking it:
    (name, lon, lat, weight), the weight higher for the likelier name of a lake (a lake before a
    reservoir or a lagoon, then the place known by more names)."""
    out = []
    with zipfile.ZipFile(archive) as z, z.open("allCountries.txt") as rows:
        for raw in rows:
            cols = raw.decode("utf-8").rstrip("\n").split("\t")
            if len(cols) < 8 or cols[6] != "H" or cols[7] not in GEONAMES_LAKE_CODES:
                continue
            name = cols[1].strip()
            if not name or len(name) > GEONAMES_NAME_MAX or any(ch.isdigit() for ch in name) or "(" in name:
                continue  # "Lake 17", "Reservoir No. 3": a number is not a name; nor is "Scotts Lake (historical)"
            known_by = cols[3].count(",") + 1 if cols[3] else 0
            out.append((name, float(cols[5]), float(cols[4]), GEONAMES_LAKE_CODES[cols[7]] * 1000 + min(known_by, 999)))
    return out


def lake_outlines(index) -> tuple[list, list[float]]:
    """The lakes the tiles draw, from the bake's index: each one's outline (its largest ring, in degrees)
    and its area in km2, by the lake's place in the index. A lake with no ring has None and 0."""
    import numpy as np
    from shapely.geometry import Polygon

    lakes = len(index["elev"])
    off, xy, ring_lake = index["off"], index["xy"], index["ring_lake"]
    size = np.diff(off)
    best = np.full(lakes, -1)
    for ring in np.argsort(size, kind="stable"):  # the largest last, so it is the one kept
        best[ring_lake[ring]] = ring
    shapes, areas = [None] * lakes, [0.0] * lakes
    for lake, ring in enumerate(best):
        if ring < 0 or size[ring] < 4:
            continue
        poly = Polygon(xy[off[ring] : off[ring + 1]].astype(float))
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty:
            continue
        shapes[lake] = poly
        areas[lake] = poly.area * (111.32**2) * math.cos(math.radians(poly.centroid.y))
    return shapes, areas


def build_geonames_lakes(shapes: list, areas: list[float], named_points: list[tuple[float, float]], places: list[tuple], min_km2: float) -> list[tuple]:
    """Names from GeoNames for the drawn lakes of `min_km2` or more that have none: a lake takes the
    weightiest GeoNames place inside it, or within GEONAMES_NEAR_DEG of its shore. `named_points` are
    where the lakes already named have their names. Each entry is marked "g"."""
    import shapely
    from shapely.geometry import Point

    lakes = [k for k, poly in enumerate(shapes) if poly is not None]
    tree = shapely.STRtree([shapes[k] for k in lakes])
    named = set()
    if named_points:
        # A name's point is rounded, and Natural Earth's lakes are not quite where HydroLAKES's are: near counts
        _, hit = tree.query([Point(p) for p in named_points], predicate="dwithin", distance=NAMED_NEAR_DEG)
        named = {lakes[i] for i in hit}
    best: dict[int, tuple] = {}
    points = [Point(lon, lat) for _, lon, lat, _ in places]
    if points:
        at, hit = tree.query(points, predicate="within")
        inside = set(at.tolist())
        outside = [i for i in range(len(points)) if i not in inside]
        near_at, near_hit = tree.query_nearest([points[i] for i in outside], max_distance=GEONAMES_NEAR_DEG, all_matches=False) if outside else ([], [])
        pairs = list(zip(at.tolist(), hit.tolist(), [1] * len(at))) + [(outside[i], j, 0) for i, j in zip(list(near_at), list(near_hit))]
        for place, i, within in pairs:
            lake = lakes[i]
            name, _, _, weight = places[place]
            key = (within, weight, name)  # a place in the lake before one on its shore
            if lake not in best or key > best[lake][0]:
                best[lake] = (key, name)
    entries = []
    for lake, (_, name) in best.items():
        if lake in named or areas[lake] < min_km2:
            continue
        found = shape_points(to_merc(shapes[lake]), LAKE_CELL_SHARE)
        if found:
            entries.append((name, lake_rank(areas[lake]), found, "g"))
    return entries


def replace_marked(files: list[dict], mark: str, new: list[tuple]) -> tuple[dict, dict, int]:
    """The water files with the entries marked `mark` taken out and `new` put in; and how many were taken."""
    kept, taken = [], 0
    for data in files:
        for entry in data["labels"]:
            if tuple(entry[3:]) == (mark,):
                taken += 1
            else:
                name, rank, flat, *kind = entry
                kept.append((name, rank, list(zip(flat[0::2], flat[1::2])), *kind))
    main, fine = split_fine(kept + new)
    return main, fine, taken


def find_lakes_index() -> Path | None:
    """The bake's lake outline cache: this checkout's, or the main checkout's from a worktree."""
    roots = [ROOT]
    dot_git = ROOT / ".git"
    if dot_git.is_file():
        text = dot_git.read_text().strip()
        if text.startswith("gitdir:"):
            git_dir = Path(text.split(":", 1)[1].strip())
            if git_dir.parent.name == "worktrees":
                roots.append(git_dir.parent.parent.parent)
    for root in roots:
        if (root / LAKES_INDEX).exists():
            return root / LAKES_INDEX
    return None


def fetch(name: str) -> list[dict]:
    path = SOURCE_DIR / f"{name}.geojson"
    if not path.exists():
        SOURCE_DIR.mkdir(parents=True, exist_ok=True)
        print(f"downloading {name}")
        urllib.request.urlretrieve(SOURCE_URL.format(name=name), path)  # noqa: S310 (fixed https URL)
    return json.loads(path.read_text(encoding="utf-8"))["features"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--out", type=Path, default=OUT_DIR)
    parser.add_argument("--only", nargs="+", default=["countries", "cities", "water"], choices=["countries", "cities", "water", "rivers", "lake-names"], help="rebuild just these layers; rivers: the rivers alone, in the water files as they are; lake-names: GeoNames's names for the unnamed lakes, likewise")
    parser.add_argument("--lakes-index", type=Path, default=find_lakes_index(), help="the bake's lakes_index.npz")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    # The rivers alone need no outlines of countries
    coarse = fetch(SOURCES["countries_coarse"]) if {"countries", "water"} & set(args.only) else []
    layers = {}
    if "countries" in args.only:
        layers["countries"] = build_countries(fetch(SOURCES["countries"]), coarse, fetch(SOURCES["states"]))
    if "cities" in args.only:
        layers["cities"] = build_cities(fetch(SOURCES["cities"]))
    if "water" in args.only:
        seas = build_seas(fetch(SOURCES["marine"]), land_cells(coarse, SEA_NEAR_LAND_CELLS))
        ne_lakes = [f for name in (SOURCES["lakes"], *REGIONAL_LAKES) for f in fetch(name)]
        lakes = build_lakes(ne_lakes, hydrolakes_named(args.lakes_index), {e[0].lower() for e in seas})
        rivers = build_rivers([f for name in (SOURCES["rivers"], *REGIONAL_RIVERS) for f in fetch(name)])
        layers["water"], layers["water_fine"] = split_fine(seas + lakes + rivers)
    if "rivers" in args.only and "water" not in args.only:
        features = [f for name in (SOURCES["rivers"], *REGIONAL_RIVERS) for f in fetch(name)]
        files = [json.loads((args.out / f"{name}.json").read_text(encoding="utf-8")) for name in ("water", "water_fine")]
        old = build_rivers(features, *OLD_RIVER_GRID, english={}, kinds=RIVER_KINDS)
        new = build_rivers(features)
        layers["water"], layers["water_fine"], taken = replace_rivers(files, old, new)
        print(f"rivers: {taken} taken out, {len(new)} put in")
    if "lake-names" in args.only and "water" not in args.only:
        import numpy as np

        archive = GEONAMES_DIR / "allCountries.zip"
        if not archive.exists():
            GEONAMES_DIR.mkdir(parents=True, exist_ok=True)
            print("downloading GeoNames allCountries.zip (about 400 MB)")
            urllib.request.urlretrieve(GEONAMES_URL, archive)  # noqa: S310 (fixed https URL)
        if args.lakes_index is None:
            parser.error("lake-names needs the bake's lakes_index.npz (--lakes-index)")
        files = [layers.get(name) or json.loads((args.out / f"{name}.json").read_text(encoding="utf-8")) for name in ("water", "water_fine")]
        # The lakes named already: every name that is not a river's or one of these (the Caspian is a sea's)
        named = [(lon, lat) for data in files for entry in data["labels"] if entry[3:] in ([], ["s"]) for lon, lat in zip(entry[2][0::2], entry[2][1::2])]
        shapes, areas = lake_outlines(np.load(args.lakes_index))
        places = geonames_lakes(archive)
        new = build_geonames_lakes(shapes, areas, named, places, GEONAMES_MIN_KM2)
        layers["water"], layers["water_fine"], taken = replace_marked(files, "g", new)
        print(f"lake names: {len(places)} GeoNames lakes read, {taken} names taken out, {len(new)} put in")
    for layer, data in layers.items():
        path = args.out / f"{layer}.json"
        path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        points = sum(len(entry[2]) // 2 for entry in data["labels"])
        print(f"{path.relative_to(ROOT)}: {len(data['labels'])} names, {points} points, {path.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
