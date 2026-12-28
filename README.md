# TerraGrok

A testbed for procedural worlds you can walk around in. A tectonic planet is simulated in the
browser; any patch of it can be turned into a 4.8 km world of diffusion-synthesized terrain with
physically solved rivers and lakes, and that world keeps growing in every direction as you walk.

## Quick start

Requires [mise](https://mise.jdx.dev) and, for terrain synthesis, an Apple Silicon Mac (the model
runs on MPS; CUDA and CPU also work, CPU slowly).

```bash
mise trust && just setup
```

```bash
just dev
```

`just setup` installs the pinned toolchain, Python and viewer dependencies, and clones the
[Terrain Diffusion](https://github.com/xandergos/terrain-diffusion) model code into `.vendor/`.
`just dev` starts the synthesis server and the viewer; the first run downloads the
`xandergos/terrain-diffusion-30m` weights from Hugging Face.

Then open <http://127.0.0.1:5173/planet.html>:

1. Click the globe to place a target square and synthesize it (15 s to a minute, depending
   on the resolution you pick).
2. Open the finished patch in the explorer and walk (WASD, Shift to sprint).
3. Neighbouring terrain appears hazy at first (a low-detail "ghost" of the planet) and sharpens
   as each tile is synthesized, roughly 30 s per tile. Keep walking: tiles are always
   generated around wherever you are. The subtitle line shows progress.

The viewer alone (`just viewer`) works without the server, on the five bundled demo worlds.

## How it works

**Stage 1: the planet.** [`viewer/src/tectonics.js`](viewer/src/tectonics.js) simulates plate
tectonics, climate and coarse hydrology directly on the sphere. It is pure JavaScript, so the
same code runs in the globe page and, under node, on the server.

The globe's **Geological Time** slider (-150 to +200 million years) moves every plate rigidly
about its own pole, carrying its crust and its outline. Where two plates overlap they are
colliding, and ranges grow with the depth of the overlap; where they leave a gap, new ocean
floor opens. Any moment is computed directly, with no stepping. Plates never lock together or
split, which is why the range is bounded. A synthesized region belongs to the moment it was
made at.

The same tectonic setting gives each place its **bedrock** and the planet its **volcanoes**.
Rock is four blend weights (granite, volcanic, limestone, metamorphic; the rest is sandstone):
metamorphic cores and limestone flanks along collisions, granite under coastal ranges and in
old continental cores, basalt at rifts, hotspots and island arcs. A planet gets only its few
most obvious volcanoes, well apart: stratovolcanoes on the strongest subduction arcs, shields
on the largest hotspot islands, a cinder cone on the most active rift. They are shown on the
globe as cones, red-orange when active.

**Stage 2: a patch.** The globe page samples elevation and climate around the target and posts
them to [`experiments/stage2_server.py`](experiments/stage2_server.py). The server conditions the
diffusion model on that patch, locks coastlines to the planet, relaxes cliffs, adds biome detail
and solves hydrology with Landlab's priority-flood router, so every river ends at the sea, a lake,
a confluence or the tile edge. The result is written to `viewer/public/worlds/` (gitignored).

**Volcanoes and rock in a patch.** The diffusion model knows neither. The server builds each
cone into the synthesized terrain before surface detail and hydrology
([`experiments/volcano.py`](experiments/volcano.py)), and writes a `.rock.u8` raster beside the
climate one. The explorer's terrain shader gives each rock its own colour and structure: pale
jointed granite, black columnar basalt with rust-red cinder on young cones, cream thin-bedded
limestone, blue-grey tilted slate. Active volcanoes get a lava pool in the crater, a glow that
strengthens as the sun drops, and a smoke column ([`viewer/src/volcanoFx.js`](viewer/src/volcanoFx.js)). Worlds made before this get a rock map on first use, but
no cones.

Craters and water: an erupting crater is hidden from the river and lake solver, so it stays
dry; a dormant one may fill with an ordinary lake. One big volcano per planet is a hot spring
instead (turquoise on the globe): its crater holds a pool ringed in orange, yellow and green
with pale mineral crust around it, and it steams (`fill_hot_springs` in `volcano.py`).

A hollow below sea level that is cut off from the ocean and too dry to hold a lake becomes a
salt flat ([`experiments/basins.py`](experiments/basins.py)); left alone, the sea would show
through it.

**Streaming: the patch grows.** The home patch defines a *chart*: a flat projection of the planet
centred on it. Each further tile is the same chart shifted by whole tiles, synthesized as a
shifted window of the *same* diffusion world with the same seed, settings and vertical scale.
Because the model seeds its noise by world coordinate, adjacent tiles agree at their shared edge
to within about a metre on gentle ground and a few metres in mountains. Rivers that leave a tile
through an edge are injected as inflow into the tile beyond when it is synthesized. Climate is blended
per pixel from the planet's and the model's, so biomes and the snow line run straight through
seams; tiles from before that was true have their climate recomputed (about 2 s each, no
re-synthesis) the first time their world is opened.

- [`experiments/tile_stream.py`](experiments/tile_stream.py) plans what to synthesize: the
  explorer posts the player's position every two seconds and the server works on the nearest
  missing tile in the 3×3 around the player. Nothing is queued ahead, and synthesis pauses when
  no explorer tab has checked in for a couple of minutes.
- [`viewer/src/seamAtlas.js`](viewer/src/seamAtlas.js) stitches the 3×3 tiles around the player
  into one height / mask / climate atlas and removes what mismatch remains: the smooth part is
  spread over a ~1.3 km band, fine detail over ~50 m. Rivers, lakes, trees and rocks are built per
  tile on that stitched surface.
- Tiles outside that 3×3 are not dropped from view. Each one seen stays on screen as a 256²
  "far" copy (terrain, lakes and a thinned scatter of trees) out to three rings from the player,
  so the isometric view shows where you have been. Stepping or teleporting onto a far tile
  recentres the 3×3 and swaps in its full data.

**Earth.** One planet is not generated: [`experiments/earth_bake.py`](experiments/earth_bake.py)
bakes tiles of the real Earth from public elevation and climate data, with no diffusion model.
Its map is the Web Mercator square cut into 80 × 80 tiles
([`experiments/earth_grid.py`](experiments/earth_grid.py)), so a tile holds about 500 km at the
equator and mountains keep their true shape at every latitude. One vertical scale serves the
whole planet (mountains come out about 3 times taller than true proportion at the equator, 2.2
times at 45°). Water is real too ([`experiments/earth_hydro.py`](experiments/earth_hydro.py)):
Ground below sea level keeps its true height (the Qattara Depression, Death Valley, the
Caspian's shores): the lake mask, not a height, is what tells the explorer it is not sea.
HydroLAKES outlines are cut in as basins at their real level and are the only lakes, and the
rivers are the HydroRIVERS network: every tile draws the reaches that cross it, with a course,
water height and width that depend on the network and the nearby ground only
([`experiments/river_carve.py`](experiments/river_carve.py) cuts them), so a river is the same
on both sides of a tile edge. Surface detail and climate work as for a synthesized tile. Tiles are static files
(`viewer/public/worlds/earth_*`, gitignored): the explorer works out the tiles around the player
from the grid and `earth_manifest.json`, without the server, and treats a grid position that was
not baked as open sea. The globe page's **Explore Earth** button shows the planet as a globe or a flat map
([`viewer/src/earthPicker.js`](viewer/src/earthPicker.js)); a click opens the explorer on that tile, at that
place (`index.html?world=earth_x41_y28&at=45.98,7.66`).

A planet tile shows hundreds of kilometres, so its mountains are small beside the explorer. A
prototype, [`experiments/earth_closeup.py`](experiments/earth_closeup.py), bakes one place as a
world of its own from elevation eight times finer: the same 4,800 units show about 45 km, and
the Matterhorn stands some 470 units above Zermatt. A close-up has no neighbours. The kept ones
(the Matterhorn, Everest and the Grand Canyon: `CLOSEUPS` in that script) are tracked in git with
their list, `earth_closeups.json`, and the Earth map shows them in a **Close-ups** row under its
places. Exploring an Earth tile inside a close-up's area shows an **Enter close-up** button.
On Earth the explorer shows your latitude and longitude under the compass (exact: tiles are cut
from the Mercator map, or near a pole from its polar map) and takes one to go to (`45.98, 7.66` or `33.9S 18.4E`).
New ones are made from the explorer: on an Earth tile, the panel's **Create Close-up** section
takes a name and a size, shows the square around the pin in the isometric view, and has the
terrain server bake it (`POST /api/earth/closeup`; real data, no model, about 20 seconds).

```bash
uv run --extra diffusion python experiments/earth_bake.py --place 45.98,7.66 --ring 1
uv run --extra diffusion python experiments/earth_bake.py --all                # every land tile; safe to stop and rerun
uv run --extra diffusion python experiments/earth_bake.py --overview           # the map the globe page shows
uv run --extra diffusion python experiments/earth_bake.py --polar n --worlds out/polar_worlds   # a pole's map (n or s)
```

Every one of these needs the mountain glaciers' outlines, and stops without them. They are the
Randolph Glacier Inventory 7.0 ([NSIDC-0770](https://nsidc.org/data/nsidc-0770/versions/7)): put the
shapefiles of all 19 regions (the glacier product, `RGI2000-v7.0-G-NN_name.zip`, zipped or unpacked)
under `out/earth_cache/rgi/`, then rasterise them once
([`experiments/earth_glaciers.py`](experiments/earth_glaciers.py)):

```bash
uv run --extra diffusion python experiments/earth_glaciers.py --build
```

Close-ups draw the same glaciers, whether baked here or in the browser, which reads them from the
close-up pieces: `experiments/closeup_pieces.py --glaciers` cuts those once the outlines are built.

**The poles.** Web Mercator stops short of the poles, so each pole has its own map: a polar
stereographic square of 35 × 35 tiles with the pole in the middle tile
([`experiments/earth_polar.py`](experiments/earth_polar.py); `earth_n_xII_yJJ` and
`earth_s_xII_yJJ` tiles). Its scale matches Mercator's at 83°, and the explorer switches between
the two maps by itself at 83° (Mercator to polar past 83.05°, back below 82.95°), keeping the
place, the heading and the sun ([`viewer/src/earthFrame.js`](viewer/src/earthFrame.js) reads
positions on either map, [`viewer/src/mapSwitch.js`](viewer/src/mapSwitch.js) decides the switch).
The bake reaches a tile's pixels through a frame ([`experiments/earth_frame.py`](experiments/earth_frame.py)),
so Mercator and polar tiles share every other step. `--polar n|s` bakes the land tiles and the pole
tile of one map, its `polar` key in `earth_manifest.json` and its overview
(`earth_overview_n.jpg`, `earth_overview_s.jpg`). The smooth, soft disc about 2° round the South Pole
is BedMachine's own data there (the satellites' pole hole), not a bake fault.

The polar bake goes into its own folder, so the upload stages the two first: one folder of links
and one merged manifest (the upload refuses a manifest without Mercator tiles, or polar files
the manifest does not list).

```bash
uv run python scripts/stage_worlds.py viewer/public/worlds out/polar_worlds STAGE   # STAGE: a new folder
uv run python scripts/deploy_tiles.py --worlds STAGE --dry-run
```

**Sea ice, and the overviews.** The upload above does not send the three overviews: they go with the sea
ice, painted on them ([`experiments/earth_sea_ice.py`](experiments/earth_sea_ice.py)). Paint them again
after baking one again, from the unpainted originals, and upload. A new bucket needs this once.

```bash
uv run python experiments/earth_sea_ice.py --out out/sea_ice                  # the ice file
uv run python experiments/earth_sea_ice.py --overviews --worlds viewer/public/worlds --polar out/polar_worlds --out out/sea_ice
uv run python scripts/deploy_tiles.py --sea-ice out/sea_ice --dry-run         # without --dry-run: send them
```

The ice file is made from 20 monthly files that you download yourself: NOAA/NSIDC's sea ice record,
[G02202 version 6](https://nsidc.org/data/g02202/versions/6), September in the north (`sic_psn25_YYYY09_*.nc`)
and February in the south (`sic_pss25_YYYY02_*.nc`), 2017 to 2026. They are on
`noaadata.apps.nsidc.org` under `/NOAA/G02202_V6/north/monthly/` and `/south/monthly/`; put them in `out/earth_cache/seaice/`.
For local development, copy or link `out/sea_ice/earth_sea_ice.u8z` into `viewer/public/worlds/`. Without
it the local seas are open, with one warning in the console for each world opened near the ice.

**Natural regions.** Which region of RESOLVE Ecoregions 2017 each part of a tile is in, in small files
of their own ([`experiments/earth_regions.py`](experiments/earth_regions.py)) that the explorer fetches
beside the tile's ([`viewer/src/regionFiles.js`](viewer/src/regionFiles.js)). They go up on their own,
the index last. Without them the looks are by climate.

```bash
uv run python experiments/earth_regions.py --out out/regions
uv run python scripts/deploy_tiles.py --regions out/regions --dry-run   # without --dry-run: send them
```

**The explorer.** [`viewer/src/main.js`](viewer/src/main.js) renders with a geometry clipmap, a
custom terrain shader, river ribbons, lake surfaces, instanced grass and props.

**Land looks.** What grows where is one of 21 looks (rainforest, savanna, desert, tundra, conifer
forest and so on), chosen in the browser from each tile's natural regions and climate
([`viewer/src/landLooks.js`](viewer/src/landLooks.js)). A look sets the trees, a ring of closer trees
and plants round the explorer, the ground's colour, the grass and the zone name shown. Snow lies
where the warmest month is below a line that rises with height
([`viewer/src/snowLine.js`](viewer/src/snowLine.js)), and ice-free polar rock is bare, a Polar Desert.
Trunks stop one on foot, and the camera sees the explorer through what stands between them.

**The explorer's body.** [`viewer/src/character.js`](viewer/src/character.js) loads a rigged
glTF character and plays walk / jog / sprint / swim / jump clips to match what the player is
doing; `C` (or the Explorer buttons) switches between five explorers. Four are presets of an outfit
(a headless clothed body) with a head, skin tone and hair attached to its skeleton. The
models and animations are Quaternius's CC0 kits, packed into `viewer/public/characters/` by
`experiments/pack_characters.py`. The fifth, Pip, is the original figure built from primitives
in `main.js`, with its pointed hat and backpack; it is also what shows if the models fail to load.

**Vehicles.** `B`, `K`, `R`, `J` and `G` summon a boat, canoe, horse, jeep or glider and put the
explorer on it; `E` gets off, or back on when standing next to it. W/S is speed; steer with A/D,
or hold W and turn the camera, as on foot. The backtick key holds W for you, on foot or aboard.
A horse, boat or jeep sets off at walking pace and builds to full speed over six seconds.
Switching to the isometric view and back keeps the rider aboard, unless the pin was moved.
A boat stays on lakes and the sea (`B` again steps through six hulls, from a speedboat to an
ocean liner), while
the canoe also follows rivers: it is slim, turns with the bends by itself and scrapes over
small bars and reeds. The horse climbs slopes up to about 60° and the jeep up to 50°,
both losing speed as it steepens; Space makes either jump, and both leave the ground by
themselves over a crest taken at speed; one that comes down in deep water is lost and leaves
its rider swimming. A glider launches with a kick, sinks slowly, dives with
W, flares with S and climbs while Space is held.
[`viewer/src/vehiclePhysics.js`](viewer/src/vehiclePhysics.js) holds those rules (pure, unit
tested); [`viewer/src/vehicles.js`](viewer/src/vehicles.js) holds the meshes. The horse
(Quaternius, with walk and gallop clips), the SUV that stands in for a jeep and the boats
(Kenney) are CC0 models packed into `viewer/public/vehicles/` by
`experiments/pack_vehicles.py`; the glider and the canoe are built in code, as are the
stand-ins shown while a model loads.

## Layout

| Path | What is there |
| --- | --- |
| `experiments/stage2_server.py` | Synthesis server (HTTP on :8765), single MPS worker thread |
| `experiments/chart.py`, `tile_stream.py`, `tile_grid.py`, `tile_ghost.py` | Chart parameters, stream planner, tile ids, ghost tiles |
| `experiments/stage1_patch.mjs` | Node entry point that samples the planet for the server |
| `experiments/earth_bake.py`, `earth_grid.py`, `earth_hydro.py`, `river_carve.py` | Bakes the real-Earth world's tiles; its Mercator tile grid; real rivers and lakes; cutting river beds along given courses |
| `experiments/earth_polar.py`, `earth_frame.py`, `viewer/src/earthFrame.js`, `viewer/src/mapSwitch.js` | The polar maps: their projection and grid (Python and JS, kept in step), the bake's tile frames, and the explorer's switch at 83° |
| `scripts/stage_worlds.py`, `scripts/deploy_tiles.py` | Stage the Mercator and polar bakes into one folder; upload it |
| `experiments/tile_pack.py`, `viewer/src/tilePack.js` | Writer and reader of the packed tile rasters Earth tiles are stored in (about 8 MB a tile instead of 35) |
| `experiments/export_viewer_worlds.py` | Hydrology solver; packs the demo worlds |
| `experiments/world_cache.py`, `paths.py` | Synthesized-world catalog; repo paths |
| `experiments/*.py` (others) | The standalone experiments behind `just geogenesis` … `just planet` |
| `viewer/src/` | Vite + three.js app: `planet.html` (globe) and `index.html` (explorer) |
| `viewer/public/worlds/`, `viewer/public/planet/` | Bundled demo assets; synthesized worlds land here too |
| `tests/`, `viewer/tests/` | pytest and `node --test` suites; neither needs the model |
| `docs/superpowers/` | Design notes and plans, kept as history |

## Commands

| Command | Does |
| --- | --- |
| `just dev` | Server + viewer together; Ctrl+C stops both |
| `just stage2-server` / `just viewer` | Either half on its own |
| `just test` | Python and JavaScript tests (a few seconds) |
| `just vendor` | Clone the pinned model code if it is missing |
| `just all`, `just terrain-diffusion`, `just planet`, `just export-viewer` | The original offline experiments; outputs go to `out/` |

## Working in a git worktree

`.vendor/` and `out/` are gitignored, so a fresh worktree has neither. The model code is found
automatically: `experiments/paths.py` falls back to the main checkout's `.vendor/` (or
`TERRAGROK_VENDOR_DIR`). Run `cd viewer && npm ci` once per worktree. Synthesized worlds are
per-checkout: a worktree starts with only the demo worlds.

## Known limits

- **Stitched terrain is 4.7 m per sample.** The atlas holds each tile at 1024², so a 2K home
  loses its extra sharpness once streaming starts.
- **A stutter when a tile lands.** Re-stitching takes 0.2–0.3 s.
- **Far tiles are coarse.** Outside the 3×3 around the player, terrain is 19 m per sample with
  no river ribbons, and it is not seam-corrected, so hairline gaps can show between far tiles.
- **Compass north is the map's north.** It matches the planet at home and drifts from true
  planet north the further you walk, because the chart is flat.
- **Rivers only continue downstream into newer tiles.** A river flowing into a tile that was
  synthesized earlier stops at that edge. Each tile also treats its edge as a place water can
  leave, so two tiles sometimes both drain to the same low point on their seam.
- **The chart is flat; the planet is not.** A chart repeats every 360° of arc (about 7.8 tiles)
  from home, and geography far from home is increasingly distorted. Walking does not wrap
  around the globe.
- **Home worlds synthesized before streaming existed** did not record their vertical scale or
  climate settings. The scale is estimated on first use and the defaults are assumed, so their
  seams are a little rougher than those of new worlds. Tiles from the earlier streaming scheme
  (`tile_s<seed>_…`) are ignored and can be deleted.
- Drill-down sub-regions and the demo worlds are single tiles; they do not stream.
