/**
 * Where waves break: beside the sea and large lakes that lie at sea level, not beside rivers.
 *
 * The sea is one sheet over the whole map, and its swell stands higher than a delta's plains do. So
 * the shader has to be told which water is wide enough to have surf. Pure JS: runs under node.
 */
import { NOT_SEA_MASK, SEA_DEPTH } from './vehiclePhysics.js';

/** Cells of the surf raster along one tile: 75 world units each, 2.4 km on the Earth map. */
export const SURF_CELLS = 64;
/** River mask (0 to 1) above which water is a river's channel. Its reedy margins are about 0.16. */
export const RIVER_CHANNEL = 0.1;
const SAMPLES = 4; // a cell is looked at in 4 x 4 places

/**
 * A raster of `cells` x `cells`: 255 in and right beside cells that are open water all over, else 0.
 * @param {Float32Array} heights  size x size
 * @param {Uint8Array} masks  size x size x 4: river, lake (and "not sea"), and two others
 */
export function surfRaster(heights, masks, size, cells) {
  const out = new Uint8Array(cells * cells);
  const step = size / (cells * SAMPLES);
  const riverMax = RIVER_CHANNEL * 255;
  const lakeMax = NOT_SEA_MASK * 255;
  const isOpen = (r, c) => {
    for (let a = 0; a < SAMPLES; a++) {
      const row = Math.floor((r * SAMPLES + a + 0.5) * step) * size;
      for (let b = 0; b < SAMPLES; b++) {
        const i = row + Math.floor((c * SAMPLES + b + 0.5) * step);
        if (heights[i] >= SEA_DEPTH || masks[i * 4] > riverMax || masks[i * 4 + 1] > lakeMax) return false;
      }
    }
    return true;
  };
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      if (!isOpen(r, c)) continue;
      for (let y = Math.max(0, r - 1); y <= Math.min(cells - 1, r + 1); y++) {
        out.fill(255, y * cells + Math.max(0, c - 1), y * cells + Math.min(cells - 1, c + 1) + 1);
      }
    }
  }
  return out;
}
