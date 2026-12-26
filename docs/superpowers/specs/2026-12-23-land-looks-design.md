# Land looks: each part of Earth grows its own cover (terragrok-cp2)

## Why

The user: "primarily i want places that are very different from each other to have different land
cover (trees, tundra, etc.) but the stretch goal is to make places look more like the real
locations. So have jungles, tundra, forests, redwoods, etc."

Today the planet has two trees, a pine and a round broadleaf, and one rule for them (mean
temperature above 2 °C, rain). The Serengeti grows pines, the Siberian forest has no trees, the
Amazon is bare ground with a few, and all but the coldest are named "Temperate Forest".

## Goals

1. Someone dropped anywhere knows within seconds what kind of place it is, from its trees, ground
   and plants, on foot and in the isometric view.
2. Two places of different looks are never mistaken for each other; a border between them is a
   ragged mix, not a line.
3. A forest feels like one: trees close by on all sides, not one every 50 units.
4. (Step 2) Places look like the real ones: farms, wetlands, cleared land, redwoods where they grow.

Not goals: exact species; seasons; animals; towns; trees that stop you or a vehicle (none do now);
textured, realistic trees. What would make it a failure: the pauses of terragrok-bjt back; the frame
rate down where one walks; a jungle where one cannot see the explorer.

## Approaches

- **Climate only.** Tiles already hold mean temperature, yearly rain and season strength. No download,
  no upload, works on generated planets. Cannot know farms, wetland, cleared forest or redwoods.
- **Real map only.** Satellite land cover and natural regions. True to the place, but about 3 GB of
  downloads, a file for every tile and an upload before anything shows.
- **Both, in two steps (the user's choice).** The looks first, chosen by climate; then the real map
  chooses them wherever it has data, with climate for the rest.

This document designs step 1 in full. Step 2 gets a design of its own; what step 1 owes it is under
"Step 2" below.

## The looks

| Look | Trees | Ground and plants | Name shown |
|---|---|---|---|
| Jungle | very dense; tall trees with wide crowns on bare trunks, palms below | dark green, big-leaved plants, no open grass | Rainforest |
| Savanna | few; flat-topped acacias | tall golden grass, reddish soil | Savanna |
| Desert | hardly any; dry scrub, and in the Americas cactus | today's sand and dunes | Desert |
| Cold desert | none; low grey scrub | pale grey-brown gravel | Cold Desert |
| Prairie | almost none | long light-green to straw grass | Grassland |
| Mediterranean | open; round olive-green trees and thin dark cypresses | dry yellow-green grass, scrub | Mediterranean Woodland |
| Broadleaf forest | dense; round broadleaf trees, some pines | green grass, ferns | Temperate Forest |
| Conifer forest | dense; narrow dark spruces, a few birches | moss, low plants | Boreal Forest |
| Rainy coast forest | dense; giant conifers, several times as tall as others, on thick red-brown trunks | ferns, deep moss | Coastal Rainforest |
| Tundra | none | rust, olive and grey patches, low plants, stones | Tundra |
| High mountain | none or dwarf shrubs | short dull grass, scree | Alpine |

Farmland and wetland are looks of step 2: climate cannot tell where they are. Redwoods proper too;
until then the rainy coast forest stands on the redwood coast, as on the other wet cool coasts.

Trees are made in code in today's low-poly style, as the two present ones are. (EZ-Tree, named in the
bead, makes detailed textured trees that would not sit with the explorer and vehicles, and has no palm,
acacia or cactus.) Sea, beach, cliffs, rivers, lakes, lava, salt flats, ice and snow keep their present
rules and win over a look, in the ground and in the name shown.

## Choosing a look by climate

