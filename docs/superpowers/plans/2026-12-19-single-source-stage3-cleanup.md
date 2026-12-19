# Single Source Stage 3: Clean-up Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the old Terrarium / Copernicus-blend ground path now that the map (stage 1) and close-ups (stage 2) read only `ground30/`, `ground90/` and `depth/`, and leave one root index, `index7.json`.

**Architecture:** Delete dead code in `experiments/` and its tests without changing any baked output. `closeup_pieces.py` stops writing the version 6 `index.json` and reads and writes `index7.json` as its only root index. `deploy_tiles.py` sends only what `index7.json` names and gains a guarded way to remove old prefixes from R2. Then come the hosted steps: upload `index7.json` with `cog`, drop the browser's `cog` fallback, deploy the site, delete the old R2 data, and delete the old local data. Each hosted step and each deletion waits for the user's own go-ahead. Last, the credits name what the site really uses now: Copernicus DEM and GEBCO, and no longer Terrain Tiles.

**Tech Stack:** Python 3 (uv, pytest, numpy), JavaScript (node --test), aws CLI against R2 (through `scripts/deploy_tiles.py`).

**Spec:** `docs/superpowers/specs/2026-12-14-single-source-earth-design.md`, sections "After the source", "The prepared data", "Roll-out" (stage 3) and "Credit". Bead terragrok-8xn.

## Global Constraints

- Baked output does not change. `BAKE_VERSION` stays 16. A map tile and a Python close-up baked before and after each code task are byte-equal.
- The root index is `index7.json`, `"version": 7`. Its `ground` sets each carry `cog`: 10 for `"30"`, 30 for `"90"` (`closeup_pieces.TILE_COG`).
- Never delete or upload on R2, deploy the site, or delete local data (`out/`) without the user's explicit go-ahead for that step. The controller asks; subagents never do these.
- The repo is public. No account id, token or key goes in any committed file, log shown in chat, or commit message. The R2 endpoint contains the account id: redact it when showing output.
- Leave the GLO-30 and GLO-90 source caches (`out/earth_cache/copernicus/`) alone: `ground_pieces` cuts uncut tiles on demand from them.
- Leave the live parts of `earth_dateline` and `earth_copernicus` listed in Task 2.
- Commands:
  - Python tests: `uv run --with pytest pytest tests/ -q`.
  - Viewer tests: `cd viewer && node --test "tests/*.test.mjs"`.
  - Lint changed Python: `uvx ruff check <file> --line-length 140` (pre-existing warnings may stay; add none).
- Stage files by explicit path.

## Review Focus

1. **Map output unchanged.** A map tile re-baked after the `earth_bake` clean-up is byte-equal to one baked before it (Task 1 Step 1 and Step 5). So is the globe overview.
2. **Python close-up of a place whose ground tile was never cut** still cuts it on demand and bakes. The live `earth_dateline` and `earth_copernicus` readers survive. Task 2 Step 5 bakes a close-up before and after.
3. **A partial re-cut keeps the index whole.** `closeup_pieces.py --tiles`, `--ice-only`, `--climate-grid` and `--climate-fill` on an existing `index7.json` keep its `ground`, `depth`, `tiles`, `ice` and `climateGrid`. They never bring back `index.json`. Task 3 tests this.
4. **A full deploy sends no old data.** `deploy_tiles --closeup-pieces` with no `--only` sends nothing under `copernicus/`, `copernicus90/`, `dry.binz` or a root `index.json`, even while those still exist locally. Task 3 tests this.
5. **Credits match the shipped tiles.** Terrain Tiles' credit goes only if every Earth tile in `viewer/public/worlds/earth_manifest.json` was baked at 15 or later. Task 5 checks this before removing it.

---

### Task 1: Drop the old source from the map bake

