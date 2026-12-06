# App modes: one config file decides what the app offers (terragrok-62a)

## Why

The user wants to share a link so friends can try the app in their browser. Hosting comes in three
steps (beads terragrok-62a, -hep, -1lt), each needing more server:

1. **earth:** Earth plus the existing close-ups. Static files only; each visitor's own GPU draws the terrain.
2. **closeups:** as 1, plus creating new Earth close-ups (needs a CPU server).
3. **full:** everything, including generating planets (needs the GPU server).

The same build should serve all three. One configuration file picks the mode, and the menus,
screens and features change with it. This design is the groundwork for terragrok-62a. The static
hosting itself (tile address, upload script, CDN) is planned separately.

## Goals

- One file, `viewer/public/app-config.json`, with `{"mode": "earth" | "closeups" | "full"}`, read
  when each page loads. Changing the mode means editing that file: no rebuild.
- Each mode shows exactly what works in it. Nothing visible depends on a server the mode doesn't have.
- Mode 1 is as simple as possible ("KISS, nothing extra"): Earth and its existing close-ups, and nothing else.
- Earth is shown in the main view of the landing page, in place of the generated planet's globe,
  not as a dialog on top of it.

## Non-goals

- The hosting work itself: CDN tile address, upload script, credits page. That is the rest of terragrok-62a.
- A server for modes 2 and 3, and logins (terragrok-hep, terragrok-1lt).
- Changing how any feature works inside a mode. This design only decides what is shown and started.

## Anti-goals

- A visible button or panel that fails because its server isn't there.
- Mode 1 showing generator controls with half their features missing.
- The menus changing because a server is briefly down. The file decides, not the server's health.

## Approaches

1. **One runtime config file, with elements tagged by what they need (chosen).** A small module
   reads `app-config.json`. Server-dependent elements carry `data-needs="closeups"` or
   `data-needs="planets"`, and are hidden when the mode lacks that need. The JavaScript behind them
   doesn't start either. One build serves every mode.
2. **Three builds, one per mode.** Rejected: every mode change would mean a rebuild, which defeats a config file.
3. **Decide by whether the server answers.** Rejected: it can't tell mode 2 from mode 3, and a
   server that is briefly down would silently change the menus.

## What each mode shows

### Landing page (`planet.html`)

| | earth | closeups | full |
|---|---|---|---|
| Main view | Earth | Earth | the generated planet; "Explore Earth" switches the main view to Earth, and "Back to my planet" returns |
| THE REAL PLANET section (Explore Earth, globe/flat toggle, places, close-ups list) | shown | shown | shown |
| TECTONIC PLANET GENERATOR (new planet, seed, archetype, climate, orbit / land & walk) | hidden | hidden | shown |
| STAGE 2 · AI 30m TERRAIN (synthesize, re-synth, explored regions, prune) | hidden | hidden | shown |
| LAND ON CONTINENT | hidden | hidden | shown |
| Planet sliders and checkboxes (sea level, geological time, relief, travel speed, tectonics, volcanoes, poles, auto-spin) | hidden | hidden | shown |
| Planet compass and telemetry | hidden | hidden | shown |
| Planet generation on page load, server health polling | not started | not started (health polled only if a closeups feature on this page needs it; none does) | as today |

**The panel in modes 1 and 2** (calls of mine, marked so the user can check them):
- The left panel stays, slimmed. It holds the brand, retitled "TerraGrok Earth", with the subtitle
  "Click anywhere on land to explore it". Below it is THE REAL PLANET section.
- The section keeps the "Explore Earth" button, as the user asked. In modes 1 and 2 it shows as
  selected, since Earth is already on screen, and clicking it returns the view to the whole globe.
- The section also holds the globe/flat toggle, the places list and the close-ups list. These move
  out of today's dialog into the panel, so the panel is the menu and the main area is just the map.
- The hover readout stays with the map.

**Earth in the main view.** Today the Earth picker (`src/earthPicker.js`, `#earth-overlay` in
`planet.html`) is a dialog over the planet's canvas, with its own globe renderer (`createGlobe`), a
flat map, a places list and a close-ups list. In every mode it becomes the main view instead: the
picker's content fills the area where the planet globe is drawn, with no dialog frame and no Close
button.
- In modes 1 and 2, the page opens on it.
- In mode 3, the page opens on the generated planet as today. "Explore Earth" hides the planet
  view and shows the Earth view in its place. "Back to my planet" (shown only in mode 3) returns.
