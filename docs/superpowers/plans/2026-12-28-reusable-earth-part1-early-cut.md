# Reusable Earth, part 1: the safety net and the early cut — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The world's code moves out of `viewer/src/main.js` into `createEarth()`, the explorer runs on it unchanged, and a page with nothing of the explorer's shows the Earth.

**Architecture:** `createEarth({ canvas, camera, … })` in `viewer/src/earth/` owns the renderer, scene, lights, sky, tiles, ground, water, scenery and ice, and answers ground questions. `main.js` keeps the player, camera, input and panels and reaches the world only through the object `createEarth` returns. The move is mechanical: first cut each tie from world code to explorer code in place, then lift the world code out in one piece.

**Tech Stack:** JavaScript modules, three.js 0.174, Vite 6, `node --test` for the viewer's tests, pytest for the scripts.

**Spec:** `docs/superpowers/specs/2026-12-28-reusable-earth-design.md` (steps 0 and 1, and "Versions"). Steps 2 to 5 of the spec get their own plans after this one lands.

## Global Constraints

- The explorer keeps working after every task, with no loss of speed on phones or old laptops.
- The Earth layer touches no page elements except the canvas it is given.
- The Earth layer keeps no page-wide state: everything lives inside what `createEarth` returns.
- The Earth layer knows nothing of a player, a character or a vehicle. It is told its focus.
- The camera belongs to whoever uses the Earth.
- The Earth layer contains no call to the terrain server (`/api/…`) and no browser storage (`localStorage`, `indexedDB`).
- Nothing in the Earth layer assumes the site's root: every file it fetches is under a base address it is handed.
- three.js stays the only runtime dependency.
- This is a move, not a redesign: the moved pieces keep their inner workings. No behaviour change rides along.
- Touch is checked with real touches in the iPhone simulator, never with made-up pointer events.
- Tracking is in beads (`bd`), under terragrok-9b8: one issue per task below. No markdown TODO lists.
- Comments and documents in this repo are written in plain words, as the files around them are.
- Existing module files stay where they are in `viewer/src/` in this plan. Sorting them into `earth/` and `kit/` folders belongs to the Kit plan.

## Review Focus

1. **The browser has no 3D graphics.** `createEarth` throws an `Error` whose message says so, and the caller can show it; it does not leave a dark page (see terragrok-nww). Test in Task 5.
2. **No focus was ever set** (a bare page has no player). The Earth centres its detail on the home tile's middle and still streams tiles. Test in Task 5.
3. **A tile's files fail to load** (offline, 404). The Earth reports through `host.say` and `host.onBusy(false)`, never through a page element, and an unbaked grid position is still open sea. Test in Task 4.
4. **The canvas is not the size of the window.** `earth.resize(width, height, pixelRatio)` is the only place sizes come from; the Earth never reads `window.innerWidth`. Test in Task 2 (boundary test) and seen in Task 6 (demo page in a sized box).
5. **An old tab meets a new tile generation.** The address of every bucket file carries the generation, so a tab built for generation 1 never reads generation 2's files. Test in Task 7.

## File Structure

| File | Responsibility |
|---|---|
| `docs/explorer-checklist.md` (new) | What the explorer must still do after each task; where and how to run it |
| `viewer/src/frameMeter.js` (new) | Measures frame times and reports median and 95th percentile |
| `viewer/src/earth/index.js` (new) | The Earth layer's one public entry: `createEarth`, `EARTH_VERSION`, `TILE_GENERATION` |
| `viewer/src/earth/createEarth.js` (new) | The world code moved from `main.js` |
| `viewer/src/earth/version.js` (new) | The two version constants |
| `viewer/src/worldsUrl.js` (modify) | Adds the generation folder to bucket addresses |
| `viewer/src/main.js` (modify) | Loses the world code; uses `earth` |
| `viewer/tests/earthBoundary.test.mjs` (new) | Reads sources and fails when the Earth layer breaks a rule above |
| `viewer/tests/mainIce.test.mjs` (modify) | Reads the moved functions from `createEarth.js` |
| `viewer/earth-demo.html`, `viewer/src/earthDemo.js` (new) | Finish-line check 1: the Earth with a fly camera and nothing else |
| `viewer/vite.config.js` (modify) | Builds the demo page |
| `docs/earth-changes.md` (new) | The Earth's change list, newest first |
| `scripts/deploy_tiles.py`, `tests/test_deploy_tiles.py` (modify) | `--generation N` |
| `AGENTS.md` (modify) | The tile-generation rule, beside the deploy notes |