**Files:**
- Modify: `experiments/earth_bake.py`. Remove:
  - the imports of `earth_copernicus` and `earth_dateline` (:54-55);
  - `TERRARIUM_URL` and `TERRARIUM_Z` (:64-65);
  - `SOURCE_PAD_PX` and `SOURCE_PIT_*` (:86-89);
  - `_fetch`, `_terrarium_tile`, `_terrarium_rows` and `drop_elevation_cache` (:92-145);
  - `dry_basin_tiles` (:147) and `land_tiles` (:212);
  - `COARSE_Z`, `FLAT_SEA_*`, `SEA_SHELF_PX`, `SEA_SHELVE_M`, `FLAT_SHEET_TOL_M`, `SOUNDED_BLEND_PX`, `_same_as_neighbours`, `sea_level_water`, `fill_source_pits` and `coarse_on_mosaic` (:246-370). Keep `SEA_MIN_DEPTH`;
  - `area_boxes` and `read_elevation` (:372-408);
  - `bake_all`'s `drop_cache` parameter and the `--drop-cache` flag;
  - the imports only these used (`io`, `urllib.request`, `ThreadPoolExecutor`, `lru_cache`, `minimum_filter`, `binary_erosion`), if nothing else uses them.

  Also rewrite the `BAKE_VERSION` comment at :81 so it no longer describes the coarse soundings as current.
- Delete: `experiments/earth_ocean.py`.
- Modify: `tests/test_earth_grid.py`. Remove the `fill_source_pits` test (:63) and the `sea_level_water` / `FLAT_SEA_*` tests (:271-402).

**Interfaces:**
- Consumes: nothing new.
- Produces: `earth_bake` without the names above. `SEA_MIN_DEPTH`, `bake_tile`, `bake_all(rows, min_free_gb, force, worlds_dir=...)` and `write_overview` are unchanged.

- [ ] **Step 1: Bake the reference tile with the current code**

Run:
- `uv run --extra diffusion python experiments/earth_bake.py --tile 41,22 --force --worlds <scratch>/before`
- `uv run --extra diffusion python experiments/earth_bake.py --tile 49,19 --force --worlds <scratch>/before`

Expected: both finish and write `earth_x41_y22.*` and `earth_x49_y19.*`. Use the session scratchpad folder, never `viewer/public/worlds`.

- [ ] **Step 2: Remove the dead code and tests listed above**

Find any remaining reference with `rg -n "terrarium|fill_source_pits|sea_level_water|coarse_on_mosaic|read_elevation|area_boxes|dry_basin_tiles|land_tiles|earth_ocean|drop_cache" experiments scripts tests`. Expected: no hit outside comments you are also correcting.

- [ ] **Step 3: Run the Python tests**

Run: `uv run --with pytest pytest tests/ -q`
Expected: all pass. The count drops by the removed tests.

- [ ] **Step 4: Re-bake both tiles into `<scratch>/after` (same commands as Step 1)**

- [ ] **Step 5: Compare**

Run: `cmp` every file in `<scratch>/before` against the same name in `<scratch>/after`.
Expected: no difference. A difference means live code was removed: stop and restore it.

- [ ] **Step 6: Commit**

Commit message: `Stage 3: drop the Terrarium source from the map bake (terragrok-8xn)`.

---

### Task 2: Drop the old Copernicus blend, the dateline strip and their scripts

**Files:**
- Modify: `experiments/earth_copernicus.py`.
  - Remove: `NORTH_LAT`, `NORTH_BLEND_DEG`, `BOX_BLEND_DEG`, `QUANT_MAX_M`, `SEA_REACH_PX`, `OWN_SEA_M`, `FAKE_*`, `DEFECTS_PATH`, `load_boxes`, `area_weight`, `touches_area`, `fake_land_cores`, `area_sea`, `blend_copernicus`. Also remove `quantised` and `QUANT_M` once Task 3's removals leave them unused; until then keep them.
  - Keep: `COP90_URL`, `COP90_DIR`, `copernicus90_tile` and `FINE_BELOW_M`. Rewrite the module docstring to say only what remains.
