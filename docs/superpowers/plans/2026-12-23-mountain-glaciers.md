# Mountain Glaciers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Draw the world's mountain glaciers as ice where they are mapped, with rivers starting at their ends and ice walls where they meet the sea.

**Architecture:** The glacier outlines (RGI 7.0) are turned once into a planet-wide raster of glacier shares, read by position like BedMachine. The bake uses it to keep rivers off the ice and writes a small ice file for each tile that has ice. The explorer carries that file as one extra byte per ground cell, which the ground, grass, trees, ice walls and zone readout read.

**Tech Stack:** Python (numpy, scipy, Pillow, pyshp), three.js 0.174, GLSL, `node --test`, pytest.

**Spec:** `docs/superpowers/specs/2026-12-23-mountain-glaciers-design.md` (bead `terragrok-6g0`)

## Global Constraints

- Greenland, Antarctica, generated planets, demo worlds and close-ups look exactly as before.
- BedMachine wins wherever its cover is 0.5 or more. Sea stays sea and a mapped lake stays a lake.
- Glacier ice is a function of position alone, never of one tile's data. Heights do not change, except beside rivers that change.
- Code never downloads the outlines. The user puts them in `out/earth_cache/rgi/`.
- Bake only into scratch folders or a copy of `out/worlds_bake17`. Never write to the main checkout's `viewer/public/worlds` or `out/polar_worlds`. Keep 15 GB of disk free.
- The repository is public: no keys, account ids, names, emails or home-folder paths in any committed file.
- Stage files by explicit path. Never commit `viewer/public/worlds/earth_closeups.json` or `earth_closeup_*`.
- Upload, merge and deploy each wait for the user's word.
- Commit trailer: `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- Tests: `uv run --with pytest pytest tests -q` and `cd viewer && node --test "tests/*.test.mjs"`.

## The ice byte (used by every task from 3 on)

| Value | Meaning |
|---|---|
| 0 | Not mapped: use the climate's rule, as today (tiles before bake 18, close-ups, other worlds) |
| 1 to 255 | Mapped. Share of ice = (value - 1) / 254, so 1 is "mapped, no ice" |

Where the climate's alpha says BedMachine covers a point, the alpha still decides, so the ice sheets stay
pixel-identical. This is narrower than the spec's "everything reads the new layer", with the same result.
One byte keeps the layer at 9.4 MB, inside the spec's 10 MB.

## Review Focus

- Only some of the 19 regions downloaded, or files left zipped: the build reads zips and names what is missing. It never makes a planet with silent gaps (Task 1).
- An outline that crosses 180° (Chukotka, Wrangel): it must not smear ice round the globe (Task 1).
- A tile's JSON promises an ice file that is not there (an upload in progress): the tile still loads, with today's look (Task 4).
- Old and new tiles side by side in one window: no error, and each keeps its own rule (Task 4).
- An Alpine window with much ice and no sea: the ground must not wait for the ice-wall worker (Task 4).

---

### Task 1: Glacier shares from the outlines

**Files:** Create `experiments/earth_glaciers.py`, `tests/test_earth_glaciers.py`.

**Interfaces (produces):**
- `RGI_DIR = OUT_DIR / "earth_cache" / "rgi"`, `SHARES_DIR = RGI_DIR / "shares"`
- `build_shares(src: Path = RGI_DIR, out: Path = SHARES_DIR, regions: Iterable[int] = range(1, 20)) -> int` (blocks written)
- `class Shares`: `Shares(folder)`, `.at(lon, lat, footprint_m=None) -> np.ndarray` (float32 0..1, any shape), `.any_in(bounds) -> bool` for (west, south, east, north), where west may be under -180 and east over 180
- `load_shares() -> Shares`: cached; `SystemExit` naming the folder and the build command when not built
- Command line: `python experiments/earth_glaciers.py --build [--jobs N]`

**Decisions:**
- One lattice for the planet: cells of 3 arc-seconds in longitude and latitude, stored in 1° blocks of 1200 x 1200 uint8, one compressed file a block, only for blocks with ice. A cell belongs to one block, so there is one answer everywhere.
- Rasterise with Pillow at 4 x 4 per cell. For each glacier draw its outer rings, then its holes as 0. In shapefiles outer rings run clockwise.
- `at` reads bilinearly between cell centres, across block edges. With `footprint_m` it averages 3 x 3 points spread over that many metres. Keep recent blocks in a small cache.
- Read `*.shp` and `*.zip` anywhere under `src`. If both products are there, use `-G-` (glaciers) and not `-C-`. The region number is in the file name (`RGI2000-v7.0-G-01_alaska`).
- `index.json`, written last, holds a rules version and the source names and sizes. A folder without it is not built.

- [ ] **Step 1: Write the failing tests**, making small shapefiles with pyshp in `tmp_path`:
  - `test_share_inside_outside_and_edge`: a 0.1° square gives 1.0 at its middle, 0.0 at 0.05° outside, and 0.4 to 0.6 on its edge.
  - `test_hole_is_rock`: 0.0 in the middle of a hole.
  - `test_reads_alike_across_blocks`: a square over a whole-degree corner gives 1.0 at 50 points along both block edges.
  - `test_two_grids_agree`: the same points read as parts of two different arrays are equal (`np.array_equal`).
  - `test_dateline`: a ring from 179.9 to -179.9 gives 1.0 at 180.0, and at -180.0, and 0.0 at 0.0; `any_in((-180.5, 66, -179.5, 68))` is true.
  - `test_zipped_source`: a zipped shapefile gives the same answer as the unpacked one.
  - `test_missing_region_is_named`: with regions 1 and 2 asked for and only 1 there, `SystemExit` whose text contains `02`, and no `index.json`.
- [ ] **Step 2:** `uv run --with pytest pytest tests/test_earth_glaciers.py -q`. Expect failures on the missing module.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run again. Expect all to pass.
- [ ] **Step 5: Commit** "Glacier shares from the mapped outlines".

### Task 2: Rivers start at the ice's edge

**Files:** Modify `experiments/earth_hydro.py` (`_full_network`, `_frozen`, `drawn_reaches`, `_subset`, `load_rivers`, the two rules arrays). Test: `tests/test_earth_rivers.py`.

**Interfaces:**
- Consumes `load_shares().at`.
- Produces two network arrays from `_full_network`, one value a reach: `on_glacier` (0 no vertex on glacier ice, 1 it touches and its last vertex is off, 2 its last vertex is on) and `tail_summer_c`; and in `load_rivers()` the key `changed_bbox` (k, 4): boxes of the reaches drawn by one rule and not by the other.
- `_frozen(net, glaciers: bool = True)` and `drawn_reaches(net, lakes, glaciers: bool = True)`.

**The rule:** outside BedMachine (`ice` is NaN), "on ice" is a share of 0.5 or more.
- `on_glacier == 2`: frozen.
- `on_glacier == 1` and `tail_summer_c >= RIVER_MIN_SUMMER_C`: not frozen. The test on the tail keeps a stub from being drawn into country where rivers stay off.
- Everything else, and everything BedMachine covers: as today.

`carve_block` and `network_rivers` already stop beds and water on the ice they are given. Task 3 gives them the glaciers.

- [ ] **Step 1: Write the failing tests** on hand-built networks: `test_reach_from_ice_to_warm_valley_is_kept` (head at -3 C, tail at 6 C), `test_reach_that_ends_on_ice_is_frozen` (also with a head at 5 C), `test_reach_from_ice_to_cold_ground_stays_frozen` (tail at 0 C), `test_cold_reach_far_from_ice_stays_frozen`, `test_bedmachine_still_decides` (`ice` 0.0 with `on_glacier` 2 is not frozen), `test_glaciers_false_is_the_old_rule`, and `test_water_starts_at_the_ice_edge`: `network_rivers` on a slope whose upper half has ice 1.0 draws no point in that half, and its first point is within 3 pixels of the edge.
- [ ] **Step 2:** Run `pytest tests/test_earth_rivers.py -q`. Expect the new ones to fail.
- [ ] **Step 3: Implement.** Test only the vertices of reaches whose box meets a block with ice. Networks without the new arrays (older tests) count as no glaciers. Raise the version number at the end of `_DRAWN_RULES` and of `_STREAM_RULES`.
- [ ] **Step 4:** Run the whole Python suite. Expect it to pass.
- [ ] **Step 5: Commit** "Rivers from a glacier start at its edge".

### Task 3: The bake writes the ice

**Files:** Modify `experiments/earth_bake.py`, `experiments/check_tiles.py`. Tests: `tests/test_earth_bake_glaciers.py` (new), `tests/test_check_tiles.py`, `tests/test_stage_worlds.py`, `tests/test_deploy_tiles.py`.

**Interfaces (produces):**
- `glacier_on_tile(frame, n, margin, land, lake, ice: IceSample | None) -> np.ndarray | None`: the padded glacier share after the cuts (0 on sea, on lakes, and where BedMachine's cover is 0.5 or more); None when all 0.
- `ice_codes(glacier, ice, n_out: int = 1024) -> np.ndarray | None`: (n_out, n_out, 1) uint8 in the ice byte's coding. Per pixel BedMachine's ice where its cover is 0.5 or more, else the glacier's, then the mean of 2 x 2. **None when the tile has no glacier ice**, so a tile with only ice sheet gets no file.
- File `<id>.ice.u8z` by `pack_planes`; meta key `"iceSize": 1024` only when it exists. `BAKE_VERSION = 18`.
- `changed_since_17(frame) -> bool`.

**Decisions:**
- In `bake_tile`, `real_lakes` keeps BedMachine's ice alone, so mapped lakes win. The glacier is worked out after it. `network_rivers` and `carve_block` get the larger of the two.
- `_write_tile` deletes an older ice file when the tile has none.
- `changed_since_17` is true when the padded tile has glacier share, before the cut to land and lakes, or a `changed_bbox` meets its bounds. It replaces `changed_since_16`, `_relax_as_bake16` and `FINEST_SOURCE_M`; `--upgrade` now takes bake 17 to 18.
- Overviews: `_tint_permanent_ice` takes the larger of today's whitening and the glacier share on land. Average 8 x 8 points a pixel, only for pixels whose box has ice, in rows, to keep memory low.
- `check_tiles.py --edges` takes polar neighbours too (today its file pattern is Mercator only), and also compares the ice files of neighbours: the two edge columns may differ by 64 codes at most where both are mapped; it prints the worst.

- [ ] **Step 1: Write the failing tests**, with a small fake `Shares`: `test_sea_and_lake_win`, `test_bedmachine_wins` (cover 1, ice 0, share 1 gives no glacier; cover 0.4 leaves it), `test_codes` (share 0 is 1, share 1 is 255, no glacier is None), `test_tile_with_both_kinds`, `test_neighbours_agree` for a Mercator pair and a polar pair (shared edge samples `array_equal`), `test_ice_file_and_meta_written`, `test_stale_ice_file_removed`, `test_changed_since_17` (share only in the margin is true; a changed river box is true; neither is false). In the staging and deploy tests, `earth_x41_y28.ice.u8z` and `earth_n_x01_y01.ice.u8z` are carried.
- [ ] **Step 2:** Run them. Expect failures.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the whole Python suite. Expect it to pass.
- [ ] **Step 5: Commit** "The bake writes each tile's glacier ice (bake 18)".

### Task 4: The explorer carries the ice

**Files:** Create `viewer/src/iceLayer.js`, `viewer/tests/iceLayer.test.mjs`. Modify `tilePack.js`, `seamAtlas.js`, `tileStream.js`, `iceFront.worker.js`, `iceFrontClient.js`, `main.js` (home tile's data). Tests: also `tilePack`, `seamAtlas`, `iceFrontClient`.

**Interfaces (produces):**
- `MAPPED_ICE_BAKE = 18`
- `tileIce(meta, codes) -> {data: Uint8Array, n: number}`: the codes at `meta.iceSize`; else one cell of 1 when `meta.earth?.bake >= 18` and the meta has no `iceSize`; else one cell of 0.
- `iceShareOfCode(code) -> number | null`
- `iceShareAt(code, alpha) -> number | null`: BedMachine's share where `alpha` is covered, else the code's.
- `isMountainIce(code, alpha) -> boolean`: not covered by BedMachine and code 128 or more.
- `loadTileRasters` also resolves `ice: Uint8Array | null`.
- `slot.ice`, `farCopy.ice`: `{data, n}`. `atlas.ice`: Uint8Array of size W x W, or null when no slot is mapped. `sampleAtlasIce(atlas, x, z) -> number | null` (share).

**Decisions:**
- A missing or broken ice file gives `ice: null` and one console warning, and the tile loads. `tileIce` then gives 0, today's rule.
- In the atlas, one-cell tiles fill their slot; positions with no tile or a ghost are 0; ocean tiles are 1.
- Far copies hold 256 x 256 averages, or the one cell.
- `meta.hasIce` becomes: a cell of ice sheet as today, or mountain ice in some slot and sea (`heights < -0.1` with no lake) in some slot. An inland window then skips the worker.
- The worker passes `ice` through both ways, moving its buffer, and accepts null.

- [ ] **Step 1: Write the failing tests:** `tileIce` for bake 17, bake 18 without ice, bake 18 with codes, a close-up and a generated world; `iceShareAt(255, 0) === 1`, `iceShareAt(255, 254) === 0`, `iceShareAt(1, 255) === 0`, `iceShareAt(0, 255) === null`; a missing ice file resolves with `ice: null`; an old and a new tile side by side; a one-cell-wide tongue is above 1 in every far cell it crosses; `hasIce` false for ice without sea and true for ice in one tile with sea in the next; worker round trip with and without ice.
- [ ] **Step 2:** `cd viewer && node --test tests/iceLayer.test.mjs tests/tilePack.test.mjs tests/seamAtlas.test.mjs tests/iceFrontClient.test.mjs`. Expect failures.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the whole viewer suite. Expect it to pass.
- [ ] **Step 5: Commit** "The explorer carries each tile's mapped ice".

### Task 5: Drawing it

**Files:** Modify `viewer/src/iceShading.js`, `terrainShader.js`, `grass.js`, `main.js` (home, atlas, far and grass textures). Tests: `iceShading.test.mjs`, `terrainShader.test.mjs`.

**Interfaces:**
- Consumes `tileIce`, `slot.ice`, `farCopy.ice`, `atlas.ice`.
- Produces uniform `uIceLayer` (R8, linear filter, one cell of 0 by default) in the ground and grass materials, and the GLSL below. Other shader callers of the changed functions must still compile.

```glsl
float iceShareOfCode(float code01);  // -1.0 when not mapped (below 0.5 / 255)
// 1.0 where the inventory answers: mapped, and BedMachine does not cover the point
float isInventory(float alpha01, float code01);
float earthIceMask(float alpha01, float code01, float summerC, float wobble);
// Ground today's guess whitens and the inventory calls free of ice. 0 where isInventory is 0
float coldGroundSnow(float alpha01, float code01, float summerC, float wobble, float iceMask);
```

**Decisions, with starting values that Task 8 tunes:**
- Where `isInventory` is 0, every line gives what it gives today.
- Mask on the inventory: `smoothstep(0.38, 0.62, share + wobble * 0.05)` (the sheets use 0.22).
- Rock through mountain ice: `smoothstep(0.60, 0.72, baseSlope)` (the sheets use 0.30 to 0.48).
- `coldGroundSnow` is `(1.0 - smoothstep(3.7, 4.3, summerC + wobble)) * (1.0 - iceMask)`. It is drawn in `snowCol`, with the sheets' slope limits (0.30 to 0.48), above the sea, over the other snow. It feeds the ground tint `glacierMask` as the guess did, and keeps grass off as the guess did.
- Rubble on the inventory: eight taps of `uIceLayer` at 6 and 12 units, not the band of summer warmth.
- By a wall, the "some ice is ice" line reads the share too.
- The atlas's ice texture is made with `makeAtlasTexture` and refreshed with `replaceTextureData`, as its other layers are. When `atlas.ice` is null, the one-cell texture.

- [ ] **Step 1: Write the failing tests** in the style of the two test files: the GLSL has the functions above; the constants 0.05, 0.60, 0.72, 6 and 12 are there; the sheets' 0.22, 0.30, 0.48, 14 and 28 still are; the uniform exists in both materials with a default whose data is `[0]`.
- [ ] **Step 2:** Run them. Expect failures.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the whole viewer suite, then open Greenland, a generated planet, a demo world and a close-up in the browser. Expect no shader errors in the console. Compare screenshots with the same views at the commit before this task: no visible change.
- [ ] **Step 5: Commit** "Mapped glaciers are drawn as ice, cold ground off them as snow".

### Task 6: Trees, the zone readout and the credit

**Files:** Modify `viewer/src/props.js`, `zones.js`, `main.js`, `helpScreen.js`. Tests: `props`, `zones`, `helpScreen`.

**Interfaces:** `zones.js` gains `onGlacier({elev, lake, code, alpha}) -> boolean`, asked after the sea and lake zones and before the rest. `buildWorldProps` takes `worldData.ice` (`{data, n}` or undefined). All three callers in `main.js` pass it (home, near tiles, far tiles).

- [ ] **Step 1: Write the failing tests:** a warm wet flat tile whose left half has code 255 gets trees only in its right half; the same tile with ice undefined, or one cell of 0 or 1, gets the same trees as before this change; the readout is `Glacier` for `isMountainIce`, but not on a lake, on the sea or on an ice sheet (still `Glacial Alpine`); the credits hold `RGI 7.0 Consortium` and `10.5067/f6jmovy5navz`, and the summary line holds `Randolph Glacier Inventory`.
- [ ] **Step 2:** Run them. Expect failures.
- [ ] **Step 3: Implement.** Skip a tree after its random draws, so trees elsewhere do not move. Credit, under `Glaciers`: "RGI 7.0 Consortium, 2023. Randolph Glacier Inventory - A Dataset of Global Glacier Outlines, Version 7.0 (CC BY 4.0). Boulder, Colorado USA. NSIDC: National Snow and Ice Data Center. doi:10.5067/f6jmovy5navz", linking to `https://nsidc.org/data/nsidc-0770/versions/7`.
- [ ] **Step 4:** Run the whole viewer suite. Expect it to pass.
- [ ] **Step 5: Commit** "No trees on glaciers; the readout and credits name them".