## The interface every task shares

```js
// viewer/src/earth/index.js
createEarth({
  canvas,            // HTMLCanvasElement
  camera,            // THREE.PerspectiveCamera, owned by the caller
  tiles,             // base address of bucket files; default WORLDS_BASE
  simple = false,    // the Simple ground setting
  sources = {},      // { isLocal(worldId) -> boolean,
                     //   localFile(worldId, suffix) -> Promise<ArrayBuffer|null>,
                     //   serverTiles() -> boolean,
                     //   streamTiles(body) -> Promise<Response> }   all optional
  host = {},         // { onBusy(boolean), say(text), onWorld(worldId, data),
                     //   onChart(), onSettle(), onMapSwitch(fromMeta, toMeta) }   all optional
}) -> earth

earth.renderer, earth.scene, earth.sunLight   // three.js objects
earth.world                                   // getter: { meta, heights, masks, … } or null
earth.settings                                // { vScale, styleMode, sunElevDeg, sunAzimDeg, simple }
earth.set(name, value)                        // change one setting and apply it
earth.setFocus(x, z)                          // where detail centres
earth.setOverhead(boolean)                    // true in a from-above view (was camMode === 'diorama')
earth.load(worldId) -> Promise<void>
earth.ground                                  // { height, bed, masks, climate, slopeDeg, lakeLevel,
                                              //   known, iceCode, look, move, canWalk, bounds }  each (x, z, …)
earth.bergs, earth.calving, earth.seaIce      // what vehicles and riding are handed today
earth.latLonAt(x, z) -> { lat, lon } | null
earth.positionAt(lat, lon) -> { x, z } | null
earth.frame(dt, t)                            // the world's part of a frame, before drawing
earth.render()                                // draws scene with the caller's camera
earth.resize(width, height, pixelRatio)
earth.dispose()
```

`earth.ground` keeps today's function bodies under these names: `height` is `sampleHeight`, `bed` is `sampleBed`, `masks` is `sampleMasks`, `climate` is `sampleClimate`, `slopeDeg` is `sampleSlopeDeg`, `lakeLevel` is `lakeLevelAt`, `known` is `groundKnown`, `iceCode` is `sampleIceCode`, `look` is `sampleLook`, `move` is `resolveWalk`, `canWalk` is `canWalk`, `bounds` is `worldBounds`.

---

### Task 1: The safety net

**Files:**
- Create: `docs/explorer-checklist.md`, `viewer/src/frameMeter.js`
- Modify: `viewer/src/main.js` (start the meter in `animate` when the address has `?frames`)
- Test: `viewer/tests/frameMeter.test.mjs`

**Interfaces:**
- Produces: `createFrameMeter({ seconds = 20, now = () => performance.now() }) -> { tick() -> null | { frames, medianMs, p95Ms } }`. `tick()` is called once a frame and returns the report once, on the first frame after `seconds` have passed.

- [ ] **Step 1: Write the failing test**

```js
// viewer/tests/frameMeter.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFrameMeter } from '../src/frameMeter.js';

test('reports the median and the 95th percentile once, after the time is up', () => {
  let t = 0;
  const meter = createFrameMeter({ seconds: 1, now: () => t });
  const gaps = [...Array(95).fill(10), ...Array(5).fill(40)]; // 1150 ms in all
  let report = null;
  meter.tick();
  for (const g of gaps) { t += g; report ??= meter.tick(); }
  assert.equal(report.medianMs, 10);
  assert.equal(report.p95Ms, 40);
  t += 10;
  assert.equal(meter.tick(), null);
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd viewer && node --test tests/frameMeter.test.mjs`
Expected: FAIL, cannot find `../src/frameMeter.js`

- [ ] **Step 3: Implement `createFrameMeter` in `viewer/src/frameMeter.js`**

- [ ] **Step 4: Wire it into `main.js`**

When `new URLSearchParams(location.search).has('frames')`, call `tick()` at the top of `animate` and, when it returns a report, show it with `showToast` for 60 s and `console.log` it. A phone has no console, so the toast is the read-out.

- [ ] **Step 5: Write `docs/explorer-checklist.md`**

One line each, grouped as: on foot (walk, sprint, jump, swim in sea and lake); each vehicle (boat, canoe, horse, car, glider: summon, ride, leave); the three camera modes; crossing a tile edge and seeing the next tile sharpen; the polar map switch (walk north past the switch and back); an ice wall and a calving; sea ice and riding an iceberg; a volcano's glow and smoke; opening a pre-made close-up; making a close-up; the globe and back with heading kept; go to lat/lon; minimap, names, scale bar; Simple ground on and off; touch controls in the iPhone simulator with real touches; `full` mode with a generated planet streaming tiles (needs `just dev`). End with the three speed places (Step 6) and how to run them.

