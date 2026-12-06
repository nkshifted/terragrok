# Ground at the 180° Line Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read land heights within 1.40625° of 180° from Copernicus DEM 30 m, instead of Terrarium's shifted tiles, so Fiji and every other place on the line are in their true position.

**Architecture:** A new module, `experiments/earth_dateline.py`, answers "elevation and blend weight at these longitudes and latitudes". Inside the strip it reads Copernicus GLO-30 for land and Terrarium zoom 6 for the sea floor. Both elevation readers blend its answer over Terrarium's by the weight. Everything is a function of position, so tiles agree.

**Tech Stack:** Python (numpy, scipy, rasterio, already dependencies), uv, pytest, `just test`.

**Spec:** `docs/superpowers/specs/2026-12-06-dateline-copernicus-design.md` (bead terragrok-0cv)

## Global Constraints

- `STRIP_DEG = 1.40625` (4 × 360 / 1024) and `BLEND_DEG = 0.1`. The weight is 1 where |Δlon from 180°| ≤ STRIP_DEG, falls linearly to 0 at STRIP_DEG + BLEND_DEG, and is 0 beyond.
- Land against sea in the strip: Copernicus height > 0 is land. Otherwise the pixel is sea, with its depth from Terrarium zoom 6.
- A Copernicus tile that does not exist (HTTP 404) is all sea. Any other fetch failure raises.
- Copernicus tiles are cached under `out/earth_cache/copernicus/30m/`. URL: `https://copernicus-dem-30m.s3.amazonaws.com/{name}/{name}.tif`, with `name = Copernicus_DSM_COG_10_{N|S}{lat:02d}_00_{E|W}{lon:03d}_00_DEM`. The tile is named by its south-west corner: lat −18 → `S18`, lon 178 → `E178`, lon −180 → `W180`.
- Every Earth tile is the same world: each pixel's value depends only on its own position. Tile edges agree within 1 m real, apart from terragrok-bmd's river-carving pairs.
- No new dependencies. `just test` passes after every task.
- Never commit `viewer/public/worlds/earth_closeups.json`, `earth_closeup_*` files or generated tiles.
- Until the polar re-bake finishes, verification bakes write to a scratch `worlds_dir` (`bake_tile(..., worlds_dir=...)`), never `viewer/public/worlds/`.

## Review Focus

1. **The x wrap:** grid column 79 (east of 178.6°E) and column 0 (west of 178.6°W) read the same Copernicus tiles at the shared edge. The `W180`/`E179` naming must not break when a window crosses 180°. A test reads one window that spans the line (Task 1).
2. **Small islands survive resampling:** a one-Copernicus-pixel peak does not vanish, and a 5×5-pixel island stays land after the area average (Task 1).
3. **The strip edge:** no step where the weight ramps. A test blends two different flat fields and checks they meet continuously (Task 2).
4. **Tiles far from 180°:** they never call the dateline reader and are byte-for-byte unchanged. A test with a stub reader that raises if called (Task 2).
5. **Open-sea tiles hiding land:** a sea tile in column 79 or 0 that holds Copernicus land gets baked (Task 3).

---

### Task 1: The dateline reader

**Files:**
- Create: `experiments/earth_dateline.py`
- Test: `tests/test_earth_dateline.py`

**Interfaces:**
- Produces:
  - `STRIP_DEG`, `BLEND_DEG`
  - `dateline_weight(lon_deg: np.ndarray) -> np.ndarray`, with values in 0..1
  - `copernicus_name(lat_floor: int, lon_floor: int) -> str`
  - `dateline_elevation(lon_deg: np.ndarray, lat_deg: np.ndarray, footprint_m: float, tile_reader=None, sea_reader=None) -> np.ndarray`
    - `lon_deg` and `lat_deg` are 2-D, the same shape as the output.
    - It returns real metres, with the sea floor negative.
    - `tile_reader(lat_floor, lon_floor) -> (array, rasterio Affine) | None` defaults to the cached fetcher. `sea_reader(lon, lat) -> depths` defaults to Terrarium zoom 6. Tests pass stubs for both.
  - `touches_strip(lon_min: float, lon_max: float) -> bool`, which handles the wrap. Callers use it to skip the work.

- [ ] **Step 1: Write the failing tests:**
  - `dateline_weight`: 180 → 1, −180 → 1, 178.6 → 1 (|Δ| = 1.4 ≤ 1.40625), 178.54375 → 0.5 (halfway down the ramp), 178.49 → 0, and 0 → 0.
  - `copernicus_name(-18, 178) == "Copernicus_DSM_COG_10_S18_00_E178_00_DEM"`, `copernicus_name(-17, -180) == "Copernicus_DSM_COG_10_S17_00_W180_00_DEM"`, and `copernicus_name(51, -179) == "Copernicus_DSM_COG_10_N51_00_W179_00_DEM"`.
  - A synthetic stub tile at (−18, 178), 3600×3600 at 1/3600°, sea 0 everywhere except a 5×5-pixel island at 300 m centred on (−17.5°, 178.5°). `dateline_elevation` on a grid around that point with `footprint_m = 150` gives land (> 0) at the island's centre and sea (< 0, from the stub `sea_reader`) 0.05° away.
  - A missing tile (`tile_reader` returns None): the whole window is the `sea_reader`'s depths.
  - A window spanning 180° (lon 179.9 … −179.9) reads tiles (lat, 179) and (lat, −180) and is continuous across the line: a stub with one sloping plane across both tiles gives a monotonic row.
  - Same world: two overlapping windows give identical values on their shared positions.
  - `touches_strip(170, 175)` is False, `touches_strip(178, 179)` is True, `touches_strip(179.5, -179.5)` (wrapped) is True, and `touches_strip(-175, -170)` is False.
