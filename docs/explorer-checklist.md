# Explorer checklist

A walk through what the explorer does, to run before and after a large change to
`viewer/src/main.js`. It ends with the frame times, which have to be no worse afterwards.

Start with `just dev` and open the explorer at `http://127.0.0.1:5173`.

## On foot

- Walk (WASD or arrows): the ground holds you, and trunks stop you.
- Sprint (Shift): faster, and the figure runs.
- Jump (Space): up and back down.
- Swim in the sea: walk in from a beach; wading turns to swimming, and you can walk out.
- Swim in a lake: the same, at the lake's own water level.

## Vehicles

- Boat (B): summon it on water, ride it, leave it (E).
- Canoe (K): summon it on a river, ride it, carry it over a short stretch of land, leave it.
- Horse (R): summon it, ride, gallop, jump, leave it.
- Car (J): summon it, drive, jump, leave it.
- Glider (G): launch it from a height, climb and dive, land, leave it.

## Views

- 1, behind the explorer: drag looks around, scroll moves the camera nearer and farther.
- 2, through their eyes: drag looks around.
- 3, isometric map: drag turns it, scroll zooms, double-click moves the explorer.

## The world

- Cross a tile edge: no step or gap, and the next tile sharpens as you near it.
- Polar map switch: walk north past 83 degrees and back; you keep your heading, view and vehicle.
- Ice wall and calving: stand off a glacier's front on the sea; the wall stops you and a slab falls.
- Sea ice and icebergs: walk on the ice, then step onto an iceberg and ride it.
- Volcano: the crater glows and smokes.
- Pre-made close-up: enter it from the button at the bottom, then go back to the planet at the same spot.
- Make a close-up: name it, pick a size, Show box, Create, and walk in it.
- Globe and back: go to the globe, pick the same place, and the heading is kept.
- Go to lat/lon: type a place in the Go to box and arrive there.

## On screen

- Minimap (M): it shows the land around you, turns with you, and + and − zoom it.
- Names (N): countries, cities and waters appear on the isometric map and the minimap.
- Scale bar: it is shown in the isometric view and follows the zoom; click it for miles.
- Simple ground: turn it on and off under Ground Detail.

## Touch and generated worlds

- Touch controls, in the iPhone simulator with real touches: stick, drag, pinch, the right-hand
  button, the round menu, and summoning a vehicle from it.
- `full` mode (`viewer/public/app-config.json`), needs `just dev`: open a generated planet's world
  and walk until new tiles stream in.

## The three speed places

| Place | Lat, lon | Address |
| --- | --- | --- |
| Alps | 46.5, 8.0 | `http://127.0.0.1:5173/index.html?world=earth_x41_y28&at=46.5,8.0&frames` |
| Amazon | -3.1, -60.0 | `http://127.0.0.1:5173/index.html?world=earth_x26_y40&at=-3.1,-60.0&frames` |
| Greenland ice edge | 69.2, -50.0 | `http://127.0.0.1:5173/index.html?world=earth_x28_y18&at=69.2,-50.0&frames` |

How to run them:

1. Open the address. It starts in third-person view; keep it.
2. Stand still. 20 s after the world appears, a note gives the median and 95th-percentile frame
   time and stays for a minute. It is also in the console.
3. Keep the window in front and the same size each time. Reload to measure again.
4. If a phone says it has turned Simple ground on, note that beside the numbers.

From a phone or another computer, `127.0.0.1` is that device itself. Run
`npm run dev -- --host 0.0.0.0` in `viewer/` and use this computer's network address in place of
`127.0.0.1`. While it runs, anyone on the same network can open the dev server, so stop it
when the numbers are in.

## Baseline, before the early cut

Median / 95th percentile, in milliseconds.

| Machine | Alps | Amazon | Greenland ice edge |
| --- | --- | --- | --- |
| This machine | 8.3 / 16.8 | 8.3 / 18.2 | 8.3 / 14.8 |
| iPhone (the user) | (to redo: 17.0 / 22.0 was taken while walking) | 17.0 / 17.0 | 17.0 / 25.0 |
| 2015 MacBook Pro (the user) | | | |

This machine's screen draws 120 times a second, and 8.3 ms is that limit: its median only shows a
slowdown large enough to miss the limit. The 95th percentile and the two slower devices are the
sensitive numbers. Settings are remembered per address (the minimap, names, Simple ground), and the
minimap alone costs about 5% in the Alps: compare two runs only with the same settings, most simply in a
private window. Measured 2026-12-28 in the app's browser pane, with the pane in view.

## After the early cut

Median / 95th percentile, in milliseconds. Same places, same settings, a fresh address.

| Machine | Alps | Amazon | Greenland ice edge |
| --- | --- | --- | --- |
| This machine | 8.3 / 17.8 | 8.3 / 18.5 | 8.3 / 13.7 |
| iPhone (the user) | | | |
| 2015 MacBook Pro (the user) | | | |

