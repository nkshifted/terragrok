"""Build the Earth map's name layers: countries, major cities, lakes and rivers.

    uv run --with shapely python experiments/build_map_labels.py

Source: Natural Earth 1:10m and 1:50m (naturalearthdata.com), which is in the public domain.
The files are downloaded once into out/natural_earth/ and three small JSON files are written
to viewer/public/labels/, which the explorer loads when a layer is first turned on
(viewer/src/mapLabels.js reads them; the format is described there too).

A name is a point, not an outline. The isometric view shows a few hundred kilometres at most,
so a large country, lake or river would rarely have its one label on screen. Each is therefore
named again in every map cell it covers enough of (a cell is half an Earth tile each way);
the explorer shows one of a name's points at a time.

Each file is {"v": 1, "labels": [[name, rank, [lon, lat, lon, lat, ...]], ...]}: rank is
Natural Earth's (0 the most important), cities carry 100 less when they are a capital, and the
first point of a country or lake is its main one.
"""

from __future__ import annotations

import argparse
import json
import math
import urllib.request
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
}

# The Earth world's map (experiments/earth_grid.py): the Mercator square, 80 tiles a side.
GRID = 80
CELLS = GRID * 2  # label cells: half a tile each way
MAX_LAT_DEG = math.degrees(math.atan(math.sinh(math.pi)))

CAPITAL_BONUS = 100
CITY_MAX_SCALERANK = 6  # Natural Earth's 0..10; 6 keeps about 2,500 places
CITY_KINDS = ("Admin-0 capital", "Admin-1 capital", "Admin-1 region capital", "Admin-0 region capital", "Populated place")
COUNTRY_CELL_SHARE = 0.12  # a country is named again in a cell it fills this much of
LAKE_CELL_SHARE = 0.08
RIVER_CELL_REACH = 0.45  # a river is named in a cell it runs this far through (in cell widths)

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


def pack(entries: list[tuple[str, int, list[tuple[float, float]]]]) -> dict:
    """The file's contents: names sorted by rank then name, points rounded to 0.01 degrees."""
    labels = []
    for name, rank, points in sorted(entries, key=lambda e: (e[1], e[0])):
        flat: list[float] = []
        seen = set()
        for lon, lat in points:
            p = (round(lon, 2), round(lat, 2))
            if p in seen:
                continue
            seen.add(p)
            flat.extend(p)
        if flat:
            labels.append([name, rank, flat])
    return {"v": 1, "labels": labels}


def cell_range(lo: float, hi: float) -> range:
    return range(max(0, int(math.floor(lo * CELLS))), min(CELLS - 1, int(math.floor(hi * CELLS - 1e-9))) + 1)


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


def line_cell_points(geom_merc, reach: float) -> dict[tuple[int, int], tuple[float, tuple[float, float]]]:
    """{cell: (length, (lon, lat))}: the middle of the line's longest run through each cell
    where that run is at least `reach` cell widths long."""
    import shapely

    side = 1.0 / CELLS
    out = {}
    if geom_merc.is_empty:
        return out
    minx, miny, maxx, maxy = geom_merc.bounds
    for cj in cell_range(miny, maxy):
        for ci in cell_range(minx, maxx):
            box = shapely.box(ci * side, cj * side, (ci + 1) * side, (cj + 1) * side)
            if not geom_merc.intersects(box):
                continue
            part = largest(geom_merc.intersection(box))
            if part is None or part.geom_type != "LineString" or part.length < reach * side:
                continue
            p = part.interpolate(0.5, normalized=True)
            out[(ci, cj)] = (part.length, merc_to_lonlat(p.x, p.y))
    return out


def build_countries(fine: list[dict], coarse: list[dict]) -> dict:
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
        entries.append((name, int(p.get("LABELRANK", 6)), points))
    return pack(entries)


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


def build_water(lakes: list[dict], rivers: list[dict]) -> dict:
    from shapely.geometry import shape

    entries = []
    for f in lakes:
        p = f["properties"]
        name = p.get("name")
        if not name or p.get("featurecla") not in ("Lake", "Reservoir", "Alkaline Lake"):
            continue
        merc = to_merc(shape(f["geometry"]))
        part = largest(merc)
        if part is None:
            continue
        main = inner_point(part)
        points = [merc_to_lonlat(main.x, main.y)]
        for lon, lat in area_cell_points(merc, LAKE_CELL_SHARE):
            u, v = lonlat_to_merc(lon, lat)
            if math.hypot(u - main.x, v - main.y) * CELLS > 0.6:
                points.append((lon, lat))
        entries.append((name, int(p.get("scalerank", 9)), points))

    # A river is many records; name it once in each cell, where it runs longest
    by_name: dict[str, dict] = {}
    for f in rivers:
        p = f["properties"]
        name = p.get("name")
        if not name or p.get("featurecla") != "River" or f.get("geometry") is None:
            continue
        river = by_name.setdefault(name, {"rank": 99, "cells": {}})
        river["rank"] = min(river["rank"], int(p.get("scalerank", 9)))
        for cell, found in line_cell_points(to_merc(shape(f["geometry"])), RIVER_CELL_REACH).items():
            if cell not in river["cells"] or found[0] > river["cells"][cell][0]:
                river["cells"][cell] = found
    for name, river in by_name.items():
        points = [pt for _, pt in sorted(river["cells"].values(), key=lambda c: -c[0])]
        if points:
            entries.append((name, river["rank"], points))
    return pack(entries)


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
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    layers = {
        "countries": build_countries(fetch(SOURCES["countries"]), fetch(SOURCES["countries_coarse"])),
        "cities": build_cities(fetch(SOURCES["cities"])),
        "water": build_water(fetch(SOURCES["lakes"]), fetch(SOURCES["rivers"])),
    }
    for layer, data in layers.items():
        path = args.out / f"{layer}.json"
        path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        points = sum(len(entry[2]) // 2 for entry in data["labels"])
        print(f"{path.relative_to(ROOT)}: {len(data['labels'])} names, {points} points, {path.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
