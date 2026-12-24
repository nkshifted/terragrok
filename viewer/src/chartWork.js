// What a move to other tiles leaves to do, and how much of it to do in a frame. No three.js or DOM
// here: main.js does the work itself.

/** Do two windows (tileStream.getWindow()) hold the same tiles, so that they stitch to the same atlas? */
export function sameWindow(a, b) {
  if (!a || !b || a.centerQi !== b.centerQi || a.centerQj !== b.centerQj || a.tiles.size !== b.tiles.size) return false;
  for (const [key, e] of a.tiles) if (b.tiles.get(key)?.version !== e.version) return false;
  return true;
}

/**
 * What a window tile's rivers, lakes and props were built for: they are out of date when this changes.
 * The neighbours count because they move the tile's seams.
 * @param {Map<string, {qi: number, qj: number, version: number}>} tiles  the window's, by "qi,qj"
 * @param {boolean} raised  was the ice raised? The same tiles are plain if the worker failed
 */
export function decorSignature(tiles, e, raised) {
  let sig = raised ? 'raised' : '';
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) sig += `|${tiles.get(`${e.qi + di},${e.qj + dj}`)?.version ?? '-'}`;
  }
  return sig;
}

/** The tiles in order of their centres' distance from a place in the world. */
export function nearestFirst(tiles, { x, z }, span) {
  const away = (e) => Math.hypot(e.qi * span - x, e.qj * span - z);
  return [...tiles].sort((a, b) => away(a) - away(b));
}

/**
 * Do jobs in turn until `ms` have passed, but always `least` of them, however long they take.
 * @returns {number} how many were done
 */
export function buildWithin(jobs, build, ms, { least = 1, now = () => performance.now() } = {}) {
  const until = now() + ms;
  let done = 0;
  while (done < jobs.length && (done < least || now() < until)) build(jobs[done++]);
  return done;
}
