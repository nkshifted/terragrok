# Mountain glaciers: design

Bead: `terragrok-6g0` (stage 2 of `terragrok-m3p`). Date: 2026-12-23.
Stage 1 is `2026-12-22-ice-walls-design.md`.

## Why

The user wants the glaciers of New Zealand, Alaska, the Alps and so on to look like glaciers in the
isometric view, and to walk on them. In their words: "Would be great to be able to see these in
isometric view and walk on them", and "I care less about a full sharper ice layer, unless it helps
you implement the glaciers."

Today only Greenland and Antarctica have mapped ice (BedMachine). Everywhere else ice is guessed from
summer temperature, so high ground is icy and the tongues that run down into the valleys are missing:
Columbia Glacier in Alaska is brown-green valleys with rivers in them, the Aletsch is mostly rock.

## Goals

- Glaciers all over the world are drawn as ice where they are mapped, tongues included.
- They read as glaciers from above and on foot, and can be walked on.
- No river or trees on the ice. Rivers start at the glacier's end.
- Glaciers that end in the sea get the ice walls, icebergs and calving of stage 1.

## Non-goals

- Walls and calving where a glacier ends in a lake (Perito Moreno, Tasman). Those glaciers get the ice.
  A bead of its own.
- Close-ups. They are baked in the browser from their own data and keep today's rule. A bead of its own.
- Glacier names on the map, glaciers that move or retreat, and ice caves.
- Any change to Greenland, Antarctica, generated planets or the demo worlds.

## Anti-goals (a failure even if it technically works)

- A glacier cut off, or with a step in the ground, where two tiles meet.
- Ice on the sea or over a lake people know.
- A valley glacier that shows as a row of blobs or as stripes of rock.
- Summits that lose the snow they have today.

## Data

Randolph Glacier Inventory 7.0 (NSIDC-0770): outlines of the world's glaciers around the year 2000,
without the two ice sheets. Licence CC BY 4.0, so a website may use it with credit. The user
downloads it with their NASA Earthdata login into `out/earth_cache/rgi/`; code never fetches it.
Either product will do (glaciers, or glacier complexes, where neighbours are merged). Its size is not
known until they are signed in. The credit goes into the help screen's list beside BedMachine's.

## Approaches

- **A. Re-bake the tiles that have glaciers (chosen by the user).** They get a sharp ice file, and
  rivers are no longer cut into the ice.
- **B. Only add an ice file, and leave the ground.** A smaller upload, but riverbeds stay as grooves in the ice.
- **C. Put it in today's ice layer** (512 points a tile, about 680 m each in the Alps). No new file,
  but the Aletsch's 1.5 km tongue is a blur and smaller glaciers vanish.

## Design

Everything below is our call unless it says the user asked for it.

### 1. The ice in the bake

- A new module reads the outlines and answers "what share of the ground here is glacier?" by position
  alone, never from one tile's data, so neighbours agree. It serves Mercator and polar tiles alike.
- BedMachine wins wherever it covers the ground. The inventory is used only outside it.
- The ice is cut back to our land and lakes: sea stays sea, and a mapped lake stays a lake. Glaciers
  have retreated since 2000, and the ground we use is from 2011 to 2015. This differs from the ice
  sheets, where ice wins over the melt ponds on top.
- Heights do not change. The ground data already has the glaciers' surface.
- No river is cut or drawn on glacier ice, by the rule the ice sheets have now. A river that starts
  under a glacier and leaves it is kept, and starts at the ice's edge. (Today a reach whose head is
  frozen is dropped whole, which would leave the valley below dry.) Away from mapped glaciers the rule for
  rivers in cold country (no river where the summer stays under 1.5 C) stays as it is, so no new rivers
  appear there and no tile needs baking for that.
- Each tile with glacier ice gets a new file, `<id>.ice.u8z`: the share of ice, glacier and ice
  sheet together where a tile has both, at 1024 points a
  tile (about 340 m in the Alps, 230 m in southern Alaska), the resolution at which the ground around
  the player is drawn. The tile's JSON says it has one. The climate file is not changed.

### 2. Which tiles

- `BAKE_VERSION` becomes 18. As bake 17 did, `--upgrade` bakes only the tiles the change touches (glacier
  ice within the tile or its margin, or a river that changes) and marks the rest.