T is the yearly mean (°C), P the yearly rain (mm, the tiles stop at 1800), s the season strength (0
to 1, the climate raster's blue), S = T + 21 s the warmest month (as `iceSummerC`), lat the latitude's size.
In this order:

1. S < 10: tundra; high mountain if s < 0.3 and lat < 56 (at first 50, which drew a line across Patagonia).
2. need = 20 T + 140, or + 280 if s > 0.55. P < need / 2: cold desert if T < 12.5 and s > 0.3, else desert.
3. T >= 18 and s < 0.4: jungle if P >= 1630, else savanna.
4. (S < 12 and s < 0.6) or (T < 14 and s < 0.18 and lat < 30): high mountain.
5. T < 13.5, s < 0.25, P >= 1000, 34 < lat < 46: rainy coast forest (cool, foggy coasts).
6. T >= 11.5, 0.25 <= s < 0.5, P < 970, lat < 46: mediterranean.
7. P < need, or P < need + 120 where s > 0.55 and T > 0: prairie.
8. T < 13.5, s < 0.45, P >= 1700: rainy coast forest.
9. T < 3.8: conifer forest; else broadleaf forest.

Tried on the real tiles: right at 68 of 71 known places (the table at the end, which becomes a test).
Wrong, and left for step 2: Iowa and the Pampas (forest for prairie) and Alaska's north slope (conifers for
tundra). The numbers may still be tuned while the picture sheet is made, as long as no place now right
goes wrong. The world map they draw has the forests, deserts and tree lines where they are.

Generated planets use the same rules with no latitude (as if it were 40). A world
whose season strength is not on the Earth scale (the composed demo worlds) uses s = 0.4; one without
climate keeps today's trees and ground. Snow follows the same rule wherever the looks do.

## How it fits together

- **The look layer.** Each tile gets a layer of look codes, one byte a cell, worked out from its climate
  when it loads, in the browser. It travels as the mapped-ice layer does (`iceLayer.js`): tile, stitched
  window, far copies, home tile, map switch. Everything below reads the layer, never the climate rules.
  256 cells a side is enough for a 4800-unit tile.
- **Borders.** Codes cannot be averaged. The place looked up is first shifted by noise of a few cells, and
  the ground blends the colours of the four nearest cells; each tree draws its look at the same shifted place.
- **Trees** (`props.js`): the scatter stays seeded and with a fixed number of tries; the look decides the
  chance that a try is kept and the mix of kinds. Dense looks may have up to twice today's tries.
- **Close trees.** A new ring of trees and plants goes with the explorer, as the grass does: fixed
  places decided by a seed per ground cell, so walking away and back finds the same trees. Full density to
  about 100 units, thinning to the ordinary scatter by about 160. It is off in the isometric view and while
  gliding high.
- **Seeing the explorer.** On foot or riding, no tree of any kind stands within 4 units of the explorer, and
  trees between the camera and the explorer sink away: the ring's and the ordinary scatter's alike.
- **Ground and grass** (`terrainShader.js`, `grass.js`): each look has a palette and a grass height,
  colour and share. The two shaders share one table, generated from the same source as the trees' use.
- **Snow.** Outside mapped ice, today's snow follows the yearly mean, which would bury the Siberian forest
  and all lowland tundra. It now lies where the warmest month S is below a line: 4 °C on ground under
  500 real metres, rising evenly to 8.5 °C at 1800 m and above, with today's noise at its edge. So
  the Alps and the Rockies keep white tops, though lower slopes that are white today become alpine ground
  or forest. Grass follows the same line. Close-ups keep their present shift (4.5 °C colder) on
  it. Mapped glaciers and ice sheets do not change.
- **Name shown.** "Glacial Alpine" only where snow is drawn; "Glacier", sea, basin, river, lake, cliff and
  coast as now; everywhere else the look's name.
- **Close-ups** use the same rules from their own climate. Tree sizes stay as they are there. The
  Python and browser close-up bakes do not change, so their parity is not touched.
- **From above.** In the isometric view the close ring is off, so in dense looks one placed tree is drawn
  as a clump of three to five, for the same number of instances. On foot the clumps are single trees again.
- **Topographic style** hides trees as now and keeps its own colours.

## Limits it must keep

- No move between tiles may pause longer than before this work, measured as in terragrok-bjt (76 to 119 ms).
- At a jungle spot the frame rate on this Mac stays at the display's (60 or more); if it does not, the
  ring thins first.
