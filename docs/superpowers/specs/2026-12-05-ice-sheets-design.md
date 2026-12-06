# Ice sheets and ice shelves on Earth: design

Bead: `terragrok-nsc` (steps 1 and 2). Closes `terragrok-oik`. Date: 2026-12-05.

## Why

The Earth world has no notion of ice. What looks like ice is ground coloured white where the
yearly mean temperature is low, and the elevation source (Terrain Tiles) is a patchwork over
Greenland and Antarctica. Where its detailed ice-surface data has gaps it falls back to the
rock under the ice, which gives:

- false seas inside the ice sheets (tiles such as `earth_x30_y10` are up to 99 % "sea");
- straight, stepped shores where the two datasets meet;
- trenches with vertical walls inland: at 67.498N 40.753W the surface goes 2500 m -> 265 m ->
  2495 m across a strip 600 m wide, found by the user near 66.46N 40.26W;
- on polar coasts, slabs of floating ice baked as dead-flat land (82.14N 58.86W, about 15 m).

The user also wants ice to *look* like ice. A throwaway shader spike on Greenland (2026-12-05)
was approved for its look: firn, bare blue ice, crevasses, nunataks, a moraine edge.

## Goals

1. Decide once for the planet, from an ice-sheet model, which ground is grounded ice, floating
   ice, ice-free land or ocean, and where the ice's surface is. Each tile reads that answer by
   position, never from its own data (the rule rivers and dry basins already follow).
2. Bake the ice sheets at their measured ice surface: no seas, steps or trenches inside them.
3. Bake ice shelves as floating ice at their real surface, ending in an ice front at the sea.
4. Draw ice as its own surface in the explorer, with the approved spike look, driven by the
   baked ice class instead of a temperature guess.

## Non-goals (for this design)

- Glaciers outside the two ice sheets (step 3, from the RGI inventory): a later design.
- Sea ice, permanent or seasonal. BedMachine does not map it. The slab at 82.14N 58.86W becomes
  open sea here; drawing sea ice on it needs another source (e.g. an NSIDC climatology):
  `terragrok-fty`, agreed with the user 2026-12-05.
- Anything south of 85S (`terragrok-3mb`).
- Ice behaving differently in play (sliding vehicles, footing), seasons, water under shelves.
- Crevasses placed from ice-velocity data. They come from surface slope here.

## Anti-goals (a failure even if it technically works)

- Any per-tile decision about ice (a percentile, a tile statistic, a tile-local fill). Tile
  edges must still agree to within 1 m planet-wide.
- Ice-free land coloured as ice. The coast around Ilulissat is tundra and must stay so.
- Straight or stepped edges at tile scale, along the ice margin or the ice front.
- Changing how generated planets and the demo worlds look. They keep today's temperature rule.
- Losing the snow on Earth's mountains outside the ice sheets.

## Constraints

- Earth tiles share everything listed in AGENTS.md ("Earth tiles"). Changing what is baked
  means raising `BAKE_VERSION`. As with versions 5 to 7, an `--upgrade` path re-bakes only the
  tiles the change touches and marks the rest.
- Anything that looks at a neighbourhood runs on source pixels or on the padded ground before
  the crop.
- "Is this sea?" has one rule (`underSea` / `NOT_SEA_MASK` in `vehiclePhysics.js`). Ice must
  not need a second one: grounded ice is baked above sea level, so the existing rule holds.
- The ship target is a public website. BedMachine's files say "No restrictions on access or
  use"; the site should cite it.
- BedMachine is downloaded from NSIDC with a NASA Earthdata login, which the user must create
  and use. Nothing is fetched automatically.

## Approaches considered

- **A. BedMachine Greenland + Antarctica (chosen by the user; downloaded as Greenland v7 and Antarctica v4).** One source per sheet
  gives a per-point class (ocean, ice-free land, grounded ice, floating ice) and the
  ice-surface height, at 150 m (Greenland) and 500 m (Antarctica), in polar stereographic
  projections. It settles step 1 and the ice-shelf half of step 2 together. Cost: a few GB,
  an Earthdata login, and a reprojection.
