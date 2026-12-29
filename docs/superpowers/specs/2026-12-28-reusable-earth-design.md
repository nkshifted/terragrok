# Reusable Earth: a base world other games build on (terragrok-9b8)

Status: draft, waiting for the user's approval. Written 2026-12-28.

## Why

The Earth is playable in a browser from a static site, on computers and phones. The user wants
it to become a base that other games use as their world: a quest game, a farming or village
game, a shooter. Each adds its own things on top of our Earth and starts from the Earth as it
is today, with no people on it.

Who builds on it, in order: the user first, then co-workers, then strangers. Each audience pays
for its own extras; this design covers the user's stage and names what the later ones need.

Two requirements the user stated:

1. **The Earth keeps improving.** Someone building game X sees that Earth 2.31 is out with
   misty valleys and moves to it by changing a version number. Earth work continues in this
   repo while games depend on it.
2. **Characters and vehicles are optional.** A game may bring its own. The first game uses
   ours.

## The picture we are building toward

Three layers. A layer may use the ones above it in this table and nothing below.

| Layer | What is in it | Who owns it |
|---|---|---|
| **Earth** | ground, water, ice, trees, sky, tile loading, lat/lon | this repo, released in numbered versions |
| **Kit** (optional) | our characters, vehicles, walking and camera controls, touch controls, minimap, name labels, the globe and flat map for picking a place | this repo; a game takes the parts it wants |
| **Game** | its rules, its objects, its screens; its own characters if it wants | whoever builds the game |

Today's explorer becomes one game among others: Earth, all of the Kit, and its own panels
(close-ups, suggestion box, help, world list). The quest game is Earth, most of the Kit, and
quests.

What a game's code should look like at the end (names are for illustration; the builder may
choose better ones):

```js
import { createEarth } from 'terragrok';
import { character, vehicles, labels } from 'terragrok/kit';

const earth = createEarth({ canvas, tiles: 'https://…' });
earth.use(character(), vehicles(), labels({ rivers: false }));
earth.place(chest, { lat: 48.7, lon: 44.5 });
```

Rules for the Earth layer, from the first step on:

- It touches no page elements except the canvas it is given.
- It keeps no page-wide state: everything lives inside what `createEarth` returns.
- It knows nothing of a player, a character or a vehicle. It is told where to centre its
  detail (the "focus": today the player's position, or the centre of the isometric view).
- The camera belongs to whoever uses the Earth, not to the Earth.

## What exists today

- `viewer/src` holds about 75 modules. Most are small, take what they need as arguments and
  have tests that run under node (`just test`). `createVehicles({ scene, terrain, swell, bergs })`
  is the model: it is handed a "ground" object and knows nothing else.
- `viewer/src/main.js` (4,869 lines) is the knot. On load it builds the renderer, scene, camera,
  lights and sky, and it holds the world's state, the ground questions (`sampleHeight`,
  `sampleMasks`, `sampleClimate`, `lakeLevelAt` and others), tile stitching, scenery, the player,
  input, the frame loop and the explorer's panels, with 96 direct lookups of page elements.
  It has no tests of its own.
- The globe and flat map are a second page (`planet.html`, `planet.js`, `earthPicker.js`);
  moving between map and ground is a page load with the place in the address.
- Files in the bucket are read from one base address (`worldsUrl.js`, `VITE_WORLDS_BASE`), but
  the requests are made in several places (`main.js`, `tileStream.js`, `regionFiles.js`,
  `seaIce.js`, `earthPicker.js`). Tiles are in an R2 bucket (13 GB) and are replaced in place
  by `scripts/deploy_tiles.py`.
- Other files come from the site itself at fixed addresses: name files (`/labels/`), character
  and vehicle models, `/app-config.json`. Moves between map and ground go to `/index.html` and
  `/planet.html` by name.
- The same world loading serves Earth tiles, Earth close-ups (from the bucket or saved in the
  browser) and generated planets (which also call the terrain server).
