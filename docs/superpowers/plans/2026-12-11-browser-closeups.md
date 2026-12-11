# Browser Close-ups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the public site, a player bakes an Earth close-up in their own browser and keeps it in that browser's storage. The bake is a JavaScript port of `experiments/earth_closeup.py:bake_closeup`, running in a Web Worker.

**Architecture:**
- **Data pieces.** A Python script cuts the river, lake and climate sources (later ice too) into pieces, one set per Earth tile. The pieces are uploaded to R2 beside the tiles.
- **The bake.** `viewer/src/closeupBake/` ports the close-up bake one Python function per JS function. Elevation comes straight from AWS Terrain Tiles. The other sources come from the pieces. The output is the same six files that `bake_closeup` writes.
- **Storage and the viewer.** A small storage module keeps a close-up's files in IndexedDB. The world loader and the Close-ups lists read local close-ups as well as the ready-made ones.
- **Keeping the port honest.** Every ported function is pinned against the Python, using fixtures that a Python script writes from small inputs.

**Tech Stack:**
- JavaScript (ES modules, Web Worker, IndexedDB, `CompressionStream`/`DecompressionStream`), tested with `node --test` (Node 22).
- Python 3 with numpy and scipy, for the fixture and pieces scripts, run with `uv run`.

**Spec:** `docs/superpowers/specs/2026-12-11-browser-closeups-design.md`

## Global Constraints

- Targets: recent desktop Chrome and Firefox. Safari and Edge aren't targets.
- A bake of up to about a minute is fine. Over 90 seconds means rethinking the approach (Rust/WASM, approach C).
- Static hosting only: Cloudflare Pages for the app, R2 for data (`terragrok-tiles.moviesgonebad.com`). No server of ours runs a bake.
- Elevation URL: `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`.
- The output files and formats are exactly those of `bake_closeup`:
  - `<id>.json`: the same keys, including `closeup`, `packed` and `landmarks`;
  - `<id>.height.u16z` (`pack_heights`, with `HEIGHT_STEP = 1/32` and `heightOffset = floor(min) - 8`);
  - `<id>.masks.u8z` (`pack_planes`, 4 channels);
  - `<id>.climate.u8z` (`pack_planes`, 4 channels, 512²);
  - `<id>.rivers.json` and `<id>.lakes.json`.
- Constants, as in `earth_closeup.py`:
  - `TILE_PX = 2048`, `MARGIN_PX = 64`, `VERTICAL_EXAGGERATION = 1.5`, `LAPSE_C_PER_M = -0.0065`;
  - `ENTRY_DEPTH_PX = 48`, `ENTRY_SNAP_PX = 28`;
  - `MIN_KM = 8`, `MAX_KM = 400`; latitude between −85° and 85°;
  - `climate_n = 512`; `min_lake_depth_m = 0.55`.
- Local ids are `earth_closeup_local_<slug>`, where `slug` follows `earth_closeup.slug`: NFKD, ASCII, lower case, non-alphanumerics → `_`, trimmed, at most 40 characters.
- Refused, each with a message saying why:
  - until Task 11, pins whose close-up reaches within 1.4° of 180° longitude (the `earth_dateline` strip);
  - until Task 10, pins BedMachine covers.
- R2 budget for the pieces: about 10 GB in all, and at most about 30 MB fetched for one close-up. Over that, the climate is reduced before upload.
- Python stays the reference. `earth_closeup.py` and the server's `/api/earth/closeup` don't change. `closeups` and `full` modes keep using the server.
- The repo is public: no secrets in any committed file.
- Never commit `viewer/public/worlds/earth_closeups.json` or the untracked `earth_closeup_*` files. Stage files by explicit path.

## Rulings made while planning

- No noise port. A close-up's padded grid is 2176 px, and `_apply_biome_surface_refinement` runs `apply_micro_detail_refinement` (FastNoiseLite) only when `nx <= 1024`. So the browser takes the `craggy = elev.copy()` branch, and the spec's FastNoiseLite line doesn't apply. If this is wrong, it costs one small task porting FastNoiseLite's own JS.
- Fixtures are small (at most 128² grids), written by `experiments/closeup_fixtures.py` into `viewer/tests/fixtures/closeup/`, and committed. The real-data comparison (Task 8) runs only on the owner's machine and commits only its summary numbers.
- The JS bake takes `tilePx` as an option (default 2048), so the tests can run a whole bake small.

## Review Focus

1. **A pin near the map's top or bottom edge** (latitude near ±85°), where the window would cross 85.05°: the bake refuses with a message and doesn't produce a broken close-up. Test in Task 7.
2. **A close-up over open sea, or a lakeless desert** (no lake or river pieces at all): the bake finishes with a flat sea or dry land, and zero rivers and lakes. Test in Task 7.
3. **Names:** "Zürich" becomes `zurich`. "東京" or "!!!" gives "the close-up needs a name with letters or digits in it". A name the player has used before asks whether to replace it. Tests in Tasks 7 and 9.
4. **Storage refused** (Firefox private window, or quota exceeded): the close-up opens for this visit, and the player is told it won't be kept. Test in Task 9.
5. **Cancel, or a fetch that keeps failing, midway:** nothing is saved, and the panel is usable again. Tests in Tasks 7 and 9.

