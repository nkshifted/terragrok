# Earth close-ups made in the browser

Bead: terragrok-hep (hosting step 2), rescoped 2026-12-11.

## Why

The public site (terragrok.moviesgonebad.com) lets anyone explore Earth and seven ready-made
close-ups. The owner wants players to make their own close-ups too. The first plan put the bake
on a server, but then the owner pays for every bake, and strangers or bots could run up the bill.
That needs accounts, rate limits and a machine to run.

Players will mostly use recent, capable computers. So the bake runs **in the player's browser**,
and the close-up stays **on that computer**. Nothing runs on anything the owner pays for, apart
from static files on R2, which charges nothing for downloads. With nothing to abuse, there are
no accounts.

## Goals

- On the public site, in `earth` mode, a player names a place, drops the pin, picks a size and
  presses Create. The same Create Close-up panel as today, now in the browser.
- The bake runs in a background thread (a Web Worker), with a progress line, and the page stays
  responsive while it runs.
- The close-up is saved in the browser's own storage (IndexedDB) and survives a reload. It shows
  on the Close-ups list and the Earth map, marked as made on this computer. The player can
  delete it.
- Opening it works exactly like opening a ready-made close-up: the explorer reads the same files
  in the same formats.
- The result is close to what the Python bake makes for the same place, with the same rivers, lakes,
  climate, ice and ground. A test compares the two (see Testing).

## Non-goals

- Sharing a close-up with other players. Later, perhaps as an exported file or an upload.
- Generating planets or AI terrain in the browser. That is a separate experiment, needing the 1.1 GB
  diffusion model on WebGPU.
- Close-ups on generated planets.
- Phones (terragrok-tk6). The bake should still not crash a phone, but it need not run well there.
- Replacing the Python close-up bake. It stays as the reference, and for the owner's ready-made
  public close-ups.

## Anti-goals

- Anything that makes the owner pay per bake, or that needs a server of ours to be up.
- A first visit that downloads tens of megabytes before the player has asked for a close-up.
  The bake's code and data load only when the Create panel is used.
- A close-up that looks clearly worse than the Python one: flat or missing rivers, lakes in the
  wrong place, wrong snow line.

## Constraints

