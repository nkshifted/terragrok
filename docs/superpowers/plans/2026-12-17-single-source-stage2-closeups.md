# Single-source Earth, stage 2 (close-ups) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Earth close-up, baked in Python or in the browser, takes its ground, its land-or-sea answer and its sea depth from the same prepared Copernicus and GEBCO chunks as the map, with the sea floor kept to its whole depth at half scale.

**Architecture:** The Python close-up bake calls `earth_source.sample` (stage 1's reader) in place of the Terrarium read and its blends. A new browser module reads the same chunk sets from R2, one small entry file per ground tile, and averages them in the same order, so the two bakes still agree to the byte. The whole planet's 30 m ground is cut in a staging folder and uploaded row by row, because it is larger than the build machine's disk. The live site keeps reading `index.json` (version 6) and the old chunk folders until the new site is deployed against a new `index7.json`.

**Tech Stack:** Python 3 (numpy, scipy, rasterio), pytest; JavaScript ES modules in a Web Worker (node test runner); `aws s3` against R2 through `scripts/deploy_tiles.py`.

**Spec:** `docs/superpowers/specs/2026-12-14-single-source-earth-design.md` (stage 2 of its roll-out; "The true sea floor" for close-ups; "Before close-ups switch" in Checks). Beads: terragrok-yzk (the shallow, foamy fjord this fixes), terragrok-bsa (the design), terragrok-0vf (the sub-index is too big to fetch whole; closed by Task 3).

## Global Constraints

- The repository is public: no account id, token, key, email address or home-folder path in any committed file. Write paths relative to the repository.
- The live site keeps working at every step. `closeup_pieces/index.json` on R2, and the folders `copernicus/`, `copernicus90/` and `dry.binz`, are not changed or removed by this plan (that is stage 3).
- Nothing is uploaded, deployed or merged without the user's explicit request. Tasks 8, 10 and 11 start only after the user's go-ahead at the gate before them.
- Keep at least 15 GB of disk free. A cutter that would go under stops and reports.
- Python and browser close-ups agree to the byte: `uv run --extra diffusion python experiments/compare_closeup_bakes.py` passes on every place in `experiments/compare_closeup_places.json`.
- Constants, exact and unchanged from stage 1: `QUANT_M = 0.25`; ground value = round(height / 0.25) − 12000 as int16; `SEA_VALUE = −32768`; `LAND_FRAC = 0.5`; `LAND_MIN_M = 0.01`; `ZERO_NOISE_M = 1e-4`; `SEA_CEILING_M = −1.0`; chunk side 256; `FINE_BELOW_M = 50.0` (a close-up under 50 m a pixel reads `ground30/`, otherwise `ground90/`).
- Close-up constants: `SEA_MIN_DEPTH = 0.2` world units, `VERTICAL_EXAGGERATION = 1.5`, `HEIGHT_STEP = 1/32`, `INLAND_MASK = 32`, `MAX_BYTES = 25e6` (the browser's download limit, ground and depth together). New: `INDEX_VERSION = 7`, served as `index7.json`.
- Unchanged in both bakes: ice (BedMachine), climate, lakes, rivers, refinement, packing, landmarks.
- The map bake's results do not change: `tests/test_earth_bake_source.py`, `tests/test_earth_source.py` and `tests/test_ground_pieces.py` pass untouched except where a task names a change.
- Tests: `uv run --with pytest pytest tests/ -q` and `cd viewer && node --test "tests/*.test.mjs"`. Lint: `uvx ruff check <file> --line-length 140`. Bakes: `uv run --extra diffusion python …`.
- Stage files by explicit path. Never commit `viewer/public/worlds/earth_closeups.json` from the main checkout or any untracked `earth_closeup_*` file. End each commit message with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Push after each task's commit.
- Three gates stop the work and report to the user: Task 7 always (before any hosting cost), Task 8 after its first region (the measured rate), Task 10 always (before the site is deployed).

## Review Focus

1. **A ground tile whose entry cannot be fetched** (not cut yet, not uploaded yet, network failure) must stop the browser bake with a message, never read as open sea. Only an entry that says `{"missing": true}` is sea. Test in Task 4.
2. **A window across 180°** reads the tiles on both sides and gives the same numbers as Python. Test in Task 4; the `taveuni` and `wrangel_west` places in Task 6.
3. **A 30 m tile that is really a 90 m tile** (the Armenia and Azerbaijan gap: 1,200 pixels across under a 30 m name). The reader takes each tile's shape and transform from its entry and assumes no size. Test in Task 4; the `sevan` place in Task 6.
4. **Relief too great for the height file, now that the sea keeps its depth.** A window whose lowest sea floor and highest ground are more than 2,047 world units apart is refused with "relief too great for the packed heights" in both bakes, before any file is written; it never wraps. Test in Tasks 1 and 5.
5. **The download limit counts everything the bake will fetch**: ground chunks and depth chunks. A window over the limit is refused before the first chunk is asked for. Test in Task 5.

---

### Task 1: The Python close-up bake reads the prepared ground and depth

**Files:**
- Modify: `experiments/earth_closeup.py` (`read_elevation`, `dry_ground`, `_source_tile` and their imports go; `bake_closeup` lines 318–330 and 353–354, the height check near line 375, the `closeup` block of the metadata)
- Modify: `experiments/earth_source.py` (one new function)
- Delete: `tests/test_earth_closeup_dry.py`
- Test: `tests/test_earth_closeup_source.py` (new)

**Interfaces:**
- Consumes: `earth_source.sample(lon, lat, footprint_m, ground, depth, det=True) -> (elev float32, land bool)`; `earth_source.ground(which)`, `earth_source.depth()`, `earth_source.MissingGround`; `ground_pieces.cut_ground(out_dir, which, floors)`; `earth_bake.final_land(land, ice, ice_land)`; `earth_ice.apply_ice`.
- Produces:
  - `earth_source.ensure_cut(which: str, lon: np.ndarray, lat: np.ndarray, footprint_m: float) -> None`: cuts, with `ground_pieces.cut_ground(PIECES_DIR, which, (la0, la1, lo0, lo1))`, the smallest inclusive floor rectangle holding every position's box, when any of its floors is outside the set's `asked` (or the set has no index yet); then forgets the cached `GroundSet` for `which` so the next `ground(which)` reads the new index. A rectangle crossing 180° is passed with `lo0 > lo1`. Does nothing when all floors are already asked.
  - `earth_closeup.read_ground(u: np.ndarray, v: np.ndarray, real_m_per_px: float) -> tuple[np.ndarray, np.ndarray]`: `(elev_m float32, land bool)`, both `len(v)` rows by `len(u)` columns. Longitudes are `u * 360 − 180`, latitudes `det_math.merc_lat(v)`; the footprint is `real_m_per_px`; the set is `"30"` when `real_m_per_px < FINE_BELOW_M`, else `"90"`; `det=True`. Calls `ensure_cut` first.
  - `earth_closeup.closeup_heights(elev_m, land, units_per_m) -> np.ndarray` (float32): land is `elev_m * units_per_m`; sea is `min(elev_m * units_per_m * 0.5, −SEA_MIN_DEPTH)`, with no lower stop.
  - Metadata: `meta["closeup"]["seaMetresPerUnit"] = round(2.0 / units_per_m, 3)` (the sea floor is at half scale).
  - `class ReliefTooGreat(ValueError)`, raised with the message `relief too great for the packed heights` in place of today's `assert`.

In `bake_closeup`, after `read_ground` and `apply_ice`: `land = final_land(src_land, ice, ice_land)`; `inland_pad = land & (elev_m < 0)`, or `None` when that is empty (so `solve_hydrology_multires` and the `INLAND_MASK` step run exactly as they do today for a window with no dry basin). `dry_weight` is no longer imported.

- [ ] **Step 1: Write the failing tests.** Build a small ground set and depth set in `tmp_path` with `ground_pieces.cut_ground(..., source=fake)` and `depth_pieces.cut_depth` on a fake reader (the patterns are in `tests/test_ground_pieces.py` and `tests/test_depth_pieces.py`), point `earth_source.PIECES_DIR` at it with `monkeypatch`, and clear `earth_source._GROUND` and `_DEPTH`.

```python
def test_closeup_heights_keep_the_whole_depth_at_half_scale():
    elev = np.array([[100.0, -4000.0, -0.5, -300.0]], dtype=np.float32)
    land = np.array([[True, False, False, True]])
    out = ec.closeup_heights(elev, land, 0.16)
    assert np.allclose(out, [[16.0, -320.0, -0.2, -48.0]])  # no -120 stop; land below the sea keeps its height


def test_read_ground_gives_land_from_the_set_and_sea_from_the_depth(sets):  # half land at 200 m, half sea 900 m deep
    elev, land = ec.read_ground(u, v, 22.0)
    assert land[:, :5].all() and not land[:, -5:].any()
    assert np.allclose(elev[:, :5], 200.0) and np.allclose(elev[:, -5:], -900.0)


def test_a_pixel_of_50_m_or_more_reads_the_90_m_set(sets, monkeypatch):
    seen = []
    monkeypatch.setattr(earth_source, "ground", lambda which="90": seen.append(which) or real_ground(which))
    ec.read_ground(u, v, 50.0); ec.read_ground(u, v, 49.9)
    assert seen == ["90", "30"]


def test_ground_not_cut_yet_is_cut_on_demand(sets, monkeypatch):
    calls = []
    monkeypatch.setattr(gp, "cut_ground", lambda out, which, floors, **kw: calls.append((which, floors)))
    earth_source.ensure_cut("30", np.array([10.5]), np.array([50.5]), 30.0)  # floor 50,10 was never asked
    assert calls == [("30", (50, 50, 10, 10))]


def test_ensure_cut_passes_a_window_across_180_as_a_wrapping_rectangle(sets, monkeypatch): ...
    # positions at 179.99 and -179.99, latitude -16.5 -> ("30", (-17, -17, 179, -180))


def test_relief_past_the_height_file_is_refused():
    with pytest.raises(ec.ReliefTooGreat, match="relief too great for the packed heights"):
        ec.check_relief(np.array([-1500.0, 600.0], dtype=np.float32))
```

`check_relief(carved) -> float` returns the height offset (`floor(min) − 8`) or raises; `bake_closeup` calls it before writing any file.

- [ ] **Step 2: Run them.** `uv run --with pytest pytest tests/test_earth_closeup_source.py -q`. Expected: FAIL, `read_ground` not defined.
- [ ] **Step 3: Implement** the interfaces above, switch `bake_closeup`, delete `read_elevation`, `dry_ground`, `_source_tile`, `DRY_REACH_M` and the imports only they used, and delete `tests/test_earth_closeup_dry.py`.
- [ ] **Step 4: Run** `uv run --with pytest pytest tests/ -q`. Expected: PASS (the old dry-ground tests are gone; everything else as before).
- [ ] **Step 5: Bake one real place** into a scratch folder, by calling the function (the command line always writes to the viewer's worlds folder and rewrites its manifest): `uv run --extra diffusion python -c "import sys; sys.path.insert(0, 'experiments'); from pathlib import Path; import earth_closeup as ec; ec.bake_closeup('sogne_check', 61.08853, 6.264, 45.0, worlds_dir=Path('<scratch>'))"`. Expected: it cuts the GLO-30 floors it needs, then bakes. Record in the report: the share of sea pixels, and the median and deepest sea height in world units. (Today: 14.7% sea, median −3.6, deepest −51.7.) The deepest must be below −150.
- [ ] **Step 6: Commit** (`experiments/earth_closeup.py`, `experiments/earth_source.py`, the tests): "Close-ups: the Python bake reads the prepared ground and depth (terragrok-yzk)".

---

### Task 2: The viewer reads a close-up's sea depth in real metres

**Files:**
- Modify: `viewer/src/zones.js` (`seaMetresPerUnit`)
- Test: `viewer/tests/zones.test.mjs`

**Interfaces:**
- Produces: `seaMetresPerUnit(meta)` returns `meta.closeup.seaMetresPerUnit` when that is a positive number; otherwise today's answer (the map's `1 / SEA_FLOOR_SCALE` from bake 15, else 1). A close-up made before this change has no such field and reads as it does today.

- [ ] **Step 1: Write the failing test**

```js
test('a close-up names its own sea scale; an older one reads as before', () => {
  assert.equal(seaMetresPerUnit({ closeup: { realMetresPerUnit: 6.25, seaMetresPerUnit: 12.5 } }), 12.5);
  assert.equal(seaMetresPerUnit({ closeup: { realMetresPerUnit: 6.25 } }), 1);
  assert.equal(seaMetresPerUnit({ earth: { bake: 16 } }), 20);
});
```

- [ ] **Step 2: Run** `cd viewer && node --test tests/zones.test.mjs`. Expected: FAIL on the first assertion.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the viewer tests. Expected: PASS.
- [ ] **Step 5: Commit**: "Viewer: a close-up's sea depth reads in real metres (terragrok-yzk)".

---

### Task 3: What the browser fetches: per-tile entries and `index7.json`

The whole `ground90/index.json` is 8.3 MB and a whole-planet `ground30/index.json` would be far larger, so the browser never fetches a set's `index.json`. It fetches one entry per ground tile: the file the cutter already writes at `<set>/.entries/<tile name>.json` (`{"shape", "transform", "chunks", "bytes"}`, or `{"missing": true}` for a floor with no ground).

**Files:**
- Modify: `experiments/closeup_pieces.py` (new `write_index7`; `INDEX_VERSION` stays 6 for `index.json`)
- Modify: `scripts/deploy_tiles.py` (`piece_headers`, `piece_files`, `piece_commands`, a `--only` option)
- Test: `tests/test_closeup_pieces.py`, `tests/test_deploy_tiles.py`

**Interfaces:**
- Produces:
  - `closeup_pieces.write_index7(out_dir: Path) -> dict`: reads `out_dir/index.json` and writes `out_dir/index7.json`:
    `{"version": 7, "tiles": <as index.json>, "ice": <as index.json>, "climateGrid": <as index.json>, "ground": {"30": {"folder": "ground30/", "chunk": 256, "quant": 0.25, "offsetQ": 12000, "sea": -32768}, "90": {"folder": "ground90/", ...the same four numbers}}, "depth": {"index": "depth/index.json"}}`. No `defects`, `copernicus` or `dry`. The four numbers come from `ground_pieces` constants. CLI: `closeup_pieces.py --index7`.
  - `scripts/deploy_tiles.py --closeup-pieces DIR --only PREFIX [--only PREFIX ...]`: uploads only files whose relative path starts with one of the prefixes (`ground90/`, `depth/`, `ground30/`, `index7.json`). With `--only`, files under a ground set's `.entries/` folder are included (key unchanged: `closeup_pieces/ground90/.entries/<name>.json`, `application/json`, the one-hour cache), and the root `index.json` is neither required nor uploaded. Chunks go first, then entries, then a set's `index.json`, then `index7.json` last and with the five-minute cache.
  - Without `--only` the script behaves exactly as today.

- [ ] **Step 1: Write the failing tests**

```python
def test_index7_names_the_ground_and_depth_sets_and_drops_the_old_keys(tmp_path):
    (tmp_path / "index.json").write_text(json.dumps({"version": 6, "tiles": {"earth_x01_y02": {"lakes": 1}}, "ice": {}, "climateGrid": {"cols": 4},
                                                     "defects": [[0, 0, 1, 1]], "copernicus": {"30": {}}, "dry": {"piece": "dry.binz"}}))
    got = cp.write_index7(tmp_path)
    assert got == json.loads((tmp_path / "index7.json").read_text())
    assert got["version"] == 7 and got["tiles"] == {"earth_x01_y02": {"lakes": 1}} and got["climateGrid"] == {"cols": 4}
    assert got["ground"]["30"] == {"folder": "ground30/", "chunk": 256, "quant": 0.25, "offsetQ": 12000, "sea": -32768}
    assert got["depth"] == {"index": "depth/index.json"}
    assert not {"defects", "copernicus", "dry"} & set(got)
    assert json.loads((tmp_path / "index.json").read_text())["version"] == 6  # untouched


def test_only_uploads_a_ground_set_with_its_entries_and_not_the_root_index(tmp_path):
    # tmp_path holds index.json, index7.json, dry.binz, ground90/<name>/0_0.binz, ground90/.entries/<name>.json, ground90/index.json
    files = dt.piece_files(tmp_path, only=["ground90/", "index7.json"])
    assert [rel for rel, _ in files] == ["ground90/.entries/NAME.json", "ground90/NAME/0_0.binz", "ground90/index.json", "index7.json"]
    assert dt.piece_headers("ground90/.entries/NAME.json") == ("application/json", dt.CACHE)
    assert dt.piece_headers("index7.json") == ("application/json", dt.INDEX_CACHE)
    cmds = dt.piece_commands("b", "e", tmp_path, files, only=["ground90/", "index7.json"])
    assert cmds[-1][3].endswith("index7.json")  # last
    assert not any("dry.binz" in " ".join(c) or c[3].endswith("/index.json") and "ground90" not in c[3] for c in cmds)
```

- [ ] **Step 2: Run** both test files. Expected: FAIL (`write_index7` not defined; `piece_files` takes no `only`).
- [ ] **Step 3: Implement.** In the `--only` sync, pass one `--include` per prefix and suffix so nothing outside the prefixes is sent.
- [ ] **Step 4: Run** `uv run --with pytest pytest tests/test_closeup_pieces.py tests/test_deploy_tiles.py -q`, then the dry run against the real folder from the main checkout: `uv run python scripts/deploy_tiles.py --closeup-pieces <main checkout>/out/closeup_pieces --only ground90/ --only depth/ --only index7.json --dry-run` after `closeup_pieces.py --index7`. Expected: PASS; the dry run lists about 18 GB for `ground90/` and 1.8 GB for `depth/`, and no key outside those prefixes.
- [ ] **Step 5: Commit**: "Close-up data: index7.json and per-tile ground entries for the browser (terragrok-0vf)". Close terragrok-0vf.

---

### Task 4: The browser's reader of ground and depth

**Files:**
- Create: `viewer/src/closeupBake/ground.js`
- Modify: `experiments/closeup_fixtures.py` (new `write_ground`), `viewer/src/closeupBake/constants.js` (regenerated: add `LAND_FRAC`, `ZERO_NOISE_M`, `SEA_VALUE`, `OFFSET_Q`)
- Test: `viewer/tests/closeupGround.test.mjs`, fixture `viewer/tests/fixtures/closeup/ground.json`

**Interfaces:**
- Consumes: `gunzip` from `../tilePack.js`; `RAD`, `cos` from `./detMath.js`; from `./dateline.js` only what is pure arithmetic and stays after Task 5 (`M_PER_DEG`, `unwrap`). The box sum is the one `datelineElevation` uses today (a summed-area table per tile, clipped boxes); move `plan` and `satAt` into `ground.js` rather than importing from a file Task 5 deletes.
- Produces:
  - `groundSource(set: {folder, chunk, quant, offsetQ, sea}, getPiece) -> {entry(la, lo), read(la, lo, r0, r1, c0, c1)}`.
    - `entry(la, lo)`: fetches `${folder}.entries/${name}.json` once (name: `Copernicus_DSM_COG_10_…` for `ground30/`, `…COG_30_…` for `ground90/`, as `dateline.js copernicusName` builds it), and returns `null` for `{"missing": true}` or `{shape, transform, chunks: Set, bytes: Map}`. A piece that cannot be fetched throws `Error('the ground data for this place could not be fetched')`.
    - `read(...)`: `{heights: Float32Array, sea: Float32Array}` for the rectangle, rows `r0..r1`, columns `c0..c1`: a chunk not listed is all sea; a value equal to `sea` is sea with height 0; otherwise height = `(value + offsetQ) * quant`.
  - `depthSource(index, folder, getPiece) -> {at(lons, lats): Promise<Float64Array>}`: `earth_source.DepthSet.at` (bilinear between the four nearest cells, columns wrap, rows clip; a chunk not listed is `index.missing`).
  - `sample(lons: Float64Array, lats: Float64Array, footprintM: number, ground, depth) -> Promise<{elev: Float32Array, land: Uint8Array}>`: `earth_source.sample` with `det=True`: three box sums (cover, height, sea), `sea = seaFraction + (1 − cover) >= LAND_FRAC`, land height `lifted(heightSum / cover)`, sea `min(depth, SEA_CEILING_M)`.
  - `sampleBytes(lons, lats, footprintM, ground, depth) -> Promise<number>`: the bytes of every ground chunk and depth chunk `sample` would fetch for these positions (it fetches the entries, which are small, and no chunk).

- [ ] **Step 1: Write the fixture.** `write_ground()` in `closeup_fixtures.py` cuts, with `ground_pieces.cut_ground` on a synthetic source, a `"30"` set of four tiles: two ordinary 3,600-wide tiles sharing an edge, one 1,200-wide tile under a 30 m name (the gap case), and one floor recorded as missing; a second pair either side of 180°; and a depth set from a synthetic grid. It stores every file the browser would fetch (path → base64 bytes), and for three position sets (a 40 × 40 window over the ordinary pair's shared edge at footprint 22, one over the 1,200-wide tile at footprint 22, one across 180° at footprint 70) the Python `sample(..., det=True)` results `elev` and `land`, and the byte total of the chunks read. Run it: `uv run --extra diffusion python experiments/closeup_fixtures.py ground`.
- [ ] **Step 2: Write the failing tests**

```js
test('sample matches Python to the bit on each fixture window', async () => {
  for (const w of fx.windows) {
    const got = await sample(w.lons, w.lats, w.footprint, groundSource(fx.set, serve), depthSource(fx.depthIndex, 'depth/', serve));
    assert.deepEqual(got.elev, w.elev);            // Float32Array, exact
    assert.deepEqual(Array.from(got.land), Array.from(w.land));
  }
});
test('a tile is read at its own size (a 1,200-wide tile under a 30 m name)', ...);   // window 2 above, plus entry.shape deepEqual [1200, 1200]
test('a floor recorded as missing is sea, and takes the depth', ...);
test('an entry that cannot be fetched stops the read; it is never sea', async () => {
  const broken = async (path) => (path.includes('.entries/') ? null : serve(path));
  await assert.rejects(sample(w.lons, w.lats, w.footprint, groundSource(fx.set, broken), depth), /ground data for this place could not be fetched/);
});
test('sampleBytes is the size of what sample fetches, and fetches no chunk', async () => {
  const asked = [];
  const counting = async (path) => { asked.push(path); return serve(path); };
  assert.equal(await sampleBytes(w.lons, w.lats, w.footprint, groundSource(fx.set, counting), depthSource(fx.depthIndex, 'depth/', counting)), w.bytes);
  assert.ok(asked.every((p) => p.includes('.entries/')));
});
```

- [ ] **Step 3: Run** `cd viewer && node --test tests/closeupGround.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 4: Implement `ground.js`.** Sums are float64 in Python's order (tiles south to north by floor, then west to east, as `edl.box_mean` loops; within a tile the table is built down the columns then along the rows). Every height is a multiple of 0.25, so the sums are exact.
- [ ] **Step 5: Run** the viewer tests. Expected: PASS.
- [ ] **Step 6: Commit**: "Close-ups: the browser's reader of the prepared ground and depth (terragrok-yzk)".

---

### Task 5: The browser bake reads the new source, and the old ports go

**Files:**
- Modify: `viewer/src/closeupBake/bake.js`, `viewer/src/closeupBake/worker.js`, `viewer/src/closeupBake/pieces.js` (only if it names the old sets), `experiments/closeup_fixtures.py` (drop `write_elevation`, `write_dateline`, `write_copernicus`, the dry part of `write_sources`; regenerate constants)
- Delete: `viewer/src/closeupBake/elevation.js`, `copernicus.js`, `dateline.js`, `dry.js`, `png.js`; `viewer/tests/closeupElevation.test.mjs`, `closeupCopernicus.test.mjs`, `closeupDateline.test.mjs`, `closeupPng.test.mjs`, `viewer/tests/fixtures/png/`, and the fixtures only those tests read. Anything in the deleted modules another kept module still imports (`windowLonLat`, `M_PER_DEG`, `mercToLonLat` users) moves to `geo.js` first.
- Test: `viewer/tests/closeupBake.test.mjs`, `viewer/tests/closeupSources.test.mjs`

**Interfaces:**
- Consumes: Task 4's `groundSource`, `depthSource`, `sample`, `sampleBytes`; Task 3's `index7.json` layout.
- Produces:
  - `bakeCloseup(req, {getPiece, onProgress, signal}, opts)`: no `getTile`. It fetches `index7.json` (not `index.json`); refuses any index whose `version` is not 7 or that lacks `ground` or `depth` with today's "the close-up data index is out of date: reload the page (if it persists, try again in a few minutes)".
  - The elevation step mirrors Task 1: `sample` over the padded window (set `"30"` under `FINE_BELOW_M`, else `"90"`), `applyIce`, land as `earth_bake.final_land`, `inlandPad = land && elevM < 0` (null when empty), heights as `closeup_heights` (float32 arithmetic in the order Python does it), the relief check before packing, `closeup.seaMetresPerUnit` in the metadata (`pyRound(2 / unitsPerM, 3)`).
  - Before the first chunk is fetched: `sampleBytes` over the window; over `25e6` bytes the bake throws today's too-much-data message (the text `checkRequest` gives now for the Copernicus limit, unchanged).
  - `worker.js createHandler(post, {getPiece, opts})`: `fetchTerrariumTile` is gone.

- [ ] **Step 1: Rewrite the bake tests' fake world.** In `closeupBake.test.mjs`, replace `terrain()` (a Terrarium tile server) with a `groundServer({sea, basin})` that serves a ground set and depth set cut in memory in the same chunk format (reuse Task 4's fixture files where they fit). Keep every existing test's intent: the six files and decoding heights; open sea; "ground below sea level in a dry basin is land at its true height" now means land pixels whose ground is below 0 in the set (their mask carries `INLAND_MASK` and their height is true); ice; version refusals. Replace "an index without the dry-basin data is refused" with "an index of version 6 is refused". Add:

```js
test('the sea keeps its whole depth at half scale', async () => {
  // ground set: land on the west half, sea on the east; depth set: -2000 m everywhere
  const out = await bakeCloseup({ name: 'Deep', lat: LAT, lon: LON, km: KM }, { getPiece: groundServer({ depth: -2000 }) }, OPTS);
  const h = heightsOf(out);
  const unitsPerM = 1.5 / ((KM * 1000) / 4800);
  assert.ok(Math.abs(Math.min(...h) - -2000 * unitsPerM * 0.5) < 2.0);   // refinement and relaxation move it a little
  assert.equal(out.meta.closeup.seaMetresPerUnit, Math.round((2 / unitsPerM) * 1000) / 1000);
});
test('relief past the height file is refused before any file is made', async () => {
  // depth -11000 m beside land at 6000 m in an 8 km window
  await assert.rejects(bakeCloseup(...), /relief too great for the packed heights/);
});
test('a window over the download limit is refused before any chunk is fetched', async () => {
  const asked = [];
  const big = groundServer({ bytesPerChunk: 2e6 });          // entries claim 2 MB a chunk
  const getPiece = async (p) => { asked.push(p); return big(p); };
  await assert.rejects(bakeCloseup({ name: 'Big', lat: LAT, lon: LON, km: 100 }, { getPiece }, OPTS), /* today's limit message */);
  assert.ok(asked.every((p) => !/\d+_\d+\.binz$/.test(p) || !p.startsWith('ground')));
});
```

- [ ] **Step 2: Run** `cd viewer && node --test tests/closeupBake.test.mjs`. Expected: FAIL (bake.js still imports `elevation.js` and asks for `index.json`).
- [ ] **Step 3: Implement**, then delete the files listed and regenerate `constants.js` and the remaining fixtures with `closeup_fixtures.py`.
- [ ] **Step 4: Run** both suites and `cd viewer && npm run build`. Expected: PASS; the build has no reference to `tilezen`, `terrarium` or `decodePng` (`grep -ri terrarium viewer/dist/assets` prints nothing).
- [ ] **Step 5: Commit**: "Close-ups: the browser bake reads the prepared ground and depth; the Terrarium, blend and dry-basin ports are removed (terragrok-yzk)".

---

### Task 6: The two bakes agree to the byte on real places

**Files:**
- Modify: `experiments/compare_closeup_places.json`, `experiments/compare_closeup_bakes.mjs` (it serves pieces from the local `out/closeup_pieces`, including `.entries/` and `index7.json`, and passes no `getTile`), `experiments/compare_closeup_bakes.py` if its loader names a removed file

**Interfaces:**
- Consumes: Tasks 1, 3, 5.
- Produces: the place list. Remove the eight `box*` places (there are no boxes now). Add:
  `{"name": "sognefjord", "lat": 61.08853, "lon": 6.264, "km": 45.0}`, `{"name": "hawaii_flank", "lat": 19.05, "lon": -155.55, "km": 45.0}` (deep water beside a steep island), `{"name": "pag", "lat": 44.45, "lon": 15.05, "km": 45.0}`, `{"name": "polders", "lat": 52.55, "lon": 5.45, "km": 45.0}`, `{"name": "sevan", "lat": 40.35, "lon": 45.35, "km": 45.0}` (the 30 m gap), `{"name": "black_forest", "lat": 48.3, "lon": 8.15, "km": 45.0}` (forest canopy in a surface model), `{"name": "smallest", "lat": 45.9766, "lon": 7.6585, "km": 30.0}` (the smallest size the site offers: 15 m a pixel, half the source's). All with `"redRock": 0.0`.

- [ ] **Step 1: Run** `uv run --extra diffusion python experiments/closeup_pieces.py --index7`, then `uv run --extra diffusion python experiments/compare_closeup_bakes.py`. The Python bakes cut the 30 m floors each place needs on demand (a download of the Copernicus tiles for those floors; the 15 GB floor applies). Expected: every place reports heights, masks, climate, rivers and lakes identical.
- [ ] **Step 2: If a place differs**, find the first differing stage with the stage dumps the comparison already has, fix the port (never the fixture), add the failing case to `closeupGround.test.mjs` or `closeupBake.test.mjs`, and run again.
- [ ] **Step 3: Record** in the report, for each place: byte-equal or not, the Python and browser bake times, and the browser's download size (ground and depth bytes). The 45 km places must be under 25 MB; `canadian_shield` (400 km) either bakes under the limit or is refused by both bakes' rules consistently (the Python bake has no limit, so a browser refusal there is reported, not fixed).
- [ ] **Step 4: Commit**: "Close-up parity: places for the new source (terragrok-yzk)".

---

### Task 7: Gate. The checks, the look, and the user's go-ahead for hosting

No code. This task ends with a report to the user and waits.

- [ ] **Step 1: Measure the fjord.** From Task 6's `sognefjord` bake: share of sea, median and deepest sea height in world units and in real metres (world ÷ `unitsPerM` × 2), and the share of the sea shallower than 1.4 world units (the foam band; today 10.8%) and than 16 (today 79.6%).
- [ ] **Step 2: Look at each new place** in the local viewer (`preview_start` the dev server; local close-ups come from the scratch bakes copied into a scratch worlds folder, not the main checkout's). For each of `sognefjord`, `hawaii_flank`, `pag`, `polders`, `sevan`, `black_forest`, `smallest`, `taveuni`, `dead_sea`, `kanin_strip`: a screenshot from above and one at the shore. Check by eye: no wading strip or foam sheet along steep coasts; the shore at Hawaii looks as a shore does today; `polders` is land; `dead_sea` is dry shore with its lake; `smallest` shows no 30 m blocks or steps in its ground (if it does, report it as an open question with the screenshot: the design averages source pixels under each pixel and says nothing about pixels finer than the source); `black_forest` is described as it is (canopy is in the heights, by design). On `pag`, say whether the thick river line along the central valley that the spike showed is there, and what it is; that one, with the others the design lists as not yet looked at, is reported as seen, not fixed here.
- [ ] **Step 3: Estimate the hosting job** from what Task 6 cut: bytes per 30 m tile over land, times the planet's 26,475 tiles, against the design's 150–190 GB; and seconds per tile, times 26,475.
- [ ] **Step 4: Report and ask.** The report gives the numbers and screenshots above and asks the user, in one message, for each of these separately:
  1. Upload `ground90/` (about 18 GB), `depth/` (1.8 GB) and `index7.json` to R2.
  2. Cut the planet's 30 m ground in a staging folder and upload it row by row, deleting each row's local chunks once its upload is verified (Task 8). Cost by the design's estimate: $2.25–2.85 a month and about $20 once, restated with Step 3's own estimate.
  3. Re-bake the seven public close-ups (`infra/public_closeups.txt`) into the main checkout's `viewer/public/worlds`, which overwrites those close-ups' files there (one of them, `mt_ranier`, is not in git).
  Nothing in Tasks 8–11 starts without the matching yes.

---

### Task 8: Cut and upload the planet's 30 m ground (only after the go-ahead)

**Files:**
- Create: `scripts/ground30_release.py`
- Test: `tests/test_ground30_release.py`

**Interfaces:**
- Consumes: `ground_pieces.cut_ground(out_dir, "30", floors, drop_source=True)`; `deploy_tiles.tofu_output`, `child_env`, `piece_headers`.
- Produces: `scripts/ground30_release.py --stage DIR [--rows LA0,LA1] [--dry-run]`. For each latitude row from north to south:
  1. cut the row into `DIR/ground30/` (never `out/closeup_pieces/ground30`, which holds only on-demand cuts). `cut_ground` reads the neighbouring rows' source tiles itself for the sea rule; with `drop_source` it clears the cached source of the row above once a row is done;
  2. upload the row's chunk folders, then its entries, to `closeup_pieces/ground30/`;
  3. list the row's keys on R2 and compare names and sizes with the local files;
  4. only if they all match, delete the row's local chunk files and write `DIR/ground30/.uploaded/<la>.json` (`{"tiles": n, "files": n, "bytes": n}`); the entries stay, so the cut and the script both resume;
  5. stop with a message when free disk is under 15 GB, or when step 3 finds a difference (nothing is deleted then).
  A row with an `.uploaded` record is skipped. `plan_row(la, entries_dir) -> {"upload": [(local, key)], "delete": [local]}` and `verified(local: dict[str, int], remote: dict[str, int]) -> bool` are pure and tested; the aws calls are not.

- [ ] **Step 1: Write the failing tests**: `verified` is False when a key is missing or a size differs and True on an exact match; `plan_row` never lists a file under `.entries/` or `.uploaded/` for deletion, and lists every chunk of the row's tiles for upload; a row with an `.uploaded` record plans nothing.
- [ ] **Step 2: Run them.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Secrets come from `tofu_output` at run time and are never printed or written.
- [ ] **Step 4: Run** the tests, then `--dry-run --rows 61,61`. Expected: PASS; the dry run prints the keys and touches nothing.
- [ ] **Step 5: Commit**: "ground30: cut, upload and clear a row at a time".
- [ ] **Step 6: Run one row for real** (`--rows 61,61`, Sognefjord's) in the background. Record the wall time, bytes uploaded, and free disk before and after.
- [ ] **Step 7: Gate.** Report the measured rate and what the whole planet comes to in days and GB, and wait for the user's word before the rest.
- [ ] **Step 8: Run the rest** in the background, in bands of rows, checking the log after each band. A failed upload is retried by running the script again (it resumes). When every row from 89 to −90 has an `.uploaded` record, report the totals.

---

### Task 9: Upload the 90 m ground, the depth and the new index (only after the go-ahead)

- [ ] **Step 1:** `closeup_pieces.py --index7` in the main checkout's `out/closeup_pieces`, then `scripts/deploy_tiles.py --closeup-pieces <main checkout>/out/closeup_pieces --only ground90/ --only depth/ --only index7.json` in the background. If it stops on a network error, run it again: the sync sends only what is missing.
- [ ] **Step 2: Check** from outside: `index7.json` is served with version 7; one ground entry and one chunk from `ground90/`, one from `ground30/` (Task 8) and one depth chunk are byte-equal to the local files; each answers with `access-control-allow-origin: *`; the old `index.json` still says version 6.
- [ ] **Step 3: A browser bake against the hosted data, before the site changes.** Run the worktree's dev server with `VITE_WORLDS_BASE` set to the hosted tiles' address (`viewer/src/worldsUrl.js`; the address is the one `scripts/deploy_site.sh` builds with, read at run time and not written into any file) and make a Sognefjord close-up in the Browser pane. Expected: it bakes; its deepest sea is below −150 world units; the download total shown in the network list is under 25 MB.

---

### Task 10: Gate. Re-bake the public close-ups and ask to deploy

- [ ] **Step 1:** With the user's yes from Task 7 (item 3): for each id in `infra/public_closeups.txt`, read `latDeg`, `lonDeg`, `km`, `redRock` and `name` from its existing `.json` in the main checkout's worlds folder and bake it again there with `earth_closeup.bake_closeup(..., worlds_dir=<that folder>)`. Do not run `write_manifest` (the manifest there holds the user's own entries). Commit nothing from the main checkout.
- [ ] **Step 2:** Bake the seven close-ups tracked in git into the worktree's `viewer/public/worlds`, run both test suites, and commit those files by explicit path: "Close-ups: the shipped seven re-baked from the new source".
- [ ] **Step 3: Report and ask**: the tests' results, Task 9's hosted bake, a before-and-after picture of one shipped close-up with sea in it or the Sognefjord test, and the request: upload the re-baked close-ups, deploy the site, and merge to main.

---

### Task 11: Deploy (only on the user's request)

- [ ] **Step 1:** Merge to main with `git push origin "<sha>:refs/heads/main"` from the worktree. Upload the tiles folder (`scripts/deploy_tiles.py --worlds <main checkout>/viewer/public/worlds`) and deploy the site (`scripts/deploy_site.sh`), with the tofu state and provider folder taken from the main checkout as before.
- [ ] **Step 2: Check the hosted site**: no console errors; a new close-up at 61.08853, 6.264 bakes, shows deep water from wall to wall with foam only at the shore, and its depth readout in mid-fjord is several hundred metres; a close-up made before the change still opens; one public close-up opens.
- [ ] **Step 3:** Close terragrok-yzk with what was checked. File a bead for stage 3 (delete the old Python modules and tests, and, with its own go-ahead, the old chunk folders on R2: `copernicus/`, `copernicus90/`, `dry.binz`, the version 6 `index.json`), and note on terragrok-ajl that Copernicus DEM and GEBCO need credit and Terrarium's can go after stage 3.