- No new files to upload; a site deploy only.

## Judging the looks

Before it is offered for release, the user gets a sheet of pictures: each of the 11 looks at a real place,
on foot and isometric, beside the same place today. Their word on the pictures is the acceptance; colours,
densities and tree shapes are cheap to change at that point.

Also tested: the 71 places; two different places for each look; the same trees after leaving and
returning; no step in look at a tile's seam; ice, beaches, lava and lakes as before; snow by its new line; generated planets
and the no-climate world.

## Step 2 (a later design)

A look layer baked from Copernicus Global Land Cover 2019 (100 m, CC BY 4.0) and RESOLVE Ecoregions 2017
(CC BY 4.0) replaces the climate's choice wherever it has data, as one small file a tile. It adds farmland,
wetland and redwoods, and may bring kinds for regions (eucalyptus, baobab). Downloads, the bake and the
upload each need the user's word. So in step 1: codes are numbers that never change meaning, 0 means "not
mapped", and there is room for more looks.

## Left to the builder

Tree shapes and exact colours before the picture sheet; how the ring is cut into cells and kept cheap;
the shape of the shared table; how fast the trees before the camera sink.

## The places, as the tiles read (bake 18)

| Place | lat, lon | T | P | s | Look |
|---|---|---|---|---|---|
| Amazon | -4.5, -62.5 | 26.0 | 1800 | 0.02 | jungle |
| Congo | 0.5, 23 | 24.1 | 1800 | 0.04 | jungle |
| Borneo | 1.5, 114 | 24.5 | 1800 | 0.01 | jungle |
| Madagascar E | -17.5, 49 | 20.0 | 1800 | 0.16 | jungle |
| Costa Rica | 10.4, -83.9 | 24.5 | 1800 | 0.04 | jungle |
| Serengeti | -2.4, 34.9 | 21.8 | 699 | 0.04 | savanna |
| Sahel Niger | 14.2, 5.5 | 28.8 | 452 | 0.22 | savanna |
| Cerrado | -13, -47 | 24.8 | 1609 | 0.06 | savanna |
| Kruger | -24, 31.5 | 23.0 | 466 | 0.21 | savanna |
| N Australia | -14.5, 132.5 | 26.7 | 1136 | 0.18 | savanna |
| Deccan | 18, 76 | 26.9 | 925 | 0.21 | savanna |
| Sahara | 23, 10 | 23.9 | 0 | 0.49 | desert |
| Arabia | 21, 50 | 27.9 | 35 | 0.48 | desert |
| Sonora | 32.3, -112 | 22.8 | 219 | 0.49 | desert |
| Atacama | -23.5, -69 | 13.0 | 14 | 0.15 | desert |
| Namib | -24, 15.5 | 22.0 | 42 | 0.18 | desert |
| Outback | -25, 134 | 22.2 | 191 | 0.43 | desert |
| Gobi | 43, 104 | 5.3 | 106 | 0.85 | cold desert |
| Great Basin | 39.5, -117 | 7.9 | 261 | 0.65 | prairie |
| Patagonia | -46, -69 | 10.9 | 226 | 0.36 | prairie |
| Kazakh steppe | 49, 68 | 3.8 | 212 | 0.88 | prairie |
| Mongolia | 47, 110 | 1.1 | 240 | 0.97 | prairie |
| Great Plains | 41, -101.5 | 9.6 | 572 | 0.63 | prairie |
| Pampas | -36, -61 | 15.4 | 1016 | 0.34 | broadleaf |
| Iowa | 42.2, -93.6 | 9.0 | 896 | 0.71 | broadleaf |
| Ukraine | 47.5, 33 | 9.8 | 466 | 0.61 | prairie |
| Tuscany | 43.4, 11.4 | 13.4 | 882 | 0.44 | mediterranean |
| Andalusia | 37.5, -5 | 18.4 | 536 | 0.42 | mediterranean |
| Greece | 37.5, 22.3 | 12.2 | 713 | 0.44 | mediterranean |
| Central Calif | 36.5, -120.8 | 15.8 | 339 | 0.39 | mediterranean |
| Perth | -31.8, 116.2 | 16.9 | 812 | 0.32 | mediterranean |
| Cape | -33.7, 19.2 | 16.0 | 953 | 0.27 | mediterranean |
| Germany | 50.5, 9.5 | 7.9 | 995 | 0.42 | broadleaf |
| England | 52, -1 | 10.0 | 685 | 0.30 | broadleaf |
| Appalachia | 37.5, -81 | 10.7 | 1052 | 0.50 | broadleaf |
| Vermont | 44, -72.8 | 4.1 | 1405 | 0.62 | broadleaf |
| E China | 27, 117 | 17.7 | 1800 | 0.49 | broadleaf |
| Georgia US | 33, -83.5 | 17.5 | 1292 | 0.45 | broadleaf |
| Japan | 35.6, 138.5 | 14.9 | 1179 | 0.56 | broadleaf |
| Siberia | 63, 100 | -6.8 | 536 | 1.00 | conifer |
| Yakutia | 62.5, 129 | -9.4 | 311 | 1.00 | conifer |
| Finland | 63, 27 | 3.2 | 706 | 0.60 | conifer |
| Quebec N | 52, -73 | -1.3 | 1207 | 0.80 | conifer |
| Yukon | 62, -134 | -3.6 | 699 | 0.73 | conifer |
| BC coast | 50.2, -124.5 | 5.8 | 1800 | 0.40 | rain conifer |
| Redwoods | 41.3, -124 | 10.5 | 1800 | 0.22 | rain conifer |
| Olympic | 47.8, -123.9 | 6.0 | 1800 | 0.31 | rain conifer |
| Fiordland | -45.3, 167.5 | 8.8 | 1800 | 0.22 | rain conifer |
| Taymyr | 73.5, 100 | -14.1 | 381 | 1.00 | tundra |
| N Slope | 69.5, -152 | -10.9 | 254 | 1.00 | conifer |
| Nunavut | 66, -98 | -12.8 | 402 | 1.00 | tundra |
| Iceland | 64.9, -18.5 | -2.1 | 1299 | 0.29 | tundra |
| Svalbard | 78.2, 16 | -7.3 | 339 | 0.53 | tundra |
| Alps high | 46.4, 10.5 | 0.4 | 1278 | 0.51 | mountain |
| Tibet | 32, 88 | 0.8 | 339 | 0.50 | mountain |
| Altiplano | -18, -68 | 8.5 | 833 | 0.12 | mountain |
| Muir Woods | 37.9, -122.6 | 11.9 | 1009 | 0.16 | rain conifer |
| Humboldt | 40.3, -123.9 | 12.8 | 1800 | 0.27 | rain conifer |
| Kisangani | 0.5, 25.2 | 24.7 | 1659 | 0.04 | jungle |
| Quito | -0.2, -78.5 | 12.6 | 1800 | 0.02 | mountain |
| Ireland | 53, -8 | 9.6 | 1115 | 0.24 | broadleaf |
| Galicia | 42.8, -8 | 11.7 | 1489 | 0.27 | broadleaf |
| New Guinea | -6.5, 143 | 24.5 | 1800 | 0.05 | jungle |
| Kerala | 10, 76.7 | 26.2 | 1800 | 0.07 | jungle |
| Florida | 27.5, -81.3 | 22.6 | 1320 | 0.26 | savanna |
| Banff | 51.2, -115.5 | 1.5 | 522 | 0.59 | conifer |
| Fairbanks | 64.8, -147.7 | -1.3 | 494 | 0.91 | conifer |
| Yakutsk | 62, 129.7 | -8.7 | 268 | 1.00 | conifer |
| Paris | 48.8, 2.3 | 10.9 | 678 | 0.36 | broadleaf |
| Moscow | 55.7, 37.6 | 5.3 | 685 | 0.64 | broadleaf |
| Tasmania W | -42.5, 145.7 | 9.6 | 1800 | 0.17 | rain conifer |
