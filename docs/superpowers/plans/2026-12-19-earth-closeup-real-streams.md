# Earth close-ups: real streams — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Earth close-ups draw HydroRIVERS' real streams, small ones included, and invent none; generated planets keep inventing streams.

**Architecture:** A second river network (every unfrozen HydroRIVERS reach the map does not draw, down to a small discharge floor) is built once in Python, cut into new `<tile>.streams.binz` pieces, and read by both Earth bakes. Each bake picks the reaches whose discharge reaches `q_min(km)`, turns their heads into "start" cells, and hands them to the solver, which traces them downhill instead of inventing springs. The solver change is one option, absent by default, so generated planets are unchanged.

**Tech Stack:** Python 3 (numpy, pyshp), uv; JS ES modules under node's test runner; R2 through `scripts/deploy_tiles.py`.

**Spec:** `docs/superpowers/specs/2026-12-19-earth-closeup-real-streams-design.md`

## Global Constraints

- `q_min(km) = min(8.0, Q0 · (km / 45)²)` m³/s; Q0 starts at 0.1 and is tuned only in Task 6.
- Streams pieces hold reaches NOT in the map's drawn set (`rivers_drawn.npz`), not frozen (the
  `drawn_reaches` ice rule), with q ≥ `STREAMS_MIN_CMS = q_min(8.0)` (computed with Q0 at the time of cutting).
- `<tile>.rivers.binz`, `rivers_drawn.npz` and the map tiles do not change. If building the full
  network gives a drawn set different from the cached one (ids or count), stop: the map must not move.
- Streams pieces are fetched only for `piecesFor(...).climate` tiles and only when `q_min(km) < 8.0`.
- The solver's new option: absent (`None` / `null`) = today's invented springs, byte for byte;
  given (even empty) = no invented springs at all, only the starts.
- A start's trace is kept at ≥ 8 cells (traceDownstream's own minimum), not 16/18.
- Starts are snapped to the lowest ground within `STREAM_SNAP_M = 250` m (in pixels:
  `ceil(250 / realMPerPx)`), clamped inside the window as entering rivers are.
- Starts are traced after arriving rivers and lake outlets, largest discharge first; a start in a
  lake or the ocean is skipped.
- JS and Python give the same result (the parity compare, `experiments/compare_closeup_bakes.py`).
- The repo is public: no account id, token, key, email or home path in any committed file.
- R2 uploads, site deploys and merges to main only on the user's explicit go-ahead.
- Never commit the main checkout's uncommitted close-up files; re-bake only CLOSEUPS entries.

## Review Focus

1. A window with no qualifying stream (desert, open sea, ice): Earth passes `[]`, so no invented springs appear. Tested in Task 2 (`starts=[]`) and Task 6 (Sahara check).
2. A start whose head lies in a lake, the sea, or right at the window's edge: skipped or clamped, never a crash or a dead-end river. Tested in Task 2 and Task 3.
3. A small stream that flows into a drawn river (its `down` is -1 in the streams set): its start still traces normally; as an arriving stream it is fed in at its deepest point inside the window rather than lost. Tested in Task 3.
4. A 400 km close-up: `q_min` = 8, streams pieces are not fetched at all. Tested in Task 4.
5. An index7.json tile without `"streams"` (old index, or a tile with none): the bake still runs, with no starts there. Tested in Task 4.

---

### Task 1: The streams network (Python)

**Files:**
- Modify: `experiments/earth_hydro.py` (read the shapefiles once into the full network; add `stream_reaches`, `load_streams`)
- Test: `tests/test_earth_streams.py` (new)

**Interfaces:**
- Produces: `earth_hydro.Q0_CMS = 0.1`, `earth_hydro.q_min_cms(km: float) -> float`,
  `earth_hydro.STREAMS_MIN_CMS = q_min_cms(8.0)`,
  `earth_hydro.stream_reaches(full: dict, drawn_ids: np.ndarray, frozen: np.ndarray, min_cms: float) -> np.ndarray` (bool mask on `full`),
  `earth_hydro.load_streams() -> dict[str, np.ndarray]` (same keys as `load_rivers`, no lake gaps; cached as `HYDRO_DIR / "rivers_streams.npz"` with its own rules array).