---

### Task 1: Python fixtures and the scipy stand-ins

**Files:**
- Create: `experiments/closeup_fixtures.py`: writes fixtures for every task; each task adds its own section.
- Create: `viewer/src/closeupBake/ndimage.js`
- Create: `viewer/tests/closeupNdimage.test.mjs`
- Create: `viewer/tests/fixtures/closeup/ndimage.json`
- Create: `viewer/tests/closeupFixtures.mjs`: a shared loader, `loadFixture(name) -> object`, which decodes `{dtype, shape, b64}` arrays into typed arrays.

**Interfaces:**
- Produces:
  - Grids are `{data: Float32Array | Float64Array | Uint8Array, ny, nx}`, row-major. Everywhere: `Grid`.
  - `gaussianFilter(g: Grid, sigma: number, mode = 'nearest') -> Grid (Float32)`: scipy's truncate of 4.0.
  - `mapCoordinates1(g: Grid, rows: Float64Array, cols: Float64Array, ny, nx) -> Grid`: order 1, `mode='nearest'`.
  - `zoom1(g: Grid, factor: number) -> Grid`: order 1, with scipy's default `grid_mode=False` output size `round(n*factor)`.
  - `distanceTransformEdt(mask: Grid, {indices: boolean}) -> {dist: Grid, nearestRow?: Int32Array, nearestCol?: Int32Array}`: exact Euclidean (Felzenszwalb–Huttenlocher).
  - `label(mask: Grid) -> {labels: Int32Array, count}`: 4-connectivity, as scipy's default structure.
  - `binaryDilation`, `binaryOpening(mask: Grid, structure3x3: boolean) -> Grid`.
  - `laplace(g: Grid) -> Grid`: `mode='reflect'`.
  - Python side: `experiments/closeup_fixtures.py` CLI `uv run --extra diffusion python experiments/closeup_fixtures.py [section]`. It writes `viewer/tests/fixtures/closeup/<section>.json`, with arrays as `{dtype, shape, b64}`.

- [ ] **Step 1:** Write the `ndimage` fixture section.
  - Inputs: a seeded 48×40 random float field (`np.random.default_rng(7)`), plus a boolean mask with two blobs and a hole.
  - Outputs: `gaussian_filter` (σ 1.0 and 3.5), `map_coordinates` at 200 random points, `zoom` ×0.5 and ×2.3, `distance_transform_edt` with indices, `label`, `binary_dilation`, `binary_opening` with a 3×3 structure, and `laplace`.
  - Run it, and check the JSON exists and is under 300 KB.
- [ ] **Step 2:** Write the failing tests in `closeupNdimage.test.mjs`, one per function. Each compares with `assert.ok(maxAbsDiff(js, py) <= tol)`:
  - `tol = 1e-4` for float functions;
  - exact equality for `label` (up to renumbering: compare the partitions), the binary operations, and the nearest-index rows/cols where the distance is unique.
- [ ] **Step 3:** Run `cd viewer && node --test tests/closeupNdimage.test.mjs`. Expected: FAIL (module not found).
- [ ] **Step 4:** Implement `ndimage.js` with the signatures above.
- [ ] **Step 5:** Run the tests. Expected: PASS.
- [ ] **Step 6:** Commit `experiments/closeup_fixtures.py`, `viewer/src/closeupBake/ndimage.js`, the test, the loader and the fixture.

### Task 2: Data pieces: the cutting script, the reader, and a local copy

**Files:**
- Create: `experiments/closeup_pieces.py`
- Create: `tests/test_closeup_pieces.py`
- Create: `viewer/src/closeupBake/pieces.js`
- Create: `viewer/tests/closeupPieces.test.mjs`
- Create: `viewer/tests/fixtures/closeup/pieces/`: the pieces for one small synthetic tile, written by the test helper.

