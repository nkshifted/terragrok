import { generationPath, TILE_GENERATION } from './earth/version.js';

// The one address every /worlds/ file is fetched from. Builds that host the tiles elsewhere
// (Cloudflare R2) set VITE_WORLDS_BASE; unset, files come from the same origin's /worlds.
export const WORLDS_BASE = import.meta.env?.VITE_WORLDS_BASE || '/worlds';

/**
 * `name` is the path under the worlds folder, used as given (callers encode ids themselves).
 * `generation` is the tile generation: from 2 on, a folder of its own under `base`.
 */
export function worldsUrl(name, base = WORLDS_BASE, generation = TILE_GENERATION) {
  return `${base.replace(/\/+$/, '')}/${generationPath(generation)}${name}`;
}