- Modify: `experiments/earth_dateline.py`.
  - Remove: `STRIP_DEG`, `BLEND_DEG`, `TERRARIUM_URL`, `SEA_Z`, `SEA_CEILING_M`, `LAND_MIN_M`, `SeaReader`, `dateline_weight`, `touches_strip`, `_terrarium_tile`, `sea_v`, `terrarium_sea`, `dateline_elevation`, `blend_dateline`.
  - Keep: `CACHE_DIR`, `COPERNICUS_DIR`, `COPERNICUS_URL`, `M_PER_DEG`, `TILE_SLACK_DEG`, `TileReader`, `_wrap`, `_unwrap`, `copernicus_name`, `_fetch`, `TILE_CACHE_SIZE`, `_read_tile`, `copernicus_tile`, `half_lon_deg`, `_sat_at`, `box_floors`, `box_mean`. Rewrite the module docstring to describe the GLO-30 reader and `box_mean`.
- Delete:
  - `experiments/find_source_seams.py`, `review_source_seams.py`, `check_source_seams.py` and `size_source_defects.py`;
  - `experiments/list_copernicus_tiles.py`, `rebake_listed_tiles.py` and `spike_single_source.py`;
  - `experiments/source_defects.json`;
  - `tests/test_size_source_defects.py`.
- Modify tests:
  - `tests/test_earth_copernicus.py`: keep only the tests of what remains. Delete the file if none do.
  - `tests/test_earth_dateline.py`: remove :32, :37, :45, :60, :70, :93, :106, :117, :128, :140 and :314-374. Keep :179, :190, :200, :232, :253 and :377.
  - `tests/test_det_math.py`: remove :44-70.

**Interfaces:**
- Consumes: Task 1's `earth_bake`, which no longer imports either module.
- Produces: `earth_copernicus.copernicus90_tile`, `earth_copernicus.FINE_BELOW_M`, `earth_dateline.copernicus_tile` and `earth_dateline.box_mean` (signatures unchanged). `ground_pieces`, `earth_source`, `earth_closeup` and `closeup_fixtures` keep importing these.

- [ ] **Step 1: Bake the reference close-up with the current code**

Run: `uv run --extra diffusion python experiments/earth_closeup.py --help`, and bake Sognefjord (61.13, 6.10) at 45 km into `<scratch>/cu_before` with the flags it lists. Use the name `stage3_check`.
Expected: the close-up files are written.

- [ ] **Step 2: Remove the code, files and tests listed above**

Run: `rg -n "load_boxes|area_weight|touches_area|blend_copernicus|area_sea|fake_land|dateline_elevation|blend_dateline|terrarium_sea|sea_v\b|SeaReader|source_defects|find_source_seams|size_source_defects|list_copernicus_tiles|rebake_listed" experiments scripts tests viewer/src`
Expected: no hits. Exception: `closeup_pieces.py` code that Task 3 removes. If it imports a name removed here, keep that name until Task 3, and remove it there.

- [ ] **Step 3: Run the Python tests and the browser parity comparison**

Run:
- `uv run --with pytest pytest tests/ -q`
- `cd viewer && node --test "tests/*.test.mjs"`
- `uv run --extra diffusion python experiments/compare_closeup_bakes.py` (its own places file; see its `--help`)

Expected: all pass. The comparison reports every place as passed or as an allowed refusal, as before.

- [ ] **Step 4: Re-bake the close-up into `<scratch>/cu_after` and compare**

Expected: `cmp` finds every file identical.

- [ ] **Step 5: Bake one place whose GLO-30 tile was never cut, to show on-demand cutting survives**

Pick a 45 km window whose ground tile has no entry under `out/closeup_pieces/ground30/.entries/`. Bake it into `<scratch>/cu_fresh`.
Expected: the bake finishes, and the tile's entry now exists. If every tile is cut, run with a temporary copy of the ground30 entries folder that lacks one tile, and say so in the report.

- [ ] **Step 6: Commit**

Commit message: `Stage 3: drop the Copernicus blend, the dateline strip and the seam scripts (terragrok-8xn)`.

---

### Task 3: One root index, and no old pieces in the cutter or the deploy