**Interfaces:**
- Consumes: `earth_hydro.load_lakes()` and `load_rivers()` (dicts of `off, xy, bbox, ring_lake, elev, depth` / `off, xy, bbox, q, down`), the CHELSA files read as in `earth_closeup.read_climate`, and `earth_grid` (`GRID = 80`, `tile_id`, tile bounds in Mercator).
- Produces:
  - **The script.** `uv run --extra diffusion python experiments/closeup_pieces.py --out out/closeup_pieces [--tiles gi,gj ...]`. For each Earth tile with any land, lake or river, it writes:
    - `closeup_pieces/<tileId>.lakes.bin`, `.rivers.bin`, `.climate.bin`;
    - `closeup_pieces/index.json`: `{version: 1, tiles: {<tileId>: {pieces: ["lakes","rivers","climate"], ice: boolean}}}`. `ice` is true where `earth_ice.ice_at` gives any cover over the tile. Task 7 refuses those tiles until Task 10 adds their pieces.

    It prints the total size and the largest piece.
  - **The formats** are the implementer's choice, documented in the script's docstring. Requirements:
    - little-endian binary;
    - global ids kept: lake index, ring index, reach index, with `down` pointing to global reach ids (−1 for the sea);
    - a ring or reach is included in every tile its bbox touches;
    - climate cropped to the tile plus 0.1°, stored as int16 with each band's scale and offset, at native CHELSA resolution.
  - **The JS reader.** `loadPieces(tileIds: string[], get: (path) => Promise<ArrayBuffer|null>) -> Promise<Sources>`, which merges and dedupes by global id:
    - `Sources.lakes = {ringId: Int32Array, off, xy: Float64Array (lon,lat), bbox: Float64Array (w,s,e,n per ring), ringLake, lakeElev: Float32Array, lakeDepth: Float32Array}`. Rings keep ascending global order, so `ringLake[r-1] === ringLake[r]` still marks an island.
    - `Sources.rivers = {reachId, off, xy, bbox, q: Float32Array, down: Int32Array (global ids)}`, plus `indexOfReach(globalId) -> local index | -1`.
    - `Sources.climate = [{west, north, dLon, dLat, w, h, temp: Float32Array, precip, season}]` (bio1, bio12, bio4, after scale and offset).
  - `piecesFor(lat, lon, km) -> string[]`: the Earth tile ids the padded window touches, plus one ring of neighbours, for the rivers that arrive from outside.

- [ ] **Step 1:** Write `tests/test_closeup_pieces.py`. It builds a synthetic `lakes`/`rivers`/climate input for two adjacent tiles, runs the cutter, reads the pieces back with a Python reader in the same file, and asserts:
  - a lake straddling the boundary appears in both tiles with the same global ids;
  - `down` survives;
  - the climate values round-trip within one int16 step.
- [ ] **Step 2:** Run `uv run --with pytest pytest tests/test_closeup_pieces.py -q`. Expected: FAIL.
- [ ] **Step 3:** Implement `closeup_pieces.py`.
- [ ] **Step 4:** Run it again. Expected: PASS. The test also writes the synthetic pieces into `viewer/tests/fixtures/closeup/pieces/`, for Step 5.
- [ ] **Step 5:** Write `closeupPieces.test.mjs`. `loadPieces` over the two fixture tiles gives exactly one copy of the straddling lake, its island order intact, and `indexOfReach(down)` resolving across tiles. `piecesFor(45.98, 7.66, 45)` returns the tile under the pin plus its 8 neighbours.
- [ ] **Step 6:** Implement `pieces.js`. Run `node --test tests/closeupPieces.test.mjs`. Expected: PASS.
- [ ] **Step 7:** Cut the real pieces into `out/closeup_pieces/` (git-ignored, beside `out/earth_cache`). Record the total size and the largest piece in the task report. If the total is over 10 GB, or a close-up's worth is over 30 MB, reduce the climate resolution in the script and run again.
- [ ] **Step 8:** Commit the script, the tests, `pieces.js` and the fixtures. Never commit `out/`.

### Task 3: Elevation in the browser

**Files:**
- Create: `viewer/src/closeupBake/elevation.js`
- Create: `viewer/tests/closeupElevation.test.mjs`
- Modify: `experiments/closeup_fixtures.py`: add an `elevation` section.

**Interfaces:**
- Consumes: `ndimage.js` (Task 1).
- Produces:
  - `readElevation(u: Float64Array, v: Float64Array, realMPerPx: number, getTile: (z,x,y) => Promise<Float32Array 256²>) -> Promise<Grid>`. It is `earth_closeup.read_elevation` without the dateline blend. It picks the zoom with the same formula, clamped 0..15, then does the mosaic, `seaLevelWater`, the blur `σ = 0.42·step` when `step > 1`, and `mapCoordinates1`.
  - `seaLevelWater(mosaic: Grid, coarse: Grid) -> Grid` and `coarseOnMosaic(tx0, ty0, shape, z, getTile) -> Promise<Grid>` port `earth_bake.sea_level_water`, `coarse_on_mosaic` and `_same_as_neighbours` (the coarse second fetch at `COARSE_Z`).
  - `decodeTerrarium(rgba: Uint8ClampedArray) -> Float32Array`: `r·256 + g + b/256 − 32768`.
  - `fetchTerrariumTile(z, x, y) -> Promise<Float32Array>`, for browsers: `fetch`, then `createImageBitmap`, then an `OffscreenCanvas` `getImageData`. It retries twice, then throws `Error('elevation tile z/x/y could not be fetched')`.

