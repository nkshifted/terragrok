# Icebergs that push, and that can be ridden: design

Bead: `terragrok-6dd`. Date: 2026-12-22. Approved by the user in chat. Follows
`2026-12-22-ice-walls-design.md`, whose "icebergs cannot be stood on in this stage" this replaces.

## Why

A boat sailed into an iceberg stops, but one that lies still has a drifting iceberg go through it:
only the boat's own steps are checked. And the user wants to climb onto an iceberg, sit, and float
with it until it is gone.

## What it does

**Pushing.** A berg that comes against a boat, sailed or parked, or a swimmer, moves them off,
to one side if it can. If they cannot go anywhere (a shore, a wall), the berg waits.

**Getting on.** `E` in a boat beside a berg steps onto it, unless a shore is nearer. Swimming into
one and keeping on climbs out onto it. A fall or a jump may land on one.

**On it.** The feet are on the ice as drawn, tilt and swell included. Level ice is walked, steep ice
climbed slowly. Jumping and sitting work as on land. The explorer goes along with the berg.

**Getting off.** Walk or jump off its edge, or summon a boat. When a melting berg is too small to
stand on, the explorer is in the water.

Every piece that calves (2 units in radius and up) can be stood on; what is left of a melting one, under
1.5, cannot. Those that still come up after
a calving cannot be boarded for the first 5 seconds.

## Not in it

Cars, horses and gliders on bergs; the whole length of long ships (`terragrok-wbg`); keeping hold of
a berg when the map changes at 83 degrees (the explorer is left swimming).

## Approaches

1. **Footing from the drawn shape (picked):** a vertical line against the berg's own triangles. Exact
   for all four kinds, and cheap: a few lookups a frame, only beside a berg.
2. A flat disc for each berg: quicker to build, but feet float over or sink into the steep kinds.
3. Raising the ground's height map where a berg is: it would have to change every frame, and bergs
   would then count as land for boats, the coast and the zones.

## Parts

- `icebergs.js`: `bergPose` (one place for how a berg lies, used to draw it and to stand on it),
  `touching`, `around`, `hold`.
- `bergRide.js`: the footing, and the explorer's riding of a berg. No three.js or DOM.
- `vehiclePhysics.js`: `shoveBoat`. `vehicles.js` calls it for sailed and parked boats alike.
- `main.js`: the walking, `E`, the camera floor, the zone name.