**Files:**
- Modify: `experiments/closeup_pieces.py`.
  - Remove:
    - `COPERNICUS_CHUNK`, `DATELINE_*_FLOORS`, `NORTH_LAT_FLOORS`, `WINDOW_M` / `WINDOW_PX` and `COPERNICUS_FOLDERS`;
    - `pack_copernicus_chunk` and `pack_copernicus_chunk_i16`;
    - `_wrap_floor`, `asked_rects`, `restrict_rects` and `defects_list`;
    - `_cut_tile`, `cut_copernicus` and `cut_dateline`;
    - `pack_dry` and `cut_dry`;
    - the flags `--dateline`, `--copernicus`, `--drop-source`, `--force`, `--index-only`, `--floors`, `--dry` and `--index7`;
    - the carried keys `defects`, `copernicus` and `dry`;
    - the docstring sections on dry, the Copernicus sets and v6.
  - Set `INDEX_VERSION = 7`. `write_index(out_dir, index)` writes only `out_dir/index7.json`, always carrying `ground` (with `cog` from `TILE_COG`) and `depth`. If an `out_dir/index.json` exists, it is not touched (Task 4 deletes it).
  - Every reader that opened `out_dir/index.json` opens `out_dir/index7.json`: `add_ice`, `cut_pieces`, `fill_climate` and `add_climate_grid`. Their messages name `index7.json`.
  - Keep: `TILE_COG`, `_tile_name`, `rect_floors`, `_wrap_lons`, `floors_to_rects`, `MIN_FREE_BYTES`, `gzip_piece`, `PIECE_EXT` and `REPO`.
- Modify: `scripts/deploy_tiles.py`.
  - A full `--closeup-pieces` deploy needs `index7.json`; the error names it. It sends:
    - the tile pieces;
    - `ice/` and `depth/`;
    - each ground set `index7.json` names, with its `.entries`;
    - each set's `index.json`;
    - `index7.json` last.

    Nothing else at the top level goes: no root `index.json`, `dry.binz`, `copernicus/` or `copernicus90/`.
  - Add `--remove PREFIX` (repeatable, with `--closeup-pieces`). It deletes `closeup_pieces/<PREFIX>` from the bucket: `aws s3 rm --recursive` for a folder prefix, `aws s3 rm` for a file. Then it purges the cache as a deploy does.
    - Refuse a prefix that is `index7.json`, a folder `index7.json` names, `depth/` or `ice/`.
    - Refuse a prefix that is empty or does not end in `/`, unless it names a single file (`dry.binz`, `index.json`).
    - Print each command with the endpoint redacted.
  - Rewrite the comments at :6-17 and :138.
- Run: `closeup_pieces.py --index7` with the current code, before any change (Step 1).
- Modify tests:
  - `tests/test_closeup_pieces.py`: remove :363, :372, :413, :450, :462, :494, :517 and :540-716, and the `cut_dateline` uses at :439-459 and :740-760. Rewrite these to `index7.json` where they test live behaviour.
  - `tests/test_deploy_tiles.py`: rename the sample paths `copernicus/...` and `dry.binz` to live names where they only stand for "some file".

**Interfaces:**
- Consumes: Task 2's `earth_copernicus` without `load_boxes`.
- Produces:
  - `closeup_pieces.write_index(out_dir: Path, index: dict) -> None` writes `index7.json` only.
  - `closeup_pieces.INDEX_VERSION == 7`.
  - `deploy_tiles --remove PREFIX`.
  - The local `out/closeup_pieces/index7.json`, with `cog` in each ground set.

- [ ] **Step 1: Bring the local index7.json up to date with the current code (before changing it)**

Run: `uv run --extra diffusion python experiments/closeup_pieces.py --index7`
Then: `python3 -c "import json;d=json.load(open('out/closeup_pieces/index7.json'));print({k:v.get('cog') for k,v in d['ground'].items()})"`
Expected: `{'30': 10, '90': 30}`.

- [ ] **Step 2: Write the failing tests**

In `tests/test_closeup_pieces.py`:
- `test_write_index_writes_only_index7`: after `write_index(tmp, {...})`, `(tmp / "index7.json")` exists with `version == 7` and `ground["30"]["cog"] == 10`, and `(tmp / "index.json")` does not exist.
- `test_partial_recut_keeps_the_index_whole`: start from an `index7.json` with `ground`, `depth`, `ice`, `climateGrid` and two tiles. `add_climate_grid` and `add_ice` each keep all five keys, and no `index.json` appears.
- `test_no_old_flags`: `main(["--copernicus", "30"])` raises `SystemExit` (argparse error).