- Outside BedMachine the temperature guess no longer makes ice: from bake 18 on, only mapped ice is ice.
  What the guess made white stays white, as snow (see 3). The explorer applies this, so tiles
  without glaciers need no baking. A tile with an older bake number (a tile folder not upgraded, or the
  CDN's hour of caching) keeps the guess.
- The overview maps (the globe's and both polar ones) keep their white and gain the outlines' ice.
- The bake runs in a copy of `out/worlds_bake17`, not in the main checkout's tiles.

### 3. Drawing it

- The stitched ground (`seamAtlas.js`) gets an ice layer of its own at the ground's resolution, filled from
  the new file, or from the climate layer where a tile has none (the ice sheets). Ground, grass, ice
  walls and the zone readout read it there. Trees are scattered tile by tile, so they read the tile's own copy.
- Tiles beyond the 3 x 3 have their own small textures, with climate at 128 points a tile (2.7 km in the
  Alps). Their ice is averaged down to at least 256 points, not picked, so a distant tongue stays whole.
- The ice surface is stage 1's (`iceSurfaceColor`): white old snow high up, blue-grey banded ice with
  crevasses lower down.
- **Steep ice stays ice.** On the ice sheets, steep ground pokes through as rock. Mountain slopes are
  drawn two to three times too steep, so that rule would turn most of a mountain glacier into rock. The
  outlines leave the rock out already, so on mapped glaciers only the very steepest faces show it.
- The random wobble of the ice's edge is made small enough that a narrow tongue does not break up.
- The band of rubble beside the ice follows the new layer. Its width suits a valley glacier, narrower
  than beside an ice sheet.
- Cold ground off the glaciers keeps today's look: white wherever the temperature guess makes it white
  now, but as plain snow, without the ice's blue, bands and crevasses, and never as an ice wall. This is a new
  snow rule. The explorer's other snow stops at lower slopes and heights, so without it summits and the low
  Arctic land would lose their white. "No ice here" must not mean bare rock, as it does round Greenland.
- No trees or grass on the ice, however warm the valley (Franz Josef ends in rainforest).
- The zone readout says "Glacier" on it.

### 4. Where they meet the sea

- Stage 1's front tracing runs on the new layer, so a wide front such as Hubbard's gets a wall, icebergs and
  calving as it is.
- Stage 1 skips fronts under 60 units (about 3 km in Alaska, 4 km in Patagonia, 1.3 km in Svalbard) and
  brings the wall down within 40 units of rock. Many fjord glaciers are narrower. Fronts of mapped glaciers
  get limits of their own: from about 25 units, with a shorter taper, and a lower wall when narrow. The
  ice sheets' limits do not change. Very small fronts keep the painted slope.
- Check that on a narrow fjord glacier the raised ice does not climb the valley sides or dam the fjord.

### 5. Cost

- Tiles without a glacier download nothing new. An ice file should be well under 100 KB.
- The new layer adds about 10 MB of graphics memory. No new pause over 50 ms on the main thread as
  tiles load, and frame time stays within about 5 %.

### 6. Going live

Each step waits for the user's word: the download, the upload of tiles, and the merge and deploy.
Tiles go up first: the live explorer ignores the new file and the higher bake number. Between that and the
site deploy, rivers are already gone from the glaciers but the new ice does not show yet, so the
two follow each other closely.

## Acceptance

- Columbia and Hubbard (Alaska), the Aletsch (Alps), Franz Josef and Tasman (New Zealand), Vatnajökull
  (Iceland) and one of Svalbard's glaciers show as continuous ice in the isometric view, with their tongues
  in the right valleys. The user sees before and after pictures.
- You can walk up the Aletsch's tongue from its end, on ice, with no trees, river or gap.
- Hubbard has an ice wall from the sea, and calves. So does a glacier with a front 1.5 to 3 km wide.
- Summits and Arctic land that are white today are still white.
- Tile edges agree to within 1 m planet-wide, apart from the river pairs in `terragrok-bmd`; the ice agrees
  across them too.
- Greenland, Antarctica, a generated planet and a demo world look as before. So do close-ups.
- Tests cover: neighbours agree on the ice, BedMachine wins, sea and lakes win, rivers start at the
  ice's edge, tiles with no ice file, tiles with both kinds of ice, old tiles, short fronts, and no trees or grass on ice.

## Left to the builder

- How outlines are turned into shares of a pixel, and what is cached.
- The steepness, wobble, rubble-band and short-front values, tuned by eye at the places above.
- Whether the rivers' planet-wide cache or the tile decides where a river's drawn line starts, as long as
  two tiles agree.