- [ ] **Step 1:** Fixture section. Synthetic 256² terrarium height tiles (seeded hills plus a sea at −20 m with a 0 m plateau) for a 3×3 block at z = 9, plus coarse tiles. Record `sea_level_water`, `coarse_on_mosaic` and `read_elevation` outputs on a 96×96 `u, v` grid, by monkeypatching `_source_tile` and `earth_bake._terrarium_tile` to serve the synthetic tiles.
- [ ] **Step 2:** Failing tests:
  - `decodeTerrarium([128,0,0,255]) === 0`;
  - `seaLevelWater` matches the fixture exactly where it's sea, and within 1e-3 elsewhere;
  - `readElevation` matches within 0.05 m.
- [ ] **Step 3:** Run `node --test tests/closeupElevation.test.mjs`. Expected: FAIL.
- [ ] **Step 4:** Implement `elevation.js`.
- [ ] **Step 5:** Run it. Expected: PASS.
- [ ] **Step 6:** Commit.

### Task 4: Climate, lakes and arriving rivers

**Files:**
- Create: `viewer/src/closeupBake/climate.js`, `viewer/src/closeupBake/lakes.js`, `viewer/src/closeupBake/arriving.js`
- Create: `viewer/tests/closeupSources.test.mjs`
- Modify: `experiments/closeup_fixtures.py`: add a `sources` section.

**Interfaces:**
- Consumes: `Sources` (Task 2) and `ndimage.js`.
- Produces:
  - `readClimate(u, v, climate: Sources.climate) -> {temp: Grid, precip: Grid, season: Grid}`: `read_climate`'s bilinear read, half-pixel convention included.
  - `realLakes(elev: Grid, u, v, unitsPerM, lakes: Sources.lakes) -> {elev: Grid, mask: Grid(Uint8), level: Grid}`: `earth_closeup.real_lakes`. Polygons are filled even-odd with the same pixel-centre rule as PIL's `ImageDraw.polygon`; islands are filled 0.
  - `enteringRivers(elev: Grid, u, v, realMPerUnit, rivers: Sources.rivers) -> Array<{r, c, q, cms}>`: `earth_closeup.entering_rivers`, with `RIVER_MIN_CMS = 8` and the 400-step guard.

- [ ] **Step 1:** Fixture section.
  - A 128² window over synthetic sources: two lakes, one with an island; three rivers, one entering from the west through two reaches, one starting inside, one below 8 m³/s; a 2×2 climate piece.
  - Outputs: `read_climate`, `real_lakes` and `entering_rivers`, on monkeypatched `load_lakes`/`load_rivers`/climate.
- [ ] **Step 2:** Failing tests:
  - climate within 1e-3;
  - lake masks differ on at most 0.5 % of pixels (polygon edge pixels), with levels exact inside the agreed pixels;
  - exactly one arriving river, with `r` and `c` within 1/127 and `q` within 1e-6 relative.
- [ ] **Step 3:** Run `node --test tests/closeupSources.test.mjs`. Expected: FAIL.
- [ ] **Step 4:** Implement the three modules.
- [ ] **Step 5:** Run it. Expected: PASS.
- [ ] **Step 6:** Commit.

### Task 5: Surface steps and the finishing steps

**Files:**
- Create: `viewer/src/closeupBake/surface.js`, `viewer/src/closeupBake/finish.js`
- Create: `viewer/tests/closeupSurface.test.mjs`
- Modify: `experiments/closeup_fixtures.py`: add a `surface` section.

**Interfaces:**
- Consumes: `ndimage.js`.
- Produces:
  - In `surface.js`:
    - `relaxAngleOfRepose(elev: Grid, cellSizeM, maxSlopeDeg, iterations) -> Grid`;
    - `biomeSurfaceRefinement(elev, tempC, precipMm, worldSpanM, seed) -> Grid`: only the `nx > 1024` branch is ported, and it throws if called with `nx <= 1024`;
    - `biomeHydrologyProfile(elev, tempC, precipMm, resScale) -> {runoff_map: Grid, abs_moist: Grid, biome: string, min_lake_cells, max_spring_rivers, max_lakes, min_lake_runoff, ...every key the Python returns}`.
  - In `finish.js`:
    - `dryLandlockedBasins(elev, lakeU8) -> {elev, salt}`;
    - `curvatureAo(elev) -> Grid(Uint8)`;
    - `packClimate(temp, precip, season, n, ice?, cover?) -> Uint8Array (n²·4)`;
    - `findLandmarks(elev, rivU8, lakU8, lakes, rivers, worldSpanM) -> object`, the same shape as Python's;
    - `packHeights(h: Grid, offset, step) -> Promise<Uint8Array>` and `packPlanes(rgba: Uint8Array, n, channels) -> Promise<Uint8Array>`, gzip via `CompressionStream`. They are the byte-exact inverse of `tilePack.js` `decodeHeights` and `decodePlanes`.
- The constants come from `earth_bake` (`MAX_SLOPE_DEG`, `DETAIL_SEED`, `SEA_MIN_DEPTH`) and from `chart` (`CLIMATE_TEMP_RANGE`, `CLIMATE_PRECIP_RANGE`, `CLIMATE_VERSION`). `closeup_fixtures.py` writes them into `viewer/tests/fixtures/closeup/constants.json`, and `finish.js` imports a generated `viewer/src/closeupBake/constants.js`, written by the same script, so the two sides cannot drift.

