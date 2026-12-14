# Names on the Earth map (terragrok-2f4)

## What it is

Three layers the explorer can turn on over the real Earth: present-day countries, major cities,
and water (seas, lakes and rivers). Buttons in the left panel ("Names on the Map"), or N for all at once. The
choice is remembered. Sail to an island, turn the names on, and it says BERMUDA, with Hamilton
beside it.

## Choices

**Data: Natural Earth 1:10m** (naturalearthdata.com), which is public domain: no licence terms
and no required credit, though the help screen's credits name it. (Lake names also come from
HydroLAKES; see Water below.) It has all four kinds in one
consistent set, with an importance rank on every record, and its 1:10m countries include the small
territories (Bermuda, Gibraltar, Tuvalu, Pitcairn; 258 in all). Looked at and passed over:
GeoNames (CC BY 4.0: good cities, but no lakes or rivers as shapes and a credit is required),
OpenStreetMap (ODbL: share-alike on the data, and far too much of it), Wikidata (CC0, but would
need its own gathering and ranking).

**Names are points.** `experiments/build_map_labels.py` turns the sources into files in
`viewer/public/labels/`, each fetched the first time it is wanted:

| File | Holds | Size | Compressed |
|---|---|---|---|
| `countries.json` | 258 countries and territories, 64 states and provinces, 13,400 points | 176 KB | 56 KB |
| `cities.json` | 2,445 cities | 70 KB | 30 KB |
| `water.json` | 294 seas, and lakes and rivers of rank 9 or better | 166 KB | 67 KB |
| `water_fine.json` | 2,900 small lakes and rivers; fetched only when the view is under 110 km across | 101 KB | 39 KB |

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
- By count: at most 5 countries, 12 cities, 3 seas and 9 lakes and rivers (14 close in) on a
  1280 × 720 screen, scaled with the screen's area.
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

## States and provinces (the United States and Canada)

"UNITED STATES OF AMERICA" repeated across the whole country, Hawaii included, read as clutter.
For the countries listed in `STATE_COUNTRIES` in `experiments/build_map_labels.py` (now `USA` and
`CAN`):

- Inside, the repeated name is the state, province or territory (Natural Earth 1:50m admin-1,
  public domain), named in every map cell it has land in, down to 1% of a cell so that each
  Hawaiian island reads HAWAII.
- The country's own name is kept only within 0.8 of a map cell of its border or coast: about
  140 km at 45° N, 190 km at the Mexican border. Near a border both countries' names show, each on
  its own side, with the states and provinces.
- States are in the Countries toggle (kind "a" in `countries.json`): they answer the same
  question, and a separate button would only ever be switched with it. They are drawn a level
  below a country (13 px against 15 px, lighter, paler, less widely spaced; still capitals) and
  above a city, and have their own count (6 a screen).
- In the minimap the one place for a country goes to a state or province when one is in view.

Adding a country is adding its code to `STATE_COUNTRIES` and running `just map-labels`. The 1:50m
file also has Australia, Brazil, China, India, Indonesia, Russia and South Africa; any other
country (Mexico, Argentina, Germany...) needs the 1:10m file, which has every country.

Also: two points of one name are now kept at least 0.9 of the screen's height apart (it was 0.62).

## Water: seas, and which lakes and rivers have a name

**Seas** are Natural Earth's marine areas (oceans, seas, gulfs, bays, straits, sounds), in the
water layer rather than a fourth button: they are water, and a fourth toggle would mostly be
switched together with it. They are drawn larger and wider-spaced than lakes (oceans in
capitals) and counted separately (3 a screen), so a screen full of lakes cannot crowd the sea's
name out. By rank: oceans and the big seas (Black, Caspian, Mediterranean are rank 1) from far
out; gulfs, bays and straits as the view closes in. A big sea is named again in every other map
cell near land (there are no tiles of open ocean), so its name is on screen from any shore. The
Caspian is a sea in Natural Earth and a lake in HydroLAKES: any lake whose name a sea already has
is dropped, so it is named once. In the minimap a sea takes the one place water has.

**Why much drawn water has no name.** The tiles draw HydroRIVERS (every reach over 8 m3/s) and
HydroLAKES (every lake of 1 km2 or more: 185,181 of them). Natural Earth names about a thousand
rivers and 750 lakes. Measured on one tile each (lakes matched by position; rivers by the share of
drawn length within 6 km of a named river's line):

| Tile | Lakes drawn | Named before | Named now | Lake area named | River length named, before | now |
|---|---|---|---|---|---|---|
| Switzerland | 76 | 2 | 14 | 80% | 38% | 58% |
| Lake Superior / Michigan | 920 | 4 | 9 | 90% | 0% | 52% |
| Minnesota | 725 | 2 | 18 | 24% | 27% | 49% |
| Sweden | 872 | 1 | 16 | 22% | 12% | 31% |
| Finland | 1,059 | 2 | 5 | 21% | 10% | 11% |
| East Africa (Burundi, Rwanda) | 73 | 4 | 8 | 51% | 16% | 16% |
| Amazon (Manaus) | 406 | 0 | 0 | 0% | 24% | 24% |

(The lake figures are low for lakes much bigger than a tile, which are matched by their centre.)
So it was the data, not the thinning: most drawn water has no name in any source used.

What was added:
- **HydroLAKES's own names** (CC BY 4.0, already credited): they sit exactly on the lakes the
  tiles draw. But only 2,584 of the 185,181 drawn lakes carry one: all 178 over 1,000 km2, two
  thirds of those over 100 km2, and under 1% of the small ones. Where Natural Earth has the same
  lake its name is used (Lake Geneva, not "Geneva").
- **Natural Earth's regional sets** for Europe, North America and Australia: about 4,500 more
  river and 1,400 more lake records. Nothing comparable exists for the other continents.
- **Room for them:** close in (under 220 km across) half as many waters again fit on a screen,
  and under 110 km the small ones (rank 10 and worse) join.

What is still unnamed, and why: HydroRIVERS has no names at all, so a river is named only where
Natural Earth has it: roughly half the drawn river length in Europe and North America, a
quarter or less in South America, Africa and Asia, and nearly none of the small tributaries
anywhere. Small lakes are unnamed almost everywhere (over 98% by count). The source that would
close this is OpenStreetMap (ODbL: usable with credit, but the names file would itself have to be
offered under ODbL, and extracting river names worldwide is a job of its own). GeoNames (CC BY)
has stream names only as single points, which cannot be laid along a river.

## Limits

- No outlines, so no "you are in France" readout when no label point is in view. In the isometric
  view zoomed far in, or in a close-up (30 to 140 km), a country's nearest point is often off
  screen and no country name shows. Cities and waters inside the view still do.
- Natural Earth's rivers and lakes are fewer and coarser than the HydroRIVERS and HydroLAKES
  water the tiles draw: a name sits near its river, not exactly on it, and small waters have none.
- Names are English where Natural Earth has one (rivers keep local forms: Rhein, Donau).
  Borders and names follow Natural Earth's de facto policy.
- Not on the landing page's globe or flat map.
