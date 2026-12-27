/**
 * Vehicle movement rules, free of three.js and the DOM so they can be unit-tested under node.
 *
 * A vehicle's state is { kind, x, y, z, heading, speed, vy, pitch, roll, air, blocked, ... }.
 * `pitch` is nose-up positive and `roll` is right-side-down positive, both in radians. `heading`
 * is the direction of travel as atan2(dx, dz): forward is (sin h, cos h), the same convention as
 * `player.yaw`. Steering right DEcreases it (x is east, z is south, seen from above).
 * `held` is set while a boat makes its way out from between two obstacles.
 * `blocked` is false, 'terrain' (too steep, no water), 'deep' (sea too deep to wade) or 'edge'
 * (the loaded world ends).
 * `swamped` is set when a land vehicle comes down in water too deep for it, or drives into a
 * lake deeper than it can wade, or when the sea ice it stood on has gone: it is lost.
 * `onIce` is set while a land vehicle or a boat is on sea ice.
 *
 * The world is reached through a `terrain` object:
 *   height(x, z)            ground height (viewer metres, sea level 0)
 *   lake(x, z)              lake mask 0..1
 *   lakeLevel(x, z)         height of the lake surface there, or null (optional)
 *   river(x, z)             river mask 0..1 (optional; only small craft use it)
 *   move(x, z, nx, nz)      -> { x, z, blocked }: clamps a step to the loaded, walkable world
 *   obstacle(x, z)          depth inside something a boat may not enter, 0 when clear (optional)
 *   walled(ax, az, bx, bz)  is there an ice wall between the two points (optional)
 *   footing(x, z, fromX, fromZ)  height(x, z), or height(fromX, fromZ) when an ice wall lies
 *                           between, so that slopes are not read across it, nor over the edge of
 *                           a floe (optional)
 *   ice(x, z)               is there sea ice here; `height` is then its top (optional)
 *   known(x, z)             is the ground here loaded; where it is not, the rest means nothing
 *                           (optional: all of it is)
 */

export const VEHICLES = {
  boat: { label: 'Boat', key: 'b', medium: 'water', maxSpeed: 95, reverse: 25, accel: 38, coast: 0.5, turn: 1.0, steerNeedsSpeed: true, activity: 'SAILING', rider: 'sit' },
  // Paddled, so slower than a person sprinting; light enough for rivers, and turns on the spot
  canoe: { label: 'Canoe', key: 'k', medium: 'water', rivers: true, portage: 14, maxSpeed: 22, reverse: 10, accel: 14, coast: 0.9, turn: 1.7, activity: 'PADDLING', rider: 'sit' },
  horse: { label: 'Horse', key: 'r', medium: 'land', maxSpeed: 62, boost: 1.75, reverse: 14, accel: 85, coast: 2.2, turn: 2.3, maxSlope: 62, wadeDepth: 1.6, jump: 27, activity: 'RIDING', rider: 'sit' },
  jeep: { label: 'Car', key: 'j', medium: 'land', maxSpeed: 135, reverse: 38, accel: 52, coast: 0.9, turn: 1.35, steerNeedsSpeed: true, maxSlope: 50, wadeDepth: 0.7, jump: 21, activity: 'DRIVING', rider: 'drive' },
  glider: { label: 'Glider', key: 'g', medium: 'air', cruise: 72, dive: 128, flare: 42, sinkCruise: 6.5, sinkDive: 24, sinkFlare: 3.2, climb: 13, ceiling: 700, turn: 0.85, launch: 34, activity: 'GLIDING', rider: 'swim' },
};

// Setting off: a vehicle reaches a person's walking pace at once, then builds from there to its
// top speed over RAMP_SECONDS of holding the throttle. Anything slower than a walk (the canoe)
// has no ramp.
export const WALK_SPEED = 28; // the explorer on foot, not sprinting
const RAMP_SECONDS = 6;

// Ground below this is under open water. It must stay above the shallowest sea bed the bakers
// leave (SEA_MIN_DEPTH in earth_bake.py puts every bed at least 0.2 down), or the shallows are
// drawn as sea and yet stop a boat like dry land.
export const SEA_DEPTH = -0.1;
const LAKE_MASK = 0.4;
// The lake mask also carries "this is not sea": a lake's own water, and (at a low value,
// INLAND_MASK in earth_bake.py) dry ground below sea level, like the Qattara Depression or the
// Dead Sea's shore. Above this the sea is not there, however low the ground.
export const NOT_SEA_MASK = 0.05;

