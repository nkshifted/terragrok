# Land Looks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every part of the Earth one of 11 looks, chosen by its climate: its own trees, ground, grass and name.

**Architecture:** `landLooks.js` holds the one table of looks and the climate rules. Each tile gets a 256 x 256 layer of look codes when it loads, which travels as the mapped-ice layer does. The ground and grass shaders read the layer and a small palette texture made from the table; the tree scatter, a new ring of close trees and the name shown read the same layer in JavaScript, through the same border noise.

**Tech Stack:** JavaScript ES modules, three.js 0.174, Vite 6, `node --test`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-23-land-looks-design.md`

## Global Constraints

- Beads issue `terragrok-cp2`. Branch `worktree-copernicus-north`; stage files by explicit path; never stage `.claude/launch.json`.
- The repo is public: no account IDs, tokens, names, emails or home-folder paths in committed files.
- No new files to upload, no bake, no download. Read tiles; never write to `viewer/public/worlds` or `out/`.
- Everything but `landLooks.js` reads the layer, never the climate rules.
- Codes are numbers that never change meaning; 0 means "not mapped" and keeps today's ground, grass and trees exactly.
- Sea, beach, cliffs, rivers, lakes, lava, salt flats, ice and snow win over a look, in the ground and in the name.
- Trees are made in code in today's low-poly style: flat shading, no textures. Trees do not stop anyone.
- No move between tiles may pause longer than before: 76 to 119 ms, measured as in terragrok-bjt.
- 60 frames a second or more at a jungle spot on this Mac; if not, the ring thins first.
- Close-up bakes (Python and browser) do not change. Topographic style hides trees and keeps its own colours.
- Modules without three.js or the DOM: `landLooks.js`, `snowLine.js`, `treeRules.js`, `closeTreeCells.js`.
- Test: `cd viewer && node --test "tests/*.test.mjs"` (644 pass before this work). Commit messages end with the session's `Co-Authored-By` trailer.

## Review Focus

1. **Low land far from the sea** (the Amazon at 60 m, the Netherlands): today the ground is painted as sand up to about 250 real metres and grass starts at 130, since those limits are in drawn units. It must show its look; only a real beach is sand (Tasks 3 and 4).
2. **A tile that arrives late, a ghost or an empty slot beside a mapped one:** code 0, today's ground, no error and no trees from another look (Task 2).
3. **A teleport or a map switch with the ring up:** no tree of the old place is left standing, in the air or in the sea (Task 8).
4. **First person, and the camera pulled right in, in a jungle:** the view is not blocked by a crown the camera is inside (Task 7).
5. **The height-scale slider moved:** scatter, ring and ground still agree (Tasks 6 and 8).

## File Structure

| File | Responsibility |
|---|---|
| `viewer/src/landLooks.js` (new) | The table of looks, the climate rules, a tile's look layer, the border shift, and their GLSL |
| `viewer/src/snowLine.js` (new) | Where snow lies, in JavaScript and GLSL |
| `viewer/src/treeKinds.js` (new) | three.js: the shape of each kind, its clump, and the one shared material that sinks trees out of the view |
| `viewer/src/treeRules.js` (new) | May anything grow here, and which kind |
| `viewer/src/closeTreeCells.js` (new) | What stands in each ground cell round the explorer |
| `viewer/src/closeTrees.js` (new) | three.js: draws those cells |
| `viewer/src/props.js` | The scatter, by look |
| `viewer/src/terrainShader.js`, `grass.js` | Ground and grass by look |
| `viewer/src/tileStream.js`, `seamAtlas.js` | Carry the layer |
| `viewer/src/zones.js` | The name shown |
| `viewer/src/main.js` | Wiring only |

---

### Task 1: The table of looks and the climate rules

**Files:** Create `viewer/src/landLooks.js`, `viewer/tests/landLooks.test.mjs`, `viewer/tests/fixtures/lookPlaces.json`

**Interfaces, produces:**
- `LOOK_N = 256`; `LOOK = { JUNGLE: 1, SAVANNA: 2, DESERT: 3, COLD_DESERT: 4, PRAIRIE: 5, MEDITERRANEAN: 6, BROADLEAF: 7, CONIFER: 8, RAIN_CONIFER: 9, TUNDRA: 10, MOUNTAIN: 11 }`
- `LOOKS`: array indexed by code, entry 0 null, else `{ name, dense, trees: [[kind, share], ...], keep, plants: [[kind, share], ...], ground: [hex, hex], own, grass: [baseHex, tipHex], grassHeight, grassShare }`
- `lookByClimate(tempC, rainMm, season, absLat) -> code`
- `seasonOf(meta) -> number | null`: `null` (read the raster) where `meta.climateVersion >= 2`, else 0.4
- `tileLook(meta, climate) -> { data: Uint8Array, n }`: n = 256, or n = 1 and code 0 where there is no climate; `oneCellLook(code)`; `lookCodeAt({data, n}, u, v)`, u and v 0..1 from the west and north edges, the cell being `min(n - 1, floor(u * n))`
- `lookShift(x, z, tileSpan) -> [dx, dz]`
- `LOOK_GLSL` (needs `vnoise(vec2)` declared before it): `vec2 lookShift(vec2 xz, float tileSpan)`

The table. `ground` is a two-colour mottle; `own` is how far the look's ground replaces today's colour; `keep` is the chance that a try grows a tree:

| Code | name | dense | trees | keep | plants | ground | own | grass base, tip | height | share |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Rainforest | yes | jungleTall .6, broadleaf .15, palm .25 | .95 | bigLeaf 1 | #1d3a17 #2b4d1c | .95 | #1b3b16 #3c6b28 | .9 | .25 |
| 2 | Savanna | no | acacia .85, scrub .15 | .10 | scrub 1 | #a8803f #a3623a | .85 | #a07a32 #dcb95c | 2.4 | 1 |
| 3 | Desert | no | scrub 1 (Americas: cactus .6, scrub .4) | .015 | scrub 1 | today's | 0 | #a89058 #cdb878 | .7 | .02 |
| 4 | Cold Desert | no | scrub 1 | .02 | scrub .5, stone .5 | #94897a #aba08e | .95 | #8f8767 #b9ae88 | .6 | .06 |
| 5 | Grassland | no | broadleaf 1 | .006 | none | #8c9a4a #b3a65a | .9 | #7d8f40 #d2c878 | 2.0 | 1 |
| 6 | Mediterranean Woodland | no | olive .7, cypress .3 | .35 | scrub 1 | #a39a58 #8c8a4a | .85 | #8d8a48 #cfc27a | .8 | .6 |
| 7 | Temperate Forest | yes | broadleaf .8, pine .2 | .85 | fern 1 | #3f6b2b #55813a | .7 | #3a6a2a #7fb84c | 1 | .8 |
| 8 | Boreal Forest | yes | spruce .85, birch .15 | .85 | fern .5, shrub .5 | #3c4d2b #596339 | .9 | #40522e #7f8a4e | .6 | .35 |
| 9 | Coastal Rainforest | yes | giant .55, spruce .45 | .85 | fern 1 | #26421f #3a5a26 | .95 | #274a20 #5c8a38 | .8 | .4 |
| 10 | Tundra | no | none | 0 | shrub .6, stone .4 | #7d5a38 #6f7046 | .95 | #6b6a40 #a58d52 | .5 | .5 |
| 11 | Alpine | no | none | 0 | shrub .4, stone .6 | #7c8052 #8a8678 | .85 | #6f7547 #a5a268 | .5 | .5 |

- [ ] **Step 1:** Make `lookPlaces.json` from the spec's last table: `[{ "place", "lat", "lon", "t", "p", "s", "look" }]`, `look` as this table's `name`. 71 rows. (The spec's words map to codes in the order above; "rain conifer" is 9.)
- [ ] **Step 2:** Failing tests:

```js
test('the 71 places', () => { for (const p of places) assert.equal(LOOKS[lookByClimate(p.t, p.p, p.s, Math.abs(p.lat))].name, p.look, p.place); assert.equal(places.length, 71); });
test('codes never change meaning', () => assert.deepEqual(LOOK, { /* the literal above */ }));
test('shares add up to 1, and a look without trees keeps none', ...);        // each non-empty list; keep === 0 iff trees is empty
test('a tile reads its own latitude', ...);   // T 0, P 800, s 0.2 all over: gj 30 (about 40 N) gives MOUNTAIN, gj 20 (about 66 N) TUNDRA
test('a tile that spans 50 N holds both', ...); // same climate, the tile whose rows cross 50 N: MOUNTAIN south of it, TUNDRA north
test('no climate: one cell of 0', ...);
test('a world off the Earth scale uses 0.4', ...); // climateVersion absent: blue 255 and blue 0 give the same layer
test('the shift never leaves the tile, and is 0 at its edges', ...); // 5000 points: |shift| <= distance to the nearest tile edge; amplitude reached somewhere > 30
test('the shift in GLSL is the one in JavaScript', ...); // run LOOK_GLSL by glslToJs.mjs with the same vnoise, 200 points, 1e-6
```

- [ ] **Step 3:** Run, see them fail. **Step 4:** Implement.
  - Rules: the spec's nine, in order. Latitude: `frameOf(meta).toLatLon(0, z)` for each row of an Earth tile; a close-up's row from `closeupLatLon`; any other world 40.
  - Temperature and rain through `meta.tempRange` and `precipRange`.
  - `lookShift`: `56 * min(1, d / 75)` times the vector `2 * (0.7 * vnoise(p * 0.018 + o) + 0.3 * vnoise(p * 0.09 + o)) - 1` for two offsets o, scaled so its length is at most 1; d is the distance to the nearest tile edge, edges lying at `(k + 0.5) * tileSpan`. 56 units are three cells. So the neighbouring tile and a far copy need nothing of each other.
  - `vnoise` in JavaScript is a port of the shader's `hash21` and `vnoise`, exported for `snowLine.js` along with `fbm3`.
- [ ] **Step 5:** Run all tests, commit.

### Task 2: The layer travels with its tile

**Files:** Modify `viewer/src/tileStream.js`, `viewer/src/seamAtlas.js`, `viewer/src/main.js`; tests `seamAtlas.test.mjs`, `tileStream.test.mjs`, `iceFrontClient.test.mjs`

**Interfaces:**
- Consumes: `tileLook`, `oneCellLook`, `lookCodeAt`, `lookShift`, `LOOK_N`.
- Produces: `slot.look` and a far copy's `look` (`{data, n}`); `atlas.look` (`{data: Uint8Array(768 * 768), n: 768}`, or null where no tile has one); `sampleAtlasLook(atlas, x, z) -> code` (0 outside); in `main.js` `world.look` and `sampleLook(x, z) -> code`, at the shifted place.

- [ ] **Step 1:** Failing tests: a window of two mapped tiles, one ghost and six empty slots has each tile's codes in its own slot and 0 elsewhere; no mapped tile gives `look: null`; a far copy's layer is the slot's own array; ocean tiles have one cell of 0; an atlas that went through the ice worker client still has its `look`.
- [ ] **Step 2:** Run, see them fail. **Step 3:** Implement as the ice layer is: `loadTile`, `homeEntry`, `prepareTileSlot` (kept as given), `buildSeamAtlas`, far copy, `fetchWorldData`, `installWorld`, `prepareSwap`/`swapWorld`. In `loadTile` work the layer out in a task of its own (`await nextTask()`).
- [ ] **Step 4:** Run all tests, commit.

### Task 3: Ground and snow

**Files:** Create `viewer/src/snowLine.js`, `viewer/tests/snowLine.test.mjs`; modify `landLooks.js`, `terrainShader.js`, `main.js`; test `terrainShader.test.mjs`

**Interfaces, produces:**
- `snowLine.js`: `snowLineC(elevRealM, shiftC, macroNoise) -> number`, `snowShare({ tempC, season, elevRealM, shiftC, macroNoise }) -> 0..1`, `SNOW_GLSL` with `float snowLineC(float elevRealM, float shiftC, float macroNoise)`
- `landLooks.js`: `lookPaletteData() -> Float32Array(16 * 4 * 4)`: 16 codes across, 4 rows: ground 1 + `own`; ground 2 + 1 for desert, else 0; grass base + height; grass tip + share. Colours as the shaders use them: the hex channels / 255, not converted to linear
- `terrainShader.js`: `lookPaletteTexture()` (one, shared, never disposed), `oneCellLookTexture(code)`
- Uniforms of both the ground and the grass: `uLook`, `uLookPalette`, `uTileSpan`, `uMetresPerUnit` (`landMetresPerUnit(meta)`), `uSeasonFixed` (`seasonOf(meta) ?? -1`)
- `LOOK_GLSL` also: `ivec2 lookCell(vec2 uv)`, `int lookCodeOf(ivec2 cell)`, `vec2 lookUv(vec2 uv, vec2 xz)` (the shifted uv; v runs north)

- [ ] **Step 1:** Failing tests. `snowLineC(0, 0, .5)` is 4; at 499 m 4; at 1150 m 6.25; at 1800 and 5000 m 8.5; `shiftC` 4.5 takes 4.5 off; noise adds `(macroNoise - 0.5) * 2.2`. Siberia (-6.8, s 1, 300 m) has no snow; a peak at -5, s .5, 3500 m is all snow; the Alps high place (0.4, .51) is bare at 1500 m under `macroNoise` .5. GLSL and JavaScript agree on 200 points. By running the shader's lines: at 60 real metres on an Earth tile (`uMetresPerUnit` 33.3) `grassCol` covers the sand wholly, at 1 m not at all, and at 1 unit a metre the result is as before. In its source: the palette is used only `if` the code is not 0; the count of `sampler2D` stays <= 16. Update `snowAndRubble` in `terrainShader.test.mjs` to the new inputs; its assertions stay.
- [ ] **Step 2:** Run, see them fail. **Step 3:** Implement in the ground shader:
  - Look: four nearest cells round `lookUv`, each cell's two ground colours mixed by `midNoise`, weighted bilinearly and by `own`; cells of code 0 have no weight. `grassCol = mix(grassCol, lookCol, ownShare)`, after the climate colours and before the ice tint (`glacierMask`) and the mottling. If all four codes are the same, read the palette once.
  - Where the look is known, `desertMask` is the desert's share of the four cells.
  - Shore in real metres: in `sandCol` to `grassCol`, `bareGround` and `groundMask`, the limits 2.0 to 7.5 (7.0 in `groundMask`) are read against `elev * uMetresPerUnit`. So a beach on the map is a few real metres high, as the trees already take it. Worlds drawn 1:1 do not change.
  - Snow: with climate, `alpineSnow = (1 - smoothstep(line - 1.2, line, S)) * smoothstep(0.4, 3.5, elev)`, S by `iceSummerC` with `uSeasonFixed` where it is not negative. It replaces `freezeT` and the 14 to 55 height gate. `drifts`, `polarSnow`, `groundSnow`, `coldLimits` and steepness stay. `snowShare` is the same expression without the height and steepness parts.
  - The far tiles, the home tile and the atlas set the uniforms where they set `uIceLayer`; the look texture is `NearestFilter`, `RedFormat`, `flipY` true.
- [ ] **Step 4:** Run all tests. Look at the Serengeti, Siberia, the Amazon, the Alps and Jakobshavn in the dev server, on foot and isometric, and at a seam between the window and a far tile; no console errors.
- [ ] **Step 5:** Commit.

### Task 4: Grass

**Files:** Modify `viewer/src/grass.js`, `main.js`; create `viewer/tests/grass.test.mjs`

**Interfaces, consumes:** Task 3's uniforms, the palette's grass rows, `SNOW_GLSL`.

- [ ] **Step 1:** Failing tests on the shader source and by running its lines with `glslToJs.mjs`: with code 0 the blade's height and colours are as before; with a look, `vigour` is the palette's height, a blade is dropped where its hash exceeds the share, and the moisture, desert and cold gates do not apply; no blade where `snowShare` is over .5 or on mapped ice; the beach gate `smoothstep(3.8, 8.2, ...)` reads real metres.
- [ ] **Step 2:** Run, see them fail. **Step 3:** Implement: one `lookCodeOf` at `lookUv` a blade; colours go to the fragment shader as varyings; the hash is `hash21(aInst.xy)`; slope, river, lake, lava and ice gates stay.
- [ ] **Step 4:** Tests; look at the Serengeti (golden, to the explorer's waist), Iowa and the Sahara. Commit.

### Task 5: The name shown

**Files:** Modify `viewer/src/zones.js`, `main.js:3640-3670`; test `zones.test.mjs`

**Interfaces, produces:** `landZone({ snowy, slopeDeg, onCoast, look }) -> string`, for ground that is not sea, glacier, basin, river or lake, on a world with climate.

- [ ] **Step 1:** Failing tests, in this order of rule: snowy gives 'Glacial Alpine'; slope > 28 'Mountain Cliff'; coast 'Sandy Coast'; look 1 to 11 its `LOOKS` name; look 0 'Meadow Plains'. Siberia is 'Boreal Forest' and the Serengeti 'Savanna' from the fixture's climates.
- [ ] **Step 2:** Run, see them fail. **Step 3:** Implement. In `main.js`, `snowy` is: `snowShare` at the place's real height, season and the shader's `macroNoise` (`fbm3(x * 0.008, z * 0.008)`) >= .5 and slope below 28; or an ice sheet or guessed ice there (`iceShareAt` >= .5, or not mapped and S < 4 on Earth). `sampleClimate` also returns `season`. The no-climate names and 'Iceberg' stay.
- [ ] **Step 4:** Tests, commit.

### Task 6: Tree kinds, and the scatter by look

**Files:** Create `viewer/src/treeKinds.js`, `viewer/src/treeRules.js`, `viewer/tests/treeKinds.test.mjs`, `viewer/tests/treeRules.test.mjs`; modify `props.js`, `main.js` (`disposeDecor`, the two `buildWorldProps` calls); test `props.test.mjs`

**Interfaces, produces:**
- `treeKinds.js`: `KINDS: { [kind]: { height, reach, tall } }`, `kindGeometry(kind)`, `clumpGeometry(kind)` (null for kinds without one), `treeMaterial()`: all made once, shared, never disposed.
- `treeRules.js`: `canGrow({ elevUnits, metresPerUnit, lake, river, young, ice, slopeDeg }) -> boolean` (today's limits: under 5.5 real metres unless `lake > 0.05`, lake > .2, river > .26, slope > 27); `pickKind(list, r, inAmericas) -> kind | null`; `inAmericas(meta, x) -> boolean` (longitude -170 to -34 on an Earth tile or close-up, else false).
- `props.js`: `group.userData.trees: { [kind]: item[] }`, `rocks`, `treeMeshes: { [kind]: InstancedMesh }`, `rockMesh`; `buildWorldProps(worldData, vScale, opts)` also reads `worldData.look`.

| kind | height, units | shape | triangles, at most |
|---|---|---|---|
| pine, broadleaf | as today (8, 6) | today's shapes, merged | 110 |
| jungleTall | 17 | bare trunk 11, wide flat crown | 70 |
| palm | 8 | thin leaning trunk, 7 drooping leaves | 60 |
| acacia | 7 | forked trunk, flat disc crown 9 wide | 70 |
| olive | 5 | short trunk, round grey-green crown | 70 |
| cypress | 9 | one thin dark spindle | 40 |
| spruce | 10 | four narrow dark whorls | 70 |
| birch | 8 | white trunk, small light crown | 70 |
| giant | 32 | red-brown trunk 1.6 thick, narrow crown from half its height | 90 |
| cactus | 4.5 | ribbed trunk, two arms | 70 |
| scrub 1, shrub .6, fern .8, bigLeaf 1.6, stone .5 | | low clusters; not `tall` | 40 |

- [ ] **Step 1:** Failing tests: each kind's box height is within 10 % of the table, its foot at y = 0 or just below, triangles within the limit, `clumpGeometry` of the dense looks' tree kinds within 110 triangles and holding 3 to 5 crowns; the same geometry object on a second call. `canGrow` at each limit. `pickKind` follows the shares; cactus only when in the Americas. In `props.test.mjs`: with no layer or code 0 the places and kinds of the trees are exactly those of before (record the count and first ten places at 61f142f as the fixture); on flat open ground a jungle tile keeps 1.8 to 2 times `treeTries`, a savanna tile 0.08 to 0.12 times; two halves of different looks hold only their own kinds away from the border; the same seed gives the same trees; the glacier, shore and quarter-land tests stay, reading `userData.trees`; the isometric transform swaps in clumps for dense kinds and back, and keeps the instance count.
- [ ] **Step 2:** Run, see them fail. **Step 3:** Implement.
  - One merged geometry a kind with vertex colours, one `InstancedMesh` a kind and tile, only for kinds that have any. The instance colour is a light tint round white; the two old kinds keep today's crown colours.
  - By look: today's `treeTries`, kept with chance `keep`; then as many again, kept only where the look is `dense`. All draws of a try are made before a refusal by ice, as now. Look at the place's shifted cell. Density 0.3 on far tiles as now.
  - Write instance matrices straight into the array (a turn and one scale), not through `Object3D`.
  - `disposeDecor` disposes of the instanced meshes (`mesh.dispose()`) but not the shared geometry and material.
- [ ] **Step 4:** Run all tests. Time `buildWorldProps` in node on a jungle tile of 1024 cells against 61f142f, five runs each: the median is no slower. If it is, build the second half of the tries in the next frame's turn.
- [ ] **Step 5:** Commit.

### Task 7: Trees sink out of the view

**Files:** Modify `treeKinds.js`, `main.js` (render loop); test `treeKinds.test.mjs`

**Interfaces, produces:** `sinkShare(treeX, treeZ, reach, eye, me) -> 0..1`, `SINK_GLSL` (the same), `aimTrees({ on, eye, me })`, which sets the shared uniforms; `treeDepthMaterial()`, set as `customDepthMaterial` so that a sunk tree casts no shadow.

- [ ] **Step 1:** Failing tests: 1 at the explorer and 3.9 units from them on any side; 1 on the line between camera and explorer; 1 where the camera stands inside a crown; 0 beyond the explorer and at `max(4, reach + 1) + 3` from the line; between those it changes by less than .5 a unit; low kinds (`tall` false) never sink; `on: false` gives 0; GLSL agrees with JavaScript.
- [ ] **Step 2:** Run, see them fail. **Step 3:** Implement: `1 - smoothstep(r, r + 3, d)`, r = `max(4, reach + 1)`, d the distance on the ground from the segment camera to explorer, `reach` the crown's radius times the instance's scale. In the vertex shader through `onBeforeCompile` the tree shrinks to its foot by it. `aimTrees` each frame before drawing; `on` in every view but the isometric one.
- [ ] **Step 4:** Tests; in the dev server in the Amazon, third person, first person, on a horse and with the camera pulled right in, the explorer stays in sight. Commit.

### Task 8: The ring of close trees

**Files:** Create `closeTreeCells.js`, `closeTrees.js`, `viewer/tests/closeTreeCells.test.mjs`, `viewer/tests/closeTrees.test.mjs`; modify `main.js`

**Interfaces, produces:**
- `closeTreeCells.js`: `CELL = 10`, `RING = 160`, `cellItems(ci, cj, ground) -> [{ kind, x, z, y, scale, rotY, fadeAt }]`; `ground(x, z) -> { elevUnits, look, inAmericas, metresPerUnit, lake, river, young, ice, slopeDeg, snowy } | null`; y unscaled
- `closeTrees.js`: `createCloseTrees(scene, ground) -> { update({ x, z, vScale, show }), refresh(), clear(), group }`

- [ ] **Step 1:** Failing tests: a cell gives the same items twice and in any order of asking; items lie inside their cell; none where `ground` is null, snowy or refuses by `canGrow`; in a jungle 380 to 560 trees within 100 units on open flat ground, in a savanna 10 to 40, in a tundra no trees but plants; every `fadeAt` for a tree is 100 to 160 and for a plant 40 to 60. The drawer: walking 500 units away and back shows the same set; `clear()` leaves no instance at once; `refresh()` keeps the old ones until each cell is done again; `update` spends at most 4 ms (inject the clock) and does the nearest cells first; `show: false` hides it and does no work; a new `vScale` moves all without asking `ground` again.
- [ ] **Step 2:** Run, see them fail. **Step 3:** Implement.
  - A cell's random numbers come from a hash of (ci, cj). Tries a cell: 1.6 trees times `keep`, half that chance where the look is not dense; 4 plants (dense, tundra, mountain) or 1 (others). A fraction is one more try by chance.
  - An instance shrinks to nothing over the last 8 units before its `fadeAt`, in the shared material (attribute `aFade`, a large number for the scatter), so nothing pops.
  - Cells are kept by key while within `RING`; buffers are filled again from the kept cells when the set changes, one `InstancedMesh` a kind, room for 3000 grown by doubling, `frustumCulled` false.
  - In `main.js`: `ground` from the existing samplers; `show` is not isometric, not topographic, and the explorer less than 80 units over the ground; `refresh` in `rebuildChart`, `clear` in `installWorld`, `disposeWorldScene`, `swapWorld` and `teleportTo`.
- [ ] **Step 4:** Tests; the Amazon, the redwood coast and Siberia on foot, riding and gliding. Commit.

### Task 9: Measure, and the picture sheet

**Files:** Modify `docs/` only where a page names the old trees; harness and pictures stay in the scratch folder.

- [ ] **Step 1:** Pauses, as in terragrok-bjt (Finland, Hubbard, Amazon, polar crossing; the build of 61f142f beside this one): no worst pause longer than the old build's by more than the runs differ among themselves.
- [ ] **Step 2:** Frame rate in the Amazon at the ground, isometric and gliding: 60 or more. If not, lower the ring's tries, then the dense looks' second half, and say so.
- [ ] **Step 3:** Two real places for each look from the fixture: the name shown is right, on foot and isometric; a border between two looks; the seam of two tiles; generated world, a composed demo world, `archipelago` (no climate, as before), a close-up; Jakobshavn, Hubbard and a salt flat as before.
- [ ] **Step 4:** The sheet: each look at one real place, on foot and isometric, today (live site) beside new. Tune colours, shares and shapes in the table; the 71 places stay right. The user judges it before any release.
- [ ] **Step 5:** All tests, `npm run build`, commit, push. No deploy without the user's word.