- [ ] **Step 6: Record the baseline**

Three places, each opened with `&frames` added, in third-person view, standing still for 20 s: the Alps (46.5, 8.0), the Amazon (-3.1, -60.0), the Greenland ice edge (69.2, -50.0). Build each address with `earthTileFor` from `viewer/src/earthFrame.js`. Write the median and 95th-percentile numbers for this machine into the checklist under "Baseline, before the early cut". Leave two empty rows headed "iPhone (the user)" and "2015 MacBook Pro (the user)".

- [ ] **Step 7: Run the tests, commit**

Run: `just test`
Expected: all pass.

```bash
git add docs/explorer-checklist.md viewer/src/frameMeter.js viewer/tests/frameMeter.test.mjs viewer/src/main.js
git commit -m "Explorer checklist and a frame-time meter, before the Earth is cut out (terragrok-9b8)"
```

- [ ] **Step 8: Hand off**

Stop and ask the user to open the three addresses on their iPhone and the 2015 MacBook Pro and report the numbers. Write them into the checklist. Later tasks do not wait on this, but Task 8 needs it.

---

### Task 2: Cut the ties from world code to explorer code, in place

Nothing moves between files yet. Inside `main.js`, the world's functions stop mentioning the player, the camera rig, the panels and the page, and reach them through two objects declared near the top: `host` (callbacks the explorer fills in) and a `view` record (`{ focusX, focusZ, overhead }`) the explorer writes each frame.

**Files:**
- Modify: `viewer/src/main.js`
- Test: `viewer/tests/earthBoundary.test.mjs`

**Interfaces:**
- Produces, inside `main.js`: `const host = { onBusy, say, onWorld, onChart, onSettle, onMapSwitch }` and `const view = { focusX: 0, focusZ: 0, overhead: false }`, with the meanings given in "The interface every task shares". Task 3 turns them into `createEarth`'s `host` option, `setFocus` and `setOverhead`.

- [ ] **Step 1: Write the failing test**