/** Is the ground here under the sea: below its surface, and not cut off from it? */
export function underSea(terrain, x, z) {
  return bedUnderSea(terrain, terrain.height(x, z), x, z);
}

/** The same of ground of a given height, for one who has it already. Only `terrain.lake` is asked. */
export function bedUnderSea(terrain, height, x, z) {
  return height < SEA_DEPTH && terrain.lake(x, z) <= NOT_SEA_MASK;
}

/**
 * Real metres of sea per world unit of depth here. An Earth map draws the sea floor at 1/20 of its
 * depth, so 8 m of real sea is 0.4 units down; a terrain with no `seaMetresPerUnit` (an invented
 * world) is measured in world units.
 */
function seaScale(terrain) {
  const k = terrain.seaMetresPerUnit ? terrain.seaMetresPerUnit() : 1;
  return k > 0 ? k : 1;
}

/**
 * How deep the sea is here in real metres, the depth the readout shows; 0 off the sea. Wading
 * and swimming go by this, so knee-deep is knee-deep at any scale the map is drawn at.
 */
export function seaDepthMetres(terrain, x, z) {
  if (!underSea(terrain, x, z)) return 0;
  return -terrain.height(x, z) * seaScale(terrain);
}

/** Is there sea ice here? */
function onSeaIce(terrain, x, z) {
  return Boolean(terrain.ice?.(x, z));
}

/** Is the ground here loaded? */
function isKnown(terrain, x, z) {
  return !terrain.known || terrain.known(x, z);
}

/** The sea bed a land vehicle stands on: no deeper than it wades (in world units). */
function seaGround(terrain, x, z, cfg) {
  const bed = terrain.height(x, z);
  return underSea(terrain, x, z) ? Math.max(bed, -cfg.wadeDepth / seaScale(terrain)) : bed;
}
// Rivers are a blurred mask: this low a value is the reedy margin of a creek, which a canoe
// still floats over (walking counts as "in the river" only above 0.42)
const RIVER_MASK = 0.12;
export const GRAVITY = 58; // the same as the player's jump
// Ground falling away faster than this (m/s) under a moving vehicle leaves it in the air
const TAKEOFF_RATE = 25;

/** Open water or a lake; with `rivers`, a river channel too. */
export function isWater(terrain, x, z, rivers = false) {
  if (underSea(terrain, x, z) || terrain.lake(x, z) > LAKE_MASK) return true;
  return rivers && Boolean(terrain.river) && terrain.river(x, z) > RIVER_MASK;
}

/** Height of the water surface at a point that `isWater`. */
export function waterLevel(terrain, x, z) {
  const h = terrain.height(x, z);
  if (terrain.lake(x, z) > LAKE_MASK) {
    // The real surface when the terrain knows it; a lake can be metres deep, or sit below sea level
    const level = terrain.lakeLevel ? terrain.lakeLevel(x, z) : null;
    return level != null && level > h ? level : h + 0.5;
  }
  if (underSea(terrain, x, z)) return 0;
  return h + 0.3;
}

/**
 * How deep a lake is here: its surface over the bed, 0 outside a lake (the sea and rivers are not
 * lakes). A lake whose surface the terrain does not know counts as deep, as it does on foot.
 */
export function lakeDepth(terrain, x, z) {
  if (!(terrain.lake(x, z) > LAKE_MASK)) return 0;
  const level = terrain.lakeLevel ? terrain.lakeLevel(x, z) : null;
  if (level == null) return Infinity;
  return Math.max(0, level - terrain.height(x, z));
}

// A lake deeper than this floats the explorer on foot (main.js swims there)
export const LAKE_SWIM_DEPTH = 1.1;
const FLOAT_DEPTH = 0.4; // units under the surface that a swimmer is held

/**
 * Where the explorer's feet rest at (x, z): on the ground, or the bed of water they wade in; out of their
 * depth, just under the surface (the sea's is 0, a lake's its own). A lake of unknown level has only its bed.
 */
