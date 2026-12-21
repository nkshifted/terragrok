# Polar maps: reach both poles (terragrok-3mb)

## Intent

The user wants Earth to be whole. Two experiences:

1. **The globe shows the whole Earth**, like a physical globe on a desk: spin it, tip it, look
   straight down at either pole. Today the globe stops at 85 degrees.
2. **Travel to both poles without a button.** Sail a boat north of Greenland and keep going to
   the North Pole; travel across Antarctica to the South Pole. Arriving, it must be unmistakable:
   a flag at the pole and the readout saying 90°N / 90°S. Reaching the North Pole is worth it
   even over open water.

"Clicking Enter North Pole" was explicitly called a worse experience the user would only accept
if nothing else worked. The chosen approach removes the need for it.

## Why the map cannot simply continue

The Earth map is the Web Mercator square, 80 x 80 tiles. On it the pole is infinitely far away:
past 85.05 degrees each further row of tiles covers less latitude (20 more rows reach 89°, 50
reach 89.9°, none reach 90°), and each row's ground shrinks while the explorer treats every tile
as the same size. Any flat map that contains a pole has to be a different flat map, centred on it.

## Approaches considered

- **A separate polar area entered by a hop** (click on the globe, or step over at 85°). Simple, but
  the user said a button or hop is not the experience wanted.
- **One continuous drive with the explorer switching its flat map under you everywhere along 85°,
  or an explorer that draws on a sphere.** A sphere-based explorer is a rewrite of the explorer.
- **Chosen: a polar map per pole plus an automatic switch in a shared band.** Each pole gets its
  own flat tile map centred on it. Between about 81° and 85° the Mercator map and the polar map
  both cover the ground, baked from the same data. Crossing the switch latitude (83°), the explorer
  swaps maps under the player: same place, same heading, same vehicle, no button. Going back is
  the same in reverse.

## Goals

- The globe view (earthPicker.js) shows both polar caps, can be tipped to look straight down at
  either pole, and clicking inside a cap opens the polar map there.
- A polar map for each pole, baked by the same rules as the Mercator tiles (ground, sea floor,
  ice, relief, lakes and rivers where any exist, climate), so the two maps match in the band.
- The explorer switches between the Mercator map and a polar map automatically at the switch
  latitude, keeping position, heading, speed and vehicle; at most a brief load is visible.
- A flag at each pole (South Pole on the ice; North Pole on a buoy on open water), and the
  position readout showing 90°S / 90°N there.
- The readouts, the scale bar and the name layers keep working on the polar maps.
- Deploy: the polar tiles and their manifest go to R2 with the existing tiles.

## Non-goals

- Close-ups beyond 85 degrees: refused, as today (checkRequest already refuses |lat| > 85; its
  message should say close-ups stop at 85°).
- Sea ice at the North Pole: that is terragrok-fty. When it lands, the North Pole buoy can become
  a flag on the ice.
- Changing the Mercator map or its tiles.
- Generated planets: their globe and grid are untouched.

## Anti-goals (failure even if it technically works)

- A visible jump at the switch: the ground stepping up or down, coasts shifting, the boat
  teleporting, the camera spinning, or the world visibly changing size.
- The switch flapping back and forth when the player lingers near the switch latitude.
- A button, dialog or loading screen standing between the player and the pole.

## Design decisions

### Projection and scale

- **Polar stereographic**, one per pole. It is conformal like Mercator, so at any point the two
  maps differ only by a rotation (by the longitude) and a scale. That is what makes a switch with
  no visible change possible.
- **Scale matched at the switch latitude** (83°, see below): one polar tile spans the same real
  ground as one Mercator tile at 83° (Earth circumference x cos 83° / 80, about 61 km), at the same
  4800 world units and 2048 px. Between 81° and 90° the stereographic scale changes by under 1%, so
  the polar map is close to uniform; Mercator's scale changes by 2x over 80–85°, which is why the
  match is made at one latitude and the switch happens there.
- **The pole sits at the centre of the middle tile** of an odd N x N grid, so the flag is in the
  middle of one tile, not on a seam.
- **Extent:** the polar map reaches past the switch by the explorer's far ring (FAR_RING = 3 tiles,
  about 1.6°) plus one tile, so every tile the explorer streams while on the polar map exists: down
  to about 81° on every side. Roughly 35 x 35 tiles (the builder fixes N from the numbers).
