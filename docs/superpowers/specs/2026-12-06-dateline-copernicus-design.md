# Ground at the 180° line from Copernicus DEM (terragrok-0cv)

## Why

At Fiji the explorer shows straight north–south cuts every 160 tile pixels, where the shallow sea
and islands stop dead. The cause is in the elevation source, not in our code
(`out/fiji_seams_report.md`). AWS Terrarium's tiles near 180° are shifted, by half a tile more per
column toward the join:

- At zoom 10 (what the bake reads), the four columns on each side of 180° are shifted, about 1.4°
  each way.
- Zoom 9 (columns 510, 1) and zoom 8 (255, 0) are shifted too. Zoom 6 is placed correctly.
- Within about 0.7° of 180° there is no correctly placed ground at all: Taveuni is missing, and
  Kadavu and the Lau islands appear twice.
- It shows at every latitude scanned: the Arctic, the Aleutians, Fiji and Antarctica.

## Goals

- Ground within the shifted strip is in its true place, with Fiji's small islands present.
- No step at the strip's edges, and tiles agree at their shared edges (within 1 m real, as everywhere).
- Close-ups near 180° read the same ground as the tiles.

## Non-goals

- Switching the rest of the planet to Copernicus. That is a later trial, then its own bead.
- Sea-floor detail in the strip.

## Approaches

1. **Copernicus DEM 30 m inside the strip (chosen).** It is one consistent survey (TanDEM-X),
   free with attribution, on AWS Open Data as 1°×1° Cloud-Optimised GeoTIFFs, readable with
   `rasterio` (already a dependency). The strip needs only a few dozen land tiles of it.
2. **Coarser Terrarium tiles for the strip.** Rejected: zooms 9 and 8 are shifted as well.
3. **Terrarium zoom 6 for the strip.** Rejected: its pixels are about 2.4 km, so the islands are
   lost.
4. **Un-shifting the bad tiles.** Rejected: the ground nearest 180° is not in them.

## The design

- **The strip:** longitudes within `STRIP_DEG = 4 × 360 / 1024 = 1.40625°` of 180° are the four
  bad zoom-10 columns on each side. There, land heights come from Copernicus GLO-30. Over the next
  `BLEND_DEG = 0.1°` outward, the weight ramps linearly from Copernicus to Terrarium. Terrarium is
  correctly placed there (zoom-10 columns 1019 and 4).
- **Reading:** each output pixel is read at its own longitude and latitude, so the result is a
  function of position only. Copernicus is resampled with an area average matched to the pixel
  footprint (it is 30 m against a tile pixel of about 150 m at Fiji). Plain point sampling would
  alias small islands.
- **Sea and coast:** Copernicus decides land against sea: above 0 m is land; 0 m and its ocean are
  sea. The sea floor in the strip comes from Terrarium zoom 6, which is correctly placed; the bake
  flattens the sea floor heavily anyway.
- **Missing tiles:** a Copernicus tile that does not exist (HTTP 404, open ocean) is all sea.
  Other fetch failures raise, as Terrarium's do.
- **Datum:** Copernicus is on EGM2008 and SRTM on EGM96. They differ by a few metres, which the
  blend absorbs.
- **Cache:** tiles go to `out/earth_cache/copernicus/30m/`. They are fetched by the bake, as
  Terrarium's are.
- **Who uses it:** `earth_bake.read_elevation` and `earth_closeup.read_elevation`, through one
  shared function.
- **Credit:** add Copernicus DEM's required attribution to terragrok-ajl (the credits bead) next
  to BedMachine.
- **Re-bake:** once the polar re-bake has finished, force re-bake every land tile in grid columns
  79 and 0. Also check that column's open-sea tiles (`sea_tiles.json`) against Copernicus land,
  and bake any that now hold land.

## Left to the builder

- Where the shared reader lives (a small `earth_dateline.py`, or beside `read_elevation`).
- The exact area-average method (rasterio's out-shape read with `average` resampling, or a block mean).
