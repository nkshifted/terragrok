# Polar Relief Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Draw Greenland's and Antarctica's mountains at 1.5× true steepness (capped near the pole) and remove the square terraces in Antarctica's mountains, in one re-bake (bake 9).

**Architecture:** A pure function of latitude and BedMachine coverage, `relief_factor`, multiplies real heights on land before they become world heights. The bake, the lake levels and the explorer's elevation readout all use it. The terraces are diagnosed and fixed at their source first, so one planet `--upgrade` covers both.

**Tech Stack:** Python (numpy, uv, pytest), three.js viewer (node:test), `just test`.

**Spec:** `docs/superpowers/specs/2026-12-06-polar-relief-design.md` (bead terragrok-r5g)

## Global Constraints

- Every Earth tile is the same world: the factor depends on position only (latitude and BedMachine coverage), never on a tile's own data. Tile edges agree to within 1 m real, apart from the river-carving pairs in terragrok-bmd.
- Anything that looks at a neighbourhood runs on padded ground before the crop.
- `relief_factor(lat, cover) = 1 + (k(lat) − 1) × clip(2 × cover − 1, 0, 1)` (land with cover below 0.5 lies beyond BedMachine, such as Ellesmere's coast, and is not stretched), `k(lat) = clip(RELIEF_TARGET / (BASE_EXAGGERATION × cos lat), 1, RELIEF_K_MAX)`, with `RELIEF_TARGET = 1.5`, `RELIEF_K_MAX = 3.0`, `BASE_EXAGGERATION = V_SCALE × EARTH_CIRCUMFERENCE_M / (GRID × WORLD_SPAN_M)` (= 3.13086).
- Only land is scaled; the sea floor is unchanged. Sea level stays at 0.
- Earth heights keep the shared encoding (`tile_pack.HEIGHT_OFFSET = -64`, `HEIGHT_STEP = 1/128`, ceiling +448 world m). No height may clip.
- Close-ups, generated planets, demo worlds and the overview map are unchanged.
- The elevation readout shows true metres.
- `BAKE_VERSION` 8 → 9. `--upgrade` re-bakes tiles whose padded ground touches BedMachine coverage and marks the rest.
- No new Python or npm dependencies. `just test` passes after every task.

## Review Focus

1. **A summit near the ceiling:** Mt Kirkpatrick (4,528 m, 84.3°S) must stay under +448 world m. A test pins `4528 × V_SCALE × relief_factor(84.3, 1) < 448` (Task 2).
2. **An ice-free lake on scaled ground** (Antarctica's Dry Valleys, Greenland's coast) must sit on its ground, not float above or sink below it. A test with a lake on scaled ground pins this (Task 3).
3. **The readout on scaled ground:** standing at Vinson's summit must read about 4,892 m, not 2.4 times that (Task 4 test, Task 5 check).
4. **A bake-8 tile outside BedMachine** is marked bake 9 without re-baking, and its heights are unchanged (Task 3 test of the upgrade's choice).
5. **Terraces gone and no new seam:** the cause is pinned by a test before the fix (Task 1), and the edge check runs over every re-baked pair (Task 5).

---

### Task 1: Find and fix the square terraces

**Files:** to be found. Likely `experiments/earth_ice.py` (`sample_grid`, `apply_ice`), possibly `viewer/src/iceShading.js` (the moraine outline). Test in `tests/test_earth_ice.py` (or `viewer/tests/iceShading.test.mjs` if the cause is in the drawing).

**What is known:** at `earth_x76_y77` (84.2°S 166°E, iso view) the ice rises in square blocks about 20 tile px across (BedMachine Antarctica's 500 m pixel, at about 25 m per tile px), with rounded walls between them. Bare-rock patches (mask 1) are ringed by dark wiggly moraine lines that follow the blocks. Adjacent tile-pixel steps reach 50 m real (p99 16 m). A height row across a terrace (row 1024, cols 600–760) is smooth, so the blocks may be two-dimensional or come from the blend between ice and rock.

- [ ] **Step 1:** Use superpowers:systematic-debugging. Read the tile's heights, its climate alpha and BedMachine's mask and surface there. Find what makes the blocks: nearest-neighbour sampling of some field, a per-cell switch between the ice surface and the source's rock heights, the cover ramp, or the drawing.
- [ ] **Step 2:** Write a failing test that reproduces the cause on a small synthetic grid. For example: a surface that ramps linearly across cells, sampled between cell centres, must ramp linearly, with no step at the cell edges.
- [ ] **Step 3:** Fix it at the source, keeping every decision a function of position only.
- [ ] **Step 4:** Run `just test`. Expect everything to pass.
- [ ] **Step 5:** Re-bake `earth_x76_y77` and its 8 neighbours with `uv run --extra diffusion python experiments/earth_bake.py --tile 76,77 --ring 1 --force`. Check the largest adjacent-pixel step in real metres against the 50 m before. Take an iso screenshot at `http://localhost:5173/?world=earth_x76_y77&at=-84.2,166&view=iso`: no square blocks. Save it in `out/ice_acceptance/`.
- [ ] **Step 6:** Commit, ending the message with `(terragrok-r5g)` and the co-author line.

### Task 2: The relief factor

**Files:**
- Modify: `experiments/earth_ice.py` (add the constants and `relief_factor`)
- Test: `tests/test_earth_ice.py`

**Interfaces:**
- Produces: `RELIEF_TARGET = 1.5`, `RELIEF_K_MAX = 3.0`, `relief_factor(lat_deg: np.ndarray | float, cover: np.ndarray | float, v_scale: float) -> np.ndarray`, where `BASE_EXAGGERATION = v_scale × EARTH_CIRCUMFERENCE_M / (GRID × WORLD_SPAN_M)` comes from `earth_grid`. `v_scale` is passed in, so `earth_ice` does not import `earth_bake`.

- [ ] **Step 1: Write the failing tests** (`V = 0.03`):

```python
def test_relief_factor_values():
    f = lambda lat, c=1.0: float(relief_factor(lat, c, 0.03))
    assert f(0.0) == 1.0
    assert f(61.0) == 1.0                      # base exaggeration still above 1.5
    assert abs(f(70.0) - 1.40080) < 1e-3
    assert abs(f(-78.5) - 2.40309) < 1e-3      # Vinson
    assert f(84.0) == 3.0                      # capped
    assert f(84.0, 0.0) == 1.0                 # not covered: unchanged
    assert f(84.0, 0.5) == 1.0                 # cover below a half: beyond BedMachine (final review)
    assert abs(f(84.0, 0.75) - 2.0) < 1e-9
    assert f(-70.0) == f(70.0)

def test_relief_keeps_heights_under_the_ceiling():
    from tile_pack import HEIGHT_OFFSET, HEIGHT_STEP
    ceiling = HEIGHT_OFFSET + 65535 * HEIGHT_STEP
    assert 4528 * 0.03 * float(relief_factor(84.3, 1.0, 0.03)) < ceiling  # Mt Kirkpatrick
    assert 4892 * 0.03 * float(relief_factor(-78.5, 1.0, 0.03)) < ceiling  # Vinson
```

- [ ] **Step 2:** Run `uv run pytest tests/test_earth_ice.py -k relief -v`. Expect FAIL (`relief_factor` not defined).
- [ ] **Step 3:** Implement `relief_factor` as the Global Constraints formula, vectorised, with NaN cover treated as 0.
- [ ] **Step 4:** Run the same command. Expect PASS.
- [ ] **Step 5:** Commit.

### Task 3: Bake with the relief factor (bake 9)

**Files:**
- Modify: `experiments/earth_bake.py` (`to_world_heights`, `bake_tile`, tile metadata, `BAKE_VERSION`, `upgrade_touched` and its docstring)
- Modify: `experiments/earth_hydro.py` (`real_lakes`)
- Test: `tests/test_earth_rivers.py` (lakes), `tests/test_earth_ice.py` or a new `tests/test_earth_bake_relief.py` (heights, upgrade choice)

**Interfaces:**
- Consumes: `relief_factor` (Task 2); `IceSample.cover` from `ice_at`.
- Produces:
  - `to_world_heights(elev_m, dry=None, extra_land=None, relief=None)`: `relief` is a per-pixel factor (padded grid) or None; land becomes `elev_m × V_SCALE × relief`, and sea is unchanged.
  - `real_lakes(..., v_scale, ice=None, relief_at=None)`: `relief_at(u, v) -> float` gives the factor for one lake, taken at its first outer-ring vertex, so the answer is the same in every tile. Levels and depths use `v_scale × relief_at(...)`.
  - Tile JSON `earth` gains `"relief": {"target": 1.5, "kMax": 3.0, "base": <BASE_EXAGGERATION>}`, and `"bake": 9`.

- [ ] **Step 1: Write the failing tests:**
  - `to_world_heights` with `relief = 2` on land doubles land heights and leaves sea pixels equal to the call without `relief`.
  - `real_lakes` with a toy lake and `relief_at` returning 2: the lake's level is twice the no-relief level, and the ground at the lake's shore equals the scaled ground around it (Review Focus #2).
  - The upgrade's choice: a bake-8 tile outside `ice_tiles` is marked, not re-baked; a bake-8 tile inside it is re-baked. If `upgrade_touched` cannot be tested without baking, factor the choice into a small pure function, `upgrade_action(bake, in_ice, in_old, exists) -> "bake" | "mark" | "skip"`, and test that.
- [ ] **Step 2:** Run the new tests. Expect FAIL.
- [ ] **Step 3:** Implement. In `bake_tile`, build the padded factor from the pixel latitudes (from `v_axis`) and `ice.cover` (1 everywhere is wrong: use the sample; an all-None sample means a factor of 1). Pass it to `to_world_heights`, which runs before `_relax_angle_of_repose`. Pass `relief_at` to `real_lakes`. Set `BAKE_VERSION = 9`. In `upgrade_touched`, bake 8 → 9 changes only the `ice_tiles` set; update the docstring.
- [ ] **Step 4:** Run `just test`. Expect everything to pass.
- [ ] **Step 5:** Bake one tile, `--tile 20,69 --force` (Vinson, 78.5°S 85.6°W). Check that its highest real height divided back by the factor is within 100 m of 4,892 m, and that the world-height maximum is under 448.
- [ ] **Step 6:** Commit.

### Task 4: True metres in the explorer's readout

**Files:**
- Create: `viewer/src/earthRelief.js` (`reliefFactor(latDeg, cover, relief)`)
- Modify: `viewer/src/main.js` (the readout near `metresPerUnit`, around line 2409)
- Test: `viewer/tests/earthRelief.test.mjs`

**Interfaces:**
- Consumes: the tile JSON `earth.relief` constants (Task 3).
- Produces: `reliefFactor(latDeg: number, cover: number, relief: {target, kMax, base}) -> number`, the same formula as `relief_factor`.

- [ ] **Step 1: Write the failing test:** with `relief = {target: 1.5, kMax: 3, base: 3.13086}`, expect `reliefFactor(0, 1) === 1`, `reliefFactor(-78.5, 1) ≈ 2.40309` (within 1e-3), `reliefFactor(84, 1) === 3` and `reliefFactor(84, 0) === 1`. These are the same values as the Python test.
- [ ] **Step 2:** Run `node --test viewer/tests/earthRelief.test.mjs`. Expect FAIL.
- [ ] **Step 3:** Implement. In `main.js`, on an Earth tile with `meta.earth.relief`, divide the shown land height by `reliefFactor(lat, cover, relief)`. Take `lat` from `explorerLatLon`. Take `cover` from the climate sample at the point: covered (alpha below 255) is 1, else 0. The rim is at sea, so on land this matches the bake. Tiles without `relief` (none after bake 9) and close-ups keep today's readout.
- [ ] **Step 4:** Run `just test`. Expect everything to pass.
- [ ] **Step 5:** In the browser, at Vinson (`?world=earth_x20_y69&at=-78.525,-85.617&view=iso`), the readout shows about 4,892 m (BedMachine's surface there may differ by tens of metres). At an Alps tile the readout is unchanged.
- [ ] **Step 6:** Commit.

### Task 5: Re-bake the ice sheets and check

**Files:** none (generated tiles are gitignored).

- [ ] **Step 1:** Run `uv run --extra diffusion python experiments/earth_bake.py --upgrade` in the background, logged to `out/earth_bake_logs/upgrade_bake9.log`. Expect about 1,700 tiles baked with no `FAILED` lines.
- [ ] **Step 2:** Check:
  - Edge agreement over every adjacent pair of re-baked tiles, at 1 m real. Real metres are world heights / (0.03 × factor); compare world heights directly, since the factor is the same on both sides of an edge. Only terragrok-bmd's river pairs may exceed it.
  - No world height at or above 447.9 anywhere in the re-baked tiles.
  - Screenshots at `earth_x76_y77`, at Vinson, and at the Greenland margin (`earth_x30_y19`), saved in `out/ice_acceptance/`.
  - The readout at Vinson.
- [ ] **Step 3:** Close terragrok-r5g, then push.
