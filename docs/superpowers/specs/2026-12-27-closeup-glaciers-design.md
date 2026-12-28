# Mapped glaciers in close-ups (terragrok-9g0)

Approved by the user, 2026-12-27, with the upload of the outlines, the four remade close-ups and the site.

**Why:** close-ups guess ice from summer warmth. Measured against the inventory (RGI 7.0) the guess misses
139 of 371 km² around the Matterhorn, mostly valley tongues, and draws 764 km² of ice at Everest where none
is mapped. The map has drawn mapped glaciers since bake 18 (2026-12-23-mountain-glaciers-design.md).

**What**
- A close-up shows the map's glaciers. High cold ground off them stays white, as snow, by the map's rule.
- No river or trees on the ice; a river from under a glacier starts at its edge.
- Close-ups made before keep the guess until they are made again. Matterhorn, Everest, Kilimanjaro and
  Mt. Ranier are remade. Walls where glaciers end in lakes are terragrok-slm.

**Approaches:** build the ice in when a close-up is baked (chosen: as the map's tiles, rivers right too), or
lay it on when one is opened (old ones gain it at once, but their rivers cross the ice).

**How** (builder's calls)
- Pieces: the shares earth_glaciers.py builds (3 arc-second cells, 1 degree blocks), one gzip a block, under
  closeup_pieces/ice/glaciers/, listed as `glaciers` in index7.json. About 37 MB, 2,093 files.
- Both bakes (earth_closeup.py, closeupBake/) read the lattice alike to the bit, by column and row of the
  Mercator window. Land, real lakes and BedMachine win over it, as on the map's tiles.
- Files: `<id>.ice.u8z` at 1024 a side in the tiles' codes (iceLayer.js), `iceSize` in the JSON when there
  is one, and `mappedIce: true` whenever the outlines were asked, so a close-up without glaciers has none.
- Rivers: a reach that ends on ice is not started; one that begins on ice and leaves it starts at the
  edge; none is fed in on ice. After the solve, beds, water and river lines on the ice are taken back.
- Without `glaciers` in the index the browser bakes as before.
