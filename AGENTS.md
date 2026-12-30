# Notes for agents working in this repo

Read [README.md](README.md) first for what the project is and how the pieces fit. This file is
the part that is easy to get wrong.

## Run and verify

```bash
just test
```

Runs pytest and `node --test` in a few seconds; neither loads the model. Run it before saying a
change works.

```bash
just dev
```

Starts the Stage 2 server (:8765) and the viewer (:5173). `.claude/launch.json` defines the
viewer for preview tooling. To exercise streaming end to end you need a synthesized home world,
which means the model: Apple Silicon, ~30 s per 2K tile. `window.__terragrok` in the explorer
exposes `relocateExplorer(x, z)`, `focusDiorama(x, z, dist)`, `setCameraMode(mode)`,
`summonVehicle(kind)` and `getVehicle()` for driving it from a console.

The quest game (`games/quest/`) is at `/geoquest/` on the viewer's dev server and in the build (`dist/geoquest/`), so it is deployed with the site. `viewer/geoquest/` exists only while a build runs.
Its tests: `node --test 'games/quest/tests/*.test.mjs'` from the repo root (`just test` runs them too).

A browser tab that is hidden has its timers throttled, so the explorer's heartbeat slows to
about one a minute. If tiles stop synthesizing while you test headlessly, post the heartbeat
yourself:

```bash
curl -s -X POST localhost:8765/api/tiles/stream -H 'Content-Type: application/json' -d '{"homeWorldId":"<id>","x":0,"z":0}'
```

## Conventions that are not obvious from one file

- **Tile indices.** Tile `(qi, qj)` is `qi` tiles east and `qj` tiles **south** of home. `qj`
  follows viewer +Z and heightfield rows, not latitude.
- **Raster registration.** A tile's own rasters are node-registered (first and last samples sit
  on the tile edges). The seam atlas is cell-registered. `seamAtlas.js` documents both; the
  shaders switch with `uCellReg`. Mixing them up shifts rivers a few metres off their channels.
  The terrain mesh puts its vertices on the samples (a half-cell shift when `uCellReg` is set):
  without it the drawn ground is a blurred copy and the player floats above sharp ridges.
- **Vertical units.** Heights on disk are "viewer metres" (DEM metres × the chart's `vScale`,
  soft-kneed above 330 m). Shaders and meshes multiply by the UI's vertical-scale slider.
- **One MPS thread.** All model work runs on the server's single worker thread; Metal crashes
  when called from several. Do not call the pipeline from request handlers.
- **Catalog writes** go through `CATALOG_LOCK` in `world_cache.py`; the worker, HTTP and ghost
  threads all touch `synthesized_catalog.json`.

## What must stay identical across the tiles of a chart

Seams are invisible only because every tile of a chart is the same world. Changing any of
these per tile brings the cliffs back:

- the projection origin and the planet settings (`chart_from_home_meta`), including the
  geological time (`geoTimeMyr`)
