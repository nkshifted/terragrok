// The Earth's release number; docs/earth-changes.md says what each one changed.
export const EARTH_VERSION = '1.0.0';

// The tile generation this Earth reads: a folder in the tiles' bucket. Raised only for a change to the
// files that deployed code would misread or show wrongly (AGENTS.md, "Tile generations").
export const TILE_GENERATION = 1;

/** The folder of generation `n` under the worlds folder. Generation 1 is the root itself. */
export function generationPath(n) {
  return n > 1 ? `g${n}/` : '';
}
