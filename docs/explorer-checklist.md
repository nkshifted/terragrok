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

Not tried: sprinting, jumping on foot by key, horse and canoe, walking across the polar switch, making a
close-up in the browser, a calving, riding an iceberg, names and the scale bar, go to lat/lon, Simple ground
on and off, a generated planet streaming tiles from the terrain server, the no-3D-graphics message on a real
page. These still need a person's pass before the work is merged.

