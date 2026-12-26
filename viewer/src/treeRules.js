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
export function canGrow(ground, shoreM = SHORE_M) {
  return !isWet(ground, shoreM) && !ground.young && !ground.ice && ground.slopeDeg <= STEEPEST_DEG;
}

/** Whether a place is water, or shore lower than `shoreM`. */
export function isWet({ elevUnits, metresPerUnit, lake, river }, shoreM = LOW_SHORE_M) {
  // (lake above 0.05 and no lake: dry ground below sea level, which is not a shore)
  return (elevUnits < shoreM / metresPerUnit && lake <= 0.05) || lake > 0.2 || river > 0.26;
}

// ---------- The tide: looks whose trees go into the water (landLooks.js, `tide`) ----------

const DEEPEST = 0.8; // units, as drawn: a mangrove's roots are 2 high
const RIVER_EDGE = 0.42; // the river mask where one begins to wade (main.js)

/** Whether a wet place is sea, or a river's edge, that the roots of a mangrove reach out of. */
export function inShallows(ground) {
  return isWet(ground) && ground.elevUnits > -DEEPEST && ground.lake <= 0.05 && ground.river <= RIVER_EDGE;
}

// By distance and not by depth: the wide channels of a delta are shallow all over, and would fill up
const NEAR = 3.5; // units from land
const OFF = 7;
const BANK = 4; // from water
const OPEN = 14; // no tree with the far bank nearer than this: boats and swimmers keep the middle
const CHANNEL = 60; // water with land across it nearer than this is no open coast
const WAYS = Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)]);

/**
 * Where (x, z) is by the water: { where, channel }. `where` is 'near' or 'off' in the water, by how far
 * land is, and 'bank' or 'inland' on land; null in the water where no tree stands. `channel`: there is
 * land across the water. `wetAt(x, z)` says whether a place is wet.
 */
export function tideAt(x, z, wetAt) {
  const wet = (way, d) => wetAt(x + WAYS[way][0] * d, z + WAYS[way][1] * d);
  const landWithin = (way, d, parts) => {
    for (let k = 1; k <= parts; k++) if (!wet(way, (d * k) / parts)) return true;
    return false;
  };
  if (!wetAt(x, z)) {
    const ways = WAYS.map((_, i) => i).filter((i) => wet(i, BANK));
    // (from 15 units: the water begins within 4)
    return { where: ways.length ? 'bank' : 'inland', channel: ways.some((i) => landWithin(i, CHANNEL, 4)) };
  }
  let where = null;
  const across = []; // the ways that lead off from land
  for (let i = 0; i < WAYS.length; i++) {
    const near = !wet(i, NEAR);
    if (!near && wet(i, OFF)) continue;
    if (near) where = 'near';
    else where ??= 'off';
    across.push((i + 4) % 8);
  }
  if (!where || across.some((i) => landWithin(i, OPEN, 3))) return null;
  return { where, channel: across.some((i) => landWithin(i, CHANNEL, 4)) };
}

const OFF_SHARE = 0.5; // of the trees near land, how many there are further out

/**
 * The tree at (x, z) of a look with a tide, or null for none. `ground` is canGrow()'s; `chance` and
 * `which`, 0..1, are the try's own; `nipa` says whether nipa palms are native there.
 */
export function tideKind(look, ground, { chance, which, x, z, wetAt, nipa }) {
  if (!canGrow({ ...ground, elevUnits: Infinity, lake: 0, river: 0 })) return null; // for all but the water
  if (isWet(ground) && !inShallows(ground)) return null;
  const at = tideAt(x, z, wetAt);
  if (!at || (at.where === 'off' && chance >= look.keep * OFF_SHARE)) return null;
  const list = { bank: look.tide.bank, near: look.tide.near, off: look.tide.off, inland: look.trees }[at.where];
  return pickKind(list, which, false, nipa && at.channel);
}

/** Whether the rock map's first three channels say that nothing has had time to grow: fresh lava, a salt
 *  flat or a hot spring's crust, each written above the cap of its channel. */
export function isYoung(r, g, b) {
  return r > 214 || g > 214 || b > 214;
}

/** The kind at r (0..1) of a look's [kind, share] list, or null if it has none. No cactus outside the
 *  Americas, and no nipa palm but where `nipa` says that it grows (inNipaRange). */
export function pickKind(list, r, inAmericas, nipa = false) {
  const no = (kind) => (kind === 'cactus' && !inAmericas) || (kind === 'nipa' && !nipa);
  // (plain loops: this runs for tens of thousands of trees at a time)
  let left = 0;
  for (let i = 0; i < list.length; i++) if (!no(list[i][0])) left += list[i][1];
  left *= r;
  let last = null;
  for (let i = 0; i < list.length; i++) {
    if (no(list[i][0])) continue;
    last = list[i][0];
    left -= list[i][1];
    if (left < 0) break;
  }
  return last;
}

/** Whether x of a tile of the Earth, or of a close-up, is in the Americas, by its longitude. */
export function inAmericas(meta, x) {
  const place = placeOf(meta, x, 0);
  return Boolean(place) && place.lon >= -170 && place.lon <= -34;
}

/** Whether nipa palms are native at (x, z): from Sri Lanka and the Ganges to the west Pacific. Those of
 *  West Africa and the Americas were brought there, and the maps show the world without people. */
export function inNipaRange(meta, x, z) {
  const place = placeOf(meta, x, z);
  return Boolean(place) && place.lon >= 79.5 && place.lon <= 168 && place.lat >= -20 && place.lat <= 27;
}

function placeOf(meta, x, z) {
  const c = meta.closeup;
  return c ? closeupLatLon({ lat: c.latDeg, lon: c.lonDeg, km: c.km }, x, z) : frameOf(meta)?.toLatLon(x, z);
}