- The picker keeps working as it does: hover readout, click to open the explorer at a place,
  globe/flat toggle, places and close-ups.
- **Mode 3 behaviour (my calls).**
  - While Earth is shown, the planet's render loop, auto-spin and input handlers pause. The
    planet's panel sections (generator, Stage 2, land, sliders, compass, telemetry) are hidden,
    because they would act on a planet no one can see. The panel then holds THE REAL PLANET plus
    "Back to my planet".
  - Escape is the same as "Back to my planet" in mode 3, and does nothing in modes 1 and 2.
  - `?earth=` opens the page on the Earth view in every mode. Leaving the Earth view in mode 3
    removes it from the URL, as today. The "← Back to exploring" link keeps its current behaviour.

### Explorer (`index.html`)

| | earth | closeups | full |
|---|---|---|---|
| World list | Earth tiles and Earth close-ups only | Earth tiles and close-ups | + demo worlds (`catalog.json`) and synthesized worlds |
| Bookmark / Delete world | hidden | hidden | shown |
| Create close-up (name, size, Show box, Create, status) | hidden | shown | shown |
| Drill-down | hidden (it is already hidden in every mode) | hidden | hidden |
| Camera, explorer, summon, visual shader, teleport to landmark, sun, compass, telemetry, controls help | shown | shown | shown |
| Link at the top | "← Earth" to the landing page | "← Earth" | "Spherical Planet Mode →" as today |
| Server health polling and synthesized-catalog fetch | not started | only what close-up creation needs | as today |

When the explorer is opened at a world the mode doesn't offer (for example an old link to a demo
world in mode 1), or with no `?world=` at all in modes 1 and 2, it opens Earth's landing page
instead. (Today it falls back to the first catalogue world, a demo world.)

Earth tiles are deliberately not all listed, since there are thousands; the tile asked for is added
when it is opened. So in modes 1 and 2 the world list holds the Earth close-ups plus the current
tile. That is intended.

Earth's tile streaming reads static files only (`tileStream.js`, the `earth` branch). The server's
`/api/tiles/stream` is used only for synthesized planets' neighbours, so it falls under the
`planets` need. In modes 1 and 2 the explorer makes no `/api/` call except, in mode 2, the
close-up calls (`/api/earth/closeup` and its status).

## How it works

- **The config module** (`src/appMode.js`) loads `/app-config.json` once.
  - It exposes `mode` and `has(need)`, where the needs are `"closeups"` and `"planets"`: earth has
    neither, closeups has `"closeups"`, and full has both.
  - It sets `document.body.dataset.mode`, and hides every element whose `data-needs` the mode
    lacks, using the `hidden` attribute, so nothing flashes before the script runs: such elements
    start hidden in the HTML and are revealed when allowed.
- **Fail safe:** a missing or unreadable `app-config.json`, or an unknown mode, means `earth`, the
  mode with the least server.
- **Defaults:** the committed `viewer/public/app-config.json` says `"full"`, so local work is
  unchanged. The hosting upload (the rest of terragrok-62a) writes the hosted copy with the mode
  chosen for that host.
- **Caching:** the file is fetched with `cache: 'no-store'`, as the worlds JSON is, so a mode
  change on the host takes effect at once.
- **Starting work:** each page's start-up code asks `has(...)` before it starts anything
  server-bound or generator-bound: planet generation, the health poll, the synthesized-worlds
  fetch, tile streaming.
- **Tagging:** the markup carries the tags. Hidden things are never just styled away while their
  code still runs.

## Left to the builder

- How the picker's DOM moves from the dialog into the main view (re-parenting at start-up, or
  restructuring `planet.html`). The visible result is what this design fixes.
- Exact wording and placement of "← Earth" and "Back to my planet".
- Whether `appMode.js` is awaited before each page's start-up, or the start-up is wrapped in a
  function that runs after it.

## Checks

- Node tests for `appMode.js`: the three modes' `has()`, plus the fallbacks for a missing file, bad
  JSON and an unknown mode.
- In the browser, for each of the three modes:
  - both pages show exactly the table above;
  - the network log shows no `/api/` request in mode 1, and no planet-generator work on load in
    modes 1 and 2;
  - Earth is shown in the main view, not as a dialog.
- Mode 3 matches today's app except for the Earth view change.
