# terragrok Godot spike

An experiment: one finished terragrok tile rendered in Godot 4, to judge what moving the
explorer from three.js to Godot would cost. Nothing in `viewer/` or `experiments/` depends on it.

It renders the tracked demo world `tectonic_td30m` (4800 m, 1024 x 1024 samples, 9 lakes)
straight from `../viewer/public/worlds/` — no model, no synthesis server, no asset import.

## Run

Needs Godot 4.4 or newer (written and tested on 4.7.2, Apple Silicon, Metal).

```bash
godot --path godot-spike
```

Another demo world: `godot --path godot-spike -- --world=terrain_diffusion`

| Key | Action |
| --- | --- |
| Right mouse drag | look |
| W A S D, Q / E | move, down / up |
| Shift, mouse wheel | fast, change speed |
| Tab | switch look: **ported** (original shader lighting) / **native** (Godot lighting) |
| F | switch fog: diorama (light) / walking (full) |
| 1 2 3 | preset views that mirror the explorer's cameras |
| P | save a screenshot to `shots/` |

Screenshots of every preset in both looks, then a frame-rate benchmark with vsync off:

```bash
godot --path godot-spike -- --shots="$PWD/godot-spike/shots" --size=2048x1536
```

## What is in here

- `main.gd` — loads the rasters, builds terrain, sea, lakes, sun and sky, preset views, benchmark.
- `fly_camera.gd` — free-fly camera.
- `shaders/terrain_body.gdshaderinc` — port of `createTerrainMaterial` (`viewer/src/terrainShader.js`).
- `shaders/lake_body.gdshaderinc` — port of the lake material in `buildLakeSystem` (`viewer/src/rivers.js`).
- `shaders/ocean_body.gdshaderinc`, `sky_ported.gdshader` — ports of the sea plane and sky dome.
- `*_ported.gdshader` / `*_native.gdshader` — two-line wrappers that pick the look.

## Ported

- Terrain: climate-driven biome colour, rock strata and triplanar rock normals, scree, snow and
  glacier, wet banks, lakebeds, cavity AO, ray-marched mountain shadows, cloud shadows, valley
  mist and aerial fog.
- Lakes: the flat padded sheet per lake with rim fade, depth colour, foam, ripples, Fresnel, glint.
- Sea plane and sky dome.

## Left out

- Style modes 1 (faceted) and 2 (topographic); only the high-detail mode is ported.
- The geometry clipmap: the terrain is one full-resolution grid (2 million triangles), no LOD.
- Vertical-scale slider, sun slider (sun is fixed at the explorer's start-up 26 degrees).
- `.rock.u8`: no tracked demo world has one and the committed shader does not read one.
- River ribbons, grass, props, character, vehicles, tile streaming, all UI.
