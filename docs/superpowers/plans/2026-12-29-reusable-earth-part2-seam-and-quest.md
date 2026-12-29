# Reusable Earth, part 2: what a game needs, and the quest game v1 (terragrok-fti)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add to the Earth what a game needs (step 2 of the design), and build the geography quest game on it in `games/quest/` (step 3).

**Architecture:** The Earth (`viewer/src/earth/`) gains ground questions at a point, distance, placed things, per-frame callbacks and scenery switches, and becomes version 1.1.0. A new Kit entry file (`viewer/src/kit/index.js`) starts the explorer's ground page and globe page "hosted": it copies that page's skeleton into the game's page, loads the explorer's code, hands it the game, and the explorer hides what the game switches off. The quest game imports only `terragrok` (the Earth's entry file), `terragrok/kit`, `three` and its own files.

**Tech Stack:** three.js 0.174, Vite 6 (the viewer's one project), `node --test`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-28-reusable-earth-design.md` (steps 2 and 3, "Where things live", "Versions").

## Global Constraints

- three.js is the only runtime dependency. Add none.
- The Earth layer's rules hold for every file in `viewer/src/earth/`: no page elements but its canvas, no page-wide state, no `document`, `window`, `localStorage`, `location`, no knowledge of a player, character or vehicle. `viewer/tests/earthBoundary.test.mjs` checks them; keep it passing and extend it, never weaken it.
- The explorer, opened the ordinary way (`/index.html`, `/planet.html`), behaves exactly as before: same panels, same links, same frame order. Every change to `main.js`, `planet.js` and `earthPicker.js` does nothing unless a game is hosted.
- A hosted game sees Earth only: no generated planets, no close-ups, no call to the terrain server.
- The base Earth shows the world without people. The game adds only its beacon.
- The game is run locally. Nothing here deploys it, and `npm run build` in `viewer/` must not put any of it in `dist`.
- The game's files import only `terragrok`, `terragrok/kit`, `three` and files of `games/quest/`. A test fails otherwise.
- Tests: from `viewer/`, `node --test 'tests/*.test.mjs'` (there is no `npm test`); from the repo root, `node --test 'games/quest/tests/*.test.mjs'`. Both must pass at every commit. `cd viewer && npm run build` must succeed.
- Commit only the files you changed, by path (`git add <path> …`). Never `git add -A` or `git add .`: the worktree holds the user's uncommitted close-up files under `viewer/public/worlds/`, which must not be committed, changed or removed.
- Never run `aws`, `tofu`, `wrangler`, `scripts/deploy_site.sh`, `scripts/deploy_tiles.py` or `scripts/ground30_release.py`.
- A dev server may be running on port 5173; do not stop it. If you need one and none answers, start your own on another port (`cd viewer && npx vite --port 5199`) and stop that one, by its process id, when done.
- Comments say what the code does or why, in plain words, in the style of the files around them.
- Commit messages end with `(terragrok-fti)` and the line `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Review Focus

1. A thing placed before any world is loaded, or at a place the current map does not hold (the other pole's map): it is hidden, not left at the origin, and shows itself once its place is on the map. (Task 1)
2. A per-frame callback that removes itself, or another, while the callbacks run; and one that throws: the others still run and the Earth still draws. (Task 1)
3. Stored quest state that is not JSON, or names a quest or a difficulty that no longer exists: the game starts clean and does not throw. (Task 5)
4. A hosted ground page opened with `?world=` naming a close-up or a generated planet: it goes to the game's map page, and opens nothing. (Task 4)
5. The player's place is unknown for a frame (`where()` gives null during a map switch): the game does not mark the quest found and does not throw. (Task 6)

---

### Task 1: Placed things, per-frame code, distance and ground questions

**Files:**
- Create: `viewer/src/earth/geo.js`, `viewer/src/earth/placed.js`, `viewer/src/earth/frameCalls.js`
- Modify: `viewer/src/earth/createEarth.js`, `viewer/src/earth/index.js`
- Test: `viewer/tests/earthSeam.test.mjs` (new), `viewer/tests/earthBoundary.test.mjs`

**Interfaces:**
- Consumes: inside `createEarth`: `worldXZAt(lat, lon)` (null when the place is not on the current map), `standHeight(x, z)`, `sampleHeight`, `sampleMasks`, `sampleClimate`, `sampleSlopeDeg`, `groundKnown`, `state.vScale`, `scene`; `isSeaCell(elevWorld, lakeMask)` and `LAKE_ZONE_MASK` from `viewer/src/zones.js`.
- Produces:
  - `distanceMetres(a, b)`, `a` and `b` `{ lat, lon }` in degrees: great-circle metres on a sphere of radius 6,371,008.8 m. Exported from `geo.js` and from `earth/index.js`, and also on the object `createEarth` returns as `earth.distanceMetres`.
  - `createPlaced({ positionAt, heightAt, add, remove })` in `placed.js`, pure (no three.js import): returns `{ place(object, { lat, lon }, { lift = 0 } = {}), settle(), size }`. `place` calls `add(object)`, settles that one thing at once, and returns a handle `{ object, moveTo({ lat, lon }), remove() }`. `settle()` does, for every placed thing: `p = positionAt(lat, lon)`; if `p` is null, `object.visible = false`; else `object.position.set(p.x, heightAt(p.x, p.z) + lift, p.z)` and `object.visible = true`. `remove()` calls `remove(object)` and is harmless when called twice. `place` throws a `TypeError` naming the argument when `lat` or `lon` is not a finite number.
  - `createFrameCalls()` in `frameCalls.js`, pure: returns `{ add(fn) → off(), run(dt, t) }`. `run` calls each callback that was there when it began, in the order added, skips one removed during the run, and when one throws logs it with `console.error` and goes on to the next.
  - On the Earth object: `earth.place(object, { lat, lon }, { lift })` (the handle above; step 3 says which height a thing stands at), `earth.onFrame(fn)` returning the function that removes it, `earth.distanceMetres`, and `earth.ground.at(x, z)` returning `{ loaded, height, water, climate, slopeDeg }`: `loaded` is `groundKnown(x, z)`; `height` is `sampleHeight(x, z)`; `water` is `'sea'`, `'lake'`, `'river'` or `null`; `climate` is `sampleClimate(x, z)` (may be null); `slopeDeg` is `sampleSlopeDeg(x, z)`.

- [ ] **Step 1: Write the failing tests** in `viewer/tests/earthSeam.test.mjs`:
  - `distanceMetres({lat:0,lon:0},{lat:0,lon:1})` is within 1 m of `111195`; the same point twice gives `0`; `{lat:89,lon:0}` to `{lat:89,lon:180}` is within 1 km of `222390`; `{lat:10,lon:179.5}` to `{lat:10,lon:-179.5}` is under 120 km (the short way round).
  - `createPlaced` with stand-in objects (`{ visible: true, position: { set(x, y, z) { … } } }`): a thing placed where `positionAt` gives null is hidden and `add` was still called; after `positionAt` starts answering and `settle()` runs it is visible at `(x, heightAt + lift, z)`; `moveTo` then `settle()` moves it; `remove()` calls `remove` once even when called twice, and `settle()` no longer touches the object; `place(obj, { lat: NaN, lon: 0 })` throws `TypeError`.
  - `createFrameCalls`: callbacks run in the order added with `(dt, t)`; one that removes itself during a run is not called on the next run and the one after it still runs this time; one that removes a later one stops that one being called in the same run; one that throws does not stop the next (stub `console.error` for the test and check it was called once).
- [ ] **Step 2: Run** `cd viewer && node --test tests/earthSeam.test.mjs`. Expected: fails, the three modules do not exist.
- [ ] **Step 3: Write** `geo.js`, `placed.js`, `frameCalls.js`, and wire them into `createEarth.js`:
  - `const placed = createPlaced({ positionAt: worldXZAt, heightAt, add: (o) => scene.add(o), remove: (o) => scene.remove(o) })`, where `heightAt(x, z)` is the height at which a thing standing there is drawn. Find how the explorer turns `standHeight` into the `y` it draws its character at (`main.js`, `settleOnGround` and `footFloor`) and use the same rule for the vertical scale, so that a placed thing stands where the character's feet would. Say in your report which rule that is.
  - `const frameCalls = createFrameCalls()`.
  - In `afterMove`, after `updatePoleMarker(t)` and before the sun is placed, call `frameCalls.run(_dt, t)` then `placed.settle()`. (After the map switch, so a callback sees the new map; callbacks before settle, so a `moveTo` made in a callback shows in the same frame.) Rename `_dt` to `dt`.
  - `water` in `ground.at`: `'sea'` when `isSeaCell(sampleHeight(x, z), masks.lake)`; else `'lake'` when `masks.lake >= LAKE_ZONE_MASK`; else `'river'` when the explorer would be in a river there. Find the test the explorer uses to decide it is swimming or wading in a river (`main.js`, `updateOnFoot` and `updateTelemetry`) and use the same threshold on `masks.river`; say in your report which. Else `null`.
  - Add `place`, `onFrame`, `distanceMetres` to the returned object and `at` to `ground`. `dispose()` also removes every placed thing from the scene.
- [ ] **Step 4: Extend `earthBoundary.test.mjs`:** add `distanceMetres` to what `index.js` must export; the frame-order test ("the Earth's own steps of a frame keep their order") gains stand-ins `frameCalls: { run: say('calls') }` and `placed: { settle: say('placed') }` and expects `['switch', 'pole', 'calls', 'placed', 'terrain', …]`; a new test that `geo.js`, `placed.js` and `frameCalls.js` match none of `FORBIDDEN` and that `placed.js` and `frameCalls.js` import nothing.
- [ ] **Step 5: Run** `cd viewer && node --test 'tests/*.test.mjs'` and `npm run build`. Expected: all pass, build succeeds.
- [ ] **Step 6: Commit** the files above.

### Task 2: Scenery switches, version 1.1.0

**Files:**
- Modify: `viewer/src/earth/createEarth.js`, `viewer/src/earth/version.js`, `docs/earth-changes.md`, `viewer/src/main.js` (one function, below), `AGENTS.md` (nothing but what step 5 names)
- Test: `viewer/tests/earthSeam.test.mjs`, `viewer/tests/worldsUrl.test.mjs`, `viewer/tests/earthBoundary.test.mjs`

**Interfaces:**
- Consumes: `set(name, value)` and its `applySetting` table, `state`, `allProps()`, `closeTrees`, `grassObj`, `volcanoFx`, `setOverhead`, `applyStyle` in `createEarth.js`.
- Produces: three new settings, each `true` by default and changed with `earth.set(name, boolean)`: `trees` (the trees, bushes and rocks of every tile and the close trees round the focus), `grass` (the grass ring), `volcanoes` (smoke, glow and lava). Each can also be given to `createEarth` as an option of the same name, `createEarth({ …, trees: false })`, and then holds from the first frame. `EARTH_VERSION` is `'1.1.0'`.

- [ ] **Step 1: Write the failing tests.** In `earthSeam.test.mjs`, in the manner of `earthBoundary.test.mjs` (functions lifted out of the source and run on stand-ins; `createEarth` itself needs a GPU): `set('trees', false)` hides every group of `allProps()` and the close trees, and `set('trees', true)` shows them again; a tile's props that arrive while `trees` is false are hidden when they arrive (find the place where a tile's props group is added to the scene and test the function that does it); `set('grass', false)` hides the grass, and `setOverhead(false)` or `applyStyle(0)` afterwards does not show it again; `set('volcanoes', false)` hides them; `set('nope', true)` still throws. In `worldsUrl.test.mjs`: the version is `'1.1.0'`.
- [ ] **Step 2: Run** the two test files. Expected: fail.
- [ ] **Step 3: Implement.** One function per switch in the `applySetting` table. Every place that today decides whether the grass shows (`setOverhead`, `applyStyle`, where the grass is built) must also ask `state.grass`; every place that adds trees or props to the scene must ask `state.trees`; the same for `volcanoFx` and `state.volcanoes`. Hide, do not dispose: a switch back on shows what is there at once. `createEarth` reads the three options into `state` before anything is built.
- [ ] **Step 4: In `main.js`,** `trunksHere()` returns no trunks while `earth.settings.trees` is false, so a walker is not stopped by trees that are not drawn. Nothing else in `main.js` changes.
- [ ] **Step 5: Version.** `EARTH_VERSION = '1.1.0'`. Add to `docs/earth-changes.md`, above 1.0.0:

  ```markdown
  ## 1.1.0 (2026-12-29)

  - `earth.place(object, { lat, lon })` keeps a three.js object standing on the ground at a place on the globe.
  - `earth.onFrame(fn)` runs code each frame, before the picture is drawn.
  - `earth.ground.at(x, z)` answers the ground questions at a point in one call.
  - `earth.distanceMetres(a, b)`, also exported by itself.
  - Switches for optional scenery: `trees`, `grass`, `volcanoes`.
  - Reads tile generation 1.
  ```
- [ ] **Step 6: Run** all viewer tests and the build. Expected: pass.
- [ ] **Step 7: Commit.**

### Task 3: Page addresses in one place

**Files:**
- Create: `viewer/src/pages.js`
- Modify: every file in `viewer/src/` that writes `/index.html` or `/planet.html` as a string (today: `main.js`, `planet.js`, `earthPicker.js`, `globeTrip.js`; find the rest with `grep -rn "index\.html\|planet\.html" viewer/src`)
- Test: `viewer/tests/pages.test.mjs` (new); existing tests of `globeTrip.js` keep passing unchanged

**Interfaces:**
- Produces: `pages.js` exports `pages`, an object `{ ground: '/index.html', map: '/planet.html' }`, and `setPages({ ground, map })`, which replaces both (each must be a string starting with `/`, else it throws). Every address the code builds for the ground page starts from `pages.ground`, and for the map page from `pages.map`. Read `pages.ground` at the moment the address is built, never copy it into a constant at import time.

- [ ] **Step 1: Write the failing test** in `pages.test.mjs`: the defaults; `setPages({ ground: '/quest/ground.html', map: '/quest/map.html' })` changes what `globeUrl(...)` and `explorerUrl(...)` of `globeTrip.js` start with, and `setPages` back to the defaults restores them (do this in a `try`/`finally` so other tests are not affected); `setPages({ ground: 'x', map: '/m' })` throws; reading the source of every `.js` file in `viewer/src/` except `pages.js`, with comments stripped as `earthBoundary.test.mjs` strips them, no string literal contains `/index.html` or `/planet.html`.
- [ ] **Step 2: Run it.** Expected: fails.
- [ ] **Step 3: Write `pages.js` and replace every literal.** `` `/index.html?world=${id}` `` becomes `` `${pages.ground}?world=${id}` ``, and so on. In text shown to the user (the loading-screen message in `main.js` that names `/planet.html`), use `pages.map` too. `viewer/tests/earthBoundary.test.mjs` has a regular expression that matches that message with `\/planet\.html` in it: change the expression to match the new code, keeping what it checks.
- [ ] **Step 4: Run** all viewer tests and the build. Expected: pass. Then, with the dev server, `curl -s localhost:5173/src/main.js | grep -c "pages\."` is above 10.
- [ ] **Step 5: Commit.**

### Task 4: The Kit's entry file and the hosted ground page

**Files:**
- Create: `viewer/src/kit/index.js`, `viewer/src/kit/hosted.js`, `viewer/src/kit/adoptPage.js`
- Modify: `viewer/src/main.js`
- Test: `viewer/tests/kitHosted.test.mjs` (new), `viewer/tests/earthBoundary.test.mjs`

**Interfaces:**
- Consumes: `pages`, `setPages` (Task 3); `parseAppMode` from `appMode.js`; in `main.js`: `init`, `labelSettings`, `setLabelLayers`, `syncNamesSection`, `syncGeoPanel`, `syncCloseupSection`, `refreshCloseups`, `installSuggestionBox`, `explorerLatLon`, `showToast`, `EARTH_WORLD_ID`, `isLocalId`.
- Produces:
  - `hosted.js` (pure, no page access): `OFF = ['goTo', 'closeups', 'worldList', 'suggestions']`; `normalizeGame(game)` returns `{ pages: { ground, map }, off: Set, names: { countries, cities, water } | null, latLon: boolean }` (`off` defaults to empty, `names` to null meaning "as the player sets them", `latLon` to true) and throws an `Error` naming the fault when `pages.ground` or `pages.map` is missing or when `off` holds a name not in `OFF`; `setGame(game)` normalizes and keeps it; `hostedGame()` returns it or null; `isOff(name)` is false when nothing is hosted; `whenReady()` returns a promise and `ready(api)` resolves it.
  - `adoptPage.js`: `adoptPage(url, doc = document)` fetches `url`, parses it, appends the fetched head's `<style>` elements to `doc.head`, and puts the fetched body's children, except `<script>` elements, at the start of `doc.body`, in order, ahead of what is there. It copies the fetched body's `class`. It rejects with an `Error` naming `url` when the fetch fails.
  - `kit/index.js` exports `hostExplorer(game)`: `setGame(game)`, `setPages(game.pages)`, `await adoptPage('/index.html')`, `await import('../main.js')`, and returns `whenReady()`, which resolves to `{ earth, where(), say(text) }`: `where()` is the player's `{ lat, lon }` or null, `say` is the explorer's toast. (`hostMap` is Task 5.)
  - In `main.js`, when `hostedGame()` is not null:
    - the app mode is `parseAppMode('{"mode":"earth"}')`, whatever `/app-config.json` says, and that file is not fetched;
    - a `?world=` that does not match an Earth tile id (use the `TILE_ID` pattern of `globeTrip.js`, exporting it), or is a local close-up, goes to `pages.map` with `location.replace` and opens nothing;
    - `off` has `goTo`: `#geo-form` and `#geo-status` are hidden and a submit does nothing;
    - `latLon` is false: `#geo-here` is hidden. When both are so, the whole `#geo` panel stays hidden;
    - `off` has `closeups`: `#section-closeup` and `#closeup-link` stay hidden whatever the world, the list of close-ups is not fetched, and `createCloseupAtPin` returns at once;
    - `off` has `worldList`: `#section-world` stays hidden;
    - `off` has `suggestions`: `installSuggestionBox` is not called and every `[data-suggest-open]` element is hidden;
    - `names` is given: the name layers are exactly `names`, they are neither read from nor saved to the browser's storage, `#section-names` and `#help-names-hint` stay hidden, and the `N` key does nothing;
    - at the end of `init`, after the first `animate` call, `ready({ earth, where: () => explorerLatLon(), say: showToast })`.

- [ ] **Step 1: Write the failing tests** in `kitHosted.test.mjs`:
  - `normalizeGame`: defaults; an unknown `off` name throws and the message names it; a missing `pages.map` throws; `names: { cities: true }` gives `{ countries: false, cities: true, water: false }`.
  - `isOff('goTo')` is false before `setGame`, true after `setGame({ pages, off: ['goTo'] })`. (Add a `clearGame()` for tests, exported but not from `kit/index.js`.)
  - `whenReady()` resolves with what `ready` is given, whether `ready` is called before or after.
  - `adoptPage` with a stand-in `doc` and a stubbed `globalThis.fetch` and `DOMParser`: if a DOM stand-in is too heavy to write under node, split out a pure `splitPage(html)` that returns `{ styles: string[], body: string, bodyClass: string }` (the body's markup with every `<script …>…</script>` removed) and test that instead on a page with two styles, a script in the head, a script in the body and a body class; then `adoptPage` is the few lines that put `splitPage`'s answer on the page.
  - Review Focus 4, in the manner of `earthBoundary.test.mjs`: lift out of `main.js` the function that decides whether a hosted page may open a world (write it as a named function, `hostedMayOpen(worldId)`), and check it refuses `earth_closeup_arvada`, a local close-up id, `demo_island` and an empty value, and accepts `earth_x41_y28` and `earth_n_x00_y01`.
  - Source checks on `main.js`: it imports `./kit/hosted.js`; `installSuggestionBox(` is reached only where `isOff('suggestions')` is false; `kit/index.js` does not import `main.js` statically (only `import('../main.js')`).
- [ ] **Step 2: Run it.** Expected: fails.
- [ ] **Step 3: Implement** `hosted.js`, `adoptPage.js`, `kit/index.js`, and the `main.js` changes. `main.js` reads the page's elements while it is imported, so the skeleton must be on the page before the import: `hostExplorer` awaits `adoptPage` first. Keep each `main.js` change next to the code it changes and behind `isOff(...)` or `hostedGame()`.
- [ ] **Step 4: Update `earthBoundary.test.mjs`:** the test that pins `init`'s first-world failure message may need its expression updated if `init` changed shape; keep what it checks. Add: nothing in `viewer/src/earth/` imports from `viewer/src/kit/`.
- [ ] **Step 5: Run** all viewer tests and the build. Expected: pass. Check the ordinary explorer still starts: `curl -s localhost:5173/index.html | grep -c main.js` is 1 and `curl -s -o /dev/null -w '%{http_code}' localhost:5173/src/kit/index.js` is 200.
- [ ] **Step 6: Commit.**

### Task 5: The hosted map page, and the game's wiring, data and start page

**Files:**
- Modify: `viewer/src/kit/index.js`, `viewer/src/planet.js`, `viewer/src/earthPicker.js`, `viewer/vite.config.js`, `justfile`, `AGENTS.md`
- Create: `viewer/build/gamePages.js`, `games/quest/index.html`, `games/quest/start.js`, `games/quest/quests.js`, `games/quest/state.js`, `games/quest/difficulty.js`, `games/quest/gameOptions.js`, `games/quest/quest.css`
- Test: `games/quest/tests/state.test.mjs`, `games/quest/tests/boundary.test.mjs`, `viewer/tests/kitHosted.test.mjs`

**Interfaces:**
- Consumes: `hostedGame`, `isOff`, `setGame`, `adoptPage`, `setPages`, `whenReady`, `ready` (Task 4); `pages` (Task 3).
- Produces:
  - `hostMap(game)` in `kit/index.js`: as `hostExplorer`, with `/planet.html` and `import('../planet.js')`; resolves when the map page has started, with no value.
  - In `planet.js` and `earthPicker.js`, when a game is hosted: the app mode is Earth only (as in Task 4, `/app-config.json` is not fetched); with `closeups` off, the list of close-ups is neither fetched nor shown, `#earth-closeups` stays empty and `#earth-pins-toggle` hidden, and no close-up pin is drawn; with `latLon` false, the read-out under the map (`#earth-readout`) shows no latitude or longitude (keep its other words); the links to the ground page go to `pages.ground` (Task 3 did this).
  - Wiring: in `viewer/vite.config.js`, the import names `terragrok/kit` → `viewer/src/kit/index.js` and `terragrok` → `viewer/src/earth/index.js` (the longer one must not be caught by the shorter); the dev server serves the game's pages at `/quest/` (`/quest/` and `/quest/index.html` → `games/quest/index.html`, `/quest/map.html`, `/quest/ground.html`) and the game's scripts and stylesheet, through Vite's own transforms so that imports resolve. How is your choice (a small plugin in `viewer/build/gamePages.js`, an alias, `server.fs.allow`), as long as: the files live in `games/quest/`; `cd viewer && npm run build` succeeds and `viewer/dist` holds nothing of the game; the pages and their scripts load with status 200 and JavaScript content type from the dev server.
  - `games/quest/quests.js` exports `QUESTS`, exactly:

    ```js
    export const QUESTS = [
      { id: 'volga-kama', clue: 'I have hidden a chest of gold where the Volga meets the Kama.', lat: 55.203, lon: 49.268, beaconMetres: 30000, foundMetres: 1500 },
      { id: 'two-niles', clue: 'The chest lies where the Blue Nile and the White Nile become one river.', lat: 15.602, lon: 32.51, beaconMetres: 30000, foundMetres: 1500 },
      { id: 'agulhas', clue: 'Go to the southern tip of Africa. Not the famous cape: the true one, where two oceans meet.', lat: -34.825, lon: 20.005, beaconMetres: 30000, foundMetres: 1500 },
      { id: 'angara', clue: 'Hundreds of rivers flow into Lake Baikal and only one flows out. The chest is where it leaves the lake.', lat: 51.863, lon: 104.858, beaconMetres: 30000, foundMetres: 1500 },
      { id: 'kilimanjaro', clue: 'Climb to the top of the highest mountain in Africa.', lat: -3.076, lon: 37.353, beaconMetres: 30000, foundMetres: 1500 },
    ];
    ```
  - `games/quest/difficulty.js` exports `LEVELS = ['easy', 'medium', 'hard']`, `LEVEL_TITLES = { easy: 'Easy', medium: 'Medium', hard: 'Hard' }`, and `settingsFor(level)` returning `{ names: { countries, cities, water }, latLon }`: easy all on; medium `water` off, the rest on; hard everything off. An unknown level gets medium's.
  - `games/quest/state.js` exports `STORE_KEY = 'terragrok-quest'`, `loadState(storage)` returning `{ questId: string | null, level: 'easy' | 'medium' | 'hard', found: string[] }` (defaults: null, `'medium'`, `[]`), `saveState(state, storage)`, `chooseQuest(state, questId, level)` and `markFound(state, questId)`, each returning a new state. `loadState` drops a `questId` and any `found` entry that is not in `QUESTS`, replaces an unknown level with `'medium'`, and returns the defaults when the stored text is not JSON or `storage` throws. `saveState` does not throw when `storage` does.
  - `games/quest/gameOptions.js` exports `gameFor(level)`, the object the Kit is handed: `{ pages: { ground: '/quest/ground.html', map: '/quest/map.html' }, off: ['goTo', 'closeups', 'worldList', 'suggestions'], ...settingsFor(level) }`.
  - `games/quest/index.html` + `start.js`: the quest list (each quest's clue, and "Found" beside those found), the three difficulty buttons with medium chosen at first or the stored one, a "Choose where to land" button that saves the choice with `chooseQuest` and goes to `/quest/map.html`. Plain page, its own stylesheet `quest.css`, no three.js.

- [ ] **Step 1: Write the failing tests.**
  - `games/quest/tests/state.test.mjs` with a stand-in storage (`{ getItem, setItem }` over a Map): the defaults; a round trip of `chooseQuest` then `saveState` then `loadState`; `markFound` twice lists the quest once; Review Focus 3: stored text `'{not json'`, `'{"questId":"gone","level":"brutal","found":["gone","agulhas"]}'` (gives `{ questId: null, level: 'medium', found: ['agulhas'] }`), and a storage whose `getItem` throws; `saveState` with a storage whose `setItem` throws does not throw. `settingsFor` for the three levels and for `'x'`. `QUESTS` has five entries with unique ids, each `lat` within ±90 and `lon` within ±180, and `0 < foundMetres < beaconMetres`. `gameFor('hard')` has `latLon: false`, all three names false and the four `off` names.
  - `games/quest/tests/boundary.test.mjs`: every `.js` file directly in `games/quest/` imports (static `from '…'` and dynamic `import('…')`) only `terragrok`, `terragrok/kit`, `three`, or a path starting `./`; no path contains `..`; every `.html` file there references no `/src/` path.
  - In `viewer/tests/kitHosted.test.mjs`: `kit/index.js` exports `hostMap`; source checks that `planet.js` asks `hostedGame()` before `loadAppMode()` and that `earthPicker.js` asks `isOff('closeups')` (or is handed it by `planet.js`) before it fetches `earth_closeups.json`.
- [ ] **Step 2: Run them.** Expected: fail.
- [ ] **Step 3: Implement** in this order: the pure game modules; `hostMap` and the `planet.js`/`earthPicker.js` changes; the wiring; the start page.
- [ ] **Step 4: `justfile`:** the `test` recipe also runs `node --test "games/quest/tests/*.test.mjs"` from the repo root. `AGENTS.md`, under "Run and verify": two lines saying the quest game is at `/quest/` on the viewer's dev server, that it is not built or deployed, and how its tests are run.
- [ ] **Step 5: Run** both test commands and the build; check `ls viewer/dist | grep -c quest` is 0, and with the dev server that `/quest/`, `/quest/index.html` and the start page's script each answer 200.
- [ ] **Step 6: Commit.**

### Task 6: The quest's map page and ground page

**Files:**
- Create: `games/quest/map.html`, `games/quest/map.js`, `games/quest/ground.html`, `games/quest/ground.js`, `games/quest/beacon.js`, `games/quest/round.js`
- Modify: `games/quest/quest.css`
- Test: `games/quest/tests/round.test.mjs`, `games/quest/tests/boundary.test.mjs` (passes unchanged with the new files)

**Interfaces:**
- Consumes: `hostExplorer(game)` → `{ earth, where(), say(text) }` and `hostMap(game)` from `terragrok/kit`; `distanceMetres` from `terragrok`; `earth.place(object, { lat, lon })` → `{ object, moveTo, remove }`, `earth.onFrame(fn)`; `loadState`, `saveState`, `markFound`, `gameFor`, `QUESTS`.
- Produces:
  - `round.js`, pure: `createRound(quest)` returns `{ step(here) }`, where `here` is `{ lat, lon }` or null and `distance` is injected: `createRound(quest, { distance })`. `step` returns `{ beacon: boolean, found: boolean, justFound: boolean, metres: number | null }`: `beacon` when within `quest.beaconMetres`; `found` once within `quest.foundMetres`, and from then on always (and the beacon stays on); `justFound` true on that one step only. With `here` null it returns the last answer with `justFound: false` and `metres: null`, and before any answer `{ beacon: false, found: false, justFound: false, metres: null }`. `createRound(quest, { distance, found: true })` starts already found.
  - `beacon.js` exports `createBeacon()`: a `THREE.Group` holding a tall column of light (builder's call from the spec), in world units: a cylinder about 600 high and 6 across at the base, standing on the group's origin, a warm colour, additive blending, `transparent`, `depthWrite: false`, `fog: false`, so it shows through haze from far off. The group it returns is what is handed to `earth.place`; the column inside is what the game shows and hides, because the Earth sets the group's own `visible`. Returns `{ group, show(on) }`.
  - `map.html` + `map.js`: if no quest is chosen, go to `/quest/`. Else `await hostMap(gameFor(state.level))`, then show a bar across the top with the clue and a link "← Quests" to `/quest/`. The bar is the game's own element, already in `map.html`, styled by `quest.css` to lie above the adopted page.
  - `ground.html` + `ground.js`: if no quest is chosen, go to `/quest/`. Else `const { earth, where, say } = await hostExplorer(gameFor(state.level))`; place the beacon at the quest's lat/lon; `earth.onFrame` runs `round.step(where())`, shows the column when `beacon`, and on `justFound` saves `markFound`, calls `say('You found the chest!')` and shows the found text in the bar with a link back to `/quest/`. The bar shows the clue, as on the map page. A quest already found starts found: beacon on, bar says so.
  - Both pages keep `<body>` hidden until the host call resolves, and on a rejected host call show its message in the bar and log it.

- [ ] **Step 1: Write the failing tests** in `round.test.mjs`, with `distance` a stand-in that returns what the test sets: far (`50000`) gives no beacon; `20000` gives the beacon and not found; `1000` gives `found` and `justFound`; the next step at `1000` gives `found` and `justFound: false`; moving back out to `50000` keeps `found` and `beacon`; Review Focus 5: `step(null)` first gives all false and `metres: null`, and `step(null)` after a beacon step keeps `beacon: true` and does not set `found`; a round started with `found: true` reports `found` and never `justFound`.
- [ ] **Step 2: Run it.** Expected: fails.
- [ ] **Step 3: Implement** `round.js`, `beacon.js`, the two pages and their scripts.
- [ ] **Step 4: Run** both test commands and the build. With the dev server: `/quest/map.html`, `/quest/ground.html`, and the two scripts answer 200, and the scripts' transformed source (what the dev server sends) contains no bare `terragrok` import left unresolved (`curl -s <script url> | grep -c "from \"terragrok"` is 0).
- [ ] **Step 5: Commit.**

---

## After the tasks (the controller's, not a subagent's)

- In a browser on the dev server: the ordinary explorer and globe still start and show the same panels; each quest's spot is on land and its ground is loaded when reached (`earth.ground.at`); one quest is played from the start page to "found" on each difficulty; the beacon is seen from its distance; the names and the lat/lon read-out follow the difficulty; go-to, close-ups and the suggestion box are gone. On the iPhone simulator, with real touches: the start page, the globe, landing and walking.
- `docs/explorer-checklist.md` gains what was checked.