- **Browsers:** recent desktop Chrome and Firefox. Safari and Edge aren't targets for now; Edge
  is built on Chrome and will likely work anyway. *(The owner's decision.)*
- **Time:** a bake of up to about a minute is fine. Over 90 seconds means rethinking the approach,
  and that's when C (Rust) comes back into play. The timing test checks each test place against
  this. *(The owner's decision.)*
- Static hosting only: Cloudflare Pages for the app, R2 for data
  (terragrok-tiles.moviesgonebad.com, which serves `Access-Control-Allow-Origin: *`).
- Elevation comes straight from AWS Terrain Tiles
  (`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`), which also
  serves `Access-Control-Allow-Origin: *` (checked 2026-12-11).
- The files a close-up is made of, and their formats, stay as `bake_closeup` writes them today:
  - `<id>.json`, the meta: same keys, including `closeup`, `packed` and `landmarks`;
  - `<id>.height.u16z`, from `pack_heights`;
  - `<id>.masks.u8z` and `<id>.climate.u8z`, from `pack_planes`;
  - `<id>.rivers.json` and `<id>.lakes.json`.

  The viewer's loader doesn't change, apart from where it reads the files.
- Limits stay as `create_closeup` sets them: 8 to 400 km across, latitude between −85° and 85°,
  and a name with letters or digits.
- The repo is public: nothing secret goes in it.
- Credits: the new data pieces come from sources already credited (terragrok-ajl), so the
  credits don't change.

## Approaches considered

- **A. Rewrite the close-up bake in JavaScript, in a Web Worker (chosen).** It loads instantly
  and runs near native speed, in the viewer's own language. It costs a second version of the bake,
  kept honest by a test that compares the two.
- **B. Run the Python in the browser (Pyodide).** The bake depends on compiled libraries (landlab's
  PriorityFloodFlowRouter, pyfastnoiselite) that don't run there, so the hardest part still needs
  rewriting. It adds a download of about 30 MB, and Python loops run slowly in the browser.
- **C. Rewrite in Rust, compiled to WebAssembly.** It is the same rewrite as A, plus a new language
  and toolchain. The owner's call: try A first, and turn to C only if A's results are too slow or
  not good enough.

## Design

### 1. Data pieces on R2 (prepared once, by a Python script)

The Python bake reads about 15 GB of local files: HydroRIVERS, HydroLAKES, CHELSA and BedMachine.
A browser can't download that, so a new script cuts each source **by Earth tile**, on the existing
80×80 Mercator grid (`earth_grid.py`). It uploads the pieces next to the tiles, the way
`deploy_tiles.py` does. A close-up is at most 400 km across, so it overlaps at most 2×2 Earth
tiles, plus their neighbours where a river enters from outside.

Each piece holds the source data as the Python bake reads it, not resampled:

- **Lakes:** the HydroLAKES polygons whose bounding box touches the tile, with each lake's level
  and depth and the ring order that marks islands. These are what `real_lakes` reads.
- **Rivers:** the HydroRIVERS reaches touching the tile, with discharge (`q`), bounding box and the
  downstream link (`down`), kept as global reach ids. `entering_rivers` follows a river downstream
  across reaches, so the links must work across pieces.
- **Climate:** CHELSA bio1, bio4 and bio12, cropped to the tile plus the 0.1° margin `read_climate`
  uses, at native resolution, stored as 16-bit values with the scale and offset.
- **Ice:** BedMachine's ice and cover fields, as `ice_at` returns them, only for tiles BedMachine
  covers (Greenland and Antarctica).

A small index lists which tiles have which pieces. The formats, compression and file layout are
the builder's call, but they must be compact and fast to parse in JavaScript. The script reports
the total size, and the owner sees that figure before anything is uploaded.

Budget: about 10 GB in all, a ceiling chosen by us, not one Cloudflare sets. R2 charges for
storage beyond its free 10 GB, so this costs about $0.15 a month, and at most about 30 MB fetched
for one close-up. If the pieces come out bigger, the climate is reduced before upload. *(My call.)*

### 2. The bake in JavaScript

`viewer/src/closeupBake/` holds a Web Worker plus modules that mirror `bake_closeup`, step by step:

1. **Elevation:** fetch the Terrain Tiles mosaic at the zoom `read_elevation` picks, flatten the sea
   as `sea_level_water` does, blur, then resample.
2. **Ice:** `apply_ice`.
3. **Heights to world units, then the angle of repose** (`_relax_angle_of_repose`).
4. **Climate:** read and resample the CHELSA pieces, then apply the lapse-rate correction.
5. **Surface detail:** `_apply_biome_surface_refinement`.
6. **Lakes:** `real_lakes`, filling the polygons with an even-odd scanline.
7. **Crop**, then the hydrology profile (`compute_biome_hydrology_profile`).
8. **Arriving rivers:** `entering_rivers`.
9. **Rivers and lakes:** `solve_hydrology_multires` and `solve_physical_hydrology`, ported
   **faithfully, step by step**:
   - the flood, ocean labelling, lake seeding and merging, spill levels;
   - choosing river sources, tracing, carving, bank wetness;
   - the 2048 → 1024 → 2048 multires carve.

   Landlab's PriorityFloodFlowRouter becomes a JavaScript D8 priority-flood with flow accumulation
   (Barnes et al. 2014). This is the bulk of the work, about 700 lines of Python. A simpler
   algorithm doesn't count: the rivers are what close-ups are for. *(My call.)*

   The surface noise (pyfastnoiselite, seeds `DETAIL_SEED+101` and `+307`) uses FastNoiseLite's
   own JavaScript port. The detail must look the same, not match bit for bit. *(My call.)*
10. `dry_landlocked_basins`, the curvature AO, moisture, `pack_climate`, `find_landmarks`.
11. **Pack the files** in the formats above.

It also needs small JavaScript versions of the scipy functions these steps use: `gaussian_filter`,
`map_coordinates` (order 1), `zoom` (order 1), `distance_transform_edt` with indices, `label`,
`binary_dilation`, and whatever else the port turns up. Each one is tested against scipy on small
arrays.

**Other pieces the port must include:**
- the second, coarser Terrarium fetch and the shelf logic behind `sea_level_water` and
  `coarse_on_mosaic`;
- BedMachine's polar-stereographic reading in `ice_at`;
- the `earth_hydro` helpers (`_hits`, `RIVER_MIN_CMS`).

Ice comes as its own later task. Until it lands, the browser bake refuses places BedMachine covers
and says why. *(My call.)*

**When something fails:** a failed fetch is tried again, and if it still fails, the bake stops with
a clear message. A close-up is saved only once it is complete, so a half-written one is never kept.
*(My call.)*

**Near 180°:** the Python bake swaps in the Copernicus DEM within 1.4° of 180° longitude
(`earth_dateline`), because Terrain Tiles are misplaced there. The Copernicus bucket doesn't let
browsers read it (no `Access-Control-Allow-Origin` header, checked 2026-12-11), so the pieces script
copies the Copernicus tiles in that strip that hold land to R2, and the browser bake ports
`blend_dateline`. Until that task lands, close-ups touching the strip are refused, with a message
saying why. *(The owner's decision, 2026-12-11.)*

### 3. Storage and the viewer

- The finished files go into IndexedDB under the close-up's id. The id gets a prefix, for example
  `earth_closeup_local_<slug>`, so it can never clash with a ready-made close-up of the same name.
  If the player reuses a name of their own, they're asked whether to replace that close-up.
- The world loader (`worldsUrl` and the fetches around it) learns to read a local id from IndexedDB.
  Everything after loading stays the same.
- The Close-ups list and the Earth map merge the ready-made list (`earth_closeups.json` from R2)
  with the local ones. Local ones are marked "on this computer" and have a Delete button.
- If the browser refuses storage (private mode or a full disk), the close-up still opens for this
  visit, and the player is told it won't be kept.

### 4. Modes and the Create panel

- In `earth` mode (the public site), the Create Close-up panel now shows and uses the browser bake.
- In `closeups` and `full` modes (the owner's machine with `just dev`), Create keeps using the
  Python server, so the owner's ready-made close-ups still come from the reference bake. *(My
  call: one switch, easy to change later.)*
- While it runs, the panel shows the step it is on and lets the player cancel. When it finishes,
  it shows "Done. Open it", as today.
- The help screen's Close-ups section drops "needs the terrain server" in `earth` mode.

## Testing

- **Small tests:** each JavaScript scipy stand-in and each bake step against values the Python
  produces for small inputs, checked into the repo, run with `node --test`.
- **Comparison test:** a script bakes three or four places both ways and compares the results:
  - the places: a mountain (Matterhorn), a lake (Crater Lake), a big arriving river (Grand Canyon)
    and an ice sheet edge in Greenland;
  - what it compares: heights (mean and 99th-percentile difference), river and lake masks (overlap),
    number of rivers and lakes, and climate.
  - The thresholds are set after a first run of both bakes, from what the differences look like.
    *(My call.)*
  - The comparison needs the 15 GB of local data, so it runs on the owner's machine only. The test
    data checked into the repo stays small: summary numbers and small crops, not whole close-ups.
    *(My call.)*
  - Small differences are expected: float32 against float64,
    and the order of ties in the flood fill.
- **Timing:** the bake time for each test place, on the owner's Mac, in Chrome and Firefox. Up to
  about a minute passes; over 90 seconds sends the design back for rethinking.
- **In the browser:** make a close-up on the deployed site, reload, open it, delete it.

## What's left to the builder

- The file formats and layout of the data pieces, and the script that makes them.
- How the bake is split into modules, and how the worker reports progress.
- Which scipy functions the ported path actually needs.
- The exact IndexedDB layout.