export function footFloor(terrain, x, z) {
  const bed = terrain.height(x, z);
  const inLake = lakeDepth(terrain, x, z);
  if (inLake > LAKE_SWIM_DEPTH && inLake < Infinity) return Math.max(bed, terrain.lakeLevel(x, z) - FLOAT_DEPTH);
  return seaDepthMetres(terrain, x, z) > LAKE_SWIM_DEPTH ? Math.max(bed, -FLOAT_DEPTH) : bed;
}

/**
 * Out of its depth: a land vehicle in a lake deeper than it wades, or than the explorer could
 * stand in (a lake has no shallows to wade out of: past there it only gets deeper).
 */
function swampedInLake(s, cfg, terrain) {
  if (lakeDepth(terrain, s.x, s.z) <= Math.min(cfg.wadeDepth, LAKE_SWIM_DEPTH)) return false;
  s.swamped = true;
  s.speed = 0;
  return true;
}

// Forward speed kept on stepping off a glider in the air: air drag that grows with speed, plus a
// steady part so that it comes to a stop in a few seconds instead of creeping on for ever.
export const CARRY_DRAG = 0.8; // per second, proportional
export const CARRY_BRAKE = 10; // m/s per second, constant

/** The carried forward speed after `dt` more seconds of falling; never below zero. */
export function decayCarry(speed, dt) {
  if (!(dt > 0) || !(speed > 0)) return Math.max(0, speed || 0);
  return Math.max(0, speed - (CARRY_DRAG * speed + CARRY_BRAKE) * dt);
}

export function slopeDegAlong(terrain, x, z, heading, reach = 6) {
  const dx = Math.sin(heading) * reach;
  const dz = Math.cos(heading) * reach;
  const at = (px, pz) => (terrain.footing ? terrain.footing(px, pz, x, z) : terrain.height(px, pz));
  return (Math.atan2(at(x + dx, z + dz) - at(x - dx, z - dz), 2 * reach) * 180) / Math.PI;
}

/** Nearest point of the wanted kind within `radius`, searching outwards; null if none. */
export function findNearby(terrain, x, z, wantWater, radius = 90, step = 10, rivers = false, also = () => true) {
  const fits = (px, pz) => isWater(terrain, px, pz, rivers) === wantWater && also(px, pz);
  if (fits(x, z)) return { x, z };
  for (let r = step; r <= radius; r += step) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const px = x + Math.sin(a) * r;
      const pz = z + Math.cos(a) * r;
      if (fits(px, pz)) return { x: px, z: pz };
    }
  }
  return null;
}

const BOW = 6; // units from a small boat's middle to a little past its bow, and between the points
// looked at along a longer one

/**
 * Where a vehicle summoned by a player at (x, z) appears. A boat keeps clear of obstacles where
 * it can, and is turned from the way asked for if its bow would be in one, or either end of a
 * longer one.
 * @param {number} [halfLength]  from the middle of the vehicle to its bow, for a boat
 * @returns {{ok: true, x: number, z: number, heading?: number} | {ok: false, reason: string}}
 */
export function summonSpot(kind, terrain, x, z, heading = 0, halfLength = BOW) {
  const cfg = VEHICLES[kind];
  if (!cfg) return { ok: false, reason: `Unknown vehicle ${kind}` };
  if (cfg.medium === 'water') {
    // Rivers are narrow: search for them in finer steps
    const clear = (px, pz) => !(terrain.obstacle?.(px, pz) > 0);
    const find = (also) => findNearby(terrain, x, z, true, 90, cfg.rivers ? 5 : 10, Boolean(cfg.rivers), also);
    // How far from the middle, along the boat, there may be nothing in the way
    const along = [];
    for (let d = BOW; d < halfLength; d += BOW) along.push(d, -d);
    along.push(Math.max(halfLength, BOW));
    if (halfLength > BOW) along.push(-halfLength);
    const turnAt = (px, pz) =>
      [0, Math.PI / 2, -Math.PI / 2, Math.PI].find((t) =>
        along.every((d) => clear(px + Math.sin(heading + t) * d, pz + Math.cos(heading + t) * d))
      );
    const spot = find((px, pz) => clear(px, pz) && turnAt(px, pz) !== undefined) ?? find(clear) ?? find();
    if (spot) return { ok: true, ...spot, heading: heading + (turnAt(spot.x, spot.z) ?? 0) };
    return { ok: false, reason: `A ${cfg.label.toLowerCase()} needs ${cfg.rivers ? 'a river, a lake or the sea' : 'a lake or the sea'}: none within reach` };
  }
  const spot = findNearby(terrain, x, z, false, cfg.medium === 'air' ? 0 : 90);
  if (spot) return { ok: true, ...spot };
  return { ok: false, reason: cfg.medium === 'air' ? 'A glider launches from land' : `A ${cfg.label.toLowerCase()} needs dry land: none within reach` };
}