### Task 7: Walls where glaciers meet the sea

**Files:** Modify `viewer/src/iceFront.js`, `iceCalving.js`. Tests: `iceFront`, `iceLift`, `iceCalving`.

**Interfaces:** Consumes `atlas.ice`, `iceShareAt`, `isMountainIce`. A line from `findFronts` gains `mountain: boolean` (more than half its front cells are mountain ice).

**Decisions, with starting values that Task 8 tunes:**
- All four places that read the alpha read `iceShareAt` instead. `atlas.ice` null gives the alpha alone.
- `MIN_FRONT_MOUNTAIN = 25`, `ROCK_TAPER_MOUNTAIN = 15`. `MIN_FRONT` 60, `MIN_ISLAND` 150 and `ROCK_TAPER` 40 stay for the sheets, and `MIN_ISLAND` for both.
- A mountain front's wall top is at most `8 + 22 * smooth01((length - 25) / 35)`, and never less than the ice. So 8 at 25 units, and as today from 60.
- `wallTop` for a mountain cell uses its own front's length.
- Calving keeps 25 units clear at a line's ends. On a mountain line under 60 units long it keeps 0.3 of the length, so that a slab of the least width (10) fits on 25 units.

- [ ] **Step 1: Write the failing tests:** mapped mountain fronts of 30 units get a line, of 15 none; an ice-sheet front of 30 gets none; the top of a 30-unit front is under 10 and of an 80-unit one equals `wallTop`; rock 20 units from the ice's edge is not raised, on a fjord 40 units wide between valley sides; no sea cell outside a front becomes land; a 30-unit mountain line calves; every existing test passes with `ice` null, and gives equal output with `ice` all 1.
- [ ] **Step 2:** Run them. Expect failures.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the whole viewer suite, and `node experiments/check_ice_fronts.mjs` as its header says. Expect the same numbers for Ross, Ronne, Helheim and Jakobshavn as before this task.
- [ ] **Step 5: Commit** "Ice walls and calving at mountain glaciers' sea fronts".

