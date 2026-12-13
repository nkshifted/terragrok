# Copernicus North of 60°N and in Bad Boxes: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Map tiles and close-ups read Copernicus DEM instead of AWS Terrarium north of 60°N and inside a committed list of bad boxes, in both the Python and browser bakes, byte-identical.

**Architecture:** `earth_dateline.py` already blends Copernicus into Terrarium by position inside the 180° strip. A new `experiments/earth_copernicus.py` (ported to `viewer/src/closeupBake/copernicus.js`) adds two more areas, north of 60°N and the bad boxes, read from GLO-90 for map tiles and from GLO-30 or GLO-90 for close-ups, quantised to 0.25 m. The strip is applied last, unchanged. The browser reads int16 chunks that `closeup_pieces.py` cuts onto R2.

**Tech Stack:** Python 3.12 (numpy, scipy, rasterio; `uv run`), JavaScript (ES modules, node tests via `npm test` in `viewer/`), pytest.

**Spec:** `docs/superpowers/specs/2026-12-12-copernicus-north-design.md`

## Global Constraints

- `NORTH_LAT = 60.0`, `NORTH_BLEND_DEG = 0.5` (weight 0 at 59.5°N, 1 at 60°N and north).
- `BOX_BLEND_DEG = 0.05`; box weight 1 inside, ramping to 0 by the larger of the latitude and longitude distances to the box.
- `FINE_BELOW_M = 50.0`: a close-up reads GLO-30 when its `real_m_per_px < FINE_BELOW_M`, else GLO-90. One choice per close-up. Map tiles always read GLO-90.
- `QUANT_M = 0.25`: Copernicus heights in the new areas are `np.float32(np.round(h / QUANT_M) * QUANT_M)` as read, in both bakes. The 180° strip keeps raw float32 GLO-30.
- Sea under Copernicus sea in the new areas: the caller's own Terrarium height where it is below −1 m; otherwise (`SEA_REACH_PX = 4`) the minimum Terrarium zoom-6 value within ±4 zoom-6 pixels, capped at `SEA_CEILING_M = -1.0`.
- `apply_ice` stays after the elevation read: BedMachine still wins where it covers.
- The strip wins: the new areas' blend is applied first, then `blend_dateline` unchanged on top.
- Every value is a function of position (and footprint) only.
- GLO-90: `https://copernicus-dem-90m.s3.amazonaws.com/{name}/{name}.tif`, names with `_COG_30_` in place of `_COG_10_`, cache `out/earth_cache/copernicus/90m/`.
- Piece index `INDEX_VERSION = 6`. Chunk sets `copernicus/` (GLO-30, float32 strip tiles as today plus int16 north and box tiles) — see Task 4 for the exact layout. `MAX_COPERNICUS_BYTES = 25e6` applies to all Copernicus chunks a close-up fetches.
- Python and browser close-ups stay byte-identical (`experiments/compare_closeup_bakes.py`).
- Tiles agree at shared edges within 1 m real.
- The repo is public: no account id, token or key in a committed file.
- Uploads to R2, tile deploys and site deploys only on the user's explicit request.
- Never commit the working-copy extras in `viewer/public/worlds/earth_closeups.json` or untracked `earth_closeup_*` files. Stage files by explicit path.
- The build disk has about 55 GB free: keep at least 15 GB free at all times.

## Review Focus

1. A close-up straddling 59.5–60°N: no visible join, and Python and JS agree to the byte (the blend mixes two sources and the quantised Copernicus).
2. A close-up at 180° north of 60°N (Chukotka, 66°N 179.9°E): strip GLO-30 float32 and north GLO-30 int16 meet; the strip must win exactly as specified.
3. A tile whose land vanishes under Copernicus (fake land turned to sea): it leaves the manifest instead of baking an empty tile.
4. A 140 km close-up at 70°N with mountains (Svalbard): reads GLO-90, stays under 25 MB of chunks; a 90 km one reads GLO-30 and also stays under.
5. A height above 8,191 m or below −8,192 m cannot occur in the new areas, but the packer must refuse it rather than wrap.

