# Ground north of 60°N, and in known bad boxes, from Copernicus DEM

## Why

AWS Terrain Tiles (Terrarium), our elevation source, has stitching defects. A straight-edge scan
of the whole planet, checked against Copernicus GLO-90 (`experiments/find_source_seams.py`,
`review_source_seams.py`, `check_source_seams.py`; results in `out/source_seams/checked.json`),
found 127 real defects:

- 119 are north of 60°N. 81 of them are short (under 10 km) and all of those are north of 70°N;
  43 are in Greenland.
- 8 are south of 60°N: #1 (55.5, 155.0), #10 (−15.54, 145.81), #11 (10.47, −63.89),
  #12 (24.13, −78.98), #13 (15.46, 114.10), #16 (23.99, −76.88), #21 (14.98, 50.27),
  #41 (−51.04, −74.33).

The user found one of them while exploring: a rectangle of fake 1–5 m land jutting into the sea at
42.80–43.00°E, 66.42–67.00°N. It is present at every Terrarium zoom. Copernicus has no such
rectangle there. A test bake of Earth tile earth_x49_y19 from Copernicus removed both the
rectangle and the striping and seam along the Kanin coast.

North of 60°N Terrarium is also coarser than elsewhere: it is patched from older, coarser data
there. South of 60°N it is mostly built from 30 m SRTM, about as sharp as Copernicus GLO-30.

## Goals

- The map (Earth tiles) and close-ups show true ground north of 60°N, and inside each known bad box
  south of it, with no fake straight edges.
- Close-ups north of 60°N look sharper than today, and agree with the map about where land and sea
  are.
- No step where the new ground meets the old: tiles still agree at their shared edges (within 1 m
  real, as everywhere), and close-ups that cross 60°N or a box edge have no visible join.
- The Python bake (`experiments/earth_closeup.py`) and the browser bake
  (`viewer/src/closeupBake/`) stay byte-identical, as `experiments/compare_closeup_bakes.py`
  checks.
- A player's download for any close-up stays within today's limit (25 MB of Copernicus pieces,
  `MAX_COPERNICUS_BYTES`).

## Non-goals

- Switching the planet south of 60°N to Copernicus. There Terrarium is about as sharp; the switch
  would mean 589 GB of source, about $9 a month of storage, and a re-bake of all 3,537 tiles for
  little gain.
- A new sea-floor source (GEBCO). Sea depth keeps coming from Terrarium, as at 180°.
- Changing the 180° strip. It stays as built (GLO-30 inside the strip, for tiles and close-ups
  alike), so the tiles there do not change.
- Finding defects that the straight-edge scan cannot see (for example, defects without straight
  edges). A box can be added to the list by hand later.

## Anti-goals

- A visible seam at 60°N, at a box edge, or between two tiles: that is exactly the defect this
  removes.
- Close-ups that are slower or heavier to download than today.
- Python and browser close-ups that differ, even by one byte.

## Approaches

1. **Widen the 180° blend to two more areas (chosen).** `earth_dateline.py` already reads
   Copernicus by position, averages it over each pixel's footprint, lets Copernicus decide land
   from sea, takes the sea floor from Terrarium zoom 6, and blends into Terrarium by a weight. The
   browser port reads the same ground from chunks on R2. The weight becomes the largest of three:
   the 180° strip, north of 60°N, and the bad boxes. Both bakes already call one function
   (`blend_dateline`), so it is one change in each language, plus the pieces.
2. **Switch the whole planet to Copernicus.** Rejected: see Non-goals.
3. **Bad boxes only, everywhere.** Rejected: north of 60°N there are 119 defects, many short, and
   the scan can miss some. Boxing them one by one would never be finished, and would leave the
   north coarse.
4. **Map tiles from GLO-30 too.** Rejected. The tile pixel north of 60°N is 42–122 m, so GLO-90's
   90 m is enough. Reading GLO-30 for tiles would mean a 71 GB download and slower bakes for almost
   no visible difference. Choosing the resolution tile by tile would make neighbouring tiles
   disagree at their shared edge.

## The design

### Where Copernicus is used

- **The weight** at a position is the largest of:
  - the 180° strip's weight (`dateline_weight`, unchanged);
  - **north:** 0 south of `NORTH_LAT − NORTH_BLEND_DEG`, ramping linearly to 1 at `NORTH_LAT`,
    with `NORTH_LAT = 60.0` and `NORTH_BLEND_DEG = 0.5`. Everything from 60°N to the pole is fully
    Copernicus;
  - **bad boxes:** 1 inside each box of the list, ramping linearly to 0 over `BOX_BLEND_DEG = 0.05`
    outside it (by distance in degrees to the box, measured separately in latitude and longitude,
    taking the larger).