- [ ] **Step 1:** Fixture section. Run each Python function on 64² (curvature, basins, packing, landmarks) or 1100² (refinement, cropped to 64² for storage) seeded inputs.
- [ ] **Step 2:** Failing tests:
  - each float function within 1e-3;
  - `biomeHydrologyProfile.biome === fixture.biome`;
  - `packClimate` exact;
  - `findLandmarks` deep-equal after rounding to 2 decimals;
  - `decodeHeights(await packHeights(h, off, step))` reproduces `quantise(h)` exactly, and the same for planes.
- [ ] **Step 3:** Run `node --test tests/closeupSurface.test.mjs`. Expected: FAIL.
- [ ] **Step 4:** Implement `surface.js`, `finish.js` and the constants generator.
- [ ] **Step 5:** Run it. Expected: PASS.
- [ ] **Step 6:** Commit.

### Task 6: Rivers and lakes: the hydrology port

**Files:**
- Create: `viewer/src/closeupBake/flood.js`: priority-flood, D8 receivers, flow accumulation.
- Create: `viewer/src/closeupBake/hydrology.js`: `solvePhysicalHydrology` and `solveHydrologyMultires`.
- Create: `viewer/tests/closeupHydrology.test.mjs`
- Modify: `experiments/closeup_fixtures.py`: add a `hydrology` section.

**Interfaces:**
- Consumes: `ndimage.js` and `surface.biomeHydrologyProfile` output.
- Produces:
  - `priorityFlood(elev: Grid, open: 'edges') -> {filled: Grid, receiver: Int32Array, order: Int32Array}`: Barnes et al. 2014, D8, matching landlab's `PriorityFloodFlowRouter` as `export_viewer_worlds.solve_physical_hydrology` configures it. Ties break by insertion order.
  - `flowAccumulation(receiver, order, runoff: Grid, inflows) -> Float64Array`.
  - `solvePhysicalHydrology(elev, worldSpanM, opts: {minLakeCells, minLakeDepthM, maxSpringRivers, runoffMap, maxLakes, minLakeRunoff, inflows, lakeSeed}) -> {carved: Grid, riverU8: Grid, lakeU8: Grid, lakes: object[], rivers: object[]}`. It is a step-by-step port of the Python: ocean labelling, lake seeding and merging, spill levels, choosing river sources, spline tracing, carving, bank wetness.
  - `solveHydrologyMultires({elev, worldSpanM, hydroProf, minLakeDepthM, lakeSeed, inflowPoints}) -> {carved, riverU8, lakeU8, lakes, rivers, lakeGridSize}`: `stage2_server.solve_hydrology_multires`, the 1024 solve plus the delta carve.

- [ ] **Step 1:** Fixture section. Two seeded 128² landscapes, run through `solve_physical_hydrology` and `solve_hydrology_multires` (on 256², with an internal 128 solve), with and without `lake_seed` and inflows:
  - a valley with a pit lake, and an arriving river;
  - a coastal slope reaching the sea.

  Store the inputs, the filled surface, the receivers, the masks, and the lake and river lists.
- [ ] **Step 2:** Failing tests:
  - `priorityFlood.filled` within 1e-4, and receivers identical on at least 99 % of cells;
  - river and lake masks overlap (IoU) at least 0.95;
  - the same number of lakes and rivers;
  - each river's endpoints within 2 px;
  - carved heights: mean absolute difference under 0.02.
- [ ] **Step 3:** Run `node --test tests/closeupHydrology.test.mjs`. Expected: FAIL.
- [ ] **Step 4:** Implement `flood.js`. Run the flood tests only. Expected: PASS.
- [ ] **Step 5:** Implement `hydrology.js`, porting the Python top to bottom.
- [ ] **Step 6:** Run the whole file. Expected: PASS. If a threshold can't be met because of float32 against float64, or tie order, write why in the task report, with the measured value, before relaxing it.
- [ ] **Step 7:** Commit.

### Task 7: The whole bake, in a worker

**Files:**
- Create: `viewer/src/closeupBake/bake.js`, `viewer/src/closeupBake/worker.js`, `viewer/src/closeupBake/slug.js`
- Create: `viewer/tests/closeupBake.test.mjs`