---

### Task 1: The weight, the GLO-90 reader and the blend (Python)

**Files:**
- Create: `experiments/earth_copernicus.py`
- Create: `tests/test_earth_copernicus.py`

**Interfaces:**
- Consumes: `earth_dateline.dateline_elevation(lon, lat, footprint_m, tile_reader, sea_reader)`, `earth_dateline.copernicus_tile`, `earth_dateline._fetch`, `earth_dateline.terrarium_sea`, `earth_dateline.copernicus_name`, `earth_dateline.SEA_Z`, `SEA_CEILING_M`.
- Produces:
  - constants `NORTH_LAT, NORTH_BLEND_DEG, BOX_BLEND_DEG, FINE_BELOW_M, QUANT_M, SEA_REACH_PX`;
  - `Box = tuple[float, float, float, float]` (west, south, east, north);
  - `load_boxes(path: Path = DEFECTS_PATH) -> list[Box]` (`DEFECTS_PATH = experiments/source_defects.json`; a missing file is an empty list);
  - `area_weight(lon_deg, lat_deg, boxes) -> np.ndarray` (float64, the max of north and box weights, not the strip);
  - `touches_area(lon_min, lon_max, lat_min, lat_max, boxes) -> bool`;
  - `copernicus90_tile(lat_floor, lon_floor) -> tuple[np.ndarray, Affine] | None`;
  - `quantised(reader) -> TileReader` (wraps a tile reader with the `QUANT_M` rounding, read-only result, cached like `_read_tile`);
  - `area_sea(lon_deg, lat_deg, own) -> np.ndarray` (`own` where below −1 m, else the `SEA_REACH_PX` rule over `terrarium_sea`'s zoom-6 mosaic);
  - `blend_copernicus(terrarium, lon_cols, lat_rows, footprint_m, fine: bool, boxes) -> np.ndarray` (unchanged and nothing read where `touches_area` is False).

- [ ] **Step 1: Write the failing tests** in `tests/test_earth_copernicus.py`, with fake tile and sea readers (as `tests/test_earth_dateline.py` does):
  - `test_north_weight_ramps_from_59_5_to_60`: `area_weight([0,0,0,0], [59.4, 59.75, 60.0, 80.0], [])` == `[0, 0.5, 1, 1]`.
  - `test_box_weight_is_one_inside_and_ramps_outside`: box (10, 20, 11, 21): (10.5, 20.5) → 1; (11.025, 20.5) → 0.5; (11.025, 21.025) → 0.5; (11.06, 20.5) → 0.
  - `test_quantised_rounds_to_quarter_metres`: a fake tile [[1.12, -0.13], [8191.7, 0.0]] reads back [[1.0, -0.25]... ] exactly as `np.float32(np.round(h / 0.25) * 0.25)`.
  - `test_quantised_refuses_out_of_range`: 8192.2 raises `ValueError`.
  - `test_area_sea_keeps_own_depth_and_replaces_fake_land`: `own` −5 stays −5; `own` +3 over a zoom-6 mosaic with a +3 m blob inside −40 m sea gives −40.
  - `test_blend_reads_nothing_away_from_the_areas`: lat 40–41, no boxes: returns the input object and the readers are never called.
  - `test_blend_takes_copernicus_north_of_60_and_terrarium_south_of_59_5`.
  - `test_fine_selects_glo30_else_glo90`: count calls to each fake reader.
- [ ] **Step 2: Run** `uv run pytest tests/test_earth_copernicus.py -q`. Expected: fails on import.
- [ ] **Step 3: Implement** `experiments/earth_copernicus.py`. `blend_copernicus` calls `dateline_elevation(lon2, lat2, fp, tile_reader=quantised(copernicus_tile if fine else copernicus90_tile), sea_reader=...)` with a sea reader that hands `area_sea` the caller's own Terrarium values at those positions over the columns and rows with weight above 0, then mixes `w * ground + (1 - w) * terrarium` as `blend_dateline` does. The weight here is 2-D (rows and columns), unlike the strip's.
- [ ] **Step 4: Run** the test file again. Expected: all pass. Also `uv run pytest tests/test_earth_dateline.py -q` passes unchanged.
- [ ] **Step 5: Commit** `experiments/earth_copernicus.py tests/test_earth_copernicus.py`: "Read Copernicus north of 60°N and in bad boxes".

### Task 2: The bad-box list

**Files:**
- Create: `experiments/size_source_defects.py`
- Create: `experiments/source_defects.json`

**Interfaces:**
- Consumes: `out/source_seams/checked.json` (entries with `verdict == "defect"`, `bbox` = [west, south, east, north] of the seam line, `centre` = [lat, lon], `number`); `check_source_seams.py`'s GLO-90 reader; Terrarium zoom 7 reading as in `find_source_seams.py`.
- Produces: `experiments/source_defects.json` as `[{"id": <number>, "west", "south", "east", "north", "note"}]`, read by `earth_copernicus.load_boxes`.

- [ ] **Step 1:** For each defect south of 60°N (8 today: numbers 1, 10, 11, 12, 13, 16, 21, 41) with `coast` runs (land against sea; one with only `step` runs is left out and noted), `size_source_defects.py` compares the land/sea masks of Terrarium zoom 7 and GLO-90 in a 1°×1° window around the seam line, takes the bounding box of the connected disagreement touching the seam, and grows it by 0.02°. It writes the candidate list and a PNG per box (Terrarium | GLO-90 | box outline) under `out/source_seams/boxes/`.
- [ ] **Step 2:** Look at every PNG. A box must cover all of the defect and little else. Fix by hand any that don't, and record why in `note`.
- [ ] **Step 3: Commit** `experiments/size_source_defects.py experiments/source_defects.json`: "List the elevation source's bad boxes south of 60°N".

### Task 3: Both Python bakes read the new areas

**Files:**
- Modify: `experiments/earth_bake.py` (`read_elevation`, around line 395)
- Modify: `experiments/earth_closeup.py` (`read_elevation`, around line 116)
- Modify: `experiments/closeup_fixtures.py` (constants section) and regenerate `viewer/src/closeupBake/constants.js` and its JSON
- Test: `tests/test_earth_copernicus.py`

**Interfaces:**
- Consumes: `earth_copernicus.blend_copernicus`, `load_boxes`, `FINE_BELOW_M`.
- Produces: the constants `NORTH_LAT, NORTH_BLEND_DEG, BOX_BLEND_DEG, FINE_BELOW_M, QUANT_M, SEA_REACH_PX` in `constants.js`.

- [ ] **Step 1: Write the failing tests:**
  - `test_tile_read_blends_area_before_strip`: with `blend_copernicus` and `blend_dateline` monkeypatched to record calls, `earth_bake.read_elevation` calls `blend_copernicus(..., fine=False, ...)` and then `blend_dateline` on its result.
  - `test_closeup_read_picks_fine_by_pixel`: `earth_closeup.read_elevation` at `real_m_per_px` 22 → `fine=True`; 68 → `fine=False`.
- [ ] **Step 2: Run** them. Expected: fail.
- [ ] **Step 3:** Call `blend_copernicus` before `blend_dateline` in both. Load boxes once per process. Add the constants to `closeup_fixtures.py` and run it to regenerate `constants.js`.
- [ ] **Step 4: Run** `uv run pytest -q`. Expected: all pass (199 before this plan, plus the new tests).
- [ ] **Step 5:** Bake tile earth_x49_y19 into a scratch folder with `uv run python experiments/earth_bake.py --tile 49,19 --force` pointed at scratch (or copy aside first), draw it, and check that the rectangle at 42.8–43.0°E is gone and no shallow shows where it was.
- [ ] **Step 6: Commit** the four files: "Map tiles and close-ups read Copernicus north of 60°N".

### Task 4: Cut the chunk sets

**Files:**
- Modify: `experiments/closeup_pieces.py`
- Test: `tests/test_closeup_pieces.py`

**Interfaces:**
- Consumes: `earth_copernicus.copernicus90_tile`, `quantised`, `load_boxes`, `NORTH_LAT`, `NORTH_BLEND_DEG`, `BOX_BLEND_DEG`.
- Produces, in `index.json` (`"version": 6`):
  - `"defects": [[west, south, east, north], ...]` (the boxes, in file order);
  - `"copernicus": {"30": {"index": "copernicus/index.json"}, "90": {"index": "copernicus90/index.json"}}`;
  - the `"dateline"` key is gone; its tiles are in `copernicus/index.json`.
  - Each sub-index: `{"chunk": 256, "asked": [[latFloor0, latFloor1, lonFloor0, lonFloor1], ...] (inclusive; lonFloor0 > lonFloor1 wraps), "tiles": {<name>: {"shape", "transform", "dtype": "f32" | "i16", "chunks", "bytes"}}}`.
  - `i16` chunk file: gzip (level 9, no timestamp) of the chunk's int16 little-endian values `round(h / QUANT_M)`, row-major, split into byte planes (byte 0 of every pixel, then byte 1). All-zero chunks are not written.
  - Strip tiles (longitude floors 178, 179, −180, −179) are `f32`, exactly as today, in `copernicus/` only. `copernicus90/` holds only `i16` tiles.
- `cut_copernicus(out_dir, which: "30" | "90", rects, tile_reader=None, drop_source: bool = False) -> dict` and CLI `--copernicus 30|90 [--drop-source]`.

- [ ] **Step 1: Write the failing tests:**
  - `test_i16_chunk_round_trips`: packing a block of quantised heights and unpacking (planes, gzip) gives the same int16 values.
  - `test_asked_rects_cover_north_boxes_and_strip`: the rects for "30" include latitude floors 59..85 at every longitude, each box's floors, and the strip's floors -86..85 × {178, 179, -180, -179}.
  - `test_strip_tiles_stay_float32`: a strip tile is cut as `f32` with today's bytes; a north tile as `i16`.
  - `test_drop_source_deletes_geotiff_after_cutting`.
- [ ] **Step 2: Run** them; expected fail.
- [ ] **Step 3: Implement.** Bump `INDEX_VERSION` to 6. Keep the existing `cut_dateline` code path for strip tiles (now writing into the shared sub-index). Print the running total and stop with a clear message if free disk falls below 15 GB.
- [ ] **Step 4: Run** `uv run pytest tests/test_closeup_pieces.py -q`; expected pass.
- [ ] **Step 5: Commit**: "Cut Copernicus chunks for the north and the bad boxes".

### Task 5: The browser bake reads the new areas

**Files:**
- Create: `viewer/src/closeupBake/copernicus.js`
- Modify: `viewer/src/closeupBake/dateline.js` (let `datelineElevation`'s deps take a tile source and a sea reader; `copernicusSource` reads `dtype`)
- Modify: `viewer/src/closeupBake/elevation.js` (`readElevation`)
- Modify: `viewer/src/closeupBake/bake.js` (`INDEX_VERSION = 6`, loading the sub-indexes needed, `checkRequest` byte limit over all chunks)
- Create: `viewer/tests/closeupCopernicus.test.mjs`; modify `viewer/tests/closeupDateline.test.mjs` and `closeupBake.test.mjs` fixtures to the v6 index

**Interfaces:**
- Consumes: Task 4's index layout; Task 3's constants from `constants.js`.
- Produces: `areaWeight(lons, lats, boxes)`, `touchesArea(lonMin, lonMax, latMin, latMax, boxes)`, `areaSea(lons, lats, getTile)`, `blendCopernicus(elev, lonCols, latRows, footprintM, fine, deps)`, all ports of Task 1's Python, operation for operation in float64.

- [ ] **Step 1: Write the failing tests** in `closeupCopernicus.test.mjs`: the same cases as Task 1's tests, with the same numbers, plus:
  - `i16 chunk decodes to the quantised heights`;
  - `refuses a v5 index` with "the close-up data index is out of date";
  - `a 140 km close-up at 78.2N 15.6E fetches GLO-90 chunks only`;
  - `a close-up at 66N 179.9E counts both chunk sets against MAX_COPERNICUS_BYTES`.
- [ ] **Step 2: Run** `cd viewer && npm test`; the new tests fail.
- [ ] **Step 3: Implement.** `readElevation(u, v, realMPerPx, getTile, sources)` calls `blendCopernicus` (fine = `realMPerPx < FINE_BELOW_M`) and then `blendDateline`. `bake.js` fetches `copernicus/index.json` or `copernicus90/index.json` only when the window touches an area or the strip.
- [ ] **Step 4: Run** `npm test` (230 before, plus the new ones) and `npx vite build`; expected pass.
- [ ] **Step 5: Commit**: "Browser close-ups read Copernicus north of 60°N".

### Task 6: Prove Python and browser agree

**Files:**
- Modify: `experiments/compare_closeup_places.json`

- [ ] **Step 1:** Add places: `kanin_strip` (66.57, 43.29, 45), `kanin_wide` (66.57, 43.29, 140), `oslo_60n` (59.85, 10.75, 45, crossing the ramp), `chukotka_strip` (66.0, 179.9, 45), `svalbard_wide` (78.2, 15.6, 140), `svalbard_90` (78.2, 15.6, 90), and one place per bad box at 45 km.
- [ ] **Step 2:** Cut pieces locally for only those places' tiles (`--copernicus 30` and `90` limited with `--tiles`-style rects), then run `uv run python experiments/compare_closeup_bakes.py`. Expected: every place byte-identical, including the 13 already there.
- [ ] **Step 3:** Draw each new place and look: no join at 59.5–60°N or at a box edge, no rectangle at Kanin.
- [ ] **Step 4: Commit** `experiments/compare_closeup_places.json`: "Compare close-ups north of 60°N and in the bad boxes".

### Task 7: Re-bake the map tiles and shipped close-ups

**Files:**
- Output only: `out/earth_tiles/...`, `viewer/public/worlds/earth_manifest.json`, and shipped close-ups under `viewer/public/worlds/` that the change reaches.

- [ ] **Step 1:** List the tiles: every land tile reaching north of 59.5°N, every tile touching a box plus its 0.05° blend, and every tile in those areas not in the manifest (in `sea_tiles.json` or never baked) that holds GLO-90 land above `LAND_MIN_M`. Expect about 950.
- [ ] **Step 2:** Pre-fetch the GLO-90 tiles for those areas (about 9 GB; keep 15 GB free).
- [ ] **Step 3:** Re-bake them with `earth_bake.py --force` (by rows, `--rows 0,<last row reaching 59.5°N>`, plus `--tile` for each box tile). Drop from the manifest any tile left with no land.
- [ ] **Step 4:** Check tile edges agree (the seam atlas tool used for the 180° work), and look at earth_x49_y19, a Greenland tile and the row at 60°N.
- [ ] **Step 5:** Re-bake every `CLOSEUPS` entry whose window reaches north of 59.5°N or touches a box (none may qualify; say so).
- [ ] **Step 6: Commit** the manifest and any re-baked shipped close-ups by explicit path: "Re-bake the map north of 60°N from Copernicus".

### Task 8: Cut the full chunk sets and stop for the deploy

- [ ] **Step 1:** `uv run python experiments/closeup_pieces.py --out out/closeup_pieces --copernicus 90`, then `--copernicus 30 --drop-source`. Expected: about 3.4 GB and 27 GB; report the real sizes.
- [ ] **Step 2:** Re-run `compare_closeup_bakes.py` against the full pieces. Expected: byte-identical.
- [ ] **Step 3:** Stop and ask the user to approve, separately: uploading the tiles, uploading the chunk sets and the new index (about 31 GB), and deploying the site. The index (v6) and the site must go up together: an old site refuses a v6 index, and a new site refuses a v5 one.
- [ ] **Step 4:** After the deploys, bake a 45 km close-up at Kanin on the live site in Chrome, check it shows no rectangle, then delete it.
- [ ] **Step 5:** Add the Copernicus credit to terragrok-ajl if it is not there. Close the beads, push.
