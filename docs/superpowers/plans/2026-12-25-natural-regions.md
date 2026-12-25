# Natural Regions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the looks of the land come from a map of natural regions, with wetland, mangrove and true redwoods.

**Architecture:** `experiments/earth_regions.py` draws RESOLVE Ecoregions 2017 once for the whole Earth and cuts one
small file per map tile, plus `index.json`. In the browser `regionLooks.js` turns a region and the climate into a look
code, `regionFiles.js` fetches a tile's regions, and `tileLook()` combines them. Everything after the look layer
(shaders, trees, grass, zones) reads codes as it does today.

**Tech stack:** Python (numpy, scipy, rasterio, pyshp, all in the project), three.js 0.174, node:test, pytest.

**Spec:** docs/superpowers/specs/2026-12-25-natural-regions-design.md

## Global Constraints

- The maps show the world without people: no farms, towns or cleared forest.
- Codes 1 to 11 of `LOOK` keep their meaning; 0 is "not mapped". New: `WETLAND: 12, MANGROVE: 13, REDWOOD: 14`.
- Stored region code = ECO_ID + 1 (1 is Rock and Ice, up to 847); 0 = no region.
- No region, Rock and Ice, or a file that fails: the climate's look, as today. Generated planets: unchanged.
- Never write under `viewer/public/worlds` or `out/worlds_bake*`. Region files go to `out/regions`.
- Never commit: account IDs, tokens, names, home paths, `.claude/launch.json`, `viewer/public/worlds/*`.
- Stage by explicit path. Commit trailer: `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- No download, upload or deploy. No dev server from a shell.
- Tests: `cd viewer && node --test "tests/*.test.mjs"`; `uv run -q --with pytest pytest tests -q`; `uv run ruff check`.

## Review Focus

- `regions/index.json` missing (404), or HTML sent in its place: today's looks, no error shown, one request a page.
- A tile file of the wrong length or corrupt: that tile takes the climate's look; the others are right.
- A close-up across two or four map tiles, or across 180 degrees: every cell reads its own tile's region.
- A coast where the region map stops short of our shore: the nearest region within 12 cells, not a climate strip.
- Moving quickly between tiles: a region file that comes late never delays or repaints a tile already shown.

---

### Task 1: Region files

**Files:** Create `experiments/earth_regions.py`, `tests/test_earth_regions.py`.

**Interfaces, produces:**
- CLI: `earth_regions.py --out out/regions [--shp PATH] [--tiles ID ...]`, default shapefile
  `out/earth_cache/ecoregions/shp/Ecoregions2017.shp`; every tile, both polar maps included, in under 3 minutes.
- `draw_regions(shapes: Iterable[tuple[dict, int]], per_degree: int = 60) -> np.ndarray` uint16
  (180 p, 360 p), rows from the north; `fill_coast(codes, cells: int = 12) -> np.ndarray` nearest region, wrapping
  at 180 degrees; `tile_regions(codes, frame, n: int = 256) -> np.ndarray` read at cell middles.
- `out/regions/index.json`: `{"version": 1, "n": 256, "biomes": [848 numbers by stored code, 0 where none],
  "tiles": {"earth_x42_y10": [stored codes present, ascending]}}`. A tile with no region is left out.
- `out/regions/<tile>.u8z`: only for a tile with two or more codes: `pack_planes` (tile_pack.py) of one 256 x 256
  plane of positions in that tile's list.

- [ ] Tests first, on small made shapes: a shape crossing nothing gives its code + 1 inside and 0 outside; a hole
  stays 0 before the fill; `fill_coast` reaches 12 cells and not 13, and across 180 degrees; a one-region tile makes no
  file; pack then `unpack_planes` gives the plane back; two neighbouring Mercator frames, and a polar one and the
  Mercator one over the same place, read the same code at the same longitude and latitude.
- [ ] A test that skips without the shapefile: Iowa (42N 93.5W) 389, Pampas 577, Muir Woods 360, Everglades
  (25.6N 80.9W) 582, Pantanal (17.5S 57W) 585.
- [ ] Implement, run the whole Earth, note in the report: seconds, number of files, median and largest size, total.
- [ ] Commit.

### Task 2: From region to look

**Files:** Create `viewer/src/regionLooks.js`, `viewer/tests/regionLooks.test.mjs`; modify `viewer/src/landLooks.js`
(`LOOK`, `LOOKS`, `tileLook`), `viewer/tests/landLooks.test.mjs`, `viewer/tests/fixtures/lookPlaces.json`.

**Interfaces:**
- Consumes: `index.json` as in Task 1.
- Produces: `lookOfRegion(code, biome, climate: {tempC, rainMm, season, absLat}) -> look code`;
  `tileLook(meta, climate, regions = null)`, `regions = {codes: Uint16Array(256 * 256) | number, biomes}`.

Rules, in this order:
1. Code 0 or 1: `lookByClimate`.
2. `iceSummerC(tempC, season) < 10`: `lookByClimate` (alpine or tundra), whatever the region.
3. An exception by region: 360 REDWOOD; 350 (British Columbia coast), 352 (Pacific Northwest coast), 170 (Fiordland),
   180 (Tasmania) and the Valdivian forest 564 where rain is 1400 mm or more: RAIN_CONIFER, else the biome's; 712 Iceland:
   TUNDRA. The builder reads all 847 names and adds those the biome plainly gets wrong, each with its name in a comment
   (salt pans among the flooded grasslands, southern Alaska's and Norway's coasts, pine savannas, wooded montane heaths).
4. The biome: 1 JUNGLE, but BROADLEAF under 18 C; 2 BROADLEAF at 1100 mm or more, else SAVANNA; 3 and 4 BROADLEAF;
   5 and 6 CONIFER; 7 SAVANNA; 8 PRAIRIE; 9 WETLAND; 10 MOUNTAIN; 11 TUNDRA; 12 MEDITERRANEAN; 13 COLD_DESERT where
   `tempC < 12.5 && season > 0.3`, else DESERT; 14 MANGROVE.

- [ ] Give each of the 71 places in the fixture its `region` (stored code), `biome` and `regionLook`, and add Everglades,
  Pantanal, Sudd, Sundarbans, Kangerlussuaq and Uyuni. Expected: Iowa and Pampas Grassland; N Slope and
  Kangerlussuaq Tundra; Muir Woods and Humboldt Redwoods; BC coast, Olympic, Fiordland, Tasmania W Coastal Rainforest;
  Everglades, Pantanal, Sudd Wetland; Sundarbans Mangrove. The `look` column (climate alone) stays as it is.
- [ ] Tests: the places; the tree line beats the region; codes 0 and 1 give `lookByClimate`; `tileLook` without
  regions is byte for byte what it was; with one region (a number) and with a plane; codes 1 to 11 unmoved.
- [ ] Implement, with plain entries in `LOOKS` for the three new codes (Task 4 finishes them): names `Wetland`,
  `Mangrove`, `Redwood Forest`. Time `tileLook` for one tile before and after: no more than 3 ms added.
- [ ] Commit.

### Task 3: Loading the regions

**Files:** Create `viewer/src/regionFiles.js`, `viewer/tests/regionFiles.test.mjs`; modify `viewer/src/tileStream.js`
(about 270-290), `viewer/src/main.js` (`fetchWorldData`, about 2262), `scripts/deploy_tiles.py`,
`tests/test_deploy_tiles.py` or the file that tests it now, `README.md`, `AGENTS.md`, `viewer/src/helpScreen.js`,
`viewer/tests/helpScreen.test.mjs`.

**Interfaces:**
- Consumes: Task 1's files, Task 2's `tileLook(meta, climate, regions)`.
- Produces: `createRegions({ get, base }) -> { forTile(meta, tileId), forCloseup(meta) }`, each a promise of
  `regions` or null, never rejecting. The index is fetched once a page; a failure counts as "no regions" until reload.
- `deploy_tiles.py --regions DIR [--dry-run]`: sends the tile files, then `index.json` last with `no-cache`, under
  `regions/`, then purges the cache; refuses a folder whose index is missing, is not version 1, or lists a tile of two or
  more regions with no file.

- [ ] Tests: each line of Review Focus; one index request for many tiles; an ocean tile asks for no file; a close-up reads
  by `closeupLatLon` and the tile frames, at 256 x 256; a world not of the Earth asks for nothing.
- [ ] The region file is fetched beside the tile's other files, not after them. A tile waits for it 1500 ms at most
  beyond the rest, then takes the climate's look.
- [ ] Credit in the help screen, after the climate's: "Natural regions", "Dinerstein, E. et al. (2017), An
  Ecoregion-Based Approach to Protecting Half the Terrestrial Realm, BioScience 67. RESOLVE Ecoregions 2017 (CC BY 4.0,
  https://creativecommons.org/licenses/by/4.0/). Changed here: drawn on a grid and carried to our coasts, with our own
  choice of trees and ground for each region.", url `https://ecoregions.appspot.com`.
