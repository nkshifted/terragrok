# Earth from one consistent source: Copernicus ground, its water mask, GEBCO depth

Bead: terragrok-bsa. Spike script: `experiments/spike_single_source.py` (throwaway, on branch
`worktree-copernicus-north`). All measurements quoted here are recorded on the bead.

## Why

Nearly every Earth workaround exists because AWS Terrain Tiles (Terrarium), the elevation source,
is itself a patchwork: pits to fill, flat sea with no depth, misplaced ground at 180°, bad
stitching north of 60°N and in eight hand-drawn boxes, fake land to detect, and a separate table
of dry basins to stop low ground from flooding. Each fix has a Python version and a bit-exact
browser version. Roughly 1,000 Python and 1,100 JavaScript lines exist only for this, and each new
place the user explores can turn up another defect (Pag, Kanin, the Dutch polders).

The spike baked 11 map tiles and 6 close-ups both ways. From one consistent set of sources:

- the Dutch polders are land (today they are flooded: terragrok-w8t);
- Sognefjord, Geirangerfjord and Greenland's fjords get real depth and stay connected;
- Qattara, Kineret and the Dead Sea stay dry with no basin table;
- Fiji is correct across 180° with no strip code;
- Pag and Kanin have no line or outline to fix;
- an Antarctic ice-shelf coast (Larsen) bakes with a clean front where today's has blobby sea;
- land relief, river counts and lake counts match today's everywhere they were compared;
- neighbouring tiles agree exactly at shared edges (9 edges: 0 m difference, 0 land/sea flips).

## Goals

- One rule decides land or sea everywhere, and one rule gives sea depth everywhere. No special
  areas: no north, no boxes, no 180° strip, no dry-basin table.
- Map tiles and close-ups read the same prepared data, and so do the Python bake and the browser
  bake. The source rules are written once.
- Neighbouring map tiles still agree at shared edges, exactly. Python and browser close-ups still
  agree to the byte (`experiments/compare_closeup_bakes.py`).
- A friend's download for a browser close-up stays within today's 25 MB limit.
- The live site keeps working at every step of the change.

## Non-goals

- **Lakes, rivers, ice and climate.** HydroLAKES, HydroRIVERS, BedMachine and CHELSA stay exactly
  as they are. The water mask cannot replace the lake and river data: on a Greenland tile it holds
  0.74% lake against 4.82% baked, and it only holds wide rivers with no network or flow.
- **A sea-level slider for Earth, and walking a drained sea floor.** The map tiles are made
  ready for it (see The true sea floor), but the slider, a movable sea in the explorer, baking
  the open-sea tiles, and rules for rivers and climate on exposed ground are a later project.
- **How the sea looks.** The map still draws depth at 5% of real and close-ups still draw half
  depth. Everything shallower than today's stops (about 1,100 m on the map) is drawn exactly as
  today.
- **Regional depth grids** (EMODnet, IBCAO). GEBCO 2026 everywhere; a finer regional grid could
  be swapped in later behind the same prepared format.
- **Keeping only one close-up bake.** The Python and browser bakes both stay. This change shrinks
  the browser port; merging the two is its own project.
- **Trees.** Copernicus is a surface model, so forest canopy is in the heights. Not corrected.
  (No forested close-up has been compared yet: see Checks.)

## Anti-goals

- A seam: between two map tiles, at a 1° source-tile line, or anywhere a rule changes.
- A wading strip along steep coasts (the spike had one; see Depth).
- Python and browser close-ups that differ by even one byte.
- A period in which the map shows one coastline and new close-ups another for longer than the
  roll-out needs.
- Secrets, account ids or personal details in any committed file (the repository is public).

## Approaches