```js
// viewer/tests/earthBoundary.test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/(^|\s)\/\/.*$/gm, '$1').replace(/\/\*[\s\S]*?\*\//g, '');
const earthFile = new URL('../src/earth/createEarth.js', import.meta.url);
const moved = existsSync(earthFile);
const main = read('../src/main.js');

/** The world's functions: these move to createEarth.js in Task 3. */
export const WORLD_FUNCTIONS = [
  'worldBounds', 'notSea', 'standHeight', 'canWalk', 'clampToWalkable', 'resolveWalk', 'worldToGrid',
  'sampleHeight', 'groundKnown', 'sampleBed', 'makeAtlasTexture', 'makeIceTexture', 'makeLookTexture',
  'setLook', 'showSurf', 'replaceTextureData', 'isEarthIce', 'liftAt', 'stitchAtlas', 'newIceFrontClient',
  'canHaveFronts', 'chartWindow', 'chartFailed', 'restitchChart', 'showReadyChart', 'showPlainChart',
  'rebuildChart', 'layOnAtlas', 'showNewDecor', 'showIceFront', 'dropIceFront', 'seaSpan', 'refreshSeaIce',
  'askForSeaIce', 'loadSeaIce', 'refreshVolcanoFx', 'disposeProps', 'disposeDecor', 'disposeHomeDecor',
  'clearTileDecor', 'disposeFar', 'rebuildFarTiles', 'undressedFar', 'dressFarTiles', 'viewFocus',
  'topUpFarTiles', 'topUpTileDecor', 'farMats', 'rebuildTileDecor', 'allRivers', 'allLakes', 'allProps',
  'sizeNewProps', 'updatePropsTransformAll', 'sampleSlopeDeg', 'lakeIndexFor', 'lakeLevelAt', 'sampleMasks',
  'sampleIceCode', 'sampleLook', 'sampleClimate', 'onYoungGround', 'snowyAt', 'coldRockAt', 'treeWetAt',
  'closeGround', 'disposeWorldScene', 'loadWorld', 'fetchWorldData', 'rockOf', 'installWorld',
  'warmUpFarGround', 'syncPoleMarker', 'updatePoleMarker', 'loadSwitchManifest', 'switchFocus',
  'checkMapSwitch', 'prepareSwap', 'startAwayFromHome', 'switchMap', 'swapWorld', 'fogDensityFor',
  'syncFogDensity', 'setFogDensity', 'updateSun', 'updateCalving', 'worldXZAt',
];

/** Names the Earth layer may not mention. */
export const FORBIDDEN = /(?<![\w.$])(player|camRig|keys|vehicles|character|explorer|explorerPin|cursorReticle|touchControls|touchMove|minimap|closeupUi|drillState|catalog|appMode|showToast|bergRide|document|window|localStorage|indexedDB|location)\b/;

const source = (code, name) => code.match(new RegExp(`^ *(async )?function ${name}\\([\\s\\S]*?^ *}`, 'm'))?.[0];

test('the world\'s functions mention nothing of the explorer or the page', () => {
  const code = moved ? read('../src/earth/createEarth.js') : main;
  for (const name of WORLD_FUNCTIONS) {
    const body = source(code, name);
    assert.ok(body, `no function ${name}`);
    const hit = body.match(FORBIDDEN);
    assert.equal(hit, null, `${name} mentions ${hit?.[0]}`);
  }
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `cd viewer && node --test tests/earthBoundary.test.mjs`
Expected: FAIL, naming the first of: `clampToWalkable` (player), `sampleBed` (player), `restitchChart` (camera is allowed; see Step 3), `rebuildFarTiles` (window), `viewFocus`, `loadWorld` (document, vehicles), `installWorld` (player, camRig, appMode), `switchFocus`, `prepareSwap` (window), `startAwayFromHome`, `switchMap`, `swapWorld`, `updateSun` (document).

- [ ] **Step 3: Cut each tie**

The rule for each kind, applied to every function the test names:

| The function reaches for | Replace with |
|---|---|
| the player's place, or `camRig.dioramaCenter`, to centre detail | `view.focusX`, `view.focusZ` |
| `state.camMode === 'diorama'` | `view.overhead` |
| a page element (`#loading`, sliders, labels) | `host.onBusy(true/false)`, or move that line out to an explorer function the world calls through `host` |
| `showToast` | `host.say(text)` |
| `syncWorldPanels`, `syncWorldLinks`, `camRig.dioramaDist = …`, `setStyleMode` after install | one `host.onWorld(worldId, data)` call at the end of `installWorld`; the explorer's handler does those |
| `vehicles.release()`, `settleOnGround`'s player lines | `host.onSettle()` |
| `carryExplorer(fromMeta, toMeta)` and the `explorer` group in `switchMap`/`swapWorld` | `host.onMapSwitch(fromMeta, toMeta)` |
| `window.innerWidth`, `innerHeight`, `devicePixelRatio` | a `size` record `{ width, height, pixelRatio }` the explorer writes on resize |
| `appMode.has('planets')` | `sources.serverTiles()` |
| `detail.simple` | `state.simple`, written by the explorer's `setDetail` |

`camera` stays allowed: the world is handed the caller's camera. `carryExplorer`, `settleOnGround`, `setCameraMode`, `setStyleMode`'s button lines and `showDetail` are explorer functions and stay out of `WORLD_FUNCTIONS`; `updateSun` and `setStyleMode` are each split into a world half (kept under the listed name, or `applyStyle` for the style half, which is then added to `WORLD_FUNCTIONS`) and an explorer half that reads the sliders and buttons.

The explorer writes `view` at the top of `animate`, from what `viewFocus` computes today.

- [ ] **Step 4: Run the tests**

Run: `just test`
Expected: all pass, including `earthBoundary`.

- [ ] **Step 5: Run the checklist**

Run `just viewer`, go through `docs/explorer-checklist.md` in the browser pane and the touch lines in the iPhone simulator. Every line behaves as before.

- [ ] **Step 6: Commit**

```bash
git add viewer/src/main.js viewer/tests/earthBoundary.test.mjs
git commit -m "main.js: the world's functions reach the explorer only through host and view (terragrok-9b8)"
```

---

### Task 3: Lift the world code into createEarth

**Files:**
- Create: `viewer/src/earth/createEarth.js`, `viewer/src/earth/index.js`
- Modify: `viewer/src/main.js`, `viewer/tests/mainIce.test.mjs`, `viewer/tests/earthBoundary.test.mjs`

**Interfaces:**
- Consumes: `host`, `view`, `size`, `sources` from Task 2.
- Produces: `createEarth` and the `earth` object as in "The interface every task shares", except `frame`, `render`, `resize` and the no-graphics error (Task 5) and `sources.localFile` / addresses (Task 4).