- [ ] **Step 2:** Run `uv run --with pytest pytest tests/test_earth_dateline.py -v`. Expect FAIL (no module).
- [ ] **Step 3:** Implement.
  - Fetch with `earth_bake._fetch` (or the same retry pattern). Treat a 404 as missing and cache that fact (for example an empty marker file), so open ocean is not fetched again.
  - Read GeoTIFFs with `rasterio`. GLO-30 tiles above 50° have fewer columns: use each tile's own transform, never a fixed size.
  - Area-average to the footprint before sampling, so islands are kept, not aliased.
  - The default `sea_reader` reads Terrarium zoom 6 through the existing tile cache path pattern (`out/earth_cache/terrarium/6/…`, fetched if absent).
- [ ] **Step 4:** Run the same command. Expect PASS. Then run `just test`.
- [ ] **Step 5:** Commit, with `(terragrok-0cv)` in the subject and the co-author line.

### Task 2: Both elevation readers use it

**Files:**
- Modify: `experiments/earth_bake.py` (`read_elevation`, around line 314)
- Modify: `experiments/earth_closeup.py` (`read_elevation`, around line 86)
- Test: `tests/test_earth_dateline.py` (add)

**Interfaces:**
- Consumes: `dateline_weight`, `dateline_elevation`, `touches_strip` (Task 1).
- Produces: unchanged signatures. Inside the strip, `out = w × dateline + (1 − w) × terrarium`, computed only when `touches_strip` is true for the tile's longitudes.

- [ ] **Step 1: Write the failing tests** (stub the Terrarium mosaic and the dateline reader; inject them with monkeypatch):
  - A tile far from 180° (gi = 40): the dateline reader is never called (the stub raises if it is), and the output equals today's.
  - A tile in the strip (gi = 79): pixels with weight 1 equal the dateline stub's value, and pixels with weight 0 equal Terrarium's.
  - Ramp continuity: with a flat Terrarium at 100 m and a flat dateline at 200 m, along a row across the ramp the values go from 200 to 100. No adjacent step exceeds (100 m × the ramp's share per pixel) + 1e-6.
  - Close-up: the same far-from-180° check for `earth_closeup.read_elevation`.
- [ ] **Step 2:** Run the new tests. Expect FAIL.
- [ ] **Step 3:** Implement.
  - `footprint_m` is the tile's real metres per pixel at its latitude: `equator_m_per_px(n) × cos(lat)` in the bake, and the close-up's `real_m_per_px`.
  - Blend after Terrarium's own pit-fill and smoothing (on the final sampled array), so those steps do not see the shifted data near 180°.
- [ ] **Step 4:** Run `just test`. Expect everything to pass.
- [ ] **Step 5:** Verify on real data without touching the live tiles. Bake `earth_x79_y44` and `earth_x00_y44` into a scratch `worlds_dir` (a short script calling `bake_tile(79, 44, worlds_dir=…)` and `bake_tile(0, 44, worlds_dir=…)`). Check:
  - Taveuni (about 16.85°S 179.95°W … 180°) is land, and Kadavu (19.05°S 178.2°E) appears once.
  - The shared x wrap edge (x79's last column against x00's first) differs by at most 1 m real.
  - Render each tile's heights to a PNG in `out/fiji_seams/` and look for no vertical cuts every 160 px.
- [ ] **Step 6:** Commit.

### Task 3: Re-bake the tiles beside 180° and check

**Files:** none (generated tiles are gitignored). Starts only after the polar relief re-bake (`out/earth_bake_logs/upgrade_bake9.log` ends with `ALL DONE`) and its 22-tile Ellesmere follow-up have finished.

- [ ] **Step 1:** List the targets:
  - every existing tile in grid columns 79 and 0;
  - every tile in those columns listed in `out/earth_cache/sea_tiles.json` whose padded window holds any Copernicus land (above 0). Check with `dateline_elevation` at a coarse footprint.
- [ ] **Step 2:** Force re-bake them with `uv run --extra diffusion python experiments/earth_bake.py --tile GI,GJ --force`, logged to `out/earth_bake_logs/dateline_bake.log`. Expect no `FAILED` lines.
- [ ] **Step 3:** Run the edge check over every pair involving those tiles (1 m real; terragrok-bmd's river pairs excepted). Rebuild the overview (`--overview`). Take screenshots at Fiji (`?world=earth_x79_y44&at=-17.8,178.0&view=iso`, zoomed out) and at the Aleutians near 180° (about 51.8°N 179.5°E), saved in `out/fiji_seams/`: no straight cuts.
- [ ] **Step 4:** Add the Copernicus DEM attribution to terragrok-ajl's description: "© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved". Close terragrok-0cv, then push.