- Names (`mapLabels.js`) are drawn only in the isometric view and on the minimap. The globe and
  the flat map draw none.

## Goals

- A game in its own folder runs on our Earth and touches it only through the Earth and Kit
  layers' public entry files. A test fails if it imports anything else.
- The explorer keeps working throughout, with no loss of speed on phones or old laptops, and
  remains the place where Earth improvements are made and seen.
- A geography quest game (below) works as the first game.
- When the work is finished, both finish-line checks pass (below).

## Not in this design

- Generated planets as a base for games. They keep working in the explorer exactly as today
  (see step 1); they are not offered to games until their server question is solved.
- Multiplayer and saving a game's objects. These are the game's job; lat/lon is the shared
  address.
- A configuration screen that packages a custom Earth. Switches in code replace it.
- Publishing to a package registry, a licence, and a guide. These belong to the co-worker
  stage (see "Later stages").
- For the quest game: a screen for making quests (v1.1), and a close-up finale (v2).

## What would make this a failure even if it works

- The explorer gets worse or slower, or Earth work becomes harder than it is now.
- A second copy of the Earth's code appears (a fork for games).
- A game reaches inside the Earth, so an Earth update breaks it.
- The reshuffle stops once the quest game works and `main.js` stays as it is.

## Approaches

1. **Carve first, game second.** Split `main.js` into a world library, then write the game.
   Cleanest result, but weeks before anything is playable, an API guessed with no game using
   it, and a one-pass rewrite of an untested file that holds the Earth experience together.
2. **Thin seam first, carve behind it (chosen).** Decide the final picture now, make one
   structural cut, build the game on a small seam, then move code out of `main.js` piece by
   piece until the finish line. Playable sooner, the API is shaped by a real game, Earth work
   can continue alongside. Its risk, stopping halfway, is answered by the finish line and by
   tracking every carving step as an issue.
3. **Quest mode inside the explorer.** Fastest, and it teaches nothing about reuse.

The user chose 2 after asking whether it ends in the same place as 1. It does, given three
things, which are therefore part of this design: the picture above, the finish line, and the
early cut.

## The finish line

The reshuffle is done when both are true:

1. A page with nothing of the explorer's on it, and about ten lines of code like the sample
   above, shows the Earth and lets a simple camera fly over it.
2. The quest game runs with Earth and Kit parts only: none of the explorer's page skeleton,
   panels or code is loaded.

`main.js` then holds only the explorer's own panels and wiring.

## Steps

Each step leaves the explorer working and deployable. Each becomes an issue under
terragrok-9b8; steps 4 and 5 become several.

### Step 0: a safety net for the explorer

`main.js` has no tests, and the Earth experience was tuned by hand. Before moving code, write
down what the explorer must still do afterwards (walk, swim, each vehicle, the three camera
modes, crossing a tile edge, the polar map switch, an ice wall, sea ice, a close-up, the globe
and back, touch controls), as a checklist the builder runs in a browser and in the iPhone
simulator after each step. Automate what is cheap to automate. Touch is checked with real
touches in the simulator, never with made-up pointer events.

### Step 1: the early cut

Separate "start the Earth" from "set up the explorer's page". The world's state and the code
that serves it move out of `main.js` into a `createEarth({ canvas, tiles })` that follows the
Earth layer's rules: renderer, scene, lights and sky, tile streaming and stitching, terrain and
water, rivers and lakes, trees and other scenery, ice, sea ice and icebergs, volcano effects,
world loading and map switching, and the ground questions. The explorer then asks the Earth
for everything it used to reach for directly.

This is a move, not a redesign: the pieces keep their inner workings. What changes is who owns
them. It is the largest single step and the one that cannot be retrofitted.

