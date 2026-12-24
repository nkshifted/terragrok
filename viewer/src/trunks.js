// Trunks are solid to one on foot: they stop, or slide round. Pure: no three.js, no DOM.

/** Half the explorer's width. */
export const BODY = 0.6;
const SLIM = 0.1; // half their width where they squeeze between two trunks
/** A step looks at the trunks this near: more than the longest step, off a diving glider in a slow
 *  frame, and the thickest trunk with a body beside it. */
export const TRUNK_REACH = 10;

const STRIDE = 0.4; // a long step is taken in parts, so as not to pass through a thin trunk

/**
 * Where a step from (x, z) to (nx, nz) ends among `trunks`, each { x, z, r }. One who is in a trunk
 * already, set down there or off a horse, may walk out of it, but no deeper in.
 */
export function walkPast(x, z, nx, nz, trunks) {
  if (!trunks.length) return { x: nx, z: nz };
  const parts = Math.max(1, Math.ceil(Math.hypot(nx - x, nz - z) / STRIDE));
  const [dx, dz] = [(nx - x) / parts, (nz - z) / parts];
  let at = { x, z };
  let turned = false;
  for (let i = 0; i < parts; i++) {
    const to = { x: at.x + dx, z: at.z + dz };
    const held = trunks.filter((t) => Math.hypot(to.x - t.x, to.z - t.z) < t.r + BODY);
    let next = beside(at, to, trunks, BODY);
    // Caught between two: through, if there is any gap at all
    if (held.length > 1 && headway(at, next, dx, dz) < 0.2) next = beside(at, to, trunks, SLIM) ?? next;
    if (next !== to) turned = true;
    if (!next) break;
    at = next;
  }
  return turned ? at : { x: nx, z: nz };
}

/** What part of the step (dx, dz) a move makes good. */
const headway = (from, to, dx, dz) => (to ? ((to.x - from.x) * dx + (to.z - from.z) * dz) / (dx * dx + dz * dz || 1) : 0);

/** `to`, moved out to the side of any trunk it is in; null if there is no room there. */
function beside(from, to, trunks, body) {
  let at = to;
  for (let pass = 0; pass < 3; pass++) {
    let free = true;
    for (const t of trunks) {
      const room = Math.min(t.r + body, Math.hypot(from.x - t.x, from.z - t.z));
      const d = Math.hypot(at.x - t.x, at.z - t.z);
      if (d >= room - 1e-6) continue;
      free = false;
      const [ux, uz] = d > 1e-6 ? [(at.x - t.x) / d, (at.z - t.z) / d] : [(from.x - t.x) / room, (from.z - t.z) / room];
      at = { x: t.x + ux * room, z: t.z + uz * room };
    }
    if (free) return at;
  }
  return null;
}
