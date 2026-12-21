// What the explorer (index.html) offers in each app mode (see appMode.js).

/** An Earth tile (Mercator or polar) or an Earth close-up: the only worlds modes earth and closeups open. */
export const EARTH_WORLD_ID = /^earth_((?:[ns]_)?x\d+_y\d+|closeup_[a-z0-9_]+)$/;

/**
 * The worlds listed at start-up. In earth and closeups nothing is: Earth tiles and close-ups
 * are added when opened. In full, the demo worlds plus the synthesized ones (streamed tiles and
 * ghosts belong to their home world, so they are left out).
 */
export function worldsForMode(baseCatalog, synthesizedCatalog, appMode) {
  if (!appMode.has('planets')) return [];
  const seenIds = new Set(baseCatalog.map((w) => w.id));
  return [...baseCatalog, ...synthesizedCatalog.filter((w) => !seenIds.has(w.id) && !w.tileOrigin)];
}

/**
 * Which world the explorer opens, or { landing: true } to send the visitor to the landing page.
 * `catalog` is the world list after the requested Earth world (if its files exist) was added.
 */
export function startWorld(reqWorld, catalog, appMode) {
  const listed = Boolean(reqWorld) && catalog.some((w) => w.id === reqWorld);
  if (!appMode.has('planets')) {
    return listed && EARTH_WORLD_ID.test(reqWorld) ? { worldId: reqWorld } : { landing: true };
  }
  return { worldId: listed ? reqWorld : catalog[0].id };
}