- Tile ids: `earth_n_xNN_yNN` and `earth_s_xNN_yNN`, with the same five files per tile as Mercator
  tiles and one manifest per pole (or a pole key in earth_manifest.json: builder's call).
- Like Mercator, only tiles with land are baked, **except the pole tile, which is always baked**
  (so the North Pole tile exists to stand the flag on and to open from the globe). Sea tiles are the
  explorer's existing ocean tiles. *My call:* a pole tile with no land is written as flat sea at the
  ocean tiles' depth (-55), so there is no step in the sea floor around the flag.

### The switch

- **Switch latitude 83°** (*my call*, from the builder check). The Mercator map ends at 85.05°
  and the explorer draws 3 tiles around the player; at 84° the end of the map would show on the
  horizon before the switch. At 83° the player is at least four Mercator rows (more than the far
  ring) from the edge.
- **Hysteresis, kept small:** switch to the polar map poleward of 83.0° + 0.05°, back to Mercator
  equatorward of 83.0° - 0.05°. Mercator's scale changes about 1.7% per 0.1° here, so a larger
  margin would make the world visibly change size at the switch; 0.05° keeps it under 1% while
  still stopping flapping.
- At the switch the explorer converts the player's position to the other map's world coordinates,
  rotates heading (and the camera, and vehicle velocity) by the map rotation at that point, and
  keeps vehicle state. Tiles around the destination are preloaded before the swap so it happens
  with no gap in the ground.
- Heights must agree across the switch: both maps use the same height pipeline per pixel
  (latitude-dependent relief and the same V_SCALE), so the ground under the player is the same
  height to within what resampling allows.

### The bake

- Data: the prepared ground set the map bake reads (ground90) covers every one-degree cell from
  90°S to 89°N, and the GEBCO depth set covers 90°S to 90°N, so no new download is needed.
- **Fix needed near the pole:** the ground averaging in earth_dateline.py widens its longitude box
  by 1 / cos(latitude); near the pole the box wraps the whole globe and runs past 90°. The polar
  bake and the polar overview images need averaging that is correct across the pole.
- The polar bake reuses the Mercator bake's steps; what differs is how a pixel finds its place.
  Mercator bakes assume separable axes (one longitude per column, one latitude per row); polar
  pixels do not have that. Reading ground goes through earth_source.sample (any lon/lat array),
  ice through earth_ice.ice_at_lonlat, climate through a per-pixel read, relief through the
  per-pixel latitude.
- Rivers and lakes: none exist in Antarctica's data; the north polar map's land (north Greenland,
  Ellesmere, any islands in the band) has a few. They are cut by the same rules, by position.
- Climate: CHELSA stops at about 84°N; north of it only sea, which needs no climate. Any land pixel
  above CHELSA's top takes the nearest row (builder's call).
- Neighbouring polar tiles must agree on shared edges, as Mercator tiles do (node-registered
  samples, a function of position alone).
- Estimated size: about 900 baked tiles for the south (Antarctica fills the cap), a few dozen for
  the north; at about 8.5 s per tile today, a few hours. Uploads use the existing deploy.

### The globe

- The globe samples the Mercator overview image up to 85° and two new polar overview images
  (one per cap, written by the overview step from the polar maps) beyond it, blended so there is no
  seam at 85°. Tipping is no longer clamped at ±85°.
- Clicking in a cap opens the polar map at that place, the same way clicking a Mercator tile opens
  it.

### Compass and north (*my call*)

- The compass shows **true north** on every map: on Mercator that is the map's up (as today); on a
  polar map it is computed from the player's position, so the compass does not jump at the switch.
  At the pole itself (within a few metres) there is no north: the compass shows "90°" instead of N.
- The isometric view on a polar map starts with the map's up pointing at the 0° meridian side's
  north; it is a free view, so there is no "north up" to keep there.

### At the pole

- A flag on a pole at exactly 90°, with a small sign "South Pole · 90°S" / "North Pole · 90°N".
  North: the flag stands on a buoy floating on the sea.
- The position readout (earthGrid.js formatting) reads 90°S / 90°N there; longitude is meaningless
  at the pole and is not shown within a few metres of it (builder's call on the wording).

## Constraints

- The repo is public: no account id, token or key in committed files.
- Python and browser code stay in step where both exist; the map bake is Python only today, and
  the explorer and globe are browser code.
- Keep at least 15 GB free on the disk while baking.
- Uploading to R2 and deploying the site each need the user's go-ahead.

## Left to the builder

- Exact grid size N, the hysteresis margin, the polar ids and manifest shape.
- How the explorer's tile stream holds two kinds of grid (Mercator wraps east-west; polar does not).
- How the scale bar, the name layers, the zone label and the vehicles read the polar meta.
- The flag's look, within "a flag on a pole with a sign".
- Tests: at minimum, round trips of position and heading through the switch, edge agreement of
  neighbouring polar tiles, and height agreement between the two maps in the band.