**Interfaces:**
- Consumes: Tasks 1–6.
- Produces:
  - `slug(name) -> string`, as in the Global Constraints.
  - `checkRequest({name, lat, lon, km}) -> {id, title} | throws Error(message)`. The messages are Python's:
    - "the close-up needs a name with letters or digits in it";
    - "that is not a place on the map";
    - "a close-up shows between 8 and 400 km".

    It adds two refusals of its own:
    - "close-ups near 180° longitude can't be made in the browser yet", for the dateline strip (lifted in Task 11);
    - "close-ups this close to the edge of the map can't be made yet", when the padded window passes ±85.0511°.
  - `bakeCloseup(req: {name, lat, lon, km, redRock = 0}, deps: {getTile, getPiece /* the `get` passed to `loadPieces`; it also reads `index.json` */, onProgress(step: string, fraction: number), signal: AbortSignal}, opts = {tilePx: 2048}) -> Promise<{id, meta: object, files: Record<suffix, Uint8Array>}>`.
    - It follows `bake_closeup` line by line, and `meta` has the same keys and values.
    - `files` holds `json`, `height.u16z`, `masks.u8z`, `climate.u8z`, `rivers.json` and `lakes.json`.
    - The `id` is `earth_closeup_local_<slug>`.
    - Until Task 10, it throws "close-ups on the ice sheets can't be made in the browser yet" when the window's pieces include a BedMachine tile. The pieces index marks those tiles `ice: true`, which Task 2's script sets from BedMachine coverage.
  - `worker.js` takes the message `{type:'bake', req}`, then posts `{type:'progress', step, fraction}`, then `{type:'done', id, meta, files}` (transferring the buffers) or `{type:'error', message}`. `{type:'cancel'}` aborts the bake.

- [ ] **Step 1:** Failing tests:
  - `slug('Zürich') === 'zurich'`; `slug('東京') === ''`, and `checkRequest` throws the name message; `slug('Lake Como!') === 'lake_como'`.
  - `checkRequest({lat: 84.9, lon: 0, km: 45})` throws the edge message; `lon: 179.5` throws the dateline message.
  - A full `bakeCloseup` with `tilePx: 128` over the Task 3 synthetic tiles and the Task 2 fixture pieces:
    - it produces the six files;
    - `JSON.parse(files.json)` has the `closeup`, `packed` and `landmarks` keys;
    - its heights decode with `tilePack.decodeHeights`.
  - **Open sea:** a bake over an all-sea tile gives `riverCount === 0`, `lakeCount === 0`, and a flat sea.
  - **Cancel:** aborting `signal` mid-bake rejects with an `AbortError`, and `onProgress` isn't called afterwards.
  - **Failing fetch:** a `getTile` that always throws rejects with "elevation tile … could not be fetched".
