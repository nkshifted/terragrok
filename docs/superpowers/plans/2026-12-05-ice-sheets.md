# Ice Sheets and Ice Shelves on Earth Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bake Greenland and Antarctica at BedMachine's ice surface, with their ice shelves and coasts, store a per-pixel ice class in each Earth tile, and draw ice in the explorer with the approved look.

**Architecture:** A new `experiments/earth_ice.py` holds the planet's ice answer: BedMachine converted once to a compact cache and read by position alone, like `earth_ocean.dry_weight`. A pure function, `apply_ice`, turns that answer into heights and land, and both the tile bake and the close-up bake call it. The ice class goes in the climate raster's fourth channel. A shared GLSL snippet, `viewer/src/iceShading.js`, draws it in the terrain and grass shaders.

**Tech Stack:** Python 3 (numpy, scipy, h5py and rasterio, all already dependencies), pytest; three.js / GLSL, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-05-ice-sheets-design.md`. Read it first. The look comes from the uncommitted spike in `viewer/src/terrainShader.js` (the blocks marked `SPIKE (terragrok-nsc)`). Keep that working copy; Task 7 moves it.

## Global Constraints

- Every Earth tile must be the same world: no per-tile statistic and no tile-local decision about ice. Tile edges agree to within 1 m planet-wide.
- Anything that looks at a neighbourhood runs on source pixels or padded ground, before the crop.
- "Is this sea?" keeps one rule (`underSea` / `NOT_SEA_MASK`). Ice is baked above sea level, so no new rule is added.
- Climate alpha on disk: `255` = no BedMachine coverage; `254 - round(254 * ice)` = covered, with ice fraction `ice`.
- `BAKE_VERSION` goes from 7 to 8. `--upgrade` re-bakes only tiles whose padded ground touches BedMachine coverage, and marks the rest.
- Generated planets and demo worlds must look exactly as before. The new shader paths run only when `uEarthIce == 1` (Earth tiles and close-ups).
- Earth's mountain snow (`alpineSnow`) is unchanged.
- No new Python or npm dependencies.
- BedMachine is never fetched by code. The user downloads it (NASA Earthdata login) into `out/earth_cache/bedmachine/`.
- `just test` passes after every task.

## Review Focus

1. **A tile crossed by the edge of BedMachine's grid or coverage** (the Greenland grid's rectangle where it crosses Canadian islands): heights and colour must fade, with no step. Test: `test_apply_ice_cover_ramp_has_no_step` (Task 2).
2. **Antarctic tiles at the 180 degree join:** `ice_at` at u = 0 and u = 1 must agree. Test: `test_ice_at_wraps_at_the_join` (Task 1).
3. **BedMachine fill values / NaN in `surface` or `bed`:** must give finite heights, never NaN, and count as no ice data there. Test: `test_nan_surface_is_no_data` (Task 1).
4. **Ice whose surface rounds to 0 m or below** (thin floating ice at the front): must not be baked as sea. Test: `test_ice_never_below_sea` (Task 2).
5. **A tile still at bake 7 (alpha 255) drawn beside a bake-8 tile:** 255 decodes as "not covered" and 254 as "covered, no ice". Neither is read as ice or as a ghost. Test: `iceCoverFromAlpha` table in `viewer/tests/iceShading.test.mjs` (Task 3).

---

### Task 0: Get BedMachine (the user) — DONE 2026-12-05

The user downloaded both files. Checked on 2026-12-05:

- `out/earth_cache/bedmachine/BedMachineGreenland-v7.nc`: 150 m, EPSG:3413, `y` descending. Mask 0 ocean, 1 ice-free land, 2 grounded ice, 3 floating ice; there is **no class 4**. Ellesmere Island is mapped (80N 80W is grounded ice). Baffin, Iceland and Svalbard are outside the grid. `bed` has `_FillValue -9999`; `surface` has none.
- `out/earth_cache/bedmachine/NSIDC-0756_BedMachineAntarctica_19700101-20191001_V04.1.nc` (v4): 500 m, EPSG:3031, 13333 x 13333, `y` descending. Mask 0-3 as above, 4 = Lake Vostok. `surface` and `bed` have `_FillValue -9999`.
- Both: heights above the EIGEN-6C4 geoid, which is close enough to the elevation source's datum. Licence attribute: "No restrictions on access or use". Both also carry an `rgi` mask (RGI v7.0 glacier outlines), which is useful for the later glacier step.
- Spot checks: 67.498N 40.753W is grounded, surface 2452 m (the trench is not in BedMachine). 69.25N 50.7W is ice-free land, 368 m. 82.14N 58.86W is ocean, bed -102 m.

The steps below are kept as a record.

- [ ] **Step 1:** Ask the user to download, with their NASA Earthdata login, into `out/earth_cache/bedmachine/`:
  - BedMachine Greenland (NSIDC IDBMG4)
  - BedMachine Antarctica (NSIDC-0756)
  Also ask them to note the licence and citation shown on each NSIDC page, for the spec's "Open before shipping".
- [ ] **Step 2:** Check the files and record what Task 1 assumes:

```bash
uv run python -c "import h5py,sys; [print(f, {k:(h5py.File(f)[k].shape, dict(h5py.File(f)[k].attrs)) for k in ('x','y','mask','surface','bed')}) for f in sys.argv[1:]]" out/earth_cache/bedmachine/*.nc
```

Expected: `x`, `y` (1-D, metres), and `mask`, `surface`, `bed` (2-D, `y` by `x`). Mask values: Greenland 0 ocean, 1 ice-free land, 2 grounded ice, 3 floating ice, 4 non-Greenland land; Antarctica 0 ocean, 1 ice-free land, 2 grounded ice, 3 floating ice, 4 Lake Vostok. Confirm from the attributes, and from the vertical datum (geoid, expected). If anything differs, correct the constants in Task 1 before writing them.

---

### Task 1: The planet's ice answer, read by position

**Files:**
- Create: `experiments/earth_ice.py`
- Test: `tests/test_earth_ice.py`

**Interfaces:**
- Produces:
  - `@dataclass(frozen=True) class IceGrid: crs: str; x0: float; y0: float; dx: float; dy: float; mask: np.ndarray (uint8, rows x cols); surface: np.ndarray (float32, m, NaN = none); bed: np.ndarray (float32, m, NaN = none)`. Sample `(r, c)` sits at `(x0 + c*dx, y0 + r*dy)`; `dy` may be negative.
  - `@dataclass class IceSample: cover, ice, floating, ocean, surface_m, bed_m` (float32 arrays of one shape). `cover` 0..1 is how far BedMachine speaks for the point: inside a grid, with a finite surface. `ice`, `floating` and `ocean` are 0..1 fractions, already multiplied by `cover`. `surface_m` and `bed_m` are finite wherever `cover > 0`.
  - `MASK_OCEAN = 0, MASK_FREE_LAND = 1, MASK_GROUNDED = 2, MASK_FLOATING = 3, MASK_VOSTOK = 4` (4 appears only in Antarctica and counts as grounded ice). Values of `-9999` in `surface` or `bed` are no data (NaN).
  - `sample_grid(grid: IceGrid, lon: np.ndarray, lat: np.ndarray) -> IceSample` (pure; tests use synthetic grids).
  - `ice_at_lonlat(lon: np.ndarray, lat: np.ndarray, grids: list[IceGrid] | None = None) -> IceSample | None`: combines both sheets. `None` when no point has `cover > 0`. `grids=None` loads the cache.
  - `ice_at(u: np.ndarray, v: np.ndarray, grids=None) -> IceSample | None`: the same signature shape as `earth_ocean.dry_weight`. `u` are columns and `v` rows (Mercator 0..1), and the result is `len(v) x len(u)`.
  - `load_grids() -> list[IceGrid]`: builds `out/earth_cache/ice/bedmachine_v1.npz` on first use from the two files named in Task 0 (match them with `BedMachineGreenland-*.nc` and `*BedMachineAntarctica*.nc`). Fails with a message naming the two files, the NSIDC dataset ids and the folder when they are missing.
  - `ice_tiles(grids=None, margin_px: int = MARGIN_PX) -> np.ndarray` (GRID x GRID bool `[gj, gi]`): does a tile's padded ground touch `cover > 0`.

- [ ] **Step 1: Write the failing tests** in `tests/test_earth_ice.py` with a synthetic `IceGrid` in EPSG:3413 (a 6x6 block: ocean in column 0, free land in column 1, grounded ice in 2-4 with `surface` 2500 m, floating in column 5 with `surface` 30 m):

```python
def test_sample_inside_cell_is_bilinear():          # midway between free land (1) and grounded (2): ice == 0.5, cover == 1
def test_outside_grid_is_not_covered():             # cover == 0 and ice == 0 beyond the grid
def test_fill_value_is_no_data():                  # a -9999 surface cell gives cover 0 there
def test_vostok_is_grounded_ice():                  # mask 4 in EPSG:3031 gives ice == 1
def test_nan_surface_is_no_data():                  # a NaN surface cell gives cover 0 there and finite surface_m everywhere
def test_ice_at_is_position_only():                 # ice_at on two overlapping (u, v) windows gives identical values on the shared samples
def test_ice_at_wraps_at_the_join():                # ice_at(u=[0.0]) == ice_at(u=[1.0]) for an Antarctic grid
def test_ice_at_none_far_from_ice():                # an equatorial window returns None
```

- [ ] **Step 2: Run them to see them fail.**
Run: `uv run --with pytest pytest tests/test_earth_ice.py -q`
Expected: FAIL (`ModuleNotFoundError: earth_ice`)

- [ ] **Step 3: Implement `earth_ice.py`.** Reproject with `rasterio.warp.transform("EPSG:4326", grid.crs, lon, lat)`. Sample each class indicator (`mask == k`, as float) and the heights bilinearly with `scipy.ndimage.map_coordinates(order=1, mode="constant", cval=0)`. Take `cover` from the in-grid, finite-surface indicator. Normalise each weighted height by the bilinear weight of its finite cells. Never threshold nearest-neighbour: edges must come out as straight lines between cell centres, not 150-500 m stairs. In `load_grids`, read with `h5py`. Store `mask` as uint8 and heights as float16 or float32 (builder's call), in one `np.savez_compressed`. Version the cache by name (`_v1`).

- [ ] **Step 4: Run the tests.** Expected: 8 passed. Then `just test`: all pass.

- [ ] **Step 5 (needs Task 0): Smoke test on real data.**

```bash
uv run python -c "import sys; sys.path.insert(0,'experiments'); import earth_ice as e, numpy as np; s=e.ice_at_lonlat(np.array([-40.753,-50.7,-58.86]), np.array([67.498,69.25,82.14])); print(s.cover, s.ice, s.ocean, s.surface_m)"
```

Expected: 67.498N 40.753W is ice with `surface_m` near 2500 (the trench is not in BedMachine). 69.25N 50.7W is free land (`ice` 0). 82.14N 58.86W is ocean (`ocean` near 1).

- [ ] **Step 6: Commit** `experiments/earth_ice.py`, `tests/test_earth_ice.py`: "Read BedMachine's ice class and surface by position (terragrok-nsc)".

---

### Task 2: Heights from the ice answer

**Files:**
- Modify: `experiments/earth_ice.py` (add `apply_ice`)
- Test: `tests/test_earth_ice.py`

**Interfaces:**
- Consumes: `IceSample` (Task 1).
- Produces: `apply_ice(elev_m: np.ndarray, s: IceSample | None) -> tuple[np.ndarray, np.ndarray | None]`, which returns `(elev_m, ice_land)`. `ice_land` is a bool array: pixels that are land because of ice or BedMachine land, whatever their height (`None` when `s` is `None`). `ICE_MIN_M = 1.0`, `OCEAN_MIN_DEPTH_M = 40.0` (defined here, not imported: `earth_bake` imports this module).

Rules, in order, all per pixel (no neighbourhood):
1. Ice: `e = e + ice * (surface_m - e)`, then where `ice >= 0.5`, `e = max(e, ICE_MIN_M)`.
2. Free land the source calls sea: `free = cover - ice - ocean`; where `free >= 0.5` and `e <= 0`, `e = max(surface_m, ICE_MIN_M)`.
3. Ocean the source calls land: where `ocean >= 0.5` and `e > 0`, `e = min(bed_m, -OCEAN_MIN_DEPTH_M)` if `bed_m` is finite, else `-OCEAN_MIN_DEPTH_M`.
4. `ice_land = (ice >= 0.5) | (free >= 0.5)`.

- [ ] **Step 1: Write the failing tests:**

```python
def test_trench_is_filled():               # e=[2500,265,2495], ice=1, surface=[2500,2498,2495] -> e == surface
def test_false_sea_on_free_land_is_land(): # e=-50, free land, surface=12 -> e == 12 and ice_land True
def test_slab_on_ocean_is_sea():           # e=15.7, ocean=1, bed=-490 -> e == -490 and ice_land False
def test_ice_never_below_sea():            # floating ice, surface=0.3 -> e >= 1.0 and ice_land True
def test_apply_ice_cover_ramp_has_no_step():  # ice ramps 0..1 over 8 px between e=400 and surface=600: max |diff| <= 30
def test_none_sample_changes_nothing():    # apply_ice(e, None) returns e unchanged and None
```

- [ ] **Step 2: Run them to see them fail.** Expected: FAIL (`apply_ice` not defined).
- [ ] **Step 3: Implement `apply_ice`** following the rules above.
- [ ] **Step 4: Run the tests.** Expected: all pass, and `just test` passes.
- [ ] **Step 5: Commit:** "Turn the ice answer into heights and land (terragrok-nsc)".

---

### Task 3: The ice class in the climate raster

**Files:**
- Modify: `experiments/chart.py:95` (`pack_climate`)
- Create: `viewer/src/iceShading.js` (pure: no three.js, no DOM)
- Test: `tests/test_chart.py`, `viewer/tests/iceShading.test.mjs`

**Interfaces:**
- Produces:
  - `pack_climate(temp_c, precip_mm, t_season, climate_n, ice: np.ndarray | None = None, cover: np.ndarray | None = None) -> np.ndarray`. The alpha is 255 where `cover` is None or `< 0.5`, else `254 - round(254 * clip(ice/cover, 0, 1))`. `ice` and `cover` are resized like the other planes. Existing callers are unchanged.
  - `iceCoverFromAlpha(a: number) -> number | null` in `iceShading.js`: `null` when `a >= 254.5` (not covered), else `(254 - a) / 254` clamped to 0..1. It takes a 0..255 value.
  - `ICE_GLSL: string` in `iceShading.js`: the GLSL counterpart, `float iceCoverFromAlpha(float a01)`, which returns -1.0 for "not covered" and takes the texture's 0..1 alpha. Task 7 adds the drawing functions to the same string.

- [ ] **Step 1: Write the failing tests.** Python: `test_pack_climate_ice_alpha` checks that ice 0, 0.5 and 1 with cover 1 give alpha 254, 127, 0; that cover 0 gives 255; and that `ice=None` gives 255 everywhere. JS: `iceCoverFromAlpha` maps 255 → null, 254 → 0, 127 → 0.5, 0 → 1, and 254.6 → null.
- [ ] **Step 2: Run them to see them fail.** Run `just test`. Expected: the two new tests fail.
- [ ] **Step 3: Implement** both.
- [ ] **Step 4: Run** `just test`. Expected: all pass.
- [ ] **Step 5: Commit:** "Carry the ice class in the climate raster's alpha (terragrok-nsc)".

---

### Task 4: Bake Earth tiles with ice (bake 8)

**Files:**
- Modify: `experiments/earth_bake.py` (`bake_tile` around lines 375-451, `BAKE_VERSION`, `upgrade_touched`, `main`'s `--upgrade` help)
- Modify: `AGENTS.md` ("Earth tiles": add the ice rule beside the dry-basin rule)
- Test: `tests/test_earth_ice.py` (`ice_tiles`)

**Interfaces:**
- Consumes: `ice_at`, `apply_ice`, `ice_tiles` (Tasks 1-2); `pack_climate(..., ice=, cover=)` (Task 3).
- Produces: tiles at `"bake": 8`, with the ice alpha in `*.climate.u8z`.

Changes in `bake_tile`:
- After `read_elevation`, run `ice = ice_at(u_axis, v_axis)` on the padded grid (the same axes `dry_weight` gets), then `elev_m, ice_land = apply_ice(elev_m, ice)`.
- The "all sea" early return must also check `ice_land` (an ice-shelf tile can be all at or below 0 in the source).
- `to_world_heights(elev_m, dry, extra_land=ice_land)`: add a keyword `extra_land: np.ndarray | None = None`, OR-ed into `land`.
- Crop `ice.ice` and `ice.cover` like `temp_c`, and pass them to `pack_climate` (pass `None` for both when `ice` is `None`).
- `BAKE_VERSION = 8`. In `upgrade_touched`: `touched |= ice_tiles()`. Bake touched tiles even when no tile file exists yet (shelves), and mark untouched tiles at bake 4-7 as 8. Update the docstring and the `--upgrade` help to say "bake 4-7 -> 8".

- [ ] **Step 1: Write the failing test** `test_ice_tiles_marks_padded_reach`: a synthetic grid covering one tile's interior marks that tile and its 8 neighbours (margin), and nothing else.
- [ ] **Step 2: Run it to see it fail, implement `ice_tiles`, and run it again.** Expected: pass.
- [ ] **Step 3: Make the `bake_tile` changes above.**
- [ ] **Step 4 (needs Task 0): Bake the evidence tiles and check them.**

```bash
uv run --extra diffusion python experiments/earth_bake.py --tile 30,19 --ring 1 --force
```

Then check with a short script (keep it in the scratchpad, not the repo):
- the strip at 67.498N 40.753W: the baked row across it has no drop larger than 3 viewer m (it was 75 → 8);
- shared edge samples of each neighbouring pair differ by at most 0.03 viewer m (1 m real);
- `earth_x30_y10` (tile JSON `minElev`, and the share of pixels below 0) has no sea inside the ice.

- [ ] **Step 5:** Run `just test`. Expected: all pass.
- [ ] **Step 6: Commit** `earth_bake.py`, `AGENTS.md`, test: "Bake Greenland and Antarctica at their ice surface (bake 8, terragrok-nsc)".

---

### Task 5: Rivers follow the ice class

**Files:**
- Modify: `experiments/earth_hydro.py` (`build_network` near line 93, `drawn_reaches` near line 128, `load_rivers` near line 255, `_DRAWN_RULES`)
- Test: `tests/test_hydrology_invariants.py` (or a new `tests/test_earth_rivers.py` if that file is about solved worlds)

**Interfaces:**
- Consumes: `ice_at_lonlat` (Task 1).
- Produces: `net["ice"]` (float32 per reach, NaN = not covered) and `net["summer_c"]`. A reach is frozen when `ice >= 0.5` where covered, else when `summer_c < RIVER_MIN_SUMMER_C`.

- [ ] **Step 1: Write the failing test** `test_drawn_reaches_uses_ice_where_covered`: a 3-reach synthetic net. Reach A is covered by ice with summer 5 C (frozen). Reach B is covered, ice-free, with summer -3 C (drawn). Reach C is not covered with summer -3 C (frozen).
- [ ] **Step 2: Run, implement, run.** Change one rule: add the ice term to `_DRAWN_RULES`, so `rivers_drawn.npz` rebuilds. Fill `net["ice"]` in `load_rivers` beside `summer_c`.
- [ ] **Step 3:** Run `just test`. Expected: all pass.
- [ ] **Step 4: Commit:** "Rivers under the ice sheets come from the ice class (terragrok-nsc)".

Note: this changes which reaches are drawn near the ice, so it must land before the planet-wide re-bake (Task 8).

---

### Task 6: Overview map and close-ups

**Files:**
- Modify: `experiments/earth_bake.py:587-621` (`_tint_permanent_ice`)
- Modify: `experiments/earth_closeup.py` (`bake_closeup` near line 261 and its `pack_climate` call at line 309)

**Interfaces:**
- Consumes: `ice_at`, `apply_ice`, `pack_climate(..., ice=, cover=)`.

- [ ] **Step 1:** In `_tint_permanent_ice`, wherever `cover >= 0.5` the frozen mask is `ice >= 0.5` (no hole-filling there), and the summer rule stays elsewhere. Do the sampling at the overview's pixel grid, with `ice_at` on its `u` and `v` axes.
- [ ] **Step 2:** In `bake_closeup`, after `read_elevation`, run `elev_m, ice_land = apply_ice(elev_m, ice_at(u, v))` and pass `ice`/`cover` to `pack_climate`. None of the twelve close-ups is polar: check that `ice_at` returns `None` for each one's window (a loop over `earth_closeups.json`), so their bakes cannot change. Do not re-bake them.
- [ ] **Step 3 (needs Task 0):** Run `uv run --extra diffusion python experiments/earth_bake.py --overview` and look at Greenland in the written map. The interior should have no holes, and the Ilulissat coast should not be white.
- [ ] **Step 4:** Run `just test`, then commit: "Overview map and close-ups read the ice class (terragrok-nsc)".

---

### Task 7: Draw ice in the explorer

**Files:**
- Modify: `viewer/src/iceShading.js` (add the drawing GLSL)
- Modify: `viewer/src/terrainShader.js` (replace the spike blocks; gate the ghost haze at about line 716)
- Modify: `viewer/src/grass.js` (no grass on ice)
- Modify: `viewer/src/seamAtlas.js` (`buildSeamAtlas`, `fillClimate` at line 393)
- Modify: `viewer/src/main.js` (set `uEarthIce` where `uSnowShiftC` is set, about line 1611; pass `keepClimateAlpha` to `buildSeamAtlas`, about line 956)
- Test: `viewer/tests/seamAtlas.test.mjs`

**Interfaces:**
- Consumes: `ICE_GLSL`, `iceCoverFromAlpha` (Task 3).
- Produces:
  - `buildSeamAtlas({ ..., keepClimateAlpha = false })`. When true, a real tile's own climate alpha is copied, and ghosts and empty slots get 255 ("not covered"), not 0.
  - Uniform `uEarthIce` (int) on the terrain and grass materials: 1 when `meta.earth || meta.closeup`.
  - In `ICE_GLSL`:
    - `float earthIceMask(float alpha01, float summerC, float wobble)`: the alpha's cover when covered, else the spike's summer rule `1 - smoothstep(3.7, 4.3, summerC + wobble)`.
    - `vec3 iceSurfaceColor(...)`: firn, bare ice, dust, crevasses, calving face, as in the spike. Argument list is the builder's call.
    - `float moraineAmount(...)`.

- [ ] **Step 1: Write the failing test** in `seamAtlas.test.mjs`: with `keepClimateAlpha: true`, a tile whose climate alpha is 127 keeps 127 in the atlas, and an empty slot gets 255. With the default, the existing behaviour (255 for real tiles, 0 for ghosts) is unchanged.
- [ ] **Step 2: Run, implement `keepClimateAlpha`, run.** Expected: pass.
- [ ] **Step 3:** Move the spike's ice blocks from `terrainShader.js` into `ICE_GLSL` and include it in the terrain fragment shader. Then:
  - when `uEarthIce == 1`, `glacierMask = iceMask = earthIceMask(alpha, summerC, edgeWobble)` and the ghost haze is skipped;
  - when `uEarthIce == 0`, the shader is exactly as it was before the spike (diff it against `git show HEAD:viewer/src/terrainShader.js` outside the new `if` blocks).
  - Keep the spike's fixes: crevasses use height as their phase, and no pattern multiplies world position by a per-pixel direction.
- [ ] **Step 4:** In `grass.js`, when `uEarthIce == 1`, multiply `valid` by `1 - earthIceMask(...)`.
- [ ] **Step 5:** Run `just test`. Expected: all pass.
- [ ] **Step 6 (needs Task 4's baked tiles): Check in the browser.** Use `preview_start` with the name `viewer`, and take a screenshot at each place:
  - `?world=earth_x28_y18&view=iso&at=69.25,-50.7`: tundra coast, a moraine band, bare ice;
  - `?world=earth_x31_y20&at=66.43,-38.45`: crevasses, with no river on the ice;
  - `?world=earth_x30_y19&view=iso&at=67.5,-40.75`: no trench;
  - one demo world and one generated planet tile: unchanged from before;
  - no shader errors in the console.
- [ ] **Step 7: Commit:** "Draw the ice sheets as ice (terragrok-nsc)".

---

### Task 8: Re-bake the planet's ice tiles and check acceptance

**Files:** none (generated tiles are gitignored). Close the beads at the end.

- [ ] **Step 1:** Run `--upgrade` in the background. It is long, so report progress rather than waiting in the foreground:

```bash
uv run --extra diffusion python experiments/earth_bake.py --upgrade
```

Expected: "N tiles touch ... ice" and every one baked, with no `FAILED` lines, and the manifest rewritten.

- [ ] **Step 2:** Rebuild the overview (`--overview`).
- [ ] **Step 3:** Check the acceptance list in the spec, item by item, with screenshots, plus an edge-agreement script over every pair of adjacent bake-8 tiles (at most 1 m real). Places:
  - 82.14N 58.86W (`earth_x26_y05`): open sea, clean edges;
  - one Antarctic ice shelf north of 85S (e.g. the Amery, 70S 70E): floating ice ending in a front;
  - the tiles that were "sea" inside Greenland (`earth_x30_y10`, `x31_y10`, `x31_y09`).
- [ ] **Step 4:** Close `terragrok-oik`. Close `terragrok-nsc` only if the user agrees that its glacier criterion (step 3, RGI) moves to a new bead. Otherwise leave it open with a note saying steps 1-2 are done. Push.
