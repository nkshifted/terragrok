// The ice mapped on a tile (<id>.ice.u8z, written by experiments/earth_bake.py ice_codes): one byte
// a cell, rows from the north as the heights' are. 0 = not mapped: the climate decides, as before
// there was a map. 1 to 255 = mapped, the share of ice being (code - 1) / 254, so 1 is "mapped, no
// ice". A layer is {data, n}: n x n codes, or n = 1 where one code holds for the whole tile.
// Where the climate's alpha says BedMachine covers a point, the alpha decides (iceShading.js).
// Pure: no three.js, no DOM.
import { iceCoverFromAlpha } from './iceShading.js';

/** The first bake that maps glaciers: a tile of it without an ice file has none. */
export const MAPPED_ICE_BAKE = 18;

const NOT_MAPPED = 0;
const NO_ICE = 1;
const HALF_ICE = 128;

/** A layer with one code for the whole tile. */
export function oneCellIce(code) {
  return { data: Uint8Array.of(code), n: 1 };
}

/**
 * A tile's ice layer. A close-up baked with the glacier outlines says so (`mappedIce`).
 * @param {object} meta  the tile's JSON
 * @param {Uint8Array | null} codes  its ice file, from loadTileRasters
 */
export function tileIce(meta, codes) {
  if (meta.iceSize && codes) return { data: codes, n: meta.iceSize };
  const iceFree = (meta.earth?.bake >= MAPPED_ICE_BAKE || meta.mappedIce) && !meta.iceSize;
  return oneCellIce(iceFree ? NO_ICE : NOT_MAPPED);
}

/** Is there a map of this tile's ice? The bake never writes a 0, so a whole file is mapped. */
export function isMapped({ data, n }) {
  return n > 1 || data[0] !== NOT_MAPPED;
}

/** The nearest cell's code at (u, v), 0..1 across a tile from its west edge and its north edge. */
export function iceCodeAt({ data, n }, u, v) {
  return data[Math.round(v * (n - 1)) * n + Math.round(u * (n - 1))];
}

/** Share of ice 0..1 from a code, or null where it is not mapped. */
export function iceShareOfCode(code) {
  return code === NOT_MAPPED ? null : (code - 1) / 254;
}

/** Share of ice 0..1 from a code and the climate's alpha; null where neither knows. */
export function iceShareAt(code, alpha) {
  return iceCoverFromAlpha(alpha) ?? iceShareOfCode(code);
}

/** Is a cell at least half ice, and none of BedMachine's ice sheets? */
export function isMountainIce(code, alpha) {
  return code >= HALF_ICE && iceCoverFromAlpha(alpha) === null;
}

/** A layer averaged down to farN x farN cells; a layer no finer than that is given back as it is. */
export function farIce(ice, farN) {
  const { data, n } = ice;
  if (n <= farN) return ice;
  const f = n / farN;
  const out = new Uint8Array(farN * farN);
  for (let r = 0; r < farN; r++) {
    for (let c = 0; c < farN; c++) {
      let sum = 0;
      for (let dr = 0; dr < f; dr++) {
        const row = (r * f + dr) * n + c * f;
        for (let dc = 0; dc < f; dc++) sum += data[row + dc];
      }
      out[r * farN + c] = Math.round(sum / (f * f));
    }
  }
  return { data: out, n: farN };
}