In `tests/test_deploy_tiles.py`:
- `test_full_deploy_sends_no_old_pieces`: the folder holds `index7.json` (naming `ground30/`), `index.json`, `dry.binz`, `copernicus/a/0_0.binz`, `ground30/x/0_0.binz`, `depth/0_0.binz` and `earth_x00_y00.lakes.binz`. The planned uploads include the last three and `index7.json`, and none of the first four.
- `test_full_deploy_needs_index7`: without `index7.json`, the error message contains `index7.json`.
- `test_remove_refuses_live_prefixes`: `--remove ground30/`, `--remove depth/`, `--remove index7.json` and `--remove ""` are each refused before any aws call. `--remove copernicus/` plans exactly one `aws s3 rm --recursive` of `s3://<bucket>/closeup_pieces/copernicus/`.

- [ ] **Step 3: Run them to see them fail**

Run: `uv run --with pytest pytest tests/test_closeup_pieces.py tests/test_deploy_tiles.py -q`
Expected: the new tests fail.

- [ ] **Step 4: Make the changes listed under Files**

- [ ] **Step 5: Run all the Python tests and lint the changed files**

Expected: all pass. Run `rg -n '"index.json"|index\.json' experiments/closeup_pieces.py scripts/deploy_tiles.py`. Expected: hits only for a ground or depth set's own `index.json`.

- [ ] **Step 6: Commit**

Commit message: `Stage 3: one root index (index7.json); the cutter and the deploy drop the old pieces (terragrok-8xn)`.

---

### Task 4: Hosted and local clean-up (controller only, one go-ahead per step)

Not for a subagent: each step changes R2, the live site or `out/`, and waits for the user's explicit go-ahead. The controller states the exact target and size before asking. The R2 environment is as in stage 2 (`TF_DATA_DIR` / `TF_CLI_ARGS_output` from the main checkout). Use `AWS_CONFIG_FILE` with adaptive retries for R2's 503s.

- [ ] **Step 1: Upload index7.json with `cog`** (go-ahead: "upload index7.json")

Run: `mise exec -- uv run python scripts/deploy_tiles.py --closeup-pieces /Users/noam/Workspace/terragrok/out/closeup_pieces --only index7.json`
Check: `curl -s <tiles_url>/closeup_pieces/index7.json` shows `cog` 10 and 30. The live site (it still has the fallback) bakes Sognefjord at 45 km.

- [ ] **Step 2: Drop the browser's `cog` fallback** (code; a subagent may do this step)

Files:
- `viewer/src/closeupBake/bake.js:224-225`: pass `index.ground[which]` as it is, and remove the comment.
- `viewer/tests/closeupGround.test.mjs:11`: remove the shim line.
- Regenerate the ground fixture: `uv run --extra diffusion python experiments/closeup_fixtures.py ground`. If the section has another name, see `SECTIONS` in that file.

Test: `viewer/tests/closeupBake.test.mjs`, `test('an index7 ground set without cog is refused')`. Bake with an `index7.json` whose `ground["30"]` lacks `cog`; it rejects with an error matching `/cog/`.
Run the viewer tests (all pass). Commit: `Stage 3: index7.json carries cog: drop the fallback (terragrok-8xn)`.

- [ ] **Step 3: Merge to main and deploy the site** (go-ahead: "merge and deploy")

Then check on the live site:
- a new 45 km close-up at Sognefjord bakes;
- a public close-up opens;
- the console shows no errors.

- [ ] **Step 4: Delete the old data on R2** (go-ahead, naming each target: `closeup_pieces/copernicus/`, `closeup_pieces/copernicus90/`, `closeup_pieces/dry.binz`, `closeup_pieces/index.json`; about 22 GB)