- [ ] **Step 1: Add the failing tests to `earthBoundary.test.mjs`**

```js
test('the world lives in createEarth.js and main.js no longer has it', () => {
  assert.ok(moved, 'src/earth/createEarth.js does not exist');
  for (const name of WORLD_FUNCTIONS) assert.equal(source(main, name), undefined, `main.js still has ${name}`);
});

test('createEarth.js keeps no state outside createEarth', () => {
  const code = read('../src/earth/createEarth.js');
  assert.equal(code.match(/^(let|var) /m), null, 'a top-level let or var');
  assert.equal(code.match(/^const \w+ = (new |\[|\{|create[A-Z])/m), null, 'a top-level object or instance');
});

test('main.js imports the Earth only through its entry file', () => {
  assert.match(main, /from '\.\/earth\/index\.js'/);
  assert.equal(main.match(/from '\.\/earth\/(?!index\.js)/), null);
});
```

- [ ] **Step 2: Run and see them fail**

Run: `cd viewer && node --test tests/earthBoundary.test.mjs`
Expected: FAIL, "src/earth/createEarth.js does not exist"

- [ ] **Step 3: Move the code**

`createEarth.js` exports one function, `createEarth(options)`. Its body is, in this order, cut from `main.js` and pasted without edits to the logic:

