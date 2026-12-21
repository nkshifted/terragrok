# Polar Maps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two polar tile maps (north, south), an automatic switch between them and the Mercator map at 83°, a flag at each pole, and a globe that shows both caps, so the explorer can travel to 90°N and 90°S.

**Architecture:** A polar stereographic grid per pole, scale-matched to Mercator at 83°, defined once in Python (`experiments/earth_polar.py`) and once in JS (`viewer/src/earthFrame.js`) with tests pinning the same numbers. The map bake is refactored around a `TileFrame` (where each pixel is on Earth) so one bake serves Mercator and polar tiles; the Mercator bake stays byte-identical. The explorer reads positions through frames, streams either grid, and swaps frames in place at the switch latitude.

**Tech Stack:** Python 3.12 (numpy, scipy, rasterio; `uv run`), three.js viewer (plain ES modules, `node --test`).

**Spec:** `docs/superpowers/specs/2026-12-20-polar-maps-design.md`

## Global Constraints

- Repo is public: no account id, token, key, email, name or home-folder path in committed files.
- Mercator tiles must bake byte-identically to today (`earth_x*` height/masks/climate/rivers/lakes/json).
- Close-ups are unchanged except their refusal message beyond 85°; `compare_closeup_bakes.py` stays green (28 passed, 0 differed, 3 allowed refusals).
- Polar stereographic on the sphere R = 40,075,017 / 2π m, one map per pole; scale matched to Mercator at **83.0°**: Mercator ground metres per world unit at 83° = 12.718531… and polar projected metres per world unit `PROJ_M_PER_UNIT = mercM(83)·2/(1+sin 83°)` = 12.766110….
- Polar grid: **35 × 35** tiles of 4800 world units and 2048 px (node-registered, like Mercator); the pole is the centre of tile (17, 17). Ids `earth_n_xII_yJJ` / `earth_s_xII_yJJ` (two digits each).
- Orientation: at longitude 0 a polar map is oriented like Mercator (east = +x, north = −z). North map: `x = r·sin λ, z = r·cos λ`; south map: `x = r·sin λ, z = −r·cos λ`, with r in world units from the pole.
- Switch: Mercator → polar when |lat| > 83.05°; polar → Mercator when |lat| < 82.95°.
- Only tiles with land are baked, plus the pole tile always; a pole tile with no land is written as flat sea at −55 world metres (the explorer's ocean-tile depth).
- Manifest: `earth_manifest.json` gains `"polar": {"n": {"grid": 35, "tiles": [[i, j], …]}, "s": {…}}`. Overviews: `earth_overview_n.jpg`, `earth_overview_s.jpg` (1024 px, stereographic, to 84°).
- Keep ≥ 15 GB free while baking. R2 uploads and site deploys need the user's go-ahead.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; stage files by path.

## Review Focus

1. Lingering at the switch: moving back and forth within ±0.04° of 83° must not swap maps again after the first swap (Task 7 test).
2. Switching at any longitude, including ±180 and 0 and 90: position and heading round-trip through Mercator → polar → Mercator (Task 6 test).
3. Standing exactly at the pole (x = z = 0): latitude 90, no NaN anywhere (lon, compass, scale bar, readout) (Task 6 and Task 8 tests).
4. Ground at the switch: a Mercator tile and the polar tile covering the same Antarctic place at 83°S agree in height within resampling (Task 4 test).
5. "Go to" a place beyond 83° (e.g. `-90, 0`, `89.5, 45`) opens the polar map there instead of saying "open sea" (Task 6 test).

---

### Task 1: Polar grid maths in Python

**Files:**
- Create: `experiments/earth_polar.py`
- Test: `tests/test_earth_polar.py`

**Interfaces:**
- Produces (all in `earth_polar`):
  - `POLAR_GRID = 35`, `POLE_TILE = 17`, `SWITCH_LAT_DEG = 83.0`, `SWITCH_MARGIN_DEG = 0.05`, `PROJ_M_PER_UNIT: float`
  - `lonlat_to_xz(pole: str, lon, lat) -> (x, z)` world units from the pole (numpy arrays or floats; `pole` is `"n"` or `"s"`)
  - `xz_to_lonlat(pole: str, x, z) -> (lon, lat)`; at x = z = 0 returns lon 0.0, lat ±90
  - `ground_m_per_unit(lat) -> float | ndarray` (true ground metres per world unit on a polar map)
  - `tile_id(pole, i, j) -> str`; `tile_at(pole, lon, lat) -> (i, j)` (may fall outside 0..34)
  - `node_xz(i_or_j: int, k: float, n: int = 2048) -> float` world coordinate of sample k along one axis, pole-relative
  - `north_angle(pole, x, z) -> float` radians: the angle from the map's −z axis to true north at that point (0 at lon 0)

- [ ] **Step 1: Write the failing tests** in `tests/test_earth_polar.py`:
  - `test_scale_matches_mercator_at_83`: `ground_m_per_unit(83.0) == pytest.approx(C*cos(83°)/(80*4800), rel=1e-12)`.
  - `test_round_trip`: for lat in (83.0, 85.0, 89.0, 89.999) × lon in (−180, −90, 0, 45, 179.999), both poles (lat negated for "s"), `xz_to_lonlat(lonlat_to_xz(...))` returns the same lat (1e-9) and lon (1e-7, modulo 360).
  - `test_pole_is_centre_of_middle_tile`: `tile_at("n", 0, 90) == (17, 17)` and `xz_to_lonlat("s", 0, 0) == (0.0, -90.0)`.
  - `test_orientation_at_lon_0_matches_mercator`: moving east at lon 0 increases x; moving north decreases z, for both poles.
  - `test_grid_reaches_past_the_switch_by_the_far_ring`: radius in tiles at 82.95° (≈ 12.82) + 3 + 0.5 ≤ 17.5.
  - `test_tile_id`: `tile_id("s", 3, 17) == "earth_s_x03_y17"`.
  - `test_north_angle`: 0 at lon 0, ±π/2 at lon ±90 (sign per the orientation above), finite at the pole.
- [ ] **Step 2: Run** `uv run --with pytest pytest tests/test_earth_polar.py -q` — expect failures (module missing).
- [ ] **Step 3: Implement** `experiments/earth_polar.py` (spherical stereographic, ρ = 2R·tan(π/4 − |φ|/2), r = ρ / PROJ_M_PER_UNIT; ground m/unit = PROJ_M_PER_UNIT·(1 + sin|φ|)/2). No numpy-only calls that break on plain floats.
- [ ] **Step 4: Run** the tests — expect PASS.
- [ ] **Step 5: Commit** `experiments/earth_polar.py tests/test_earth_polar.py` — "Polar maps: the polar grid (terragrok-3mb)".

### Task 2: Ground averaging across the pole

**Files:**
- Modify: `experiments/earth_dateline.py` (`half_lon_deg`, `box_floors`, `box_mean`)
- Test: `tests/test_earth_dateline.py`

**Interfaces:**
- Consumes: nothing new. Produces: `box_mean` correct for any latitude up to ±90.

- [ ] **Step 1: Write the failing tests:**
  - `test_box_mean_unchanged_below_85_1`: for 2,000 seeded random positions with |lat| ≤ 85.1 and footprints 20–2,000 m, with `det` True and False, the result is bit-identical to the current implementation (copy today's `box_mean`/`half_lon_deg`/`box_floors` into the test module as `_old_*` reference).
  - `test_box_mean_at_the_pole`: with a synthetic reader returning a constant field of 7.0 on every floor, `box_mean` at lat ±90, ±89.9999 and ±89.99 with footprint 30 m returns 7.0 (finite), and the floors asked never include latitudes outside −90..89 nor more than 360 longitude floors.
  - `test_box_mean_near_pole_averages_the_cap`: with a reader whose value is the floor's longitude, a box at lat 89.99999 averages roughly the mean over all longitudes (|result| < 10).
- [ ] **Step 2: Run** `uv run --with pytest pytest tests/test_earth_dateline.py -q` — expect the pole tests to fail.
- [ ] **Step 3: Implement:** cap the longitude half-width at 180° and clip the box's latitudes to −90..90 when it reaches past a pole; for |lat| ≤ 85.1 every arithmetic step stays as it is (same operations, same order) so close-up parity holds.
- [ ] **Step 4: Run** the dateline tests, the whole Python suite (`uv run --with pytest pytest tests/ -q`) and `uv run --extra diffusion python experiments/compare_closeup_bakes.py` — expect all green and 28/0/3.
- [ ] **Step 5: Commit** — "Polar maps: ground averaging works across the pole (terragrok-3mb)".

### Task 3: TileFrame refactor of the map bake (Mercator stays byte-identical)

**Files:**
- Create: `experiments/earth_frame.py`
- Modify: `experiments/earth_bake.py` (`read_ground`, `read_climate`, `bake_tile`), `experiments/earth_hydro.py` (`real_lakes`, `network_rivers`, `_tile_bounds`, `_to_px` callers), `experiments/earth_ice.py` (a per-pixel relief helper if needed)
- Test: `tests/test_earth_frame.py`

**Interfaces:**
- Produces (`earth_frame`):
  - `class TileFrame` (protocol) with: `id: str`; `lonlat(n: int, margin: int) -> (lon2d, lat2d)` of the padded samples (float64, shape (n+2m, n+2m), rows top→bottom); `footprint_m(n, lat2d) -> ndarray`; `bounds(n, margin) -> (west, south, east, north)` (a tile containing a pole returns the full longitude range and ±90); `to_px(lonlat: ndarray, n, margin) -> ndarray (k, 2)`; `detail_origin_px(n, margin) -> (float, float)`; `climate_key: str` (cache file stem).
  - `MercatorFrame(gi: int, gj: int)` reproducing today's arithmetic exactly (separable axes, `node_merc`, the 180° short-way-round in `to_px`, `_tile_bounds`).
  - `bake_tile(frame: TileFrame, n=TILE_PX, worlds_dir=...) -> dict`; `bake_tile(gi, gj)` callers in `earth_bake.py` pass `MercatorFrame(gi, gj)`.
  - `real_lakes(elev, frame, n, margin, …)` and `network_rivers(elev, lake_pad, level_pad, frame, n, margin, …)`: `frame` replaces `gi, gj`.
- Ice and relief go through positions: `earth_ice.ice_at_lonlat(lon2d, lat2d)` and `relief_factor(lat2d, cover, V_SCALE)`; for Mercator these must give the same bits as `ice_at(u, v)` / `relief_grid(v, …)` today (if they do not, MercatorFrame keeps the old calls).

- [ ] **Step 1: Write the failing tests** in `tests/test_earth_frame.py`: `MercatorFrame(38, 27).lonlat(64, 8)` equals today's `merc_to_lonlat(node_merc(…))` grids exactly; `bounds` equals `earth_hydro._tile_bounds` for (0, 40), (79, 40), (38, 27); `to_px` equals `_to_px` for points across 180°.
- [ ] **Step 2: Run** them — expect failure (module missing).
- [ ] **Step 3: Implement** `earth_frame.py` and move `earth_bake` / `earth_hydro` onto frames. Keep the meta keys of Mercator tiles exactly as today.
- [ ] **Step 4: Byte-identical check.** Before the refactor (at the task's BASE) bake into a scratch folder: `earth_x38_y27` (47.6°N, rivers), `earth_x00_y40` (180° join), `earth_x31_y10` or another Greenland ice tile, and one Antarctic tile (e.g. `earth_x40_y75`); after it, bake the same four and `cmp` every file. Run the whole Python suite. Expected: all files identical; suite green.
- [ ] **Step 5: Commit** — "Map bake: tiles bake through a TileFrame; Mercator output unchanged (terragrok-3mb)".

### Task 4: Polar tiles, manifest and overviews

**Files:**
- Modify: `experiments/earth_frame.py` (add `PolarFrame`), `experiments/earth_bake.py` (CLI, manifest, overviews)
- Test: `tests/test_earth_frame.py`, `tests/test_earth_bake_polar.py`

**Interfaces:**
- Consumes: Task 1 `earth_polar.*`, Task 2 `box_mean`, Task 3 `TileFrame`, `bake_tile`.
- Produces:
  - `PolarFrame(pole: str, i: int, j: int)`; its tiles' meta: `"earth": {"polar": pole, "grid": 35, "pi": i, "pj": j, "projMPerUnit": PROJ_M_PER_UNIT, "bake": BAKE_VERSION, "latDeg", "lonDeg", "vScale", "relief", "realMetresPerPx"}` (no `gi`/`gj`).
  - CLI: `uv run --extra diffusion python experiments/earth_bake.py --polar n|s [--force] [--min-free-gb 15]` bakes every land tile of that grid plus the pole tile, then rewrites the manifest's `polar` key and the pole's overview.
  - `write_polar_overview(pole, worlds_dir, size=1024) -> Path` writing `earth_overview_<pole>.jpg`: stereographic square from the pole out to 84°, same colouring as `write_overview`.

- [ ] **Step 1: Write the failing tests:**
  - `test_polar_frame_lonlat`: `PolarFrame("s", 17, 17).lonlat(65, 4)` has lat −90 at the centre sample (32, 32) and every lat ≤ −89.
  - `test_polar_neighbours_share_edges`: the last column of tile (10, 12) equals the first column of tile (11, 12) in lon/lat to 1e-12.
  - `test_polar_bounds_cover_the_pole`: bounds of the pole tile are (−180, lat_min, 180, 90) for north.
  - `test_pole_tile_without_land_is_flat_sea` (in `test_earth_bake_polar.py`, with a stubbed ground reader returning all sea): baked heights all −55, rivers and lakes empty.
  - `test_heights_agree_at_the_switch` (marked to skip without the local ground sets, like the existing source tests): bake at n = 129 the Mercator tile and the polar tile that both cover (lon 40, lat −83); sample both at 50 shared positions near that point by bilinear interpolation; median absolute difference ≤ 0.5 world units and 95th percentile ≤ 2.
- [ ] **Step 2: Run** them — expect failures.
- [ ] **Step 3: Implement** `PolarFrame` (per-pixel lon/lat from `node_xz` and `xz_to_lonlat`; footprint `ground_m_per_unit(lat)·4800/(n−1)`; `to_px` by `lonlat_to_xz`; climate read per pixel, rows above CHELSA's top take its top row), the pole-tile rule, the CLI, the manifest key and `write_polar_overview`.
- [ ] **Step 4: Run** the new tests and the whole suite; bake the north grid for real (`--polar n`, a few dozen tiles) and check `earth_n_x17_y17.json` exists with `"polar": "n"`.
- [ ] **Step 5: Commit** — "Map bake: polar tiles, their manifest and overviews (terragrok-3mb)".

### Task 5: Bake both polar grids (controller)

Not code. In the main checkout's `viewer/public/worlds` (where the Mercator tiles live), run `--polar n` then `--polar s` in the background with logs under `out/earth_bake_logs/`, checking ≥ 15 GB free first. Expected: about 1,100 south tiles and a few dozen north, the manifest's `polar` key filled, two overview images. Record counts and the median seconds per tile in the ledger. Nothing is uploaded.

### Task 6: Frames in the explorer (positions, streaming, readouts)

**Files:**
- Create: `viewer/src/earthFrame.js`
- Modify: `viewer/src/main.js` (`explorerLatLon`, `worldXZAt`, `goToLatLon`, the "← Earth" link), `viewer/src/tileStream.js` (Earth grid of either kind), `viewer/src/scaleBar.js` (`groundMetresPerUnit`), `viewer/src/earthGrid.js` (`formatLatLon*` at the pole); the name layers and zone label follow automatically, since they read positions through `worldXZAt` / `explorerLatLon`
- Test: `viewer/tests/earthFrame.test.mjs`, `viewer/tests/scaleBar.test.mjs`, `viewer/tests/earthGrid.test.mjs`

**Interfaces:**
- Consumes: the constants and formulas of Task 1 (same names in camelCase: `POLAR_GRID`, `POLE_TILE`, `SWITCH_LAT_DEG`, `SWITCH_MARGIN_DEG`, `PROJ_M_PER_UNIT`).
- Produces (`earthFrame.js`):
  - `frameOf(meta) -> Frame | null` where `Frame` has `toLatLon(x, z) -> {lat, lon}`, `toXZ(lat, lon) -> {x, z}` (home-tile-relative world coordinates, the same convention `explorerLatLon`/`worldXZAt` use today), `northAngle(x, z) -> radians`, `groundMPerUnit(lat) -> number`, `kind: 'merc' | 'n' | 's'`.
  - `earthTileFor(lat, lon) -> {id, kind, i, j}`: polar ids for |lat| > 83.0, Mercator otherwise.
  - `polarTileId(pole, i, j)`, `polarLonLatToXZ(pole, lon, lat)`, `polarXZToLonLat(pole, x, z)` (pole-relative).
- `tileStream`: an Earth home with `meta.earth.polar` streams neighbours by `(pi + qi, pj + qj)` within 0..34 with no east-west wrap, ids `earth_<pole>_xII_yJJ`, baked set from the manifest's `polar[pole].tiles`; unbaked are ocean tiles as today.

- [ ] **Step 1: Write the failing tests:**
  - `earthFrame.test.mjs`: the same numeric cases as `tests/test_earth_polar.py` (scale at 83°, round trips, pole at tile (17,17), orientation at lon 0); `frameOf(merc meta).toLatLon` equals today's `explorerLatLon` formula for (38, 27) at several points; Mercator→polar→Mercator round trip of a place and a heading at lon −180, −179.99, 0, 90, 179.99 and lat ±83.0 (Review Focus 2); `toLatLon(0, 0)` on the pole tile is lat ±90 with finite lon (Review Focus 3); `earthTileFor(-90, 0).id === 'earth_s_x17_y17'` and `earthTileFor(89.5, 45)` is a north id (Review Focus 5).
  - `scaleBar.test.mjs`: `groundMetresPerUnit(polar meta, 83)` equals the Mercator value at 83° to 1e-9; finite at 90.
  - `earthGrid.test.mjs`: `formatLatLon(-90, 123)` is `"90°S"` (no longitude); within 5 m of the pole likewise.
- [ ] **Step 2: Run** `cd viewer && node --test "tests/*.test.mjs"` — expect the new tests to fail.
- [ ] **Step 3: Implement** `earthFrame.js`; route `explorerLatLon`, `worldXZAt`, `goToLatLon`, the "← Earth" link and `kmPerUnit` through `frameOf`; teach `tileStream` the polar grid.
- [ ] **Step 4: Run** the viewer tests — expect all green.
- [ ] **Step 5: Commit** — "Explorer: positions and streaming on the polar maps (terragrok-3mb)".

### Task 7: The automatic switch

**Files:**
- Create: `viewer/src/mapSwitch.js`
- Modify: `viewer/src/main.js` (frame loop, a world-swap path that does not show the loading screen or release the vehicle, compass)
- Test: `viewer/tests/mapSwitch.test.mjs`

**Interfaces:**
- Consumes: Task 6 `frameOf`, `earthTileFor`, polar conversions.
- Produces: `switchTarget(meta, x, z, yaw) -> null | {worldId, x, z, yaw}`: null unless the player is past the switch (Mercator: |lat| > 83.05; polar: |lat| < 82.95); otherwise the other map's home tile, the same place in its coordinates, and the yaw rotated so the true heading is unchanged. `trueNorthYaw(meta, x, z) -> radians` for the compass.

- [ ] **Step 1: Write the failing tests:** `switchTarget` is null at 83.04 on Mercator and at 82.96 on polar; at 83.06 on Mercator it returns a polar target whose `frameOf(...).toLatLon` matches the start to 1e-7°, and switching that target back at 82.94 returns to the start's lat/lon and yaw (mod 2π) to 1e-9; a sequence of positions oscillating within 83 ± 0.04 after one switch yields no further switch (Review Focus 1); `trueNorthYaw` on a polar map equals the Mercator one at the same place across the switch.
- [ ] **Step 2: Run** — expect failure.
- [ ] **Step 3: Implement** `mapSwitch.js`; in the frame loop, when `switchTarget` is non-null, preload the target's tiles, then swap the world in place (meta, tile stream home, atlas) and move the player, camera, vehicle and their velocities to the target coordinates and yaw, without the loading screen and without releasing the vehicle. The compass shows `trueNorthYaw`; within 5 m of a pole it shows "90°" in place of N.
- [ ] **Step 4: Verify** with viewer tests green, then in the browser preview with locally baked tiles (serve the main checkout's worlds, or symlink them): sail a boat north from north of Greenland across 83°N and back; drive south across 83°S in Antarctica. Expect no loading screen, no jump in the ground, the boat kept, the compass steady. Screenshot before and after the switch.
- [ ] **Step 5: Commit** — "Explorer: switch to and from the polar maps automatically at 83° (terragrok-3mb)".

### Task 8: The poles, and close-ups stop at 85°

**Files:**
- Create: `viewer/src/poleMarker.js`
- Modify: `viewer/src/main.js` (place the marker), `viewer/src/closeupBake/bake.js` (`checkRequest` message), `experiments/earth_closeup.py` (same message)
- Test: `viewer/tests/poleMarker.test.mjs`, `viewer/tests/closeupBake.test.mjs`, `tests/` close-up request test

**Interfaces:**
- Produces: `createPoleMarker(pole: 'n'|'s') -> THREE.Group` (a flagpole with a flag and a sign "North Pole · 90°N" / "South Pole · 90°S"; north stands on a floating buoy); `poleMarkerPlacement(meta) -> null | {x, z, onWater: boolean}` (the pole's position in home-tile coordinates when the pole tile is in the world).

- [ ] **Step 1: Write the failing tests:** `poleMarkerPlacement` is null on Mercator, `{x: 0, z: 0, …}` on the pole tile, offset by whole tiles from a neighbour; north is `onWater: true`; `checkRequest({lat: 86, …})` throws "close-ups stop at 85°" (and the Python check raises the same text).
- [ ] **Step 2: Run** — expect failure.
- [ ] **Step 3: Implement** the marker (built from three.js primitives, no new assets) and its placement (ground height at the pole in the south; sea surface, bobbing gently, in the north); the refusal text in both languages.
- [ ] **Step 4: Run** viewer and Python tests and `compare_closeup_bakes.py` (28/0/3); in the preview, open `?world=earth_s_x17_y17` and screenshot the flag with the readout "90°S".
- [ ] **Step 5: Commit** — "Poles: a flag at 90°N and 90°S; close-ups stop at 85° (terragrok-3mb)".

### Task 9: The globe shows both caps

**Files:**
- Modify: `viewer/src/earthPicker.js` (shader, tipping clamp, pick)
- Test: `viewer/tests/earthPicker.test.mjs` (pure helpers only)

**Interfaces:**
- Consumes: `earth_overview_n.jpg`, `earth_overview_s.jpg`, the manifest's `polar` key, Task 6 `earthTileFor`.
- Produces: `capUV(pole, lat, lon) -> {u, v}` (pure; the overview image's coordinates); the globe tips to ±90°; a click with |lat| > 83° opens the polar tile `earthTileFor` gives when it is baked (else "open sea", as today).

- [ ] **Step 1: Write the failing tests:** `capUV('n', 90, any)` is (0.5, 0.5); `capUV('s', -84, 0)` lies on the image's edge circle; the latitude clamp in the drag handler allows 90.
- [ ] **Step 2: Run** — expect failure.
- [ ] **Step 3: Implement:** the shader samples the cap texture for |lat| > 85° and blends from 84.5° to 85.5° with the Mercator map so no seam shows; remove the ±85 clamps; picking routes through `earthTileFor`; hover outlines inside a cap are not drawn.
- [ ] **Step 4: Verify** viewer tests green and, in the preview, tip the globe to look straight down at each pole and screenshot both; click the South Pole and land on `earth_s_x17_y17`.
- [ ] **Step 5: Commit** — "Globe: both polar caps, and clicking one opens the polar map (terragrok-3mb)".

### Task 10: Deploy includes the polar tiles

**Files:**
- Modify: `scripts/deploy_tiles.py`
- Test: `tests/test_deploy_tiles.py`

- [ ] **Step 1: Write the failing test:** the worlds file selection includes `earth_n_x17_y17.json`, `earth_s_x03_y04.height.u16z`, `earth_overview_n.jpg`, `earth_overview_s.jpg`, and the sync includes match them with the right content types (json, octet-stream, image/jpeg).
- [ ] **Step 2: Run** `uv run --with pytest pytest tests/test_deploy_tiles.py -q` — expect failure.
- [ ] **Step 3: Implement** the prefixes `earth_n_`, `earth_s_` and the two overview names alongside `earth_x` / `earth_overview.jpg`.
- [ ] **Step 4: Run** the deploy tests and the whole suite; run the deploy with `--dry-run` against the main checkout's worlds and check the polar files are listed.
- [ ] **Step 5: Commit** — "Deploy: polar tiles and overviews go up with the map (terragrok-3mb)". The real upload and the site deploy wait for the user's go-ahead.
