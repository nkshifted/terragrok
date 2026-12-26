# Sea ice on the polar seas (terragrok-fty)

## Intent

The polar seas are drawn as open water all the way to the North Pole. The user wants them to look
as they really have over the last 20 years or so: loose floes at the edge, then ice that closes up
towards the pole. Sailing to the North Pole is not required. One sails as far as the cracks go,
then walks, rides or drives over the ice.

## What the ice does (measured 2026-12-25)

From the NOAA/NSIDC sea ice concentration record (G02202 version 6, 25 km cells), the average of
the ten years 2017-2026, September in the north and February in the south, when there is least ice:

| Latitude, north | Sea covered by ice, on average | Share of the sea at least 80 % covered |
|---|---|---|
| 75-76 | 11 % | 2 % |
| 78-79 | 35 % | 16 % |
| 80-81 | 55 % | 36 % |
| 82-83 | 78 % | 60 % |
| 84-85 | 95 % | 97 % |
| 85-90 | 98 % | all of it |

- At the pole it was 96-99 % in every one of the ten Septembers. The satellites do not see the
  cells round the pole; the record fills them, and the values agree with those beside them.
- The edge depends on the longitude. 80 % is reached near 79N at 180, near 82N at 0, 84N at 90E.
- In the south the ice lies along parts of the coast, most of it in the western Weddell Sea.
- Cells beside land can read as ice that is not there (the gulfs of the Ob and Yenisei do).

## Goals

- Floes on the sea wherever the ten-year average has ice, as thick on the water as it says.
- The cracks between them get narrower with more ice, and are closed where the sea is nearly all
  covered. Every direction ends in closed ice well before the pole.
- The ice carries: walk, ride, drive and land a glider on it; climb onto it from a boat or the water.
- Boats stop at it, and pass wherever a crack is wide enough.
- The North Pole flag stands on the ice, without its buoy.
- The globe, the flat map and the minimap show the ice.
- The same floes in the same places after a reload, across tile edges, and on both maps at 83N.

## Non-goals

- Seasons; floes that drift, break or melt. A boat that breaks ice: filed on its own.
- Sea ice in close-ups and on generated planets.
- Re-baking map tiles.

## Anti-goals (failure even if it technically works)

- A straight or stepped edge, or the 25 km cells showing.
- Ice where the sea is open in late summer.
- A boat shut in: it can always go back the way it came.
- Ice that looks solid and lets the explorer fall through, or the reverse.

## Approaches

- **Floes with cracks that close towards the pole (chosen by the user).** Matches the record. New
  drawing code, no re-bake.
- **Cracks that connect all the way to the pole.** Keeps the voyage; not how it is.
- **A boat that pushes through thin ice.** Real for an icebreaker. The user is unsure about it;
  left for later.
- **One solid sheet baked as ground.** Needs a re-bake and an upload, and has no cracks.
- **White painted on the water.** Cheapest; one cannot stand on it.

## Design

These are my calls unless the text says otherwise.

### The planet's answer

A script reads the 20 monthly files and writes one small file with the average cover of both
hemispheres on the record's own grids. The explorer loads it once a page and reads it smoothly by
latitude and longitude, so tiles cannot disagree. Patches of ice that are small and apart from the
main ice are dropped as misread coast; the threshold is set by looking at them. Cover is carried
in under the coast, so that ice reaches the shore. If the file fails to load, the sea is open.

### The floes

- One function of position says where the ice is and how high. It is worked out once for the
  ground round the player; the drawing, the feet and the boats all read that one result.
- **Size:** 60 to 800 units across at 83N (about 1 to 10 km): a few great plates, many middling floes, and small
  pieces along the cracks. (First 100 to 400; seen from above, floes of one size looked like paving.)
- **Cover:** none below 15 %, scattered floes from there, cracks everywhere up to about 85 %. Above
  that the cracks close, by position and not all at once, leaving frozen seams, ridges and a few
  closed pools of dark water.
- **A crack that is open is at least 25 units wide**, so it lets a boat through.
- **North:** the pattern lies on the polar map's plane and the Mercator tiles read it by place, so
  the floes are the same at the switch at 83N. **South:** all the sea ice is on Mercator tiles, so
  the pattern lies on that map, and joins up at 180 degrees.
- **Height:** about one unit over the water, flat, with low ridges.
- **Looks:** snow, blue-grey melt pools, a pale rim under water; close to the ice shader's snow so
  that ice sheets and sea ice belong together. In the distance the cover alone colours the sea.
- **By ice fronts:** no floes within the 500 units where icebergs stand and calve. Floes are whole, so the open
  strip comes to 1100 to 1400 units.

### Play

- Ice counts as ground at its own height. The rules that keep boats off land and let land vehicles
  drive then hold without new ones.
- A place on the ice opened from the globe or by "Go to" starts on foot, not in a boat.
- The buoy goes; the flag is planted in the ice, as at the South Pole. If the ice file is missing,
  the buoy stays.

### Maps

The three overview images get the ice painted from the same file. They and the ice file are
uploaded; no tile is.

## Constraints

- The files say "No constraints on data access or use"; NSIDC asks to be cited. The help screen's
  credits get the citation (Meier et al. 2026, doi:10.7265/b18j-z797).
- Frame rate: no worse than among the icebergs of Jakobshavn on the same machine.
- Upload and deploy each need the user's go-ahead.

## Acceptance

- 82.14N 58.86W shows sea with ice on it and no straight or stepped edge.
- From Svalbard one sails north among floes, is stopped by closed ice before 86N, and can walk from
  there to the flag.
- Baffin Bay at 72N and the Barents Sea at 75N are open water.
- Floes meet across tile edges and stay put through the switch at 83N.
