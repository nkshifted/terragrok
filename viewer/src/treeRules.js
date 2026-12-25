// Where a tree can stand, and which kind it is: one set of rules for the scatter over a tile (props.js)
// and the ring of close trees. Pure: no three.js, no DOM.
import { frameOf } from './earthFrame.js';
import { closeupLatLon } from './earthGrid.js';

const SHORE_M = 5.5; // real metres: no trees below this (a beach), unless it is a lake's dry shore
/** The same for low plants, for canGrow(). */
export const PLANT_SHORE_M = 1;
/** The same for all that grows in a marsh or a mangrove, which go down to the water: the lowest of all. */
export const LOW_SHORE_M = 0.5;
const STEEPEST_DEG = 27;

/**
 * Whether the ground lets a tree stand. `lake` and `river` are the masks, 0..1; `young` is fresh lava, a
 * salt flat or a hot spring's crust; `ice` is a mapped glacier. `shoreM` is the look's, where it has its own.
 */
export function canGrow({ elevUnits, metresPerUnit, lake, river, young, ice, slopeDeg }, shoreM = SHORE_M) {
  // (lake above 0.05 and no lake: dry ground below sea level, which is not a shore)
  if (elevUnits < shoreM / metresPerUnit && lake <= 0.05) return false;
  return lake <= 0.2 && river <= 0.26 && !young && !ice && slopeDeg <= STEEPEST_DEG;
}

/** Whether the rock map's first three channels say that nothing has had time to grow: fresh lava, a salt
 *  flat or a hot spring's crust, each written above the cap of its channel. */
export function isYoung(r, g, b) {
  return r > 214 || g > 214 || b > 214;
}

/** The kind at r (0..1) of a look's [kind, share] list, or null if it has none. No cactus outside the Americas. */
export function pickKind(list, r, inAmericas) {
  // (plain loops: this runs for tens of thousands of trees at a time)
  let left = 0;
  for (let i = 0; i < list.length; i++) if (inAmericas || list[i][0] !== 'cactus') left += list[i][1];
  left *= r;
  let last = null;
  for (let i = 0; i < list.length; i++) {
    if (list[i][0] === 'cactus' && !inAmericas) continue;
    last = list[i][0];
    left -= list[i][1];
    if (left < 0) break;
  }
  return last;
}

/** Whether x of a tile of the Earth, or of a close-up, is in the Americas, by its longitude. */
export function inAmericas(meta, x) {
  const c = meta.closeup;
  const place = c ? closeupLatLon({ lat: c.latDeg, lon: c.lonDeg, km: c.km }, x, 0) : frameOf(meta)?.toLatLon(x, 0);
  return Boolean(place) && place.lon >= -170 && place.lon <= -34;
}