- [ ] Implement, document the two commands in README.md and AGENTS.md, commit.

### Task 4: The new looks

**Files:** Modify `viewer/src/landLooks.js`, `viewer/src/treeKinds.js`, their tests, and `viewer/src/treeRules.js`
if mangroves need the shore.

- [ ] `mangrove`: a tree kind about 5 units tall and as wide as it is high, on arched roots; `reed`: a low plant of
  upright blades, 1.6 units; `fir`: a dark, narrow conifer of 16 units. All within the triangle count of the
  kinds beside them, and tested as they are (height, reach, trunk, no holes underneath).
- [ ] WETLAND: reeds and tall green grass over dark wet ground, `keep` 0.03, broadleaf and palm (no palm where
  it is cold: use broadleaf alone if a look cannot tell). MANGROVE: `keep` 0.9, dense, mud. REDWOOD: today's
  RAIN_CONIFER row (giants and spruce). RAIN_CONIFER: `fir` 0.7, `spruce` 0.3, no giants.
- [ ] Mangroves may stand down to 0.5 m above the sea, other trees keep 5.5 m; `canGrow` gets the look's shore. The
  scatter and the ring of close trees must agree. The palette stays at 16 columns.
- [ ] Commit.

### Task 5: Seen and measured (the controller)

- [ ] Serve the regions to the dev server by a link in the worktree's own `viewer/public/worlds/regions`.
- [ ] Walk the seams: tile edges, 180 degrees, 83 degrees, a close-up; frame rate in the Amazon and the Sundarbans; the
  pause between tiles; console errors; with the index missing.
- [ ] Sheet of pictures, today beside new: Iowa, Pampas, N Slope, Kangerlussuaq, Muir Woods, BC coast, Valdivia,
  Everglades, Pantanal, Sundarbans, Kerala, Uyuni, Great Basin, Germany. Retune, then whole-branch review.
