/**
 * The addresses of the two pages: the ground and the map. Every link the code builds starts from
 * these, so whoever runs the pages under other addresses changes them here. Pure: runs under node.
 */
export const pages = { ground: '/index.html', map: '/planet.html' };

/** Replaces both addresses, each a path from the root. */
export function setPages({ ground, map }) {
  for (const path of [ground, map]) {
    if (typeof path !== 'string' || !path.startsWith('/')) throw new Error(`not a page path: ${path}`);
  }
  Object.assign(pages, { ground, map });
}