- **The bad-box list** is a committed file, `experiments/source_defects.json`:
  `[{"id": 11, "west": …, "south": …, "east": …, "north": …, "note": "…"}]`. It holds only boxes
  south of 60°N, since the north is covered anyway. It keeps only defects that are land against
  sea (coast runs in `checked.json`); Copernicus would not fix a step in the sea floor, so any
  such defect is left out with a note.
  - Each box covers the defect's whole area, not just the straight edge the scan found. The scan's
    bboxes are the seam lines, so each box is found by comparing Terrarium with GLO-90 on both
    sides of the seam, then drawn and checked by eye before it goes in.
  - It is shipped to the browser in the close-up piece index, so both bakes read the same boxes.
- **The rule is a function of position only**, as at 180°, so overlapping windows and
  neighbouring tiles agree.

### Which Copernicus

- **Map tiles read GLO-90** in the north and in the boxes. The tile pixel there is 42–122 m (finer
  only near the pole), and GLO-90's 90 m is enough.
- **Close-ups read GLO-30 when their pixel is under `FINE_BELOW_M = 50` m, else GLO-90.** One
  choice per close-up, never per row. The close-up sizes in use are 30, 45, 60, 90 and 140 km, with
  pixels of about 15, 22, 29, 44 and 68 m, so the 140 km size reads GLO-90 and the others read
  GLO-30.
  - A close-up and the map then read different versions of the same survey. Both are averaged over
    the pixel footprint, so they agree on where coasts are, to within about one map pixel.
- **The 180° strip keeps GLO-30** for both, as today, and is applied last. The new areas are
  blended into Terrarium first, then the strip into that result, unchanged:
  `strip_w × strip_ground + (1 − strip_w) × (area_w × area_ground + (1 − area_w) × Terrarium)`.
  Each weight and each ground is a function of position, and so is the result. Inside the strip
  (180° north of 60°N included) the strip's GLO-30 ground is all there is; in its 0.1° ring, it
  mixes with the new areas' ground. A close-up there may need both chunk sets; the 25 MB check
  counts both.

### How it is read

- As at 180°: Copernicus (rounded to 0.25 m steps, above) is averaged over each pixel's footprint. Above `LAND_MIN_M` it is land;
  otherwise it is sea. A missing Copernicus tile (a 404, open ocean) is sea.
- **The sea floor under Copernicus sea is the caller's own Terrarium reading** where that is below
  −1 m, so fjords and shelves keep today's detail. (Unlike at 180°, Terrarium is placed correctly
  here; only the strip needs zoom 6.)
- **Fake land under real sea.** Where Copernicus says sea but the caller's Terrarium is −1 m or
  higher (the defect rectangle, or a real coast a pixel off), the sea floor is the
  distance-weighted average of the real-sea Terrarium zoom-6 pixels (those at or below
  `SEA_CEILING_M = −1`) within `SEA_REACH_PX = 8` zoom-6 pixels: weight 1 / (1 + dx² + dy²) for
  integer offsets, summed dy outer, dx inner in float64 (the same order in Python and the browser,
  so the bits match), then capped at `SEA_CEILING_M`; `SEA_CEILING_M` if no pixel in reach is real
  sea. Without this, the defect would show as a 1 m shallow in the sea. (The designer's call: it is
  a function of position only.) This replaced a first rule, the deepest zoom-6 value within 4
  pixels: off Kanin (earth_x49_y20) the fake-land rectangle is ~8.5 zoom-6 pixels wide and is in
  the zoom-6 data too, so along its middle the 9 × 9 window saw only fake land and gave the −1 m
  cap (a walkable wading strip), and elsewhere the minimum was deeper than the smooth sea outside
  (a visible frame). Averaging only real sea from twice the reach follows the sea round the block.
- **The rim round fake land is filled too.** `earth_bake.sea_level_water` turns the fake
  rectangle's flat outer bands into a −20 m "unsounded" trench a few zoom-10 pixels wide, just
  inside and beside it; below −1 m, it was kept as own sea and drew a deep outline round the
  filled rectangle. So own sea is not kept within `FAKE_RIM_PX = 1` zoom-6 pixel of a solid block
  of fake land: a zoom-6 pixel is fake land if its Terrarium zoom-6 height is above −1 m and at
  most `FAKE_LAND_MAX_M = 10` m (the top of the flat-sea range: only such sheets become the
  trench; real islands a pixel off, 100 m and more at zoom 6, stay out) and GLO-90 averaged over
  the pixel is sea; only blocks `FAKE_BLOCK_PX = 5` pixels square count (the Kanin rectangle is 9
  wide; fjord sides and islands a pixel off make thin or small patches: none in Sognefjord,
  Geiranger, Trondheimsfjord or Lofoten). Decided on the fixed zoom-6 grid from fixed data, so it is
  a function of position only; the GLO-90 reads reach `FAKE_TEST_REACH_DEG` (6 zoom-6 pixels)
  past a position, which the "90" set's box tiles include.