1. the renderer and scene set-up (today's lines 106 to 204: renderer, scene, `volcanoFx`, `closeTrees`, `iceScenery`, sea ice, `bergs`, `calving`, lights, sky), with `canvas` and `camera` taken from `options` and the camera's own construction left in `main.js`;
2. the world's variables (`world`, the meshes and textures, `atlas` and the chart variables, `tileDecor`, `farDecor`, `tileStream`, `regions`, the pole marker, the map-switch variables, `lakeIndexes`, `iceWorkerRecord`, `chartIceFronts`);
3. `state`'s world fields as `settings` (`vScale`, `styleMode`, `sunElevDeg`, `sunAzimDeg`, `simple`); `camMode` and `autoWalk` stay in `main.js`;
4. `view`, `size`, and `host` and `sources` from `options`, each callback defaulting to a function that does nothing;
5. every function in `WORLD_FUNCTIONS`;
6. the `return` of the `earth` object.

`regions` is created inside `createEarth` (today's comment says "one for the page": it becomes one for the Earth).

In `main.js`: `import { createEarth } from './earth/index.js'`, build the camera, call `createEarth`, then take the functions the explorer calls by bare name with one destructuring (`const { height: sampleHeight, … } = earth.ground`) so the explorer's own lines need no edit. Where the explorer read a world variable that changes (`world`, `terrainMat`, `waterMat`, `atlas`, `tileStream`), it now reads a getter on `earth`. `groundTerrain` (the object vehicles are handed) stays in `main.js` and is built from `earth.ground`, `earth.bergs` and `earth.seaIce`.

`earth.positionAt(lat, lon)` is `worldXZAt`. `earth.latLonAt(x, z)` is the body of `explorerLatLon` with the place passed in; `explorerLatLon` stays in `main.js` and calls it with the player's place.

`viewer/src/earth/index.js` re-exports `createEarth`.

- [ ] **Step 4: Point `mainIce.test.mjs` at the new file**

Its `source(name)` reads `main.js`. For each function it asks for that is in `WORLD_FUNCTIONS`, read `src/earth/createEarth.js` instead, and allow leading spaces in the pattern (the functions are indented now). No assertion changes.

- [ ] **Step 5: Run the tests**

Run: `just test`
Expected: all pass.

- [ ] **Step 6: Build**

Run: `cd viewer && npm run build`
Expected: builds with no missing-name errors.

- [ ] **Step 7: Run the checklist**

As Task 2, Step 5, the whole list, plus the browser console: no errors while going through it.

- [ ] **Step 8: Commit**

```bash
git add viewer/src/earth viewer/src/main.js viewer/tests/mainIce.test.mjs viewer/tests/earthBoundary.test.mjs
git commit -m "The world moves out of main.js into createEarth (terragrok-9b8)"
```

---

### Task 4: Sources and addresses are handed in

**Files:**
- Modify: `viewer/src/earth/createEarth.js`, `viewer/src/main.js`, `viewer/src/tileStream.js`, `viewer/src/regionFiles.js`, `viewer/src/seaIce.js` (wherever each fetches)
- Test: `viewer/tests/earthBoundary.test.mjs`, `viewer/tests/earthSources.test.mjs`

**Interfaces:**
- Produces: `createEarth`'s `tiles` and `sources` options as in the shared interface, and inside `createEarth.js` one function `fetchFile(name, { json = false, optional = false } = {}) -> Promise<ArrayBuffer | object | null>` that every bucket request in the Earth layer goes through. `fetchFile` asks `sources.isLocal` / `sources.localFile` first, else fetches `worldsUrl(name, tiles)`.
- `createTileStreamController` gains an option `postStream = null`: when null it never calls the server.

- [ ] **Step 1: Write the failing tests**

In `earthBoundary.test.mjs`:

```js
test('the Earth layer calls no server, keeps nothing in the browser, and fetches in one place', () => {
  const code = read('../src/earth/createEarth.js');
  assert.equal(code.match(/\/api\//), null);
  assert.equal(code.match(/localCloseups\.js|appMode\.js/), null);
  assert.equal([...code.matchAll(/(?<![\w.])fetch\(/g)].length, 1, 'fetch( appears once, in fetchFile');
});
```

In `earthSources.test.mjs`, with `fetchFile` exported for the test as `makeFetchFile({ tiles, sources, fetch })`:

```js
test('a local world is read from the source, the rest from the tiles address', async () => {
  const asked = [];
  const fetchFile = makeFetchFile({
    tiles: 'https://t.example/g',
    sources: { isLocal: (id) => id.startsWith('earth_closeup_local_'), localFile: async (id, s) => new TextEncoder().encode(`${id}.${s}`).buffer },
    fetch: async (url) => (asked.push(url), new Response('{}')),
  });
  assert.equal(new TextDecoder().decode(await fetchFile('earth_closeup_local_1.json')), 'earth_closeup_local_1.json');
  await fetchFile('earth_x1_y2.json');
  assert.deepEqual(asked, ['https://t.example/g/earth_x1_y2.json']);
});

test('a missing optional file is null; a missing needed file throws with its name', async () => {
  const fetchFile = makeFetchFile({ tiles: '/worlds', sources: {}, fetch: async () => new Response('', { status: 404 }) });
  assert.equal(await fetchFile('earth_x1_y2.rock.u8', { optional: true }), null);
  await assert.rejects(fetchFile('earth_x1_y2.json'), /earth_x1_y2\.json/);
});

test('with no postStream, the tile stream never calls the server', async () => {
  // createTileStreamController({ …, postStream: null }) on a generated world: tick it and assert globalThis.fetch was not called with /api/
});
```

Write the third test's body against `tileStream.js`'s existing test helpers in `viewer/tests/tileStream.test.mjs`.

- [ ] **Step 2: Run and see them fail**

Run: `cd viewer && node --test tests/earthBoundary.test.mjs tests/earthSources.test.mjs`
Expected: FAIL (`/api/` and several `fetch(` in `createEarth.js`; `makeFetchFile` not exported)

- [ ] **Step 3: Implement**

- `makeFetchFile` and its use for every request in `createEarth.js` (`fetchWorldData`, `loadSwitchManifest`, the sea-ice file, the rock raster).
- `tileStream.js` and `regionFiles.js` take the base address and, for the stream, `postStream`, as options; `createEarth` passes `tiles` and `sources.streamTiles`.
- `main.js` passes `sources: { isLocal: isLocalId, localFile: getLocalFile, serverTiles: () => appMode.has('planets'), streamTiles: (body) => fetch('/api/tiles/stream', …) }`, lifting the request that `tileStream.js` makes today.
- A failed load ends with `host.onBusy(false)` and `host.say(message)`; the explorer's `say` is `showToast`.

- [ ] **Step 4: Run the tests, then the checklist lines for close-ups made in the browser and for `full` mode**

Run: `just test`; then `just dev` and check a generated planet still streams tiles, and a close-up made in the browser still opens.

- [ ] **Step 5: Commit**

```bash
git add viewer/src viewer/tests
git commit -m "createEarth is handed where files come from; no server call or browser storage inside it (terragrok-9b8)"
```

---

### Task 5: The frame, the size and the missing-graphics error

**Files:**
- Modify: `viewer/src/earth/createEarth.js`, `viewer/src/main.js`
- Test: `viewer/tests/earthBoundary.test.mjs`, `viewer/tests/earthStart.test.mjs`

**Interfaces:**
- Produces: `earth.frame(dt, t)`, `earth.render()`, `earth.resize(width, height, pixelRatio)`, `earth.dispose()`; `createEarth` throws `Error('This browser has no 3D graphics (WebGL)')` when the renderer cannot be made; exported for tests, `startFocus(meta) -> { x: 0, z: 0 }`.

- [ ] **Step 1: Write the failing tests**

```js
// earthStart.test.mjs
test('with no 3D graphics, createEarth says so', () => {
  const canvas = { getContext: () => null, addEventListener() {}, removeEventListener() {}, style: {}, width: 1, height: 1 };
  assert.throws(() => createEarth({ canvas, camera: {} }), /no 3D graphics/);
});

test('before any focus is set, detail centres on the home tile\'s middle', () => {
  assert.deepEqual(startFocus({ worldSpan: 4800 }), { x: 0, z: 0 });
});
```

In `earthBoundary.test.mjs`: `main.js` has no `renderer.render(` and no `renderer.setSize(`; `createEarth.js` has no `requestAnimationFrame`.

- [ ] **Step 2: Run and see them fail**

Run: `cd viewer && node --test tests/earthStart.test.mjs tests/earthBoundary.test.mjs`

- [ ] **Step 3: Implement**

`earth.frame(dt, t)` takes the world's lines of `animate`: the chart and decor upkeep at its top, `bergs.step`, `updateCalving`, `checkMapSwitch`, `updatePoleMarker`, the sun following the focus, every `uTime` / `uFocusPos` uniform, `volcanoFx.update`, `iceScenery.update` and `setBergs`, the sky following the camera. `closeTrees.update` and `aimTrees` need the player's height and the riding state: they stay in `main.js` and call `earth.closeTrees`. `main.js` keeps `requestAnimationFrame`, its own updates, and calls `earth.frame(dt, t)` then `earth.render()` where it called `renderer.render` before. The order of calls within a frame stays as it is today.

`earth.resize` is called from the explorer's resize handler and once at start. `earth.dispose` runs `disposeWorldScene` and `renderer.dispose()`.

The explorer catches the no-graphics error at start and shows its message on the page: this closes terragrok-nww if the user agrees it does; say so in the hand-off.

- [ ] **Step 4: Run the tests and the whole checklist**

Run: `just test`, then the checklist.

- [ ] **Step 5: Commit**

```bash
git add viewer/src viewer/tests
git commit -m "createEarth owns its frame work, drawing and size; says when there is no 3D graphics (terragrok-9b8)"
```

---

### Task 6: The demo page (finish-line check 1)

**Files:**
- Create: `viewer/earth-demo.html`, `viewer/src/earthDemo.js`
- Modify: `viewer/vite.config.js` (a third input, `earthDemo`)
- Test: `viewer/tests/earthBoundary.test.mjs`

**Interfaces:**
- Consumes: everything in the shared interface.

- [ ] **Step 1: Write the failing test**

```js
test('the demo page uses the Earth\'s entry file and nothing of the explorer', () => {
  const demo = read('../src/earthDemo.js');
  const imports = [...demo.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ['./earth/index.js', 'three']);
  const html = readFileSync(new URL('../earth-demo.html', import.meta.url), 'utf8');
  assert.equal(html.match(/hud-left|style\.css|main\.js/), null);
  assert.ok(demo.split('\n').length <= 60, 'the demo stays small');
});
```

- [ ] **Step 2: Run and see it fail**

- [ ] **Step 3: Write the page**

`earth-demo.html`: a `<canvas>` inside a box 80% of the window wide and high (so `resize` is exercised), a line of text for messages, and the script. `earthDemo.js`: make a `PerspectiveCamera`, `createEarth({ canvas, camera, host: { say } })` inside a `try` that shows the no-graphics message, `earth.load` the tile holding 46.5° N, 8.0° E (`earth_x…_y…`: work the id out once with `earthTileFor` and write it as a constant), then a loop that moves the camera in a slow circle 600 units above `earth.ground.height` of the point below it, calls `earth.setFocus`, `earth.frame`, `earth.render`. The arrow keys change the circle's centre.

- [ ] **Step 4: Run the tests; open the page**

Run: `just test`; `just viewer`; open `http://127.0.0.1:5173/earth-demo.html`.
Expected: mountains, water, trees and sky, tiles arriving as the camera moves; nothing of the explorer on the page; no console errors. Check it in the iPhone simulator too.

- [ ] **Step 5: Commit**

```bash
git add viewer/earth-demo.html viewer/src/earthDemo.js viewer/vite.config.js viewer/tests/earthBoundary.test.mjs
git commit -m "A page that shows the Earth with nothing of the explorer on it (terragrok-9b8)"
```

---

### Task 7: The Earth's version and tile generations

**Files:**
- Create: `viewer/src/earth/version.js`, `docs/earth-changes.md`
- Modify: `viewer/src/earth/index.js`, `viewer/src/worldsUrl.js`, `scripts/deploy_tiles.py`, `AGENTS.md`
- Test: `viewer/tests/worldsUrl.test.mjs`, `tests/test_deploy_tiles.py`

**Interfaces:**
- Produces: `EARTH_VERSION = '1.0.0'`, `TILE_GENERATION = 1` (exported from `earth/index.js`); `generationPath(n) -> ''` for 1 and `` `g${n}/` `` above; `worldsUrl(name, base = WORLDS_BASE, generation = TILE_GENERATION)`; `deploy_tiles.py --generation N` (default 1).

- [ ] **Step 1: Write the failing tests**

```js
// worldsUrl.test.mjs, added
test('generation 1 is the bucket\'s root; later ones have a folder', () => {
  assert.equal(worldsUrl('earth_manifest.json', 'https://t.example', 1), 'https://t.example/earth_manifest.json');
  assert.equal(worldsUrl('earth_manifest.json', 'https://t.example/', 2), 'https://t.example/g2/earth_manifest.json');
  assert.equal(worldsUrl('regions/index.json', '/worlds', 3), '/worlds/g3/regions/index.json');
});
```

```python
# tests/test_deploy_tiles.py, added, following the file's existing dry-run tests
def test_generation_2_goes_to_its_own_folder(...):
    # --dry-run --generation 2: every destination printed starts with s3://<bucket>/g2/
def test_generation_1_is_the_root_as_before(...):
    # --dry-run with no --generation prints the same destinations as before this change
def test_generation_must_be_a_whole_number_from_1(...):
    # --generation 0 and --generation x exit with status 2 before any aws call
```

- [ ] **Step 2: Run and see them fail**

Run: `cd viewer && node --test tests/worldsUrl.test.mjs` and `uv run --with pytest pytest tests/test_deploy_tiles.py -q`

- [ ] **Step 3: Implement**

`--generation` applies to every kind of upload the script does (tiles, `--closeup-pieces`, `--regions`, `--sea-ice`, `--remove`) and to the cache purge's addresses.

- [ ] **Step 4: Write the rule into `AGENTS.md`, beside the deploy notes**

In plain words: a change to bucket files that the deployed code reads correctly is uploaded in place; a change the deployed code would misread or show wrongly starts a new generation (raise `TILE_GENERATION`, upload with `--generation N`, deploy the site after the upload); the old generation's files are left alone until the user says to remove them; the two examples from the spec. Add that a raised `TILE_GENERATION` is a line in `docs/earth-changes.md`.

- [ ] **Step 5: Start `docs/earth-changes.md`**

One entry, `1.0.0` (2026-12-28): the Earth can be started on its own with `createEarth`; reads tile generation 1.

- [ ] **Step 6: Run the tests, commit**

Run: `just test`

```bash
git add viewer/src/earth viewer/src/worldsUrl.js viewer/tests/worldsUrl.test.mjs scripts/deploy_tiles.py tests/test_deploy_tiles.py AGENTS.md docs/earth-changes.md
git commit -m "The Earth has a version, and tiles have generations (terragrok-9b8)"
```

---

### Task 8: Check it all, and hand the speed check to the user

**Files:**
- Modify: `docs/explorer-checklist.md`

- [ ] **Step 1: Run everything**

Run: `just test` and `cd viewer && npm run build` and `scripts/deploy_site.sh --build-only --tiles-url https://example.invalid/worlds`
Expected: all pass; the build names the tiles address.

- [ ] **Step 2: Go through the whole checklist**, in the browser pane and the iPhone simulator, and the demo page.

- [ ] **Step 3: Measure the three speed places** on this machine and write the numbers under "After the early cut". A median or 95th percentile more than 10% above the baseline is a failure of this plan: find the cause before going on.

- [ ] **Step 4: Report the size of `main.js`** (lines before and after) in the hand-off.

- [ ] **Step 5: Commit and push**

```bash
git add docs/explorer-checklist.md
git commit -m "Explorer checklist: results after the early cut (terragrok-9b8)"
git pull --rebase
git push
```

- [ ] **Step 6: Hand off to the user**

Ask the user to measure the three places on the iPhone and the 2015 MacBook Pro and compare with their baseline. The work is not merged to main, and the site is not deployed, until they report the numbers match.