1. **Prepared ground, read by everyone (chosen).** A cutter turns the sources into three chunk
   sets: ground at 90 m, ground at 30 m, and depth. Every chunk of ground already carries the
   final answer for each source pixel: its height, or "sea". The Python map bake, the Python
   close-up bake and the browser bake all read these same chunks and do nothing but average them.
   - The land/sea and estuary rules exist once, in the cutter.
   - Python and browser read the same bytes, so agreeing to the byte is mostly automatic.
   - The map bake reads local chunks instead of fetching sources tile by tile (reading elevation
     is 11.8 s of today's 15.1 s per tile).
   - Cost: the whole world's 30 m ground must be cut and hosted (150–190 GB, by my estimate).
2. **The spike as it is: each bake reads the raw sources and applies the rules itself.** Rejected.
   The rules would be written twice (Python and browser), the browser cannot read the Copernicus
   buckets at all (no CORS header), and the spike's estuary rule depends on which window is being
   baked, so two tiles can disagree (see The sea mask).
3. **A small proxy Worker so the browser reads Copernicus directly.** Rejected. It saves the
   hosting, but the browser would need a GeoTIFF reader, would download several times more per
   close-up, would depend on Amazon's bucket at play time, and would still have to work out the
   estuary rule itself from neighbouring tiles.
4. **Keep Terrarium and add more boxes.** Rejected: it is what we do now, and it does not end.

Two smaller choices, both mine:

- **Depth from GEBCO 2026**, not SRTM15+ or ETOPO. GEBCO and ETOPO look almost the same; SRTM15+
  has no survey-track lines but a pebbly texture everywhere, and needs permission for some uses.
- **Staged**, not all at once: the map first (nothing new needs hosting), close-ups second.

## The design

### Sources

| What | Source | Used for |
|---|---|---|
| Ground, 90 m | Copernicus DEM GLO-90 | map tiles; close-ups of 50 m a pixel or coarser (the 140 km size) |
| Ground, 30 m | Copernicus DEM GLO-30 | close-ups finer than 50 m a pixel (`FINE_BELOW_M`, unchanged) |
| Land or sea | Copernicus water mask (WBM), the file beside each ground tile: 0 land, 1 ocean, 2 lake, 3 river | all |
| Sea depth | GEBCO 2026, 15 arc-seconds (about 450 m) | all |

- **The 30 m gap.** GLO-30 has no tiles for Armenia and Azerbaijan (25 fewer than GLO-90). Where
  a GLO-30 tile is missing and the GLO-90 tile exists, the 30 m set holds the GLO-90 tile and its
  mask in its place, under the 30 m name, with its own size. A reader needs no fallback logic.
  (Tested: a Lake Sevan close-up then matches today's.)
- **A tile in neither set is open sea**, as today.
- **A ground tile with no mask file** takes ocean to be where its ground is exactly 0 m. (In the
  one tile checked, every ocean pixel is exactly 0 m.)

### The sea mask: decided once per source pixel

For every pixel of every ground tile, the cutter decides sea or not:

1. **Ocean** (mask class 1) is sea.
2. **Low water** is mask class 2 or 3 (lake, river) whose ground is no higher than
   `LOW_WATER_M = 0.5` m. A connected group of low-water pixels (touching by side or corner) is
   sea if it touches the ocean. This is the estuary rule: without it, an estuary the mask calls
   "river" (the Mezen, at Kanin) becomes dry land with no water.
3. Groups are followed across the tile's edges into its eight neighbours, and no further. A
   missing neighbour counts as ocean.

Because the answer belongs to the source pixel, every reader gets the same one. This differs from
the spike, which found groups inside whatever window was being baked: there, two map tiles could
in principle disagree about an estuary that leaves one tile's window. **This per-pixel form has
not been run yet.** The plan's first check is that it reproduces the spike on three tiles: on
Kanin (49,20) the Mezen estuary is sea and meets its river, and the land share of that tile, the
Adriatic (43,29) and Sognefjord (41,22) is within 0.002 of the spike's (0.423 and 0.787 for the
last two). If it does not, the build stops and reports; it does not invent another rule.

Known limit: a strip of water lying at or below 0.5 m for more than about 100 km inland, reaching
past the neighbouring tile, would switch from sea to land at a 1° line. None is known; the Amazon
mouth is on the check list.

### Ground

- Heights are rounded to `QUANT_M = 0.25` m, as the Copernicus chunks are today. A sea pixel
  counts as 0 m.
- A target pixel (of a map tile or a close-up) is the average of the source pixels under its
  footprint, as `earth_dateline.dateline_elevation` does today. The same footprint gives the
  share of the pixel that is sea; area with no tile counts as sea.
- **A pixel is sea when at least half of it is** (`LAND_FRAC = 0.5`). (Tested against 0.8 and
  0.2: little changes. Most small "islands" this drops are stray artefact lines in today's tile.)
- **Land keeps its averaged height, even below sea level.** Land below 0 m is flagged as inland
  ground exactly as dry-basin ground is today (`INLAND_MASK`), so the viewer draws no sea there.
  The polders, Qattara, the Dead Sea shore and the Caspian shore need nothing else.
- Everything is a function of position, so shared edges agree.

### Depth

- A sea pixel's depth is GEBCO read at its centre (between the four nearest cells, straight-line
  weights), and never shallower than `SEA_CEILING_M = −1` m.
- **GEBCO's own land is filled first.** GEBCO's cells are 450 m wide and its coast is not
  Copernicus's. Read raw, the cells GEBCO calls land bleed into the water and leave a wading
  strip up to a few hundred metres wide along steep coasts. So, when the depth set is prepared,
  every GEBCO cell above −1 m takes the depth of its nearest cell at or below −1 m, looking up to
  `DEPTH_FILL_CELLS = 64` cells (about 29 km) away; a cell with none stays at −1 m.
  - Tested on the Pag close-up with GEBCO 2026 itself: sea shallower than 2 m falls from 3.6% of
    the sea to 0.4%, and the strip is gone. Only there so far; a fjord is on the check list.
- GEBCO 2026 is published and was read for the tests in cut-outs over OPeNDAP (the address is
  on the bead). The spike's default is still ETOPO; that is not the design.
- **No shore ramp.** The spike forced the sea to deepen from the shore; that was a bug (it made a
  flat terrace along shallow coasts). Depth is GEBCO's, filled as above, and nothing else.
- Known and accepted: GEBCO shows hard-edged survey patches and a few track lines in places (the
  Adriatic, Fiji). Today's source has its own; these are not worse.

### The true sea floor

Today the map's sea floor stops at 55 world metres (about 1,100 m real), so every deep sea is one
flat sheet. Since every tile is re-baked anyway, the tiles keep the whole depth, still at 5%: the
Mariana Trench comes to about −547 world metres. A later sea-level slider can then drain the sea
without another full re-bake.

- The height file's range moves down to hold it: offset −576 world metres and steps of 1/64
  (today −64 and 1/128). The top stays at +448, and the worst rounding error goes from 4 mm to
  8 mm. Each tile already names its own offset and step, and the viewer reads them from there.
- Tested on Fiji (79,44) and the Adriatic (43,29), baked both ways: land and shallow sea differ
  by at most 0.008 world metres, depth one pixel from the shore is identical, and in the viewer
  the shore and the view from above look the same. The water is opaque past a few metres, so the
  deeper bed does not show.
- Costs, accepted: sea-heavy tiles' height files grow (Fiji's from 0.39 to 3.15 MB; the total
  has not been estimated). At 5% the floor is very exaggerated, and a little of it (0.18% of
  Fiji's sea) is steeper than the bake's 72° limit; that only shows once the sea can be drained.
- Open-sea tiles are still not baked. The viewer draws them as a flat floor at −55, so a deep
  tile meets them with a step under water, invisible while the sea is there.
- The depth readout then shows true depth; its zone label ("Ocean Shallows" at −3,721 m) is
  corrected in stage 1.
- **Close-ups lose their stop too** (stage 2, in both the Python and the browser bake). Today a
  close-up's floor stops at 120 world units, which is 1,000 m of water in a 30 km close-up,
  1,500 m in a 45 km one and about 4,700 m in a 140 km one. It becomes the whole depth, still at
  half scale. **Not tested.** A close-up's height file holds 2,048 world units from its lowest
  point, and the bake already refuses a window whose relief is greater; the stage-2 checks
  include a close-up over a steep island flank (Hawaii or Fiji) to see that it bakes, looks the
  same at the shore, and that both bakes still agree to the byte.

### After the source

Unchanged: BedMachine still replaces the ground wherever it covers (Greenland, Antarctica), then
world heights, lakes, rivers, climate, refinement and packing run as today. What the bakes lose:

- `fill_source_pits`, `sea_level_water` and the coarse soundings;
- the Copernicus blend (north, boxes, fake land) and `source_defects.json`;
- the 180° blend;
- `earth_ocean`'s dry-basin table and the close-up's `dry_ground`;
- in the browser: the Terrarium reader and PNG decoder, the flat-sea port, the Copernicus and
  dateline blends, and the dry-basin port.

One more reader of the dry-basin table has to move. `earth_hydro` asks it whether a lake at or
below sea level is a true inland lake (the Dead Sea keeps its own level) or a coastal lagoon (at
the sea's). That answer is per lake, so tiles agree. It becomes a question to `ground90/`: a lake at or below
sea level is inland when the first point of its shore is not sea. Only the map bake asks it;
close-ups cut their lakes with their own code and never used it.

The globe's overview map (`write_overview`) is drawn from Terrarium and the dry-basin table too;
in stage 1 it is drawn from the same prepared ground, so the globe and the tiles show one coast.

The scripts that found the old defects (`find_source_seams.py`, `review_source_seams.py`,
`check_source_seams.py`, `size_source_defects.py`) are not on the bake path; they go in stage 3
with the code they describe.

### Which map tiles are baked

- A tile is tried if any ground tile overlaps it, or BedMachine covers it (as today).
- A tried tile with no land is left out of the manifest and its old files are removed, as today.
- Every tile is re-baked: 3,544 today, plus any that gain land, minus any that lose it.
  `BAKE_VERSION` goes to 15.

### The prepared data

Cut by `experiments/closeup_pieces.py`, in today's chunk layout (256-pixel square chunks, byte
planes, gzipped, a resumable per-tile entry). Three sets, in new folders so the old ones keep
serving the live site:

| Set | Holds | Estimated size |
|---|---|---|
| `ground90/` | GLO-90, every tile | about 17 GB |
| `ground30/` | GLO-30, every tile (GLO-90 in the gap) | 130–170 GB |
| `depth/` | GEBCO 2026, filled | about 4 GB |

- **Ground chunks** are int16 in 0.25 m steps with a fixed offset: height = (value + 12,000) ×
  0.25 m. That holds −5,191.75 to +11,191.75 m. (Today's chunks have no offset and stop at
  8,191.75 m, which was enough north of 60°N but not for the fourteen peaks above 8,000 m.) One
  reserved value (−32768) means sea. In a listed tile, a chunk that is not written is all sea.
  All tiles are int16; the float32 strip tiles go.
- **Depth chunks** are int16 metres. A chunk that is not written is all −1 m.
- **The index** (`INDEX_VERSION` 7) lists the three sets. The bad-box list and the dry-basin piece
  leave it. The lake, river, climate and ice pieces are untouched.
- **Sizes are estimates** from the 5,443 tiles already cut (about 5.5 bits a pixel over land);
  low-latitude tiles are up to three times wider than the northern ones measured.

### Who reads it

- **The Python map bake** reads `ground90/` and `depth/` from the local folder.
- **The Python close-up bake** reads `ground30/` or `ground90/`, and `depth/`, from the local
  folder. A ground tile that has not been cut yet is cut on demand from the source, so a new place
  can still be tried from the command line.
- **The browser bake** reads the same sets from R2. Before baking it adds up the bytes of the
  ground and depth chunks the window needs and refuses over 25 MB, with today's message.
  - My estimate for a 45 km close-up is about 1.5 MB, against about 12 MB of Terrarium images
    today.
- Both languages average the same int16 numbers in the same order, so they agree to the byte.

### Roll-out, in three stages

Each stage leaves the site working, and each upload or deploy waits for the user's explicit
request, as always.

1. **The map.** Extend the cutter; cut `depth/` and `ground90/` locally; switch the Python map
   bake; run the checks; re-bake every tile; upload the tiles. Nothing else needs hosting.
   Browser close-ups keep running on today's code and today's chunks. For this stage only, the
   map and new close-ups read different sources and can differ at coasts.
2. **Close-ups.** The user decides whether to go on, after walking stage 1's map in the viewer:
   this is the stage that costs hosting. Then: switch the Python close-up bake; port the reader to the browser and delete the
   old ports; regenerate the parity fixtures; cut and upload `ground30/` (the large job), and
   upload `ground90/` and `depth/`; re-bake the seven shipped close-ups; deploy the site.
   - Close-ups friends already made live in their own browsers and stay as they are.
3. **Clean-up.** Delete the old Python modules and tests, and the old chunk folders on R2 (about
   22 GB). Deleting from R2 needs its own explicit go-ahead.

### Cost, time and disk

- **Hosting:** 150–190 GB in all, about $2.25–2.85 a month at $0.015 per GB-month, plus about $20
  once for writing some 5 million objects. Downloads are free.
- **The large job** streams about 590 GB of GLO-30 through the cutter. How long it takes has not
  been measured; the first region cut gives the rate, before the rest is started. While it runs,
  `ground30/` holds only some regions, which is harmless: the live site does not read it until
  the stage-2 site is deployed, and that waits for the whole set. Chunks must be uploaded
  and removed locally as it goes, since the build machine has about 30 GB free and the set is
  far larger. It is resumable, and can run region by region.
- **The map re-bake** is about 3,500 tiles at roughly 15 s each: most of a day.
- **Disk in stage 1** is tight: about 21 GB of new local data against 16 GB usable above the
  15 GB floor. The GLO-90 source cache (10 GB) can be dropped tile by tile as it is cut. If more
  is needed, the old local chunk folders (21 GB, all of it already on R2) and the Terrarium cache
  (4.6 GB) can go, but only with the user's say.

### Credit

Copernicus DEM and GEBCO both require attribution; Terrarium's can be dropped when stage 3 ends.
Add to the credits bead (terragrok-ajl).

## Checks

Before the full map re-bake (stage 1):

- The spike's places, baked with the real code and compared with the spike's renders: Kanin
  (49,20: the Mezen estuary is sea and meets its river), the Adriatic (43,29), Sognefjord (41,22),
  the Dutch polders, Qattara, Fiji on both sides of 180°, a Greenland ice edge, Nova Scotia, the
  Grand Canyon, the Larsen coast (26,62).
- With the true sea floor: sailing and diving over deep water, and the minimap, on the Fiji
  tile. (Only the shore and the view from above have been looked at.)
- New places not yet tried: the Caspian shore, the IJsselmeer, the Amazon mouth, a steep coast
  with the ramp off (a fjord), one tile on the equator.
- Edges: every shared edge in three blocks of tiles agrees exactly. After the full re-bake, the
  same check over the whole planet.
- **In the viewer itself.** Everything so far was judged from flat renders. At least Pag, Kanin,
  the polders and a fjord are walked in the explorer before the re-bake starts.
- **Coastal ground a little below 0 m.** It is land with the inland flag, by the plain "below
  0 m" test. Whether a shore hollow at −0.3 m looks right beside the sea is judged in that same
  walk (the polders are the large case of it).
- After `depth/` is cut: its filled grid is looked at in four places (Pag, a fjord, Fiji, an
  Antarctic shelf) before any tile is baked from it.

Before close-ups switch (stage 2):

- A close-up over deep water beside a steep island (the stop removed: see The true sea floor).
- The same close-ups as the spike, plus a forested one (a surface model includes treetops; the
  Grand Canyon and the Matterhorn have none).
- `compare_closeup_bakes.py` passes on the regenerated fixtures.
- Not yet looked at, to be explained or accepted: the thick river line along Pag's central
  valley; faint step lines on the Larsen shelf near the coast; one shorter Greenland fjord head;
  Qattara's lower maximum height; a flat pale patch in mid-Adriatic in GEBCO 2026.

## Left to the builder

- Module layout. The suggestion: one new Python module for reading prepared chunks (ground and
  depth), one for the cutter's sea-mask rule, and one browser module replacing `elevation.js`,
  `copernicus.js`, `dateline.js` and `dry.js`.
- How the cutter follows low-water groups into neighbouring tiles without holding nine 30 m tiles
  at once. (Only groups that reach a tile's edge without touching ocean need a neighbour at all.)
- How GEBCO is fetched (the whole grid, or in bands over OPeNDAP) and filled in bands.
- The floor for land that averages to a hair above 0 m (today's `LAND_MIN_M`), so it does not
  shimmer against the water.
- How the new index sits beside the old one on R2 until the site is switched.
- Fetch pacing in the browser. There is no request budget beyond the 25 MB check; keep today's
  parallel limit and retry.
- Whether the shipped close-ups are re-baked in Python or in the browser.
- One plan per stage is suggested; stage 1 can be planned and built before stage 2 is planned.
