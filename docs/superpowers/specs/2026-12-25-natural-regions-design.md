# Natural regions choose the looks: design

Bead terragrok-8pg. Status: approved 2026-12-25, built. Step 2 of [the land looks](2026-12-23-land-looks-design.md);
it replaces that document's "Step 2".

## Why

Step 1 chooses the looks by climate, and climate is wrong in places: Iowa and the Pampas are forest,
Alaska's north slope and Kangerlussuaq have conifers, and redwoods stand on any cool foggy coast. Step 2
takes the look from a map of what really grows there.

**The maps show the world without people** (decided 2026-12-25). There are no buildings or roads, so there
are no farms, towns or cleared forest: a place looks as nature had it.

## What one sees

1. **The right land.** Tall prairie in Iowa, grassland on the Pampas, tundra on the north slope and at
   Kangerlussuaq.
2. **Redwoods only where they grow**, on the coast of northern California. Other cool rainforests (British
   Columbia, southern Chile, Tasmania) get tall dark firs.
3. **Two new looks.** Wetland: reeds, wet dark ground, few trees (Everglades, Pantanal, Sudd). Mangrove: low
   thick trees on arched roots, along warm coasts.
4. **The zone's name follows the look**, as it does now.

Regional trees (eucalyptus, baobab) come later: the data will be there, with no new upload.

## How

- **Source.** RESOLVE Ecoregions 2017 (CC BY 4.0, credited in the help screen): about 850 regions, each in one
  of 14 biomes. One download, 149 MB, `https://storage.googleapis.com/teow2016/Ecoregions2017.zip`.
- **What is stored is the region, not the look.** For each map tile, Mercator and polar, a small file says
  which region each of 256 x 256 cells is in. A table in the browser gives each region its look: a rule for
  each biome, then exceptions by region. So a look can be retuned with a site deploy alone.
- **Files of their own.** `regions/<tile>.u8z` and `regions/index.json` (version, tiles, the regions of each).
  The tiles' heights and JSON are not touched, and there is no new bake number. A new script makes them; cells
  are read by position, so neighbours agree.
- **Climate still has a say.** Above the tree line (warmest month under 10 °C) forest gives way to alpine or
  tundra, as now; but a region filed as tundra is tundra there too, and so are the Alaska Peninsula,
  Kamchatka and the Kuriles. Snow, ice, beaches, cliffs and water keep their rules. Where the map has no region, or
  only "rock and ice", or a file does not load, the climate chooses as today. So do generated planets.
- **Close-ups** read the regions of the map tile they lie in.

## Approaches

- **Regions map alone** (chosen). Small, and shows nature. Regions are broad: no small clearings or bogs.
- Regions with satellite land cover (2.7 GB more). Finer, but it brings fields and cleared forest back in.
- The look stored in place of the region. A little simpler, but every change of mind is an upload.
- One file for the whole Earth. Simpler to make, but everyone would download all of it.

## Limits

No longer pause between tiles than now (69 to 91 ms); 60 frames a second in the Amazon and in a mangrove
coast; a region file about the size of an ice file (some 10 KB) or less. If the files are missing the site
works as it does today, so files and site can go up in either order.

## Judged by

- The 71 places of step 1's test, now against the regions, with the wrong ones put right.
- No step in look at a tile's edge, at 180 degrees or at 83 degrees, where the maps change.
- A sheet of pictures, today beside new, for about 14 places. The user's word on it is the acceptance.

The bake is on this Mac; the upload and the release each need the user's word.

## Left to the builder

The table of regions, the exact colours and tree shapes before the sheet, and how the files are packed.