- **B. ArcticDEM / REMA surfaces + published glacier outlines.** The surface is finer, but it
  takes three or four sources, the outlines are coarse, and they mostly do not separate
  floating from grounded ice. That is more work for detail the 87 m-per-pixel tiles would
  smooth away.
- **C. Fill ground below sea level under permanent ice from the surrounding surface** (no new
  data). Ruled out: it cannot find the inland trenches, whose floors lie above sea level.

## Design

### 1. The planet's ice answer (new: `experiments/earth_ice.py`)

On the pattern of `earth_ocean.py`:

- Reads the two BedMachine files from `out/earth_cache/bedmachine/` (the user downloads them;
  the module says where from and how, and fails with that message when they are missing).
- Offers a position-only reader, `ice_at(u, v)` for Mercator grids like `dry_weight`'s. It
  returns per point:
  - `ice`: ice cover 0..1, from the grounded or floating class, softened over about one
    source cell so a margin is not stair-stepped at 150-500 m;
  - `floating`: 0..1, the same for the floating class;
  - `surface_m`: the ice-surface height, where there is ice.
  The reader converts (lon, lat) to EPSG:3413 / EPSG:3031 and samples bilinearly (rasterio,
  already a dependency, or pyproj). It returns `None` when the grid touches neither sheet, so
  ordinary tiles pay nothing.
- Offers a per-tile coverage test (`ice_tiles()`, like `dry_basin_tiles`) for `--upgrade` and
  for the overview map.
- Builder's call: read the NetCDF directly, or convert it once into a compact cache. The rule
  is only that the answer depends on position alone.

### 2. The bake (`earth_bake.py`)

In `bake_tile`, right after `read_elevation`, on the padded ground:

- Where `ice > 0`, the elevation becomes `mix(source, surface_m, ice)`. Grounded ice then sits
  at its true surface (no seas, steps or trenches), and the blend at the margin keeps the
  ground continuous.
- Floating ice also takes BedMachine's surface (its freeboard, typically 20-60 m), so a shelf
  is a low plateau ending in an ice front where the ocean class begins. Ocean pixels that the
  source gave as land (the 82.14N slab) are set to sea. Their depth comes from BedMachine's
  bed where it has one, otherwise a shallow shelf like `sea_level_water`'s.
- Pixels that are ice are land for `to_world_heights`, whatever their height, like `dry`.
- **Inside BedMachine's area its classes also decide land against sea, not only ice** (builder
  check; our call). Where BedMachine says ice-free land and the source says sea, the ground
  takes BedMachine's surface. Where it says ocean and the source says land, the ground becomes
  sea, as above. Elsewhere ice-free land keeps the source's heights, which are detailed there.
  That removes the stepped shores on ice-free coast too, which the 82.14N acceptance needs. (Greenland v7 maps
  Ellesmere Island too. That was first covered like Greenland; since the final review (2026-12-06)
  the cache drops Ellesmere's land, keeping its sea, so the grid's rim never crosses land.)
- The biome refinement's snowfield smoothing stays off for ice (as for all Earth ground).
- The river rule `drawn_reaches` drops reaches under grounded ice by the ice class instead of
  `RIVER_MIN_SUMMER_C`. Where there is no BedMachine coverage, the summer rule stays. Changing
  it rebuilds `rivers_drawn.npz`. That removes the river drawn across the ice near Helheim.
- **The ice class goes in the tile's climate raster, in the fourth channel.** On disk it is a
  constant 255 today. In the explorer that channel is the ghost-tile flag: `seamAtlas.js`
  `fillClimate` writes `t.ghost ? 0 : 255` and drops the tile's own alpha, and
  `terrainShader.js` hazes anything below 255. Earth tiles are never ghosts (`tileStream.js`
  serves static files, and missing positions are ocean), so on Earth worlds, close-ups
  included, the atlas and the far-tile and home paths keep the tile's own alpha, and the ghost
  haze is off. Encoding:
  - `255`: no BedMachine coverage. Every tile baked before this change, every non-Earth world
    and every place off the two sheets reads this way, so none of them needs re-baking.
  - `254 - round(254 * ice)`: covered, with that ice fraction (254 = covered and ice-free,
    0 = all ice).
  A blend of neighbouring values stays meaningful under linear filtering (at a coverage edge,
  255 next to 254 differ by a hair). `pack_climate` gets an optional ice argument. Floating
  versus grounded is not stored in the tile; the explorer does not need it.