- the diffusion seed (`chart_seed`, from the **home** lat/lon, not the tile's)
- resolution, `quality` and `fidelity` (1K and 2K are different model scales, not a ladder)
- `vScale` (`dem_to_viewer`)
- world-anchored procedural detail (`origin_px` in the refinement functions)
- climate: `blend_climate` and `pack_climate` in `chart.py` are per-pixel with fixed ranges.
  Nothing may be centred or scaled by a statistic of the tile (a mean, a percentile); that
  put a straight climate line on every seam. If the rasters change meaning, bump
  `CLIMATE_VERSION`: older tiles are then recomputed by `_refresh_tile_climate` on first use

- volcano cones: `stamp_volcanoes` is a function of each pixel's own position, built from the
  site's Stage 1 height (`baseDem`), never from the synthesized ground around it. A cone on a
  seam is then identical in both tiles. A chart either has cones in every tile or in none
  (`volcanoVersion` on the home's `planetOrigin`); do not add them to an older chart, and
  bump `VOLCANO_VERSION` in `chart.py` whenever `pickVolcanoes` would choose different sites

Post-processing that looks at a neighbourhood (blurs, relaxation) runs on a 64-pixel margin
that is cropped afterwards. New filters belong before that crop in `_synthesize_on_worker`.

## Earth tiles

The Earth world (`experiments/earth_bake.py`) is baked offline from real data and has the same
rule as a chart: every tile must be the same world. Shared by all tiles: the grid in
`earth_grid.py`, `V_SCALE`, `DETAIL_SEED`, `MAX_SLOPE_DEG`, the river and lake rules in
`earth_hydro.py`, and the bed and bank shape in `river_carve.py`. Changing any of them means re-baking every tile: raise `BAKE_VERSION` in
`earth_bake.py` and the next `--all` run bakes every older tile again. Earth tiles are
node-registered; `gj` runs south, like `qj`. Two tiles agree exactly on their shared edge,
rivers included. Anything that works on a neighbourhood must run on source pixels or on the
padded ground, before the crop, so both tiles see the same thing.

No Earth tile decides its rivers. The hydrology solver is not used: a tile solved alone treats
its edges as outlets and picks its rivers by its own statistics, so neighbours disagreed about
most rivers they shared. Rivers come from the global network instead (`load_map_rivers`:
HydroRIVERS reaches with their downstream links; the close-ups read `load_rivers`, where glaciers
have no say). `network_rivers` works out each reach's course, water height and width from the
network and from the ground near it, and `carve_channels` cuts them:

- Which reaches exist is decided once for the whole planet (`drawn_reaches`: big enough, not
  under permanent ice, or draining a lake). Never add a per-tile rule (a count, a percentile,
  a biome) for what is drawn. Changing those rules rebuilds `rivers_drawn.npz` and
  `rivers_map.npz` on the next run, and new glacier outlines the second.
- A river's water stops a short way out from open ground (`out_at_sea`, `SEA_MOUTH_PX`): the network runs
  many reaches on over our sea. Sea is the bake's `land` mask, never a height, so rivers to the Dead Sea
  run on. The bed is still cut there, or a lake mapped in the sea stands as a ring of land.
  Pockets of sea that the finished tile fills as dry ground (`dry_landlocked_basins`) keep their river.
  Which are filled is decided per tile, never at its edge, so they feed no mouth beyond themselves.
- Every step looks at a bounded stretch: the bed is the lowest ground over `RIVER_WINDOW_PX`
  of the course upstream, smoothing reaches `SMOOTH_CONTEXT` points. `network_reach_px` adds
  these up and `MARGIN_PX` must cover it (the bake asserts this). A step that follows a river
  further (a profile that only ever descends, say) would differ between tiles.
- Because the bed looks only that far upstream, the water can still climb a little where the
  ground rises for longer than the window. That is the price of tiles agreeing.

The source elevation has flaws the bake cannot hide entirely.
Over Greenland and Antarctica the source mixes ice surface with bedrock (false seas inside the
ice, kilometre steps, trenches), so there the ice-sheet model decides instead: `earth_ice.py`
reads BedMachine by position alone (`ice_at`, like `dry_weight`; a cubic B-spline of its cells,
so its 500 m cells show neither as steps nor as flat facets), and `apply_ice` puts its ground,
ice and ice-free land alike, at its surface (blending the source's rock in by ice alone made
square terraces around every nunatak cell), makes BedMachine's ice and land land whatever their
height (`extra_land` in `to_world_heights`), and turns its ocean into sea, per pixel on the
padded ground. Never patch the polar ground per tile. On Greenland's ice-free land this removes
a step of about 55 m at every edge of ice and rock (the source stands that far above BedMachine
there, likely ellipsoid against geoid), at the cost of some 25-30% of the fine relief on that
rock. The Greenland grid also maps part of Ellesmere Island; its cache drops that land
(`_foreign_land`), so its rim runs along Ellesmere's coast in the sea, never across land where
the off-grid summer rule would meet BedMachine's classes in a straight line. The tile's climate
raster carries the ice class in its alpha (255: not covered; `254 - round(254 * ice)`: covered,
0 = all ice, shelves included). Version 8 changed only the tiles whose padded ground touches
BedMachine (`ice_tiles`); `--upgrade` re-bakes those, makes the shelf tiles the source called
sea (`land_only`), and marks the rest. Land BedMachine covers is also stretched by
`relief_factor`, a function of latitude and cover alone, toward 1.5x true steepness (a Mercator
tile draws the poles flatter); lakes take it at their first shore vertex (`relief_at`). Version
9 again changed only the `ice_tiles`.
Sea is not "below zero". Ground under sea level is sea only if the sea reaches it, and no tile
can tell: the Qattara Depression, Chott Melrhir and the Caspian's shores are below sea level
and dry. `earth_sea.py` decides it per Copernicus source tile, following connection to open ocean
across tile edges, so neighbours agree. A dry basin keeps its true, negative
height. What marks it as not sea is the lake mask: 255 is a lake's own water, and
`INLAND_MASK` (32) is dry basin ground. The explorer's rule is in one place, `underSea` and
`NOT_SEA_MASK` in `vehiclePhysics.js`: below the surface *and* not marked. Anything new that
asks "is this sea?" must use it, in the bake (`dry`, `inland`) and in the explorer, and never
test the height alone. Versions 5 and 6 changed only those basins, and 7 only the
tiles beside the 180 degree join; `--upgrade` re-bakes just the tiles they touch and marks the
rest. Bake 10 changed the ground within 1.40625 degrees of 180 (grid columns 79 and 0), now read
from Copernicus DEM (terragrok-0cv).
Earth's ground now comes only from Copernicus DEM (GLO-30, GLO-90) with GEBCO 2026 for the sea
floor, read through `earth_source.py` from the pieces the cutters write; the earlier Terrarium
source is gone.

Mountain glaciers come from mapped outlines (RGI 7.0; `earth_glaciers.py`, `load_shares`), read by
position and by the ground a pixel spans. `glacier_on_tile` cuts them to land, to ground off the mapped
lakes and to where BedMachine has under half cover, per pixel; never decide any of it by the tile. No
river is cut or drawn on them. A tile with glacier ice has one more file, `<id>.ice.u8z` (`iceSize` in
its JSON), with BedMachine's ice in it too: 1 is no ice, 255 all ice, and 0, which the bake never
writes, is what the explorer takes as "not mapped". Version 18 changed only the tiles with a glacier in
their padded ground or a river the glaciers change and those with a river the sea
hides. A lake that lies in our sea (`lakes_in_sea`: at least half of the whole lake, never of the part a
tile sees) is left out, as its raised shore stood as an islet; version 19 changed only the tiles such a
lake reaches (`changed_since_18`). `--upgrade` takes bake 18 to 19 and leaves older tiles for `--all`. `check_tiles.py --edges` compares neighbours on all three maps.

A lake's level comes from its HydroLAKES record, not from the tile's ground, so both tiles of
a lake that crosses an edge agree. The solver's `lake_seed` argument and `HOLLOW_FOLLOW_M` were
written for Earth and no world uses them now; they must stay a no-op for every other world.

Each pole has a polar stereographic map of its own (`earth_polar.py`): 35 × 35 tiles of the
same 4800 units and 2048 px, node-registered, the pole at the centre of tile (17, 17), ids
`earth_n_xII_yJJ` / `earth_s_xII_yJJ`, scale matched to Mercator at 83°. The polar grid, its
projection and its scale are shared by all of that map's tiles, like the Mercator grid: change
them and every polar tile is baked again. `earth_bake.py --polar n|s` bakes one map; the bake
reads a tile's pixels only through its frame (`earth_frame.py`: `MercatorFrame`, `PolarFrame`),
and Mercator tiles must stay byte-identical through it. `viewer/src/earthFrame.js` is the same
polar maths in JS, and `viewer/src/mapSwitch.js` switches the explorer between the maps at 83°
(±0.05° either way, so lingering at the line cannot flap), turning the explorer, camera, vehicle
and sun by the same angle. Python and JS must stay in step: `tests/test_earth_polar.py` and
`viewer/tests/earthFrame.test.mjs` pin the same numbers, so change both sides together. The
switch to a polar map happens only when `earth_manifest.json` lists that pole under `polar`.
The South Pole's smooth disc (about 2° round it) is BedMachine's source (the satellite pole
hole), not a bug; do not smooth or patch it per tile.

The polar bake writes to its own folder, whose manifest has the `polar` key and no Mercator
tiles. Deploy through a stage: `scripts/stage_worlds.py MERCATOR_DIR POLAR_DIR STAGE_DIR` links
both bakes' files into a new folder with one merged manifest, then `scripts/deploy_tiles.py
--worlds STAGE_DIR`. `deploy_tiles.py` refuses a manifest with no Mercator tiles, and polar files
whose pole the manifest does not list. It also refuses public close-ups (`infra/public_closeups.txt`)
whose files differ from `origin/main`: push a re-baked close-up to main before uploading. After the
sync it compares checksums with the bucket and sends again what the sync passed over.

The three overviews are not part of that upload. `scripts/deploy_tiles.py --sea-ice out/sea_ice` alone
sends them, painted with the sea ice by `experiments/earth_sea_ice.py --overviews`, beside the ice file.
After baking an overview again, paint and send again; never copy painted pictures over the originals.

The natural regions (`experiments/earth_regions.py --out out/regions`) are files of their own, under
`regions/`, and no tile's JSON names them. `scripts/deploy_tiles.py --regions out/regions` sends the
tiles' files, then `index.json`, then purges the cache; it refuses a folder whose index is not whole.
In the browser only `viewer/src/regionFiles.js` reads them. A missing, bad or late (1.5 s) file means the
climate's looks for that tile, never an error. A tile's file holds places in the index's list, so after
a second upload open tabs must be reloaded: with the old index they misread the new files.

Earth tiles are stored packed (`*.height.u16z`, `*.masks.u8z`, `*.climate.u8z`, `*.ice.u8z`; `packed` in
the tile's JSON). `experiments/tile_pack.py` writes them and `viewer/src/tilePack.js` reads
them; a fixture written by the Python tests is decoded by the node tests, so change both
sides together. The height offset and step are the same for every tile: a per-tile range
would break the shared edge samples.

## The Earth's version number

`EARTH_VERSION` in `viewer/src/earth/version.js` is the Earth's release number, and
`docs/earth-changes.md` says what each one changed. Nothing pins the number yet: everything in this repo
runs the current Earth. When to raise it:

- A bug fix or a change to how the Earth looks: leave it alone.
- A change to what `createEarth` takes or gives back, or to anything else `viewer/src/earth/index.js`
  exports: raise it and add an entry to `docs/earth-changes.md`. Something added raises the middle
  number; something removed, renamed or made to behave differently raises the first.
- A raised `TILE_GENERATION` (below): raise it too, in the same entry.

`viewer/tests/worldsUrl.test.mjs` states the number, so change it there in the same commit.

## Tile generations

The bucket's files are replaced in place, and every deployed version of the Earth reads the new ones at
once. That is right for a change the deployed code reads correctly (better rivers, a re-baked region, a
new kind of file old code never asks for): upload it as above.

A change the deployed code would misread or show wrongly starts a new tile generation, a folder `g2/`,
`g3/` and so on (generation 1 is the bucket's root). Two examples:

- Region files whose list of places changes (terragrok-qp8): a tile's file holds places in the list,
  so code with the old index misreads the new files.
- The globe pictures painted with sea ice: older code would paint the ice on them a second time.

To start one, raise `TILE_GENERATION` in `viewer/src/earth/version.js`, upload with
`scripts/deploy_tiles.py --generation N`, then deploy the site: after the upload, never before. A new
generation starts empty, so send it everything the site reads: the tiles, `--closeup-pieces`, `--regions`
and `--sea-ice`, each with the same `--generation N`, and from then on every upload takes it. The old
generation's files are left alone until the user says to remove them. A raised `TILE_GENERATION` is also
a line in `docs/earth-changes.md`.

`scripts/ground30_release.py` (the fine ground of `--closeup-pieces`) does not know generations yet: it
writes to the root, and refuses to run when `TILE_GENERATION` is above 1. Before `TILE_GENERATION` is
raised, the three things in issue terragrok-33y must be settled: that script; `deploy_tiles.py`'s default
of 1, which is not checked against `viewer/src/earth/version.js`; and the local `/worlds`, where the
viewer would ask for `g<N>/` but the bakes and the terrain server write at the root.

## The explorer's land looks

- A tile's look layer holds one code a cell (`LOOK` in `viewer/src/climateLooks.js`). A code never
  changes meaning, and 0 is "not mapped".
- `tileLook` in `landLooks.js` makes the layer: by region (`regionLooks.js`, where a region is retuned),
  or by climate (`climateLooks.js`) where there is none. Everything else (trees, ground, grass, names)
  reads the layer.
- `landLooks.js`, `climateLooks.js`, `regionLooks.js`, `snowLine.js`, `treeRules.js`, `trunks.js` and `closeTreeCells.js` stay free of three.js.
- Tune a look's colours, densities and kinds in the `LOOKS` table in `landLooks.js`; the shaders get
  their palette from it (`lookPaletteData`). Tree shapes are in `treeKinds.js`; a tree's
  `trunk` there is what stops the explorer. How far the close trees reach is in `closeTreeCells.js`.

## The planet's "today" is frozen

Synthesized worlds store only the planet's seed and settings and regenerate Stage 1 from them
whenever a new tile is needed. So `generateTectonicPlanet` at `geoTimeMyr = 0` must return
bit-identical output forever: any change, even a reordered multiplication, puts a seam between
a world's old tiles and its new ones. `viewer/tests/tectonics.test.mjs` pins fingerprints of
three planets. Other moments go through the `moving` branches of `evalTectonicField`; every
term added there must reduce to exactly the fixed-outline value when the plates have not moved.
If a fingerprint has to change, existing worlds need a version field and a migration first.

## Shared code

- `viewer/src/stage1Conditioning.js` and `tectonics.js` run in the browser **and** under node
  (`experiments/stage1_patch.mjs`). Keep them free of three.js and DOM APIs.
- `viewer/src/seamAtlas.js` is pure for the same reason: it is unit-tested under node.
- `viewer/src/vehiclePhysics.js` likewise: keep meshes and anything three.js in `vehicles.js`.

## Housekeeping

- `viewer/public/worlds/planet_*`, `tile_*` and `synthesized_catalog.json` are generated and
  gitignored. Do not commit them. The five demo worlds and `catalog.json` are tracked.
- `.vendor/` and `out/` are gitignored. Use `paths.py` (`VENDOR_TD`, `REPO_ROOT`, `OUT_DIR`)
  rather than building paths by hand or hard-coding absolute ones; worktrees depend on it.
- `docs/superpowers/` holds earlier plans and specs. They record decisions at the time and
  are not kept in sync with the code; the README is.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:7510c1e2 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/SYNC_CONCEPTS.md for details and anti-patterns.

## Session Completion

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until `git push` succeeds.

**MANDATORY WORKFLOW:**

1. **File issues for remaining work** - Create issues for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **PUSH TO REMOTE** - This is MANDATORY:
   ```bash
   git pull --rebase
   git push
   git status  # MUST show "up to date with origin"
   ```
5. **Clean up** - Clear stashes, prune remote branches
6. **Verify** - All changes committed AND pushed
7. **Hand off** - Provide context for next session

**CRITICAL RULES:**
- Work is NOT complete until `git push` succeeds
- NEVER stop before pushing - that leaves work stranded locally
- NEVER say "ready to push when you are" - YOU must push
- If push fails, resolve and retry until it succeeds
<!-- END BEADS INTEGRATION -->