First list each prefix's object count and size, and show them to the user in the request. Then run `deploy_tiles.py --closeup-pieces ... --remove copernicus/ --remove copernicus90/ --remove dry.binz --remove index.json`.
Check:
- the four are gone (`aws s3 ls` count 0);
- `index7.json`, a ground30 chunk and a depth chunk still answer 200;
- the live site bakes Sognefjord again.

- [ ] **Step 5: Delete the old local data** (go-ahead, naming each target and its size)

Targets:
- `out/closeup_pieces/copernicus/` (19 GB);
- `out/closeup_pieces/copernicus90/` (2.4 GB);
- `out/closeup_pieces/dry.binz`;
- `out/closeup_pieces/index.json`;
- `out/earth_cache/terrarium/` (4.6 GB);
- `out/earth_cache/dry_basins.npz`.

Not `out/earth_cache/copernicus/` (the GLO sources). Before asking, run `rg -n "terrarium|dry_basins" experiments scripts`; expected: no hits.
After: `df -h` shows the space back. Then re-run Task 2 Step 3's comparison, to show nothing read them.

---

### Task 5: Credits and docs name today's sources

**Files:**
- Modify: `viewer/src/helpScreen.js`, `CREDITS` and `CREDITS_SUMMARY`.
  - Replace the "Elevation" entry (Terrain Tiles) and the "Elevation near 180°" entry with one entry:
    - what: `'Elevation'`;
    - text: `'Copernicus DEM (GLO-30 and GLO-90): © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.'`;
    - url: `'https://registry.opendata.aws/copernicus-dem/'`.
  - Add after it:
    - what: `'Sea floor'`;
    - text: `'GEBCO Bathymetric Compilation Group 2026 (2026). The GEBCO_2026 Grid - a continuous terrain model for oceans and land at 15 arc-second intervals. doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa'`;
    - url: `'https://www.gebco.net/data-products/gridded-bathymetry-data'`.
  - `CREDITS_SUMMARY` begins `'Elevation: Copernicus DEM (DLR, Airbus, EU/ESA); sea floor: GEBCO; '` and keeps the rest from `rivers and lakes:` on.
  - Change the comment above `CREDITS` to say the wording was checked 2026-12-19.
- Modify: `viewer/tests/helpScreen.test.mjs:76-80`. Assert that the credits contain `GEBCO_2026 Grid` and `DLR e.V.`, and do not contain `Terrain Tiles` or `Tilezen`.
- Modify docs so none describes the removed path as current:
  - `AGENTS.md` :79-80, :102-103 and :124-136;
  - `README.md` :111-113;
  - `docs/closeup-comparison.md` :5, :47 and :77.

  The specs and plans under `docs/superpowers/` are history: leave them.

**Interfaces:**
- Consumes: nothing from other tasks, but it ships with or after Task 4 Step 3's deploy.
- Produces: the credits text.

- [ ] **Step 1: Check that no shipped tile still comes from Terrain Tiles**

Run: `python3 -c "import json,glob;print(sorted({json.load(open(f))['earth']['bake'] for f in glob.glob('viewer/public/worlds/earth_x*_y*.json') if f.count('.')==1}))"` in the main checkout's worlds folder (`/Users/noam/Workspace/terragrok/viewer/public/worlds`).
Expected: every value is 15 or more. If any is lower, keep the Terrain Tiles entry, and report which tiles are lower.

- [ ] **Step 2: Write the failing test (above) and run it**

Expected: FAIL on `GEBCO_2026 Grid`.

- [ ] **Step 3: Change `helpScreen.js` and the docs**

- [ ] **Step 4: Run the viewer tests**

Expected: all pass.

- [ ] **Step 5: Commit**

Commit message: `Stage 3: credit Copernicus DEM and GEBCO; Terrain Tiles no longer used (terragrok-8xn)`.

---

## Order

Tasks 1, 2 and 3 in order. They touch the same modules: Task 3 removes the users of what Task 2 keeps for it. Task 5 can be done any time before Task 4 Step 3, so its credits ship in that deploy. Then Task 4, Steps 1 to 5 in order, each with its go-ahead. Close terragrok-8xn after Task 4 Step 5.