/**
 * Where the rider of a land vehicle gets off: to its left, else to its right if an ice wall is on
 * the left, else where the vehicle stands.
 */
export function stepDownSpot(terrain, s) {
  for (const side of [Math.PI / 2, -Math.PI / 2]) {
    const x = s.x + Math.sin(s.heading + side) * 4.5;
    const z = s.z + Math.cos(s.heading + side) * 4.5;
    if (terrain.walled?.(s.x, s.z, x, z)) continue;
    const step = terrain.move(s.x, s.z, x, z);
    return { x: step.x, z: step.z };
  }
  return { x: s.x, z: s.z };
}

export function createVehicleState(kind, x, z, heading, terrain) {
  const cfg = VEHICLES[kind];
  const ground = terrain.height(x, z);
  const s = { kind, x, z, y: ground, heading, speed: 0, vy: 0, vyGround: 0, bent: 0, pitch: 0, roll: 0, age: 0, air: false, lifting: false, blocked: false, landed: false, swamped: false, held: false, onIce: onSeaIce(terrain, x, z) };
  if (cfg.medium === 'water') s.y = waterLevel(terrain, x, z);
  if (cfg.medium === 'air') {
    // A launch kick, so a glider is usable from flat ground as well as from a summit
    s.y = ground + 3;
    s.vy = cfg.launch;
    s.speed = cfg.cruise * 0.6;
    s.air = true;
  }
  return s;
}

const EDGE_MOVED = 4; // units that the edge of the same floe may lie elsewhere, on another map or window

/**
 * Put a vehicle back on its ground when the ground itself has changed height, as where ice is
 * raised behind a front (iceFront.js), or sea ice comes or goes. A parked land vehicle is put at rest
 * on it. A ridden one drives on as if nothing had happened, or flies on if it is in a jump. One whose
 * sea ice has gone from under it is lost, unless there is ice right beside it. A boat comes to lie
 * on new sea ice, or on the water again. Gliders and all other boats are left alone, and so is
 * everything on ground that is not loaded: it is judged when that has come.
 */
export function regroundVehicle(s, terrain, ridden) {
  const cfg = VEHICLES[s.kind];
  if (cfg.medium === 'air' || !isKnown(terrain, s.x, s.z)) return;
  if (cfg.medium === 'water') {
    const wasOnIce = s.onIce;
    s.onIce = onSeaIce(terrain, s.x, s.z);
    if (s.onIce || wasOnIce) s.y = hullHeight(terrain, s.x, s.z, cfg);
    return;
  }
  if (s.onIce && !(ridden && s.air) && seaDepthMetres(terrain, s.x, s.z) > cfg.wadeDepth) {
    const beside = findNearby(terrain, s.x, s.z, false, EDGE_MOVED, 1);
    if (beside) Object.assign(s, beside);
  }
  const ground = seaGround(terrain, s.x, s.z, cfg);
  if (ridden && s.air && s.y > ground) return;
  if (seaDepthMetres(terrain, s.x, s.z) <= cfg.wadeDepth) s.swamped = false; // there is ground again
  else if (s.onIce) s.swamped = true;
  s.onIce = onSeaIce(terrain, s.x, s.z);
  // vyGround is how fast the slope it drives on rises or falls, which is still so
  if (!ridden || s.air) s.vyGround = 0;
  s.y = ground;
  s.vy = 0;
  s.air = false;
}