This machine: no change (two baseline runs of the same place differ by as much). Measured 2026-12-29.

What was tried after the early cut, and how. In the app's browser pane, with key presses sent by script and
the page's read-outs and a few screenshots read back: walking (it ends at the same place as before the cut),
the three camera modes, the car, the glider, a boat, swimming, panning the isometric view, starting over
open sea, the Greenland ice wall and sea ice in view, the polar map switch by an address past 84 N, opening
a pre-made close-up, opening a generated demo world, the globe page loading, the minimap showing, and the
Earth-alone demo page. In the iPhone simulator with real touches: the joystick, dragging to turn, Jump, and
the demo page.

Tried later the same way (2026-12-29, the dev server at the branch's head, no page errors): sprinting
(three times the walking distance in the same time), jumping by key, riding the horse, paddling the canoe on
Lago Maggiore, go to lat/lon (45.95, 8.63 put the read-out at exactly that), Simple ground on and back to
Full, the window made smaller and larger (the picture followed), the three kinds of names in the isometric
view (Italy, Milan, two lakes) and the scale bar (10 km).

The user's own pass, 2026-12-29, on the dev server at the branch's head with the terrain server running:
driving a car north from 83.5 N to past 85 N, across the polar switch, with no jump in the ground and no
change of heading; a generated planet synthesized at 4K (about two minutes) and its neighbours streaming in
as he moved (slowly: that is the model's speed); a calving at 80.8855, -76.5410 and standing on the berg.
Making a close-up failed at first for a reason outside the code: the terrain server ran from this worktree,
whose `out/earth_cache` had none of the main checkout's data, and answered with an error. With the cache
linked, a close-up bakes, opens and deletes. The page's error line was easy to miss: the user saw "nothing
happens".

Two things he noticed there are the rules as they were before the cut (iceCalving.js is unchanged): a slab
breaks into 3 to 7 pieces, and a splash's swell spreads by distance alone for 30 s, so it passes headlands
and can arrive from a calving that is out of sight.

Not tried: the no-3D-graphics message on a real page.

The two preview sites below were deleted on 2026-12-29, once the readings were in.

## Speed on a phone or another computer: use preview sites, not the dev server

The dev server is not a fair test away from this machine: the code arrives as hundreds of small files and
every tile comes over Wi-Fi from this computer. On the user's iPhone it stuttered and the Greenland ice wall
never rose, with the old code. The iPhone numbers in the baseline table above were taken that way and
should not be compared with anything.

Since 2026-12-29 the comparison uses two Cloudflare Pages previews of the `terragrok` project, each a
normal build reading the real tiles. They are public to anyone who has the address, and linked from nowhere:

- before the early cut (commit af60c68): `https://speed-old.terragrok.pages.dev`
- after it (commit 11943a0): `https://speed-new.terragrok.pages.dev`

Add the same path as in the three addresses above, for example
`/index.html?world=earth_x41_y28&at=46.5,8.0&frames`. A preview is made from `viewer/` with
`wrangler pages deploy dist --project-name terragrok --branch <name>`, never `--branch main`, which is the
live site.

| Device | Site | Alps | Amazon | Greenland ice edge |
| --- | --- | --- | --- | --- |
| This machine | old | | | 8.3 / 12.6 |
| This machine | new | | | 8.3 / 13.6 |
| iPhone (the user) | old | 17.0 / 29.0 (1091 frames) | 17.0 / 37.0 (1018) | 17.0 / 24.0 (1093) |
| iPhone (the user) | new | 17.0 / 33.0 (1036 frames) | 17.0 / 28.0 (1076) | 17.0 / 31.0 (1085) |
| 2015 MacBook Pro, Simple ground (the user) | old | 41 / 90 (431 frames) | 71 / 129 (256) | 38 / 64 (504) |
| 2015 MacBook Pro, Simple ground (the user) | new | 37 / 78 (456 frames) | 56 / 120 (332) | 31 / 73 (512) |
| 2015 MacBook Pro, Full ground (the user) | old | | | 148 / 298 (103), 146 / 292 (103), 147 / 306 (103) |
| 2015 MacBook Pro, Full ground (the user) | new | | | 146 / 333 (102), 154 / 321 (103), 147 / 343 (103) |

iPhone, 2026-12-29, one run each: the median is the screen's 60 a second everywhere, old and new. The 95th
percentile moves both ways (up in the Alps and Greenland, down in the Amazon), and the frames drawn in the
three runs together are 3,202 old and 3,197 new. One 20 s run that includes the tiles loading is too noisy
for a 10% rule on the 95th percentile; the frame count is the steadier number. The user found all six smooth,
and the Greenland ice wall rose on both.

2015 MacBook Pro, 2026-12-29, one run each. On Simple ground the new site is no slower: the median is lower
in all three places, and the frames drawn in the three runs together are 1,191 old and 1,300 new. The 95th
percentile is lower in the Alps and the Amazon and higher in Greenland (64 to 73). The user found the Alps
"relatively smooth" on both, the Amazon "relatively smooth" old and "pretty smooth" new, Greenland smooth
on both. On Full ground in Greenland the median and the frame count are the same (148 / 146 ms, 103 / 102
frames) but the 95th percentile is 12% higher on the new site (298 to 333), and the user found the new one
choppier ("seems worse than the old"). Repeated twice more, alternating old and new, a new private window each time: the 95th percentile on the new
site is higher in all three runs and the two sets do not overlap (292-306 old, 321-343 new, about 11%). The
median and the frame count stay the same, and on the repeats the user could not tell the two apart in play.
Greenland's 95th percentile is also higher on the new site in every other pair taken (this machine 12.6 to
13.6, the iPhone 24 to 31, this MacBook on Simple 64 to 73), which the Alps and the Amazon are not. So the
slowest frames near the ice edge are a little slower after the early cut. Cause not yet found.


## The quest game (steps 2 and 3, terragrok-fti)

2026-12-29, on the dev server at `/quest/`, at commit adff8ef.

In the app's browser pane:

- The start page lists the five clues and the three difficulties, and "Choose where to land" opens the
  game's map page with the clue in a bar across the top. The map shows no quick places and no close-up pins.
- A click on the globe opens the game's ground page on that tile, with the clue bar.
- Each quest's spot, asked through `earth.ground.at`: Volga and Kama, Agulhas and Kilimanjaro were dry
  ground. The two Niles and the Angara were in water and were moved to the nearest dry ground; the Angara's
  new spot was checked again, the two Niles' was not.
- The beacon is seen from 19 km in the isometric view (Kilimanjaro) and from 4 km (Angara). Moving the pin
  to its foot gave "You found the chest!" in the bar and as a toast, and the quest was saved as found.
- Easy shows names in the isometric view; Medium shows the lat/lon read-out and no go-to box; Hard shows
  neither. Go-to, close-ups, the suggestion button and Teleport to Landmark are gone at every level.
- The ordinary `/planet.html` still shows its quick places, close-ups and pins. Its three failed requests
  are `/api/health` and `/api/worlds` with no terrain server running, as before.

In the iPhone simulator, with real touches: the start page, picking a clue, the globe, a tap on East Africa,
landing, and walking with the stick all worked.

Seen and left: on the phone the clue bar lies about a third of the way down the ground view; after a long
press on the stick the page showed text-selection handles at its corners (not compared with the ordinary
explorer). Not tried: walking all the way to a chest on the phone, a real phone, speed, a found quest
reopened, the flat map, a quest near a pole.

### Dig here (terragrok-0l0, 2026-12-29)

Checked in the Browser pane on the dev server, Kilimanjaro quest: a dig far away (Ethiopia) says nothing is
there and leaves 4 of 5; the isometric view has no Dig button and says to leave the map view; the count is
kept across pages; a dig 19 km from the chest lights the beacon; standing at the chest then shows the card
and marks the quest found; with five digs spent the bar says so and the start page offers the quest again.
Not checked: a phone (the bar now holds a button and a count), and walking the whole way to a beacon.

### The game on the live site (terragrok-29x, 2026-12-29)

Deployed from main at a19f4f5. Checked on the live address in the Browser pane: `/geoquest` opens the start
page with six quests; the map page shows the clue and the globe; the ground page loads tiles, and a dig in
range lights the beacon; Pages' redirects (`map.html` to `map`, `ground.html` to `ground`) keep the query.
The base address still opens the planet view and the ordinary ground page has all its panels, no clue bar,
and no errors in the console. Not checked: a phone, and finishing a quest by walking on the live site.

### The clue strip on a phone (2026-12-29)

iPhone 17 Pro simulator, real touches, dev server: on the ground page the bar is a strip under the readout,
clear of the middle of the screen; the clue shows for 8 s on arrival and folds away; a tap on Dig here gave
"Cool!" and 4/5 and showed the clue for 5 s; a tap on Clue opened it again; on its side the strip sits at
the top between the readout and the compass; a dig at the chest showed the gold star and the card.
Not checked with touches: the lit and out-of-digs states (their rules were checked in the desktop browser
with the phone's class set), the map page (unchanged), and a real phone.

## Quest game: parts of the world

- The start page asks "What would you like to focus on?": the drop-down lists the whole world and seven parts of it, each with its number of chests, or how many are found.
- Picking a part lists only its clues, easiest first; the whole world lists every clue under a heading for each part. The choice is still there after a reload.
- Every part has five quests or more. A new quest's spot is opened in the explorer before it is added, to see that the place shows.
- The Greenland ice-front quest: from the chest's spot the wall of ice is in view, and slabs break off it.
