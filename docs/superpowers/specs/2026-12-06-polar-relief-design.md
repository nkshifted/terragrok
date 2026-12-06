# Polar relief: ice-sheet mountains at true shape (terragrok-r5g)

## Why

Antarctica looks flat in the explorer, though its tiles hold mountains up to about 4,200 m.
Every Earth tile is 4,800 world m across and every height is multiplied by `V_SCALE = 0.03`,
but a Mercator tile covers less real ground towards the poles. Relief is therefore drawn
3.13 × cos(latitude) times its true steepness: about 2.2× in the Alps, 1× at 70°, and 0.33×
at 84°S, a third as steep as reality.

Near the poles a tile pixel is small (about 25 m at 84°S, against 170 m in the Alps), so these
tiles hold close-up detail. They should get the close-ups' boost: `VERTICAL_EXAGGERATION = 1.5`
in `earth_closeup.py`.

The same bead covers a defect seen at 84.2°S 166°E (`earth_x76_y77`): the ice rises in square
terraces about 500 m across, BedMachine Antarctica's pixel size, ringed by dark moraine lines
around the bare rock. Both changes need a re-bake of the same tiles, so they ship together.

## Goals

- Greenland and Antarctica (the ground BedMachine covers) are drawn at 1.5× true steepness up to
  about 81°, easing to about true near the pole (the cap below). No height reaches the height
  file's ceiling.
- Mountains there rise smoothly, with no terraces at the BedMachine pixel edges.
- The explorer's elevation readout still shows true metres.
- Tile edges still agree to within 1 m (apart from the river-carving pairs in terragrok-bmd).

## Non-goals

- Heights anywhere else on Earth (the user's call: only the ice sheets).
- Close-ups, generated planets and demo worlds: unchanged.
- The overview map: it is 2D and keeps its current shading.

## Approaches

1. **Per-pixel factor from latitude and coverage (chosen).** Each pixel's real height is
   multiplied by `k_eff = 1 + (k(lat) − 1) × clip(2 × cover − 1, 0, 1)`, where
   `k(lat) = clip(1.5 / (3.13 × cos lat), 1, 3)` and `cover` is BedMachine's coverage there, 0..1. It depends only on position, so neighbouring
   tiles agree. Coverage fades over about two cells, and it fades into land BedMachine leaves
   out (Ellesmere, beside Greenland's covered sea), where the source's heights stay: land with
   cover below 0.5 is that land, so it gets a factor of exactly 1 (the final review measured
   factors up to 2.1 along that coast with a plain `cover` weight).
2. **One factor per tile.** Simpler, but neighbouring tiles at different latitudes would step
   at their shared edge. Rejected.
3. **A different factor in the explorer only.** It would leave the bake's slope limit and river
   carving working on flat ground, and every height reader in the explorer would need the factor.
   Rejected.

`k` is 1 below about 61.4°, 1.40 at 70°, 2.40 at Vinson (78.5°S), and reaches the cap of 3 at
80.8°. **The cap is forced by the height file:** Earth tiles store heights from −64 to +448 world
m (`tile_pack.HEIGHT_OFFSET`, `HEIGHT_STEP`), the same for every tile. Uncapped, `k` would be 4.6
at 84°S and the Transantarctic Mountains (Mt Kirkpatrick, 4,528 m, 84.3°S) would come out near
620 world m, clipped flat. Capped at 3, the highest ground lands near 407 m, and beyond 80.8°
relief eases from 1.5× to about true (0.98× at 84°).

## The design

- **Bake:** apply `k_eff` to real metres on land before they become world heights, and before
  `_relax_angle_of_repose`, so the 72° limit judges the steepness that is drawn. The sea floor is
  unchanged.
- **Lakes:** `real_lakes` turns lake levels and depths from real metres with `v_scale`. It must
  use the same per-pixel factor, or ice-free lakes (Antarctica's Dry Valleys, Greenland's coast)
  would float off their ground.
- **Explorer:** the elevation readout (`main.js`, `metresPerUnit` near line 2409) divides by the
  same `k_eff`, worked out from the explorer's latitude and whether the climate alpha there is
  covered (alpha below 255).
- **Tile metadata:** each tile records the formula's constants, so the explorer and any later
  tool use the same numbers as the bake.
- **Terraces:** find the cause first (sampling of `earth_ice.sample_grid`, or the ice/rock blend
  in `apply_ice` and the moraine drawing), fix it at the source, and check at `earth_x76_y77`.
- **Version:** `BAKE_VERSION` 8 → 9. `--upgrade` re-bakes the tiles whose padded ground touches
  BedMachine coverage (the bake-8 set), and marks the rest.

## Left to the builder

- Where exactly the factor lives (a helper next to `apply_ice` is the natural place).
- How the explorer gets `cover` at the readout point: from the climate texture it already samples,
  or from a value in the tile metadata.
- The terrace fix itself, once the cause is known.