### Task 8: Real tiles, tuned by eye

**Needs the user's download in `out/earth_cache/rgi/`. Ask for it when Task 1 starts: Tasks 1 to 7 do not need it.**

**Files:** The tuned constants of Tasks 5 and 7, and their tests.

- [ ] **Step 1:** Build the shares. Check with `Shares.at`: 1.0 on the Aletsch (46.45, 8.06), 0.0 at Interlaken (46.69, 7.85). Add up the planet's glacier area from the blocks: within 3 % of the sum of the outlines' own area fields.
- [ ] **Step 2:** Bake 3 x 3 tiles round each test place into a scratch folder: Aletsch x41_y28, Franz Josef and Tasman x77_y50, Columbia x07_y22, Hubbard x09_y23, Vatnajökull x36_y21, Kongsvegen x42_y10. Clone them into this worktree's `viewer/public/worlds`. Record the largest ice file (the spec says well under 100 KB).
- [ ] **Step 3:** `check_tiles.py --edges` on the scratch folder. Expect no flips and no height difference over 1/64 m, apart from the pairs in `terragrok-bmd`.
- [ ] **Step 4:** Look at every place from above and on foot, and tune. Walk up the Aletsch from its end: ice all the way, no trees, river or gap. Hubbard has a wall and calves (`__calveNow()`), and so does a glacier with a front 1.5 to 3 km wide. White summits are still white. On a narrow fjord the ice does not climb the sides or dam the water.
- [ ] **Step 5:** Measure with the page's own frame times at the Aletsch and Hubbard, before and after: no new pause over 50 ms as tiles load, frame time within 5 %.
- [ ] **Step 6:** Run both suites. Commit "Glaciers tuned on real tiles". Send the user before and after pictures of each place.

### Task 9: The planet, and the hand-over

- [ ] **Step 1:** Copy `out/worlds_bake17` to `out/worlds_bake18` with `cp -c -R` (an APFS clone, which takes no space at first). Check the free disk space.
- [ ] **Step 2:** Run `earth_bake.py --upgrade` there in the background with 4 jobs and `--min-free-gb 15`. Bake 17 took about 7 s a tile. Expect 0 failed and every tile at bake 18.
- [ ] **Step 3:** Write the three overview maps and the manifests. Compare the overviews with today's: nothing that was white has lost it.
- [ ] **Step 4:** `check_tiles.py --edges` over the planet, Mercator and polar. The spec's limit is 1 m, apart from `terragrok-bmd`.
- [ ] **Step 5:** Stage, and run `deploy_tiles.py --dry-run`. Note the number of files and the size.
- [ ] **Step 6:** Whole-branch review, then fixes. Run both suites. Push the branch.
- [ ] **Step 7:** Report to the user and ask: first for the tile upload, then the merge and the site deploy straight after it.