function approach(value, target, maxDelta) {
  return value < target ? Math.min(target, value + maxDelta) : Math.max(target, value - maxDelta);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/** Take a horizontal step through terrain.move; records an 'edge' block. */
function advance(s, terrain, nx, nz) {
  const step = terrain.move(s.x, s.z, nx, nz);
  s.x = step.x;
  s.z = step.z;
  if (step.blocked) {
    s.blocked = 'edge';
    s.speed *= 0.5;
  }
}

/** Is there water within `reach` further along `heading` from (x, z)? */
function waterAhead(terrain, x, z, heading, reach, rivers) {
  for (let d = 2; d <= reach; d += 2) {
    if (isWater(terrain, x + Math.sin(heading) * d, z + Math.cos(heading) * d, rivers)) return true;
  }
  return false;
}

const HELD_PROBE = 1; // units ahead and astern looked at to tell whether a boat is held

/**
 * Is a boat's step into an obstacle, or further into one? One already inside can still back out.
 * Held between two, as when an iceberg comes up beside it by a wall, it would go deeper into one or
 * the other either way: then nothing stops it until it is clear of them all.
 */
function stoppedByObstacle(s, terrain, nx, nz) {
  if (!terrain.obstacle) return false;
  const here = terrain.obstacle(s.x, s.z);
  if (here === 0) s.held = false;
  const depth = terrain.obstacle(nx, nz);
  if (depth === 0 || depth <= here || s.held) return false;
  const dx = Math.sin(s.heading) * HELD_PROBE;
  const dz = Math.cos(s.heading) * HELD_PROBE;
  s.held = here > 0 && terrain.obstacle(s.x + dx, s.z + dz) > here && terrain.obstacle(s.x - dx, s.z - dz) > here;
  return !s.held;
}

const CALM = Object.freeze({ y: 0, tiltX: 0, tiltZ: 0, pushX: 0, pushZ: 0 });

/** The swell of a calving (iceCalving.js's swellAt) where there is sea, and flat water elsewhere: a
 *  river or a lake near a front lies still. */
export function seaSwell(terrain, swellAt) {
  return (x, z) => {
    const water = swellAt(x, z);
    return water.y !== 0 && underSea(terrain, x, z) ? water : CALM;
  };
}

/**
 * Push a boat along with the swell (from seaSwell, or nothing), but never out of the
 * water, off the loaded world, or into an obstacle. Its speed and heading are its own.
 */
export function pushBoat(s, swell, dt, terrain) {
  const cfg = VEHICLES[s.kind];
  if (cfg.medium !== 'water' || !swell || !(dt > 0) || (swell.pushX === 0 && swell.pushZ === 0)) return;
  const x = s.x + swell.pushX * dt;
  const z = s.z + swell.pushZ * dt;
  if (!isWater(terrain, x, z, cfg.rivers) || terrain.move(s.x, s.z, x, z).blocked) return;
  const depth = terrain.obstacle?.(x, z) ?? 0;
  if (depth > 0 && depth > terrain.obstacle(s.x, s.z)) return;
  s.x = x;
  s.z = z;
}

const SHOVE = 6; // units a second at most that a berg moves a boat, so that one coming up beside it does not throw it
const SHOVE_WAYS = [0, 0.8, -0.8, 1.4, -1.4]; // radians off straight away from the berg, in order

/**
 * An iceberg has come against a boat: move the boat off it, straight away if it can, else more to
 * one side, but never out of the water, off the loaded world, or into a wall or another berg.
 * @param {{depth: number, nx: number, nz: number}} hit  how far in, and the way out
 * @returns {boolean} false if it is pinned
 */
export function shoveBoat(s, { depth, nx, nz }, dt, terrain) {
  const cfg = VEHICLES[s.kind];
  if (cfg.medium !== 'water' || !(dt > 0)) return true;
  const far = Math.min(depth, SHOVE * dt);
  const wall = terrain.wall?.(s.x, s.z) ?? 0;
  for (const turn of SHOVE_WAYS) {
    const x = s.x + (nx * Math.cos(turn) - nz * Math.sin(turn)) * far;
    const z = s.z + (nx * Math.sin(turn) + nz * Math.cos(turn)) * far;
    if (!isWater(terrain, x, z, cfg.rivers) || terrain.move(s.x, s.z, x, z).blocked) continue;
    const wallThere = terrain.wall?.(x, z) ?? 0;
    if ((wallThere > 0 && wallThere > wall) || terrain.obstacle(x, z) > Math.max(depth, wall)) continue;
    s.x = x;
    s.z = z;
    return true;
  }
  return false;
}

/** How high a boat lies: on the water, or on whatever else it has come to be on. */
function hullHeight(terrain, x, z, cfg) {
  return isWater(terrain, x, z, cfg.rivers) ? waterLevel(terrain, x, z) : terrain.height(x, z) + 0.15;
}

const ICE_DRAG = 1.2; // of its speed that a boat loses a second as it slides over ice

function stepWater(s, cfg, input, dt, terrain) {
  // Ice has come down on it: it may slide over that, whichever way, until it is off it. Not only the
  // way that iceDepthFor gets less, which far inside a large floe there may be none of
  const onIce = onSeaIce(terrain, s.x, s.z);
  if (onIce) s.speed *= Math.exp(-ICE_DRAG * dt);
  if (s.speed !== 0) {
    const dist = s.speed * dt;
    const nx = s.x + Math.sin(s.heading) * dist;
    const nz = s.z + Math.cos(s.heading) * dist;
    if (onIce && onSeaIce(terrain, nx, nz)) advance(s, terrain, nx, nz);
    else if (!onIce && stoppedByObstacle(s, terrain, nx, nz)) {
      s.blocked = 'terrain';
      s.speed = 0;
    } else if (isWater(terrain, nx, nz, cfg.rivers)) advance(s, terrain, nx, nz);
    else if (cfg.portage) {
      // A small craft in a narrow channel: follow the bend if the water turns, and scrape
      // over a gravel bar or a spit of bank when there is water again just beyond it
      const bend = [0.3, -0.3, 0.6, -0.6, 0.95, -0.95].find((a) =>
        isWater(terrain, s.x + Math.sin(s.heading + a) * dist, s.z + Math.cos(s.heading + a) * dist, cfg.rivers)
      );
      if (bend !== undefined && !input.steerKey) {
        const turn = bend * Math.min(1, dt * 6);
        s.heading += turn;
        s.bent += turn;
        advance(s, terrain, s.x + Math.sin(s.heading) * dist, s.z + Math.cos(s.heading) * dist);
      } else if (waterAhead(terrain, nx, nz, s.heading, cfg.portage, cfg.rivers)) {
        advance(s, terrain, nx, nz);
        s.speed *= Math.exp(-2.5 * dt); // dragging over the shallows
      } else {
        s.blocked = 'terrain';
        s.speed = 0;
      }
    } else {
      s.blocked = 'terrain';
      s.speed = 0;
    }
  }
  s.onIce = onSeaIce(terrain, s.x, s.z);
  const surface = (x, z) => hullHeight(terrain, x, z, cfg);
  s.y = surface(s.x, s.z);
  if (cfg.rivers) {
    // A river runs downhill: the hull lies along the water's slope, bow down on a steep reach.
    // Lakes and the sea are level, so this is zero there.
    const fx = Math.sin(s.heading) * 3;
    const fz = Math.cos(s.heading) * 3;
    const slope = Math.atan2(surface(s.x + fx, s.z + fz) - surface(s.x - fx, s.z - fz), 6);
    s.pitch += (slope - s.pitch) * Math.min(1, dt * 6);
  } else s.pitch = 0;
  s.roll = approach(s.roll, input.steer * 0.12 * Math.min(1, Math.abs(s.speed) / cfg.maxSpeed), dt);
}

/** In the air after a jump, a crest or a drop: a ballistic arc with a little steering. */
function stepAirborne(s, cfg, dt, terrain) {
  s.vy -= GRAVITY * dt;
  if (s.speed !== 0) {
    const nx = s.x + Math.sin(s.heading) * s.speed * dt;
    const nz = s.z + Math.cos(s.heading) * s.speed * dt;
    // A rock face ahead: stop and drop. Open water is no obstacle to something in the air.
    if (terrain.height(nx, nz) > s.y + 2.5) {
      s.blocked = 'terrain';
      s.speed = 0;
    } else advance(s, terrain, nx, nz);
  }
  s.y += s.vy * dt;
  // Dry ground below sea level is just ground
  const ground = seaGround(terrain, s.x, s.z, cfg);
  if (s.y <= ground) {
    s.y = ground;
    s.vy = 0;
    s.vyGround = 0;
    s.air = false;
    s.speed *= 0.92;
    s.onIce = onSeaIce(terrain, s.x, s.z);
    if (seaDepthMetres(terrain, s.x, s.z) > cfg.wadeDepth) {
      // Came down in water it cannot drive or wade out of
      s.swamped = true;
      s.speed = 0;
    } else swampedInLake(s, cfg, terrain);
  }
  s.pitch = approach(s.pitch, Math.atan2(s.vy, Math.abs(s.speed) + 20) * 0.6, dt * 3);
  s.roll = approach(s.roll, 0, dt * 2);
}

function stepLand(s, cfg, input, dt, terrain) {
  const y0 = s.y;
  if (s.speed !== 0) {
    const nx = s.x + Math.sin(s.heading) * s.speed * dt;
    const nz = s.z + Math.cos(s.heading) * s.speed * dt;
    // Water it would wade into is a barrier; water at the foot of a drop is not (it goes over). The
    // edge of sea ice is no drop, however deep the bed below
    const bedAhead = terrain.height(nx, nz);
    const tooDeep = seaDepthMetres(terrain, nx, nz) > cfg.wadeDepth && (s.onIce || s.y - bedAhead < 3 + cfg.wadeDepth / seaScale(terrain));
    const climb = slopeDegAlong(terrain, nx, nz, s.heading) * Math.sign(s.speed);
    if (tooDeep || climb > cfg.maxSlope) {
      s.blocked = tooDeep ? 'deep' : 'terrain';
      s.speed = 0;
    } else advance(s, terrain, nx, nz);
  }
  s.onIce = onSeaIce(terrain, s.x, s.z);
  // A lake is no barrier: driven or ridden in past wading depth, the vehicle is lost
  if (swampedInLake(s, cfg, terrain)) return;
  const ground = seaGround(terrain, s.x, s.z, cfg);
  // Where momentum alone would carry it this frame, against where the ground now is
  const coasting = y0 + s.vyGround * dt;
  if (input.action && cfg.jump) {
    s.air = true;
    s.vy = cfg.jump + clamp(s.vyGround, 0, Math.abs(s.speed) * 0.5);
    s.y = Math.max(ground, y0);
  } else if ((coasting - ground) / dt > TAKEOFF_RATE) {
    // Over a crest at speed, or off an edge: the ground has dropped away
    s.air = true;
    s.vy = clamp(s.vyGround, -30, Math.abs(s.speed) * 0.6);
    s.y = coasting;
  } else {
    s.y = ground;
    // (sea ice is flat, and the step up to it no slope)
    s.vyGround = s.onIce ? 0 : s.vyGround + ((ground - y0) / dt - s.vyGround) * Math.min(1, dt * 10);
  }
  const k = Math.min(1, dt * 8);
  s.pitch += ((slopeDegAlong(terrain, s.x, s.z, s.heading, 4) * Math.PI) / 180 - s.pitch) * k;
  // heading - 90° points to the vehicle's right: ground rising there lifts the right side
  s.roll += ((-slopeDegAlong(terrain, s.x, s.z, s.heading - Math.PI / 2, 2.5) * Math.PI) / 180 - s.roll) * k;
}

function stepSurface(s, cfg, input, dt, terrain) {
  const airborne = s.air;
  if (!airborne) {
    let top = cfg.maxSpeed * (input.boost && cfg.boost ? cfg.boost : 1);
    if (input.throttle > 0) top *= input.throttle; // a joystick pushed part of the way
    // Climbing costs speed: down to under half on the steepest slope it can manage
    if (cfg.maxSlope) top *= 1 - 0.55 * clamp((slopeDegAlong(terrain, s.x, s.z, s.heading) * Math.sign(s.speed || 1)) / cfg.maxSlope, 0, 1);
    if (input.throttle > 0) {
      const building = s.speed >= WALK_SPEED && s.speed < top;
      s.speed = approach(s.speed, top, (building ? Math.max(top - WALK_SPEED, 1) / RAMP_SECONDS : cfg.accel) * dt);
    }
    else if (input.throttle < 0) s.speed = approach(s.speed, cfg.reverse * input.throttle, cfg.accel * 1.6 * dt);
    else s.speed *= Math.exp(-cfg.coast * dt);
    if (Math.abs(s.speed) < 0.05 && input.throttle === 0) s.speed = 0;
  }

  // Wheels and rudders only bite when moving; a horse or a paddler can turn on the spot
  const grip = cfg.steerNeedsSpeed ? Math.min(1, Math.abs(s.speed) / (cfg.maxSpeed * 0.2)) * Math.sign(s.speed || 1) : 1;
  const turned = -input.steer * cfg.turn * grip * (airborne ? 0.3 : 1) * dt;
  s.heading += turned;

  s.blocked = false;
  if (cfg.medium === 'water') stepWater(s, cfg, input, dt, terrain);
  else if (airborne) stepAirborne(s, cfg, dt, terrain);
  else stepLand(s, cfg, input, dt, terrain);
  return turned;
}

function stepGlider(s, cfg, input, dt, terrain) {
  const ground = Math.max(terrain.height(s.x, s.z), 0);
  // Catching the wind: a steady climb at a little less airspeed, up to a ceiling above ground
  s.lifting = Boolean(input.action) && s.y - ground < cfg.ceiling;
  // Stick forward dives (fast, steep); back flares (slow, floaty)
  const push = Math.abs(input.throttle);
  let targetSpeed = cfg.cruise + ((input.throttle > 0 ? cfg.dive : cfg.flare) - cfg.cruise) * push;
  let sink = cfg.sinkCruise + ((input.throttle > 0 ? cfg.sinkDive : cfg.sinkFlare) - cfg.sinkCruise) * push;
  if (s.lifting) {
    sink = -cfg.climb;
    targetSpeed *= 0.85;
  }
  s.speed = approach(s.speed, targetSpeed, 34 * dt);

  // Ridge lift: air pushed up a slope the glider is flying towards
  const [ax, az] = [s.x + Math.sin(s.heading) * 70, s.z + Math.cos(s.heading) * 70];
  // (sea ice stands over the water, not over the bed)
  const here = onSeaIce(terrain, ax, az) ? ground : terrain.height(s.x, s.z);
  const rise = Math.max(0, Math.min(0.5, (terrain.height(ax, az) - here) / 70));
  sink -= rise * 16;

  s.vy += (-sink - s.vy) * Math.min(1, dt * 1.4);
  const turned = -input.steer * cfg.turn * dt;
  s.heading += turned;
  s.roll = approach(s.roll, input.steer * 0.5, dt * 1.6);
  s.pitch = approach(s.pitch, Math.atan2(s.vy, s.speed) * 0.7, dt * 1.5);

  s.blocked = false;
  advance(s, terrain, s.x + Math.sin(s.heading) * s.speed * dt, s.z + Math.cos(s.heading) * s.speed * dt);
  s.y += s.vy * dt;

  const floor = Math.max(terrain.height(s.x, s.z), 0) + 1.2;
  if (s.y <= floor) {
    s.y = floor;
    if (s.age > 0.6) s.landed = true;
  }
  return turned;
}

/**
 * Advance a vehicle by dt.
 * @param {{throttle: number, steer: number, steerKey?: boolean, boost: boolean, action: boolean}} input
 *        throttle and steer in -1..1; `steerKey` when the steering comes from a key (a canoe then
 *        stops following bends by itself); `action` is the jump key (a glider's "catch the wind")
 * @returns {number} the change in heading, so a chase camera can turn with the vehicle
 */
export function stepVehicle(s, input, dt, terrain) {
  const cfg = VEHICLES[s.kind];
  // A frame can report no elapsed time; rates divide by dt, and one NaN would stick for good
  if (!(dt > 0)) return 0;
  s.age += dt;
  s.bent = 0; // heading change this step that the vehicle made by itself (following a river)
  if (cfg.medium !== 'air' && !isKnown(terrain, s.x, s.z)) {
    // Back from a far part of the map before the tiles here are: it waits for its ground
    s.speed = 0;
    s.blocked = 'edge';
    return 0;
  }
  return cfg.medium === 'air' ? stepGlider(s, cfg, input, dt, terrain) : stepSurface(s, cfg, input, dt, terrain);
}
