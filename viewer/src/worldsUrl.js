// The one address every /worlds/ file is fetched from. Builds that host the tiles elsewhere
// (Cloudflare R2) set VITE_WORLDS_BASE; unset, files come from the same origin's /worlds.
export const WORLDS_BASE = import.meta.env?.VITE_WORLDS_BASE || '/worlds';

/** `name` is the path under the worlds folder, used as given (callers encode ids themselves). */
export function worldsUrl(name, base = WORLDS_BASE) {
  return `${base.replace(/\/+$/, '')}/${name}`;
}