- **BedMachine still wins.** `apply_ice` runs after the elevation read in both bakes and replaces
  the heights wherever BedMachine covers (Greenland's ice, ice-free land and nearby sea floor), as
  today. Greenland defects inside that cover are already hidden; Copernicus fixes the ones outside
  it.
- The GLO-90 reader is the GLO-30 reader with a different bucket
  (`https://copernicus-dem-90m.s3.amazonaws.com/{name}/{name}.tif`, names with `_COG_30_` in
  place of `_COG_10_`) and cache folder (`out/earth_cache/copernicus/90m/`, already used by
  `check_source_seams.py`).

### The browser

- The Copernicus buckets send no CORS header, so the browser reads Copernicus from chunks on R2,
  cut by `experiments/closeup_pieces.py` in today's dateline layout (256 px square chunks, byte
  planes, gzipped), but **as int16 in steps of `QUANT_M = 0.25` m** instead of float32. That holds
  −8,192 to +8,191.75 m and makes the chunks about 0.38 times the GeoTIFFs' size, against 0.72 for
  float32 (measured on six tiles). Both bakes round Copernicus heights in the new areas to the same
  0.25 m steps as they read them, so they still agree to the bit. There are two chunk sets:
  - `copernicus/`: GLO-30, the 180° strip as today plus every tile from latitude floor 59 to 85
    (the map and close-ups stop at 85.06°N);
  - `copernicus90/`: GLO-90, the same tiles.
  - The bad boxes' tiles are added to both.
- Each chunk set's index lists the 1°×1° tiles it **asked for** (rectangles of latitude and
  longitude floors), not only the ones that exist. A tile that was asked for but is not listed is
  open ocean; a tile that was not asked for must never be read as ocean.
- The top-level piece index gets the box list and both chunk sets. `INDEX_VERSION` goes from 5 to
  6, and the browser refuses an older index, as it does today.
- Before a bake, the browser adds up the chunk bytes the window needs. Over `MAX_COPERNICUS_BYTES`
  (25 MB), the close-up is refused with the existing "try a smaller one" message. With the
  `FINE_BELOW_M` rule, no close-up size should reach it.

### Sizes and cost

Measured: int16 chunks are about 0.38 times the size of the GeoTIFFs.

| Chunk set | Source north of 60°N | On R2 (estimate) |
|---|---|---|
| GLO-30 | 71.4 GB, 5,088 tiles | about 27 GB |
| GLO-90 | 9.0 GB, 5,088 tiles | about 3.4 GB |

- About 31 GB more on R2, or about $0.45 a month at $0.015 per GB-month. Downloads are free.
- **Disk:** the build machine has about 55 GB free. The GLO-30 source (71 GB) does not fit beside
  its chunks, so the cutter deletes each GLO-30 GeoTIFF once its chunks are written (Python
  close-ups fetch it again on demand, as today). The GLO-90 source (9 GB) is kept: the map bake
  reads it.
- A 45 km close-up at 66°N fetches about 35 chunks, about 1–4 MB; a 90 km one about 4 times that;
  a 140 km one on GLO-90 about the same as a 45 km one.
- Bake time in the browser barely changes: a close-up reads about as much elevation data as today.

### Re-baking

- **Map tiles:** every land tile reaching north of 59.5°N (910 of 3,537 today), plus every tile
  touching a bad box with its blend.
- **Tiles not baked today:** every tile in those areas that is not in the manifest (open sea in
  `sea_tiles.json`, or never baked) is checked for Copernicus land, and any that now hold land
  are baked. (Copernicus may also turn fake land into
  sea, leaving a tile with no land; such a tile is dropped from the manifest.)
- **Shipped close-ups** (`CLOSEUPS` in `earth_closeup.py`) whose window reaches north of 59.5°N or
  touches a bad box are re-baked.
- **Deploys:** uploading the new tiles, the new chunk sets (about 31 GB) and the site each need the
  user's explicit request, as before.

### Credit

- Add Copernicus DEM's required attribution to the credits bead (terragrok-ajl), if it is not
  already there from the 180° work.

## Left to the builder

- Where the three-part weight lives. The suggestion is a new `experiments/earth_copernicus.py` that
  `earth_dateline.py`'s callers switch to, with `earth_dateline.py` keeping the strip.
- How the GLO-90 reader shares code with the GLO-30 reader.
- How each bad box is sized from the scan's seam line (the method), as long as each box is drawn
  and checked before it is committed.
- Whether the re-bake runs in one pass or by region.