- [ ] **Step 1: Download HydroRIVERS.** `https://data.hydrosheds.org/file/HydroRIVERS/HydroRIVERS_v10_shp.zip` into its own new folder under `out/earth_cache/hydro/` and unpack there (`ensure_data`'s glob `HydroRIVERS_*/*.shp` must find it). Check `df -h` keeps ≥ 15 GB free first. Report the zip and unpacked sizes.
- [ ] **Step 2: Write the failing tests** in `tests/test_earth_streams.py`:
  - `test_q_min`: `q_min_cms(45) == 0.1`, `q_min_cms(90) == pytest.approx(0.4)`, `q_min_cms(400) == 8.0`, `q_min_cms(8) == pytest.approx(0.1 * (8 / 45) ** 2)`.
  - `test_stream_reaches_excludes_drawn_frozen_and_tiny`: a 5-reach `build_network` (ids 1..5, q 0.05, 0.5, 3.0, 9.0, 0.5; reach 4 drawn; reach 5 frozen) with `min_cms=0.1` → mask `[False, True, True, False, False]`.
  - `test_streams_relinked_to_minus_one_at_drawn`: `_subset(full, mask)` of a chain 2→3→4 (4 drawn) gives reach 3 `down == -1`.
- [ ] **Step 3: Run** `uv run --with pytest pytest tests/test_earth_streams.py -q` — expected: FAIL (names missing).
- [ ] **Step 4: Implement.** Factor the shapefile reading in `load_rivers` into `_full_network() -> dict` (reads, `build_network`, fills `summer_c` and `ice`); `load_rivers` keeps its cache and behaviour. `load_streams()`: build `full`, compute `drawn_reaches(full, load_lakes())`, compare its `id` set with `load_rivers()["id"]` and raise `SystemExit` naming both counts if they differ; frozen as in `drawn_reaches`; `_subset(full, stream_reaches(...))`; cache with rules `[STREAMS_MIN_CMS, RIVER_MIN_SUMMER_C, RIVER_MAX_ICE, 1.0]`.
- [ ] **Step 5: Run** the tests — PASS; then `uv run python -c "import sys; sys.path.insert(0,'experiments'); import earth_hydro as h; s=h.load_streams(); print(len(s['q']), s['xy'].shape)"` builds the cache; report the reach and vertex counts and the npz size.
- [ ] **Step 6: Commit** `experiments/earth_hydro.py tests/test_earth_streams.py` — "Streams network: every unfrozen HydroRIVERS reach the map does not draw".

### Task 2: The solver's `starts` option (Python and JS, pinned together)

**Files:**
- Modify: `experiments/export_viewer_worlds.py` (`solve_physical_hydrology`), `experiments/stage2_server.py` (`solve_hydrology_multires`), `viewer/src/closeupBake/hydrology.js`, `experiments/closeup_fixtures.py`
- Test: `tests/test_hydrology_invariants.py`, `viewer/tests/closeupHydrology.test.mjs`, new fixture under `viewer/tests/fixtures/closeup/`

**Interfaces:**
- Produces: Python `solve_physical_hydrology(..., starts: list[tuple[int, int]] | None = None)`; `solve_hydrology_multires(..., start_points: list[dict] | None = None)` with `{r, c}` in 0..1, scaled to the solve grid as `inflow_points` are. JS `solvePhysicalHydrology(elev, span, {..., starts = null})` with `[r, c]` cells; `solveHydrologyMultires({..., startPoints = null})`.
- Behaviour: when `starts` is not None, step 4's coastal-mouth and inland-tributary springs are skipped; each start (in the order given) not in a lake, not ocean, not already claimed, is traced with `trace_downstream` and registered as source `'spring'` when its path has ≥ 8 cells.

- [ ] **Step 1: Failing Python tests** in `tests/test_hydrology_invariants.py`:
  - `test_starts_empty_means_no_springs`: the temperate fixture terrain the existing dead-end test uses, `starts=[]` → no river has source `'spring'`.
  - `test_starts_traced_and_no_dead_ends`: two start cells on that terrain → exactly the springs that start at those cells (first path point == the cell), zero dead ends.
  - `test_start_in_lake_skipped`: a start inside a seeded lake → no river starts there.
  - `test_starts_none_unchanged`: `starts=None` gives the same rivers as calling without the argument.
- [ ] **Step 2: Run** them — FAIL.
- [ ] **Step 3: Implement** in Python; then add a fixture case to `closeup_fixtures.py` that runs both solvers with two starts (one in a lake) and regenerate fixtures (`uv run --extra diffusion python experiments/closeup_fixtures.py`). Only the new fixture file may change: `git status` must show no other fixture modified.
- [ ] **Step 4: Failing JS test** `solvePhysicalHydrology with starts matches Python` in `closeupHydrology.test.mjs` against the new fixture (same assertions the existing fixture cases use); run `cd viewer && node --test tests/closeupHydrology.test.mjs` — FAIL.
- [ ] **Step 5: Implement** in `hydrology.js`; run all viewer and Python tests — PASS, existing fixture cases unchanged.
- [ ] **Step 6: Commit** — "Hydrology: real starts in place of invented springs, when given".

### Task 3: The Python Earth bake uses the streams

**Files:**
- Modify: `experiments/earth_closeup.py` (`entering_rivers`, new `stream_starts`, `bake_closeup`)
- Test: `tests/test_earth_closeup_streams.py` (new)

**Interfaces:**
- Consumes: Task 1 `load_streams`, `q_min_cms`; Task 2 `start_points`.
- Produces: `entering_rivers(elev, u, v, real_m_per_unit, min_cms=RIVER_MIN_CMS, net=None)` (net defaults to `load_rivers()`); `stream_starts(elev, u, v, real_m_per_px, min_cms, net) -> list[dict]` of `{r, c, cms}` (0..1), largest cms first.
- Start rule: reach r of `net` in the window's bbox with `q[r] >= min_cms`, such that no reach s of `net` with `q[s] >= min_cms` has `down[s] == r`; its first vertex, if inside the window, snapped to the lowest ground within `ceil(STREAM_SNAP_M / real_m_per_px)` px.
- Arriving small streams: `entering_rivers(..., min_cms=q_min, net=load_streams())`; when the next reach is `-1` before the stream is `ENTRY_DEPTH_PX` inside, feed it in at its deepest point inside the window (if that is ≥ 1 px inside); this applies only when `net` is passed (the default path is unchanged, to keep parity fixtures).

- [ ] **Step 1: Failing tests** on a synthetic `build_network` and a 64-px bowl: `test_start_is_head_of_first_qualifying_reach` (chain a→b→c with q 0.05, 0.3, 1.0, `min_cms=0.1` → one start at b's head); `test_start_outside_window_not_a_start`; `test_start_snapped_to_lowest_within_radius`; `test_stream_into_drawn_river_still_fed_in` (Review Focus 3); `test_order_largest_first`.
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement**; in `bake_closeup` with `qm = q_min_cms(km)`: arriving = big rivers (as now, `min_cms=RIVER_MIN_CMS`, `load_rivers()`) + small streams (`min_cms=qm, net=load_streams()`) when `qm < 8`; `start_points = stream_starts(...)` (or `[]` when `qm >= 8`); pass both to `solve_hydrology_multires`. Print the start count beside the arriving rivers.
- [ ] **Step 4: Run** the tests and the full Python suite — PASS. Bake Sea of Galilee (32.82, 35.59, 45 km) locally with `earth_closeup.py galilee_test 32.82,35.59 --km 45` by calling `bake_closeup(..., worlds_dir=<scratch dir>)` from a scratch script (never write it into `viewer/public/worlds/`); report rivers by source.
- [ ] **Step 5: Commit** — "Earth close-up (Python): real stream starts, no invented springs".

### Task 4: The JS Earth bake uses the streams

**Files:**
- Modify: `viewer/src/closeupBake/arriving.js`, `viewer/src/closeupBake/pieces.js` (`loadPieces`), `viewer/src/closeupBake/bake.js`
- Test: `viewer/tests/closeupSources.test.mjs` or `closeupPieces.test.mjs` (where `enteringRivers` / `loadPieces` are tested today), `viewer/tests/closeupBake.test.mjs`

**Interfaces:**
- Consumes: Task 2 `startPoints`; Task 5's piece kind `streams` (same byte format as `rivers`).
- Produces: `arriving.js` `Q0_CMS`, `qMinCms(km)`, `STREAM_SNAP_M`, `streamStarts(elev, u, v, realMPerPx, minCms, streams)`, `enteringRivers(elev, u, v, realMPerUnit, rivers, minCms = RIVER_MIN_CMS, fedAtEnd = false)`; `loadPieces(tiles, get, listed = null, { streams = false } = {})` returning `{lakes, rivers, streams, climate}` (`streams` an empty merged set when not fetched).

- [ ] **Step 1: Failing tests** mirroring Task 3's on the same synthetic network (build it in JS in the test), plus: `qMinCms` equals Python's values (45 → 0.1, 400 → 8); `loadPieces` asks for no `streams` piece when `streams` is false, and asks only the climate tiles when true (Review Focus 4); a listed tile without `"streams"` is not asked for (Review Focus 5); `bakeCloseup` with the existing fixture pieces (no streams listed) still bakes and has no `'spring'` rivers.
- [ ] **Step 2: Run** `cd viewer && node --test "tests/*.test.mjs"` — the new ones FAIL.
- [ ] **Step 3: Implement**, wiring `bake.js` as Task 3 wires `bake_closeup`.
- [ ] **Step 4: Run** all viewer tests — PASS. **Step 5: Commit** — "Earth close-up (JS): real stream starts, no invented springs".

### Task 5: Cut the streams pieces

**Files:**
- Modify: `experiments/closeup_pieces.py` (new `cut_streams(out_dir, streams, only=None) -> dict[str, int]` and a `--streams` flag that cuts only these and adds `"streams"` to each tile's `pieces` in index7.json), `scripts/deploy_tiles.py` only if its tests show `*.streams.binz` is not synced
- Test: `tests/test_closeup_pieces.py`, `tests/test_deploy_tiles.py`

**Interfaces:**
- Produces: `<tid>.streams.binz` (format of `pack_rivers`), index7.json tiles gain `"streams"`; other keys and pieces unchanged.

- [ ] **Step 1: Failing tests:** `test_cut_streams_writes_pieces_and_lists_them` (a 2-tile synthetic network → two files, both tiles list `"streams"`, their other pieces kept); `test_cut_streams_twice_lists_once`; a tile with streams but no other entry gets `{"pieces": ["streams"], "ice": false}`; the full deploy's include patterns match `earth_x41_y22.streams.binz` (fnmatch).
- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Cut** into `out/closeup_pieces` with `uv run python experiments/closeup_pieces.py --streams`; report the total size, the piece count and the five biggest pieces. **A piece over 5 MB: stop and report** (the spec's limit).
- [ ] **Step 6:** `uv run python scripts/deploy_tiles.py --closeup-pieces out/closeup_pieces --dry-run` passes `check_index7`. **Step 7: Commit.**

### Task 6: Tune Q0 and check the places

**Files:** `experiments/earth_hydro.py` and `viewer/src/closeupBake/arriving.js` (Q0 only, both the same), `experiments/compare_closeup_places.json` (add the check places if missing)

- [ ] **Step 1:** Bake with the JS bake against `out/closeup_pieces` (as `experiments/compare_closeup_bakes.mjs` does) and plot each result's rivers by source over the HydroRIVERS lines of the window (a scratch script; not committed): Sea of Galilee 45 km; central Sahara (23.0, 12.0) 45 km; Sognefjord (as in compare places) 45 km; one place at 8, 45 and 400 km.
- [ ] **Step 2:** Judge: Galilee shows the Jordan in/out, the Yarmouk and the real Golan/Galilee streams and no parallel channels HydroRIVERS lacks; Sahara none; Sognefjord streams in the real valleys and not a carpet; fewer, bigger streams as km grows; stubs that join a bigger stream at once are rare (if not, raise the 8-cell minimum to a length in metres and say what you chose). Change Q0 if needed (then re-run Task 1 Step 5 and Task 5 Step 5 so the floor follows it) and record the chosen value and why in both files' comments.
- [ ] **Step 3:** `uv run --extra diffusion python experiments/compare_closeup_bakes.py` — JS and Python agree as before; bake times and download sizes within ~1.5× of `out/compare_closeups/js/timings.json` before the change (report both).
- [ ] **Step 4:** A generated planet's close-up is unchanged: regenerate the fixtures (`experiments/closeup_fixtures.py`) and confirm `git status` shows no existing fixture file changed (they pin the solver without `starts`, the path generated planets use); `test_starts_none_unchanged` passes.
- [ ] **Step 5:** Send the plots to the user. **Commit.**

### Task 7: Upload and deploy (user go-ahead each)

- [ ] **Step 1:** Ask: upload the streams pieces and index7.json to R2 (give the size). On yes: `scripts/deploy_tiles.py --closeup-pieces out/closeup_pieces` with the full deploy's scoped sync (its `earth_x*.binz` include covers `*.streams.binz`, Task 5's test), or add a `--only` form for the streams pieces if a full sync re-sends too much, then check one streams piece and index7.json return 200 and the live site still bakes Galilee.
- [ ] **Step 2:** Ask: merge to main and deploy the site. On yes: `git push origin "$(git rev-parse HEAD):refs/heads/main"`, `mise exec -- bash scripts/deploy_site.sh`; live check: Galilee close-up shows real streams, no console errors.

### Task 8: Re-bake the shipped close-ups

- [ ] **Step 1:** `uv run --extra diffusion python experiments/earth_closeup.py --all` in this worktree; `git status` shows only CLOSEUPS' files under `viewer/public/worlds/` changed (no other close-up added).
- [ ] **Step 2:** Spot-check three in the local viewer (Grand Canyon, Fuji, Baikal): rivers present where real ones are, no console errors.
- [ ] **Step 3:** Commit; ask the user to merge and deploy; on yes, as Task 7 Step 2.
