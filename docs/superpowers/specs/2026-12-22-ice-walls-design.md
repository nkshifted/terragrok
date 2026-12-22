# Ice walls, calving and icebergs: design

Beads: `terragrok-m3p` (this is its first stage). Date: 2026-12-22.

## Why

The user wants glaciers to have a look of their own: ice cliffs where they really are, that you
can sail up to in a boat and now and then see calve; the big floating ice shelves; and glaciers
you can see in isometric view and walk on.

Today an ice front is a steep slope with pale blue streaks painted on it (`iceCliffFace` in
`iceShading.js`). Nothing moves, and the shelves read as flat white land.

## Two stages

1. **This design:** 3D ice walls, calving and icebergs where Greenland's and Antarctica's ice
   meets the sea. It uses the tiles as they are: no new data, bake or upload.
2. **Its own design, later:** mountain glaciers (Alaska, New Zealand, the Alps...) from the
   Randolph Glacier Inventory, using the ice look made here, and walls where they end in the sea
   or a lake. It needs a download, a licence check and a re-bake. The user does not need a
   sharper ice layer for its own sake, so it starts from the existing one.

## Goals

- From a boat, an ice front is a jagged blue wall that towers over you.
- Now and then a slab breaks off within sight, falls, splashes, rocks the boat and leaves
  icebergs drifting.
- The Ross and Ronne shelves read as floating ice: a flat top ending in a long, tall wall.
- The walls show in isometric view, and you can walk on the ice right up to the edge.

## Non-goals

- Glaciers outside Greenland and Antarctica (stage 2).
- Close-ups. They draw one tile with no atlas, so they would need a second way of doing all of
  this. They keep today's painted slope.
- Permanent sea ice on open water (`terragrok-fty`).
- Sound: the explorer has none.
- Losing the boat, or being hurt, by a calving. It rocks and pushes only.
- Calving that matches real events, or that other visitors or a later visit would see.
- Water or caves under the shelves.

## Anti-goals (a failure even if it technically works)

- Walls where there is no ice: along rock, beaches or tundra (the coast at Ilulissat town).
- A wall with a gap, a step or a different height where two tiles meet.
- Ground you walk on that is not the ground you see.
- Calving so frequent that it feels like a machine.
- Changing generated planets, the demo worlds, or Earth away from the ice sheets.

## Constraints

- A real 30 m ice cliff is about 1 world unit tall on the map (heights are times 0.03) and the
  character stands 3.3 units. Walls must be drawn taller than life.
- The tile stores ice as a fraction (climate alpha: 255 not covered, else 254 - round(254 x
  ice)). It does not say floating or grounded, so walls go by ice, height and sea alone.
- The near ground is a 3 x 3 tile atlas (`seamAtlas.js`, 1024 cells a tile, 4.7 units a cell).
  The drawn mesh, `sampleHeight`, walking and boats all read it. Beyond it are low-detail far
  tiles.
- "Is this sea?" keeps its one rule, `underSea` in `vehiclePhysics.js`.
- Rules without three.js or the DOM go in their own module, tested under node, as
  `vehiclePhysics.js` is.

## Approaches

- **A. 3D walls built in the browser (chosen by the user).** The explorer finds each ice front
  in the ground it has loaded and builds a wall there. A piece can break off, because the wall is
  an object. More work than B.
- **B. Painted cliffs only.** Better colours and cracks on today's slopes. Quicker, but fronts
  stay ramps and a calving would not convince.
- **C. Cliffs baked into the tiles** (not offered). It needs a re-bake and an upload, and a
  height grid cannot hold a vertical face or let a piece fall.

## Design

Everything below is our call unless it says the user asked for it.

### 1. Where the walls are (new pure module, `iceFront.js`)

- A front is a shoreline (`underSea` on one side) with ice behind it: ice fraction at least 0.5
  within a few cells inland. The cell at the water cannot decide alone, because its fraction is
  blended with the sea beside it (on the Ronne tile x26 y66 nearly half the shore cells read
  0.1 to 0.5, though all are ice).
- Where that is in doubt, a short gap in a wall is better than a wall on rock or beach. Check
  both errors at Ross (x79 y68), Ronne (x26 y66), Helheim (x31 y20) and Jakobshavn (x28 y18).
- Ground that is not covered by the ice-sheet data (alpha 255) gets no wall in this stage.
- The line is traced on the stitched 3 x 3 atlas, not tile by tile, so it runs unbroken over
  tile joins. It is smoothed so the 4.7-unit cells do not show as stairs.
- Very short fronts and tiny islands of ice are skipped, so a speck does not become a tower.
- The jaggedness, height variation and cracks come from noise on world position, so a wall
  looks the same when you leave and come back, and after a reload: the noise uses planet-wide
  tile coordinates, not the scene's, whose origin moves. Switching between the Mercator and
  polar maps may change the details and clears calved icebergs and notches.