**Any world, not only Earth tiles.** The explorer still opens close-ups and, in `full` mode,
generated planets, so `createEarth` loads whatever world the explorer loads today. Where a
world's files come from is something it is handed: by default the bucket's base address; the
explorer hands it the extra sources it needs (close-ups saved in the browser, the terrain
server for generated planets). The Earth layer itself contains no call to the terrain server
and no browser storage. A game gets the default and so sees Earth only.

**Addresses.** Nothing in the Earth or Kit layers may assume the site's root. Each kind of
file a layer fetches gets a base address it is handed (tiles; name files; character and
vehicle models), and the addresses of the map page and the ground page are handed in by the
game. All requests for bucket files go through one place.

**Speed.** Before this step, record a baseline of frame times in the explorer at fixed places
and settings, on the builder's machine and, by the user, on a real phone and the 2015 MacBook
Pro. After this step and after step 4, the user repeats the two real-device checks; the step
is not done until they match the baseline. The simulator does not show speed.

Done when finish-line check 1 passes with a small demo page kept in the repo, and the step 0
checklist passes.

### Step 2: what a game needs from the Earth

Add to what `createEarth` returns:

- **Ground questions** at a point: height, water (sea, lake, river), climate, slope, whether
  the ground there is loaded yet.
- **Lat/lon to position and back**, and distance in metres between two lat/lon points.
- **Place a thing at a lat/lon.** The game hands over a three.js object and a lat/lon; the
  Earth keeps it standing on the ground at that place. The Earth re-centres as the focus
  moves and swaps between the Mercator and polar maps, so a placed thing is moved with the
  map, hidden while its place is not on the current map, and settled again when finer ground
  arrives. This is the one piece that is new.
- **Run code each frame**, before the picture is drawn.
- **Switches** for the Earth's own optional scenery, where a game might want it off.

### Step 3: the quest game, version 1

Built in its own folder (see "Where things live"), on the seam from step 2. In this step the
Kit does not exist as separate parts yet, so the game's pages start the explorer's ground page
and globe page in a "hosted" way: the explorer's code runs, is handed the game, and hides what
the game switches off. The game still imports only the public entry files.

**What a quest is.** A clue in words, a hidden spot (lat/lon), a distance at which the chest's
beacon shows, and a smaller distance at which it counts as found. Quests are entries in one
file shipped with the game. Version 1 has about five, written by hand, of the kind the user
described: "I have hidden a chest of gold where the Volga meets the Kama."

**How a round goes.**

1. The player picks a quest and a difficulty, and reads the clue.
2. They work out where on Earth to go and pick a landing place on the globe or flat map. They
   can go back to the map and jump again at any time.
3. On the ground they travel as in the explorer (on foot, boat, canoe, horse, car, glider)
   and look for the exact spot.
4. Near the spot, a beacon shows: a chest at true size cannot be seen on a map where a tile
   spans about 500 km. Reaching the beacon finds the chest; the game says so and marks the
   quest done.

The quest, the difficulty and what has been found are kept in the browser, so they survive the
page loads between map and ground.

**Switched off during a quest:** go to lat/lon, the pre-made close-ups and "Create close-up",
the world list, the suggestion box.

**Difficulty** decides which names are drawn on the ground, that is, where names are drawn
today: the isometric view and the minimap. The globe and flat map have no names at any level
in version 1 (open question below).

| | Country and city names | River, lake and sea names | Lat/lon readout |
|---|---|---|---|
| Easy | on | on | on |
| Medium | on | off | on |
| Hard | off | off | off |

Builder's calls made here, for the user to correct: the three levels above; the lat/lon
readout hidden on Hard (with it, a player can look the answer up); the beacon as a tall
column of light.

### Step 4: carve the Kit

Move the optional parts out of the explorer into Kit parts a game can take one at a time:
character, vehicles, walking and swimming, the three camera modes, keyboard and touch
controls, minimap, name labels, the globe and flat map. The order is the builder's. After each
move the explorer and the quest game both still work, and the quest game drops one more piece
of the hosted explorer.