- The climate raster is 512 wide against the tile's 2048, so the ice edge has about four
  height pixels of resolution. The shader's noisy margin hides that, as the spike showed.
- `BAKE_VERSION` 8. `--upgrade` re-bakes tiles whose padded ground touches ice (`ice_tiles`)
  and marks the rest as 8.
- `_tint_permanent_ice` (the overview map) takes the ice class instead of summer temperature
  and hole-filling, wherever BedMachine covers.

Close-ups: none of today's twelve are polar, so none is re-baked. `earth_closeup.py` should
call the same reader, so that a future close-up on the ice gets it.

### 3. The explorer (`terrainShader.js`, plus the grass shader where it whitens ground)

The spike in `terrainShader.js` (uncommitted, kept as the reference for the look) becomes the
real thing:

- A uniform says the world is Earth (`meta.earth` or `meta.closeup`), where the climate alpha is
  the ice class. Elsewhere the shader keeps today's mean-temperature `glacierMask` and the ghost
  haze.
- On Earth, where the alpha is below 255: `iceMask` comes from the alpha, with the spike's
  low-frequency wobble along the edge.
- On Earth, where the alpha is 255 (off the two sheets): `iceMask` uses the spike's
  summer-temperature rule (`mean + 1.4 x seasonality` below about 4 C). That keeps Svalbard,
  the Canadian Arctic, Novaya Zemlya, Iceland's and Patagonia's ice caps white until the
  glacier step (RGI) replaces it with outlines (builder check; our call). It is the same split
  the river rule makes.
- Summer temperature also decides what kind of surface the ice has:
  - **firn** where summer stays below about 0 C: bright snow with wind ridges (sastrugi);
  - **bare ice** where it melts: blue-grey, banded, with white crust and darker dust near the
    margin;
  - **crevasses** where the ice surface slopes: thin, dark, staggered cracks along the
    contours (height as the phase, not a per-pixel direction, which swirled in the spike),
    fading out before they are smaller than a pixel;
  - **nunataks**: steep rock through the ice;
  - **ice front / calving face**: steep ice just above the sea, pale blue with vertical
    streaks;
  - **moraine**: a band of grey rubble with meltwater channels just outside the ice, on land.
- Snow on Earth's mountains is kept as it is today (`alpineSnow`). Only the polar
  `glacierMask` changes source.
- The grass shader must not grow grass on ice (check how it reads the climate raster).
- `--upgrade` scope is unchanged by the fallback: only tiles touching BedMachine's sheets change
  what is baked. The fallback is drawing only.

## Acceptance

- No sea is drawn inside the Greenland or Antarctic ice sheets, and their surface follows
  BedMachine's ice surface.
- The trench near 66.46N 40.26W and the strips in `earth_x30_y19` / `earth_x30_y20` are gone.
- The slab at 82.14N 58.86W is gone: that coast shows open sea and has no straight or stepped
  edges (sea ice on it is out of scope).
- Antarctica's ice shelves are drawn as floating ice ending in an ice front. Ross and Ronne are
  partly beyond 85S, and the parts north of it are what counts.
- The coast around Ilulissat (69.25N 50.7W) is tundra with a moraine edge against the ice.
- Tile edges still agree to within 1 m planet-wide, ice tiles included.
- Generated planets and the demo worlds look as before. `just test` passes, with new tests for
  `ice_at` (position-only: the same answer for a pixel two tiles share) and for the climate
  alpha encoding.

## Left to the builder

- Reading BedMachine directly or through a converted cache; the cache format.
- Exact blend widths at the margin and the ice front, within "no steps at tile scale".
- Shader constants. The spike's are the starting point.
- How `--upgrade` reports progress, and whether the overview map is rebuilt in the same run.

## Open before shipping

- Both files say "No restrictions on access or use" (checked 2026-12-05). Cite BedMachine
  (Morlighem et al.) wherever the site credits its sources.