### 2. How tall

- Wall height grows with the real height of the ice just behind the front: from about 8 units
  (over twice the character) for the lowest shelf edge to about 30 for the tallest fronts. These
  are starting values, to be tuned by eye from the boat.

### 3. The ground behind the wall

- Ice behind a front is raised to at least the wall top's height, and never lowered. That minimum
  sinks to nothing over about 1,500 units inland. Where ice climbs inland, as on most outlet
  glaciers, it soon passes the minimum and is untouched. On a flat shelf the top stays a
  plateau, sloping too gently to notice or to set off the crevasse pattern (which starts at a
  slope of 0.008).
- Towards rock at the sides the lift tapers to nothing over about 40 units of ice, and the wall
  comes down with it. Rock is never lifted, so no new step appears beside it. Helheim's front
  is only 100 to 150 units wide, so the taper must stay short.
- The lift is added to the atlas heights when the atlas is built, so the drawn ground, walking,
  vehicles, props and the camera agree. The lift is also kept as its own field, for whatever
  needs the true height:
  - the elevation readout subtracts it, so a 50 m shelf edge still reads 50 m;
  - rivers and lakes near a front add it (`seamOffsetAt` does not include it by itself).
- It fades out before the atlas's outer edge, where the far tiles (which have no lift) begin.
- Sea and lakes are never lifted.

### 4. How it looks

- A near-vertical face: pale at the top, deeper blue below, with layers, vertical cracks and a
  darker wet band at the waterline. Broken blocks lie at the foot in places.
- The colours continue the ice surface already approved (`iceSurfaceColor`), and take the same sun
  and fog as the ground.
- In isometric view the walls show as part of the ground. Beyond the 3 x 3 tiles today's painted
  slope remains.

### 5. Calving and icebergs

- When the player is on the sea or the shore within about 600 units of a front, a calving
  happens at a random interval of roughly 45 to 150 seconds, at a place in view if there is
  one. The first comes a little sooner, so a visitor who sails up is likely to see one.
- Sequence: a crack and falling crumbs for a second or two; a slab 10 to 40 units wide drops and
  tips; splash and spray; a ring of swell spreads out; pieces bob up as icebergs.
- The swell rocks a boat as it passes, more strongly when near, and can nudge it. It never sinks,
  capsizes or strands it. The user asked for the boat and the calving.
- The wall keeps a fresh, bluer notch. Only the drawn wall is notched: the ground behind it does
  not change, and nobody can be standing where a slab breaks (it picks another place).
- The notch closes again once it is out of view and some minutes have passed.
- Some icebergs already drift off every front, placed by position, so a front is never bare.
  Calved ones drift slowly out, melt away after about 10 minutes, and the oldest go first
  when there are too many.
- No calving in isometric view, where it would be too small to see. The icebergs are drawn there.
- With the system's reduced-motion setting on, the swell does not tilt the camera.

### 6. Moving about

- A boat stops at a wall and at an iceberg, as it does at a shore.
- From the water you cannot swim or climb up a wall; you are stopped at its foot.
- Stepping off a boat at a wall puts you on top of the ice, as stepping off at a shore does today.
  Otherwise the ice edge could only be reached from inland.
- Walking off the top is a proper fall into the water. This is new: on foot there is no fall rule
  today, and the explorer would act as if swimming on the way down.
- A car or horse driven off the top is lost in the sea, under the existing rule for vehicles.
- The rule that stops you climbing a wall must not stop you going down it.
- Icebergs cannot be stood on in this stage.

### 7. Cost

- Nothing is computed where the loaded tiles have no covered ice.
- Tracing and lifting must not freeze the page as you cross into a new tile: no pause over 50 ms
  added on the main thread, in a worker if needed.
- Frame time beside a front stays within about 15 % of the same view today.

## Acceptance

- Sailing along Helheim or Jakobshavn in Greenland, and the edge of the Ross shelf in
  Antarctica, shows a continuous wall several times the character's height, on both the Mercator
  and polar maps.
- Waiting in a boat near a front shows a calving within about two and a half minutes, with a
  splash, a rocking boat and new icebergs.
- Walls show no gap or step at tile joins, and leaving and returning gives the same wall.
- You can walk on top up to the edge, and the character's feet are on the drawn ice.
- The elevation readout on top of a shelf shows its true height.
- The coast at Ilulissat town, a generated planet and a demo world look as before.
- Tests cover the front tracing (rock, uncovered ground, joins), the lift (fade, no lift on sea or
  rock, a flat shelf stays a plateau, equal heights drawn and sampled), falling off the edge, and the calving timing and swell.

## Left to the builder

- Tracing and smoothing method, mesh layout, shader constants, and how pieces are shaped.
- Exact heights, distances and timings, within the ranges above.
- Whether the lift runs in the main thread or a worker, within the cost limits.