Done when finish-line check 2 passes.

### Step 5: what is left in main.js

The explorer's own panels and wiring. Tidy it so it reads as one game built on Earth and Kit.

**Open question for the user: names on the globe.** Working out where on Earth to go is the
first puzzle, and the globe shows no names today, so in version 1 that puzzle is equally hard
at every level: the player must know, or look up, where the Volga is. Names on the globe and
flat map for Easy would be new work (laying names out on a sphere, and for touch) that no step
here includes. Proposed: leave it out of version 1 and add it after playing.

## Where things live

Builder's calls, for the user to correct:

- The Earth and the Kit stay in `viewer/`, each behind one public entry file. They become a
  package of their own only at the co-worker stage; until then a folder and an import rule
  are enough.
- The quest game lives in `games/quest/` at the repo's top level, with its own pages. How it
  is wired into the build is the builder's choice, as long as the game imports only the two
  public entry files and a test enforces that.
- Until step 4 gives every fetched file a base address, the game's pages are served from the
  same site root as the viewer's files.
- The quest game is run locally in version 1. Whether and where it is published is the user's
  decision later; nothing in this design deploys it.
- Work happens in a new branch and worktree, merged to main step by step so that Earth work
  on main and the reshuffle do not drift apart.

## Versions

### Earth releases

The Earth gets a version number and a change list from step 1 on. While the only games are in
this repo, they always run the current Earth and the number is a record. At the co-worker
stage the same number is what they pin and move.

### Tiles

The user asked whether someone on Earth 2.30 must keep seeing 2.30's tiles after 2.31 is out,
or whether replacing tiles is harmless. It depends on the change, so there are two kinds:

- **A change old code reads correctly**: better rivers, a re-baked region, a new kind of file
  that old code never asks for. Replace in place, as today. Every Earth version gets the
  better tiles at once, at no cost.
- **A change old code would misread or show wrongly**: a file's layout changes, or new code
  and new data must arrive together to look right. (Two real examples: region files whose
  list of places changes, terragrok-qp8; and the globe pictures now painted with sea ice,
  which older code would paint a second time.) This starts a new **tile generation**: a new
  folder in the bucket. The old generation stays, untouched, for the Earth versions that
  read it.

Each Earth release states which tile generation it reads, as one constant in the code beside
the tiles' base address. Today's bucket is generation 1 and nothing moves. A second generation
costs about another 13 GB of storage (roughly $0.20 a month) for as long as it is kept, and
the user decides when an old one is retired.

Tiles are not copied per Earth release: most releases change no tile layout, and a copy each
would be waste.

In this design: the constant, the rule written into `AGENTS.md` beside the deploy notes, and
`deploy_tiles.py` able to send to a named generation. No second generation is made until a
change needs one.

## Later stages (named, not designed)

**Before co-workers build on it:** publish Earth and Kit as a versioned package; a starter
template and a short guide; a licence file for this repo; check the reuse terms of the
elevation, river, lake and region data; decide whether their games read the user's bucket.
The character models are CC0 (see `viewer/public/characters/LICENSE.txt`); the vehicle models'
terms need the same check.

**Before strangers:** a promise about which changes break games, who pays for tile traffic, and
support.

## Constraints

- A static site and files in R2; no server.
- three.js is the only runtime dependency, and stays so.
- Phones and old laptops remain supported (the Simple ground setting, touch controls).
- The base Earth shows the world without people. Games add their own.
- The deployed site stays in `earth` mode, built by `scripts/deploy_site.sh`.

## Left to the builder

- Names of functions, files and options.
- The order of moves inside steps 1 and 4, and how to keep each move small enough to check.
- How a placed thing is kept in place across re-centring and map switches.
- How the hosted explorer of step 3 is started and how it hides what a game switches off.
- The quest file's exact shape, the five quests (the user reviews the clues), the beacon's
  look and its two distances, tuned by playing.
- What of step 0 is automated.
