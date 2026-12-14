# Names on the Earth map (terragrok-2f4)

## What it is

Three layers the explorer can turn on over the real Earth: present-day countries, major cities,
and lakes and rivers. Buttons in the left panel ("Names on the Map"), or N for all at once. The
choice is remembered. Sail to an island, turn the names on, and it says BERMUDA, with Hamilton
beside it.

## Choices

**Data: Natural Earth 1:10m** (naturalearthdata.com), which is public domain: no licence terms
and no required credit, though the help screen's credits name it. It has all four kinds in one
consistent set, with an importance rank on every record, and its 1:10m countries include the small
territories (Bermuda, Gibraltar, Tuvalu, Pitcairn; 258 in all). Looked at and passed over:
GeoNames (CC BY 4.0: good cities, but no lakes or rivers as shapes and a credit is required),
OpenStreetMap (ODbL: share-alike on the data, and far too much of it), Wikidata (CC0, but would
need its own gathering and ranking).

**Names are points.** `experiments/build_map_labels.py` turns the source into three files in
`viewer/public/labels/`: 150 KB countries, 70 KB cities, 74 KB water (about 110 KB together when
compressed). A layer's file is fetched the first time that layer is turned on.

The isometric view shows 600 km at the very most, so one label per country would usually be off
screen. A country, lake or river is therefore named again in every map cell it covers enough of
(a cell is half an Earth tile each way, about 250 km at the equator), and the explorer shows only
one of a name's points within about two thirds of the screen. Outlines were the other way (find
the country under the view's centre): more data, more code, and not needed for names on a map.

**Cities.** Natural Earth's scale rank 0 to 6 (about 2,400 places) plus every national capital
whatever its size. Capitals get a square gold mark.

**Keeping it readable** (`viewer/src/mapLabels.js`, `placeLabels`):

- By zoom: with more than about 420 km across the screen only cities of rank 3 or better and
  waters of rank 4 or better are in the running; the limit relaxes in steps as you zoom in.
  Capitals and countries always are.
- By importance: names are placed most important first (countries, then cities, then water; by
  rank within each), and a name that would touch one already placed, or run off the screen, is
  left out. A city's name moves round its dot (right, left, below, above) before giving up, and a
  country's name steps aside for its own capital's dot.
- By count: at most 5 countries, 12 cities and 9 waters on a 1280 × 720 screen, scaled with the
  screen's area.
- Names already on screen win ties, so they do not flicker as the map turns.

Names are HTML over the canvas, under the panels: crisp at any zoom, and cheap (the choice is
remade seven times a second from the few dozen names in the tiles around the view; only the
shown ones are moved each frame).

**Size follows the zoom.** Close in, countries are 15 px, cities 12 px and waters 12.5 px. As the
isometric view zooms out the three grow together, up to 1.4 times (21, 17 and 17.5 px) from
about halfway out: far out the ground's own detail shrinks, and small italic river names were
lost against it.

**Only on the map.** Names show in the isometric view and in the minimap, never over the
explorer's own view of the land (behind them or through their eyes). The minimap is 142 px
across, so it is thinned hard: at most one country, two cities and one water, in smaller type,
kept inside its circle. They mostly appear at its two widest zooms; closer in there is rarely a
named thing within the few kilometres it shows.

## Limits

- No outlines, so no "you are in France" readout when no label point is in view. In the isometric
  view zoomed far in, or in a close-up (30 to 140 km), a country's nearest point is often off
  screen and no country name shows. Cities and waters inside the view still do.
- Natural Earth's rivers and lakes are fewer and coarser than the HydroRIVERS and HydroLAKES
  water the tiles draw: a name sits near its river, not exactly on it, and small waters have none.
- Names are English where Natural Earth has one (rivers keep local forms: Rhein, Donau).
  Borders and names follow Natural Earth's de facto policy.
- Not on the landing page's globe or flat map.
