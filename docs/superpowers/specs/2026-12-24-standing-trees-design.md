# Trees that stand: design and plan

Bead terragrok-y3b. Approved 2026-12-24. Follows [the land looks](2026-12-23-land-looks-design.md), and
replaces its "Seeing the explorer" and the ring's distances.

## Why

In a forest one wants to walk up to a tall tree and stand under its canopy. The land looks sank every tree
within 4 units of the explorer, and those before the camera, so no tree could be reached. And the thick
forest ended 100 to 160 units off, each tree growing within 8 units, so trees popped up ahead.

## What

1. **Trees never sink.** They stand wherever the explorer goes.
2. **A see-through window.** What of a tree lies between the camera and the explorer is not drawn: a cone
   from the camera to a circle round the explorer, soft at its edge, and a small space about the camera.
   The rest of the tree stays, and its whole shadow. Low plants are left alone. Off in first person, in
   the isometric view and on the minimap.
3. **Solid trunks on foot.** One stops at a trunk, or slides round it. Only trees that are drawn count, and
   one who stands in a trunk already (set down there, or got off a horse) can walk out. Riders pass through.
4. **A wider ring.** Trees: whole to 250 units, gone by 480 (were 100 and 160). Plants: 80 to 120 (40 to
   60). A thing grows over the last 30 % of its distance, not 8 units (15 % at first).
5. **The same forest from the air** (terragrok-5wx). A tree fades by its own distance, up and down too. The
   ring used to shrink between 40 and 80 units above the ground, where a glider flies: over hills the whole
   forest rose and sank all the time.

## Limits

60 frames a second in the Amazon; `update` of the ring within 4 ms; no longer pause at a tile's edge than
before. Places, kinds and sizes of trees do not change. No setting for it. The user sees pictures before a release.

## Approaches

- **A window** (chosen). Keeps canopy and trunks; costs a test a pixel.
- A smaller clearing: trees would still vanish as one reaches them.
- The camera in front of what is in the way: in thick forest it would jump all the time.

## Steps

- [x] `treeKinds.js`: `windowShare(p, eye, me)` and its GLSL, in the colour material only; `aimWindow`,
      `openWindow`; `aTall` in place of `aCrown`; `fadeShare` over 15 %. Tests: the explorer is seen past any
      tree; beside, behind and above them nothing goes; GLSL and JavaScript agree; shadows are whole.
- [x] `trunks.js`: `walkPast(from, to, trunks)`, pure; `KINDS[kind].trunk`; trunks near a place from
      `props.js` and `closeTrees.js`; `footStep` uses them. Tests: head on stops, off centre slides, no
      tunnelling at a sprint, out of a trunk but not deeper, two trunks close together, over a top.
- [x] `closeTreeCells.js`: the distances. Measure frames, `update`, pauses.
- [x] Pictures; all tests; one review of the whole; README where it is no longer true.