- [ ] **Step 2:** Run `node --test tests/closeupBake.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement `slug.js`, `bake.js` and `worker.js`.
- [ ] **Step 4:** Run it, then run the whole viewer suite with `node --test tests/*.test.mjs`. Expected: everything passes.
- [ ] **Step 5:** Commit.

### Task 8: Compare with the Python bake, and time it

**Files:**
- Create: `experiments/compare_closeup_bakes.mjs`: runs `bakeCloseup` in Node, reading pieces from `out/closeup_pieces/` and elevation from `out/earth_cache/terrarium/` (decoding PNGs with the `pngjs` dev dependency, added to `viewer/package.json` devDependencies).
- Create: `experiments/compare_closeup_bakes.py`: bakes the same places with Python into a temporary folder, then computes the metrics.
- Create: `docs/closeup-comparison.md`: the results table, committed.

**Interfaces:**
- Consumes: `bakeCloseup` (Task 7), `bake_closeup(..., worlds_dir=tmp)`.
- Produces: per place:
  - mean and 99th-percentile absolute height difference (world units);
  - river-mask IoU, lake-mask IoU, river and lake counts;
  - mean absolute climate difference per channel;
  - JS bake time in Node.

- [ ] **Step 1:** Run both bakes for Matterhorn (45.9766, 7.6585, 45 km), Crater Lake (43.0226, −122.0957, 45 km), Grand Canyon (36.10, −112.10, 45 km, red rock 0.9) and Lake Baikal · Olkhon (53.15, 107.40, 140 km).
- [ ] **Step 2:** Write the table into `docs/closeup-comparison.md`. Propose pass thresholds from what the numbers show, and record them there. Then bring the table to the owner before Task 9, since the spec has the thresholds set after a first run.
- [ ] **Step 3:** Where a metric is clearly off (for example, a river IoU under 0.8), trace the cause to the step that diverges, fix it, add a fixture test pinning it in that step's task file, and run again.
- [ ] **Step 4:** Commit the scripts, the doc and the `package.json` change.

### Task 9: Storage and the viewer

**Files:**
- Create: `viewer/src/localCloseups.js`
- Create: `viewer/tests/localCloseups.test.mjs`
- Modify: `viewer/src/main.js`:
  - `loadWorld` (around line 1538);
  - `createCloseupAtPin` and `syncCloseupSection` (around lines 506–556);
  - the close-up list loads (around lines 541 and 2748).
- Modify: `viewer/src/earthPicker.js`, the close-up row (around line 409).
- Modify: `viewer/src/helpScreen.js`: the `Create Close-up` row gets an `earth`-mode wording without "terrain server".
- Modify: `viewer/index.html`: `#section-closeup` shows in `earth` mode too.
- Modify: `viewer/src/style.css`: the "on this computer" tag and the Delete button.

**Interfaces:**
- Consumes: `worker.js` messages (Task 7) and `tilePack.loadTileRasters(base, meta, get)`.
- Produces:
  - `localCloseups.js`, over IndexedDB database `terragrok`, store `closeups` (key = id, value = `{id, name, lat, lon, km, savedAt, files}`):
    - `isLocalId(id) -> boolean`: whether it starts with `earth_closeup_local_`;
    - `listLocal() -> Promise<Array<{id, name, lat, lon, km, local: true}>>`;
    - `getLocalFile(id, suffix) -> Promise<ArrayBuffer|null>`;
    - `saveLocal(id, entry) -> Promise<'saved' | 'not-kept'>`: a single transaction; `'not-kept'` when IndexedDB is unavailable or the quota is exceeded;
    - `deleteLocal(id)`;
    - `hasLocal(id)`;
    - `mergeCloseupLists(remote, local) -> Array`: local entries last, each marked `local: true`.
  - **An in-memory fallback.** When saving returns `'not-kept'`, the files stay in a module-level `Map` for this page's life, so the link opens it.
  - **The loader.** `loadWorld` reads a local id through `getLocalFile` (meta, rivers, lakes, and the rasters via `loadTileRasters`'s `get`), and every other id from `worldsUrl` as now.
  - **The Create panel.**
    - `earth` mode starts the worker. `closeups` and `full` keep calling `/api/earth/closeup`.
    - The status line shows `Baking 45 km around the pin… <step>`. A Cancel button posts `cancel`.
    - When it's done, the status shows: "Done. Open “<name>” →". If it wasn't kept, it adds: "This browser won't keep it, so it's gone when you leave."
    - Reusing a local name asks `confirm('You already have a close-up called “<name>”. Replace it?')`.
    - The worker loads only when Create is first pressed: `new Worker(new URL('./closeupBake/worker.js', import.meta.url), {type:'module'})`.
  - **The lists.** The Close-ups list (main.js) and the Earth map row (earthPicker.js) show merged lists. Local entries carry an "on this computer" tag and a Delete button that confirms first.

- [ ] **Step 1:** Failing tests in `localCloseups.test.mjs`, with an in-memory IndexedDB stand-in passed to an internal `openStore(factory)`:
  - save, list, get and delete round-trip;
  - a factory that throws `QuotaExceededError` gives `'not-kept'`, and `getLocalFile` still serves from memory;
  - `mergeCloseupLists` order and marking;
  - `isLocalId`.
- [ ] **Step 2:** Run `node --test tests/localCloseups.test.mjs`. Expected: FAIL.
- [ ] **Step 3:** Implement `localCloseups.js`. Run it. Expected: PASS.
- [ ] **Step 4:** Wire up `main.js`, `earthPicker.js`, `helpScreen.js`, `index.html` and `style.css`. Update `helpScreen.test.mjs`: earth mode now mentions Create Close-up, without "terrain server". Run `node --test tests/*.test.mjs`. Expected: PASS.
- [ ] **Step 5:** In the dev server (`preview_start viewer`), with `app-config.json` temporarily `{"mode":"earth"}` (restore `{"mode":"full"}` before committing) and `VITE_WORLDS_BASE` pointing at a local copy of the pieces:
  - make a close-up at Matterhorn;
  - check the progress, Done, and the bake time;
  - reload, and check it's still listed and opens;
  - delete it;
  - make one with a reused name, and check the prompt;
  - cancel a bake midway, and check nothing is listed and the panel works.

  Screenshot each.
- [ ] **Step 6:** Commit, with `app-config.json` back to `{"mode":"full"}`.

### Task 10: Ice sheets

**Files:**
- Modify: `experiments/closeup_pieces.py`: add `.ice.bin` pieces (the BedMachine grid cells, in their polar-stereographic grid, that the tile's padded window samples) and set `ice: true` in the index.
- Create: `viewer/src/closeupBake/ice.js`
- Create: `viewer/tests/closeupIce.test.mjs`
- Modify: `viewer/src/closeupBake/bake.js`: replace the ice refusal with `iceAt` and `applyIce`; `packClimate` gets ice and cover.
- Modify: `experiments/closeup_fixtures.py`: add an `ice` section.

**Interfaces:**
- Produces:
  - `iceAt(u, v, icePieces) -> {ice: Grid, cover: Grid, ocean: Grid, surface: Grid, bed: Grid} | null`: `earth_ice.ice_at`, with the polar stereographic projection (EPSG:3413 for Greenland, EPSG:3031 for Antarctica) and the cubic B-spline read of `sample_grid`;
  - `applyIce(elevM, sample) -> {elev, iceLand}`: `earth_ice.apply_ice`.

- [ ] **Step 1:** Fixture: `ice_at` and `apply_ice` on a 64² window on the Greenland ice edge (around 67.0, −50.0, 45 km) and on one in Antarctica.
- [ ] **Step 2:** Failing tests: ice, cover and surface within 1e-3, and `applyIce` within 0.05 m.
- [ ] **Step 3:** Implement `ice.js`, the pieces, and the bake change. Run all the viewer tests. Expected: PASS.
- [ ] **Step 4:** Add a Greenland ice edge to `compare_closeup_bakes`, run it, and add the row to `docs/closeup-comparison.md`.
- [ ] **Step 5:** Commit. Re-cut the pieces with ice in `out/closeup_pieces/`.

### Task 11: Ground near 180°

The AWS Terrain Tiles are misplaced in the 4 zoom-10 columns either side of 180° (terragrok-0cv). The Python bake takes land there from the Copernicus DEM GLO-30, and the sea floor from Terrarium zoom 6 (`earth_dateline`). The Copernicus bucket sends no `Access-Control-Allow-Origin` header (checked 2026-12-11), so a browser can't read it. Its tiles in the strip are therefore copied to R2 as pieces.

**Files:**
- Modify: `experiments/closeup_pieces.py`. Add `--dateline`, which writes `closeup_pieces/copernicus/<copernicus_name>.bin` for every 1°×1° Copernicus tile whose longitude span touches the strip plus the blend, and which exists (a 404 means open ocean: no file). The format is int16 metres with the tile's affine transform, deflated, documented in the docstring. The index gains `dateline: [<copernicus_name>, ...]`. The script prints the count and total size.
- Create: `viewer/src/closeupBake/dateline.js`
- Create: `viewer/tests/closeupDateline.test.mjs`
- Modify: `viewer/src/closeupBake/elevation.js`. `readElevation` calls `blendDateline` when `touchesStrip`.
- Modify: `viewer/src/closeupBake/bake.js` and `checkRequest`: drop the dateline refusal.
- Modify: `experiments/closeup_fixtures.py`: add a `dateline` section.

**Interfaces:**
- Consumes: `getPiece` (Task 7), Terrarium `getTile` (Task 3).
- Produces: ports of `earth_dateline` with the same constants (`STRIP_DEG = 4·360/1024`, `BLEND_DEG = 0.1`, `SEA_Z = 6`, `SEA_CEILING_M`, `LAND_MIN_M`, `TILE_SLACK_DEG`):
  - `datelineWeight(lonDeg) -> Float32Array`;
  - `touchesStrip(lonMin, lonMax) -> boolean`;
  - `datelineElevation(lons, lats, realMPerPx, deps) -> Promise<Grid>`;
  - `blendDateline(elev: Grid, lons, lats, realMPerPx, deps) -> Promise<Grid>`.

  A Copernicus tile missing from the index is open ocean, exactly as a `.missing` marker is in Python.

- [ ] **Step 1:** Fixture. Run `blend_dateline` on a 96² window straddling 180° at Taveuni (−16.85, 179.95, 45 km), using two synthetic Copernicus tiles and synthetic zoom-6 sea tiles, monkeypatched in.
- [ ] **Step 2:** Failing tests:
  - `datelineWeight` is exact at 0.0, `STRIP_DEG` and `STRIP_DEG + BLEND_DEG` from 180°;
  - `touchesStrip(178, 179) === false`, and `touchesStrip(178.5, 179.5) === true`;
  - `blendDateline` is within 0.05 m of the fixture;
  - `checkRequest({name:'Taveuni', lat:-16.85, lon:179.95, km:45})` no longer throws.
- [ ] **Step 3:** Run `node --test tests/closeupDateline.test.mjs`. Expected: FAIL.
- [ ] **Step 4:** Implement `dateline.js`, the pieces option, and the bake changes. Run all the viewer tests. Expected: PASS.
- [ ] **Step 5:** Cut the dateline pieces into `out/closeup_pieces/`. Add Taveuni to `compare_closeup_bakes`, run it, and add its row to `docs/closeup-comparison.md`.
- [ ] **Step 6:** Commit.

### Task 12: Upload, deploy, and check in both browsers

**Files:**
- Modify: `scripts/deploy_tiles.py`: an option `--closeup-pieces out/closeup_pieces`, which uploads under `closeup_pieces/` with the same content types and cache headers as the tiles (`application/octet-stream` for `.bin`, `application/json` for `index.json`).
- Modify: `justfile`: `deploy-closeup-pieces`.

- [ ] **Step 1:** Print the pieces' total size, check Cloudflare's current R2 storage price, and show both to the owner. Upload only on the owner's go-ahead (`just deploy-closeup-pieces`).
- [ ] **Step 2:** Deploy the site, also on the owner's go-ahead (`just deploy-site`).
- [ ] **Step 3:** On `https://terragrok.moviesgonebad.com`, in Chrome (the browser pane):
  - make a close-up at Matterhorn and at a 400 km place;
  - record both bake times against the one-minute and 90-second limits;
  - reload, open, delete.
- [ ] **Step 4:** Ask the owner to repeat Step 3 in Firefox, and to report the times.
- [ ] **Step 5:** Close terragrok-hep with the measured times in the reason. File beads for anything over budget. Commit and push.
