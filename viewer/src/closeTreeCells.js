// The trees and plants close to the explorer, cell by cell: what a cell of ground grows follows from its
// place alone, so walking away and back finds the same ones. closeTrees.js draws them. Pure: no
// three.js, no DOM.
import { LOOKS } from './landLooks.js';
import { canGrow, pickKind, PLANT_SHORE_M, tideKind } from './treeRules.js';

/** A cell's side, and how far from the explorer the furthest trees stand. */
export const CELL = 10;
export const RING = 480;
/** Plants are seen to here at most. */
export const PLANT_RING = 120;
// The nearest that any of them goes
const RING_WHOLE = 250;
const PLANT_RING_WHOLE = 80;

const TREE_TRIES = 1.6; // a cell
const PLANT_TRIES = 4; // of which only the first counts where low plants are few

// This high over the ground all of it has faded: each tree goes by its own distance, up and down too
// (treeKinds.js). The rest is for a hill near by, whose trees are closer than the ground below
const IDLE_ABOVE = RING * 1.25;

/** Is the ring drawn, in a view and at the explorer's height above the ground? Its size never follows
 *  the height: over hills a glider's changes all the time, and the forest would rise and sink with it. */
export function ringShown({ isometric, topographic, height }) {
  return !isometric && !topographic && height < IDLE_ABOVE;
}

/** Numbers from 0 to 1, the same row of them for the same cell and `salt`. */
export function cellRandom(ci, cj, salt = 0) {
  let s = Math.imul(ci, 374761393) ^ Math.imul(cj, 668265263) ^ Math.imul(salt, 1274126177);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The trees, then the plants, of cell (ci, cj), which begins at x = ci * CELL, z = cj * CELL.
 * `ground(x, z, isTree)` gives what canGrow() reads, and { look, inAmericas, snowy, coldRock }, or null where
 * nothing grows; in a look with a tide also { wetAt, nipa }, for tideKind();
 * moisture and hNorm, for the tints, are passed on. y is the ground's, before the vertical scale. An item
 * is gone at `fadeAt` units from the explorer: 250 to 480 for a tree, 80 to 120 for a plant.
 */
export function cellItems(ci, cj, ground) {
  const rand = cellRandom(ci, cj);
  const items = [];
  // Each try makes the same draws, kept or not, so that the ground at one never moves another
  const grow = (isTree, first) => {
    const x = (ci + rand()) * CELL;
    const z = (cj + rand()) * CELL;
    const chance = rand();
    const which = rand();
    const scale = 0.72 + rand() * 0.78;
    const rotY = rand() * Math.PI * 2;
    const far = rand();

    const here = ground(x, z, isTree);
    const look = here && LOOKS[here.look];
    if (!look || here.snowy) return;
    const tidal = isTree && look.tide && here.wetAt;
    if (isTree) {
      if (chance >= look.keep * (look.dense ? 1 : 0.5) || (!tidal && !canGrow(here, look.shoreM))) return;
    } else if (!(first || look.dense || !look.trees.length) || !canGrow(here, look.shoreM ?? PLANT_SHORE_M)) return;
    const trees = here.inAmericas && look.treesAmericas ? look.treesAmericas : look.trees;
    const kind = tidal
      ? tideKind(look, here, { chance, which, x, z, wetAt: here.wetAt, nipa: here.nipa })
      : pickKind(isTree ? trees : look.plants, which, here.inAmericas);
    // Cold rock keeps its stones
    if (!kind || (here.coldRock && kind !== 'stone')) return;
    const fadeAt = isTree ? RING_WHOLE + far * (RING - RING_WHOLE) : PLANT_RING_WHOLE + far * (PLANT_RING - PLANT_RING_WHOLE);
    items.push({ kind, x, z, y: here.elevUnits, scale, rotY, fadeAt, moisture: here.moisture, hNorm: here.hNorm });
  };
  const trees = Math.floor(TREE_TRIES + rand());
  for (let i = 0; i < trees; i++) grow(true);
  for (let i = 0; i < PLANT_TRIES; i++) grow(false, i === 0);
  return items;
}
