/**
 * Icebergs: those that stand off every ice front, and those that have calved.
 *
 * Pure JS (no three.js, no DOM): the iceFront worker places the standing ones, and the page moves
 * them all and stops boats at them. iceScenery.js draws them.
 *
 * A standing berg is placed by hashes of its position that repeat every tile, so it is in the same
 * place after a reload, or when the window of loaded tiles moves.
 *
 * @typedef {{x: number, z: number, r: number, h: number, seed: number, born: number | null, vx: number, vz: number}} Berg
 *        middle, radius, height over the water (unscaled), a number 0..1 that its looks and sway
 *        come from, the time in seconds when it calved (null for a standing one), and its drift
 *        in units a second.
 */
import { hash, periodicNoise, wrap } from './iceWallShape.js';

/** The kinds of berg, from the flattest to the steepest. */
export const BERG_KINDS = ['tabular', 'low', 'wedge', 'pinnacle'];
const FLATTEST = 0.5; // height as a share of the radius,
const STEEPEST = 1.1; // from the first kind to the last in even steps
const KIND_STEP = (STEEPEST - FLATTEST) / BERG_KINDS.length;
const RADII = [[8, 14], [3, 7], [5, 12], [6, 14]]; // of each kind

const GRID = 160; // at most one standing berg in a square this wide
const MARGIN = 30; // units from a square's edge to the middle of its berg, so that none meet
const TRIES = 4; // places looked at in each square
const PATCH = 480; // units over which bergs are now thick, now thin
const NEAREST = 30; // units from a front to a berg's side
const FARTHEST = 500; // and to its middle
const SEA_ROUND = 5; // units of sea round a berg
const PROBE = 4; // units between the points looked at for sea: less than a cell of the height map
const BUCKET = 100; // units: the squares that the points of the fronts are kept in
const LEAST_TOP = 8; // a front is taken to be at least this high: one comes down to nothing beside rock
const SHELF_TOP = 12; // a front no higher than this is a floating shelf's

const SWAY = 3; // units each way that a standing berg wanders
const MELT_START = 480; // seconds after calving
const GONE = 600;
const MAX_CALVED = 24; // when there are more, the oldest melt at once,
const CROWDED_OUT = 15; // over this many seconds
const HOLD = 0.3; // seconds that a berg waits for what it cannot push away
const BOAT_ROOM = 5; // units from a berg's side to a boat's middle

/** Which of BERG_KINDS a berg is. */
export function bergKind({ r, h }) {
  return Math.min(BERG_KINDS.length - 1, Math.max(0, Math.floor((h / r - FLATTEST) / KIND_STEP)));
}

/** Is there sea everywhere within `reach` of (x, z)? */
function seaAllRound(isSea, x, z, reach) {
  const rings = Math.ceil(reach / PROBE);
  for (let k = 0; k <= rings; k++) {
    const d = (reach * k) / rings;
    const points = Math.max(1, Math.ceil((2 * Math.PI * d) / PROBE));
    for (let i = 0; i < points; i++) {
      const a = (i / points) * 2 * Math.PI;
      if (!isSea(x + Math.cos(a) * d, z + Math.sin(a) * d)) return false;
    }
  }
  return true;
}

/** Finds the point of the fronts nearest to a place: {distance, top}, or null beyond FARTHEST. */
function frontFinder(lines) {
  const buckets = new Map();
  const key = (i, j) => `${i},${j}`;
  for (const line of lines) {
    for (let n = 0; n < line.x.length; n++) {
      const k = key(Math.floor(line.x[n] / BUCKET), Math.floor(line.z[n] / BUCKET));
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push([line.x[n], line.z[n], line.top[n]]);
    }
  }
  return (x, z) => {
    const ci = Math.floor(x / BUCKET);
    const cj = Math.floor(z / BUCKET);
    let least = FARTHEST;
    let top = null;
    // Square rings of buckets outwards: none in ring k is nearer than k - 1 buckets
    for (let k = 0; (k - 1) * BUCKET < least; k++) {
      for (let i = -k; i <= k; i++) {
        for (let j = -k; j <= k; j += Math.abs(i) === k ? 1 : 2 * k) {
          for (const [px, pz, height] of buckets.get(key(ci + i, cj + j)) ?? []) {
            const d = Math.hypot(px - x, pz - z);
            if (d > least) continue;
            least = d;
            top = height;
          }
        }
      }
    }
    return top === null ? null : { distance: least, top };
  };
}

/** Which kind a berg off a front this high is, by a random number 0..1: a shelf breaks up into flat
 *  tables, a high front into blocks and pinnacles. */
function pickKind(random, top) {
  const upTo = top <= SHELF_TOP ? [0.6, 0.75, 0.9] : [0.15, 0.4, 0.7];
  const kind = upTo.findIndex((share) => random < share);
  return kind < 0 ? upTo.length : kind;
}

/**
 * The bergs that stand off the fronts.
 *
 * @param {object} opts
 * @param {import('./iceFront.js').FrontLine[]} opts.lines  each with `top`, as from addIceFronts
 * @param {(x: number, z: number) => boolean} opts.isSea
 * @param {number} opts.span  a tile's width: the hashes repeat after it
 * @returns {Berg[]}
 */
export function placeBergs({ lines, isSea, span }) {
  const n = Math.round(span / GRID);
  const nearestFront = frontFinder(lines);
  // The squares with a front within FARTHEST of them
  const squares = new Map();
  const reach = Math.ceil(FARTHEST / GRID);
  const seen = new Set();
  for (const { x, z } of lines) {
    for (let k = 0; k < x.length; k++) {
      const ci = Math.floor(x[k] / GRID);
      const cj = Math.floor(z[k] / GRID);
      if (seen.has(`${ci},${cj}`)) continue;
      seen.add(`${ci},${cj}`);
      for (let i = ci - reach; i <= ci + reach; i++) {
        for (let j = cj - reach; j <= cj + reach; j++) squares.set(`${i},${j}`, [i, j]);
      }
    }
  }

  const bergs = [];
  for (const [i, j] of squares.values()) {
    const random = (salt) => hash(wrap(i, n), wrap(j, n), 100 + salt);
    if (random(0) > 0.35 + 0.6 * periodicNoise(i * GRID, j * GRID, PATCH, span)) continue;
    for (let t = 0; t < TRIES; t++) {
      const x = i * GRID + MARGIN + random(10 + t) * (GRID - 2 * MARGIN);
      const z = j * GRID + MARGIN + random(20 + t) * (GRID - 2 * MARGIN);
      if (!isSea(x, z)) continue;
      const front = nearestFront(x, z);
      if (!front) continue;
      const kind = pickKind(random(1), front.top);
      const steepness = FLATTEST + KIND_STEP * (kind + 0.05 + 0.9 * random(2));
      const [small, large] = RADII[kind];
      // No higher than the ice it came from
      const r = Math.min(small + (large - small) * random(3), Math.max(front.top, LEAST_TOP) / steepness);
      if (front.distance < NEAREST + r || !seaAllRound(isSea, x, z, r + SEA_ROUND)) continue;
      bergs.push({ x, z, r, h: r * steepness, seed: random(4), born: null, vx: 0, vz: 0 });
      break;
    }
  }
  return bergs;
}

/** Where a berg is at time `now`, as [x, z]: a standing one wanders slowly round its place. */
function placeAt({ x, z, seed, born }, now) {
  if (born !== null) return [x, z];
  const turn = seed * 2 * Math.PI;
  return [
    x + SWAY * Math.sin(now * (0.045 + 0.02 * seed) + turn * 7),
    z + SWAY * Math.sin(now * (0.065 - 0.02 * seed) + turn * 11),
  ];
}

/** How far under its place a calved berg is drawn, as a share of its height, `age` seconds after it
 *  calved: it comes up from below, a little too far, and bobs until it lies still. Each in its own time. */
export function sunkShare(age, seed) {
  const up = Math.max(0, age - 1.2 * seed);
  return 1.25 * Math.exp(-1.1 * up) * Math.cos(2.2 * up);
}

const TIP = 0.02; // radians that a berg tips as it floats

/**
 * How a berg from `list` or `around` lies at time `now`, to draw it or to stand on it: turned about
 * x, y and z in three.js's order, `y` over the water's level, and how much its shape
 * (icebergShape.js) is stretched across and up. Heights are before the vertical scale.
 */
export function bergPose({ r, h, seed, scale, born }, now) {
  // Each its own way round, tipping slowly; more so while it comes up
  const phase = seed * 2 * Math.PI;
  const down = born === null ? 0 : sunkShare(now - born, seed);
  return {
    turnX: TIP * Math.sin(now * 0.45 + phase * 5) + 0.35 * down,
    turnY: phase * 13,
    turnZ: TIP * Math.sin(now * 0.37 + phase * 3),
    y: -h * scale * down,
    across: r * scale,
    up: h * scale,
  };
}

/** How wide a berg is at time `now` for whoever runs into it, as a share of its radius: what is out
 *  of the water of a calved one that is coming up, and what is left of one that melts. */
function breadthAt(berg, now) {
  if (berg.born === null) return 1;
  const out = Math.min(1, Math.max(0, 1 - sunkShare(now - berg.born, berg.seed)));
  return out * scaleAt(berg, now);
}

/** How much of a berg is left at time `now`: 1, going to 0 as a calved one melts. */
function scaleAt({ born, crowded = Infinity }, now) {
  if (born === null) return 1;
  const ofAge = (GONE - (now - born)) / (GONE - MELT_START);
  const ofCrowd = 1 - (now - crowded) / CROWDED_OUT;
  return Math.min(1, Math.max(0, Math.min(ofAge, ofCrowd)));
}

/**
 * All the bergs of the ground now loaded. Times are in seconds, on the same clock as `born`.
 *
 * @param {object} opts
 * @param {(x: number, z: number) => boolean} opts.isSea
 */
export function createBergField({ isSea }) {
  /** @type {Berg[]} */
  let standing = [];
  /** @type {(Berg & {crowded?: number, heldTill?: number})[]} oldest first; `crowded`, the time when there came to be too many */
  let calved = [];
  let time = 0;

  /** Move a calved berg on, or stop it for good where there is no sea for it ahead. */
  function drift(berg, dt) {
    if ((berg.vx === 0 && berg.vz === 0) || berg.heldTill > time) return;
    const x = berg.x + berg.vx * dt;
    const z = berg.z + berg.vz * dt;
    const way = Math.atan2(berg.vz, berg.vx);
    const reach = berg.r + SEA_ROUND;
    const clear = [0, -0.8, 0.8].every((a) => isSea(x + Math.cos(way + a) * reach, z + Math.sin(way + a) * reach));
    if (clear) {
      berg.x = x;
      berg.z = z;
    } else {
      berg.vx = 0;
      berg.vz = 0;
    }
  }

  /**
   * The berg that a point is deepest inside, as they were at the last step, or null: how deep,
   * and nx, nz, the way straight out of it. For `room` and `which`, see obstacle.
   * @returns {{berg: Berg, depth: number, nx: number, nz: number} | null}
   */
  function touching(x, z, room = BOAT_ROOM, which = undefined) {
    let hit = null;
    for (const next of allTouching(x, z, room, which)) if (next.depth > (hit?.depth ?? 0)) hit = next;
    return hit;
  }

  /** The bergs that a point is inside, for touching's `room` and `which`: each {berg, depth, nx, nz}. */
  function* allTouching(x, z, room, which) {
    for (const bergs of [standing, calved]) {
      for (const berg of bergs) {
        const near = berg.r + room + SWAY;
        if (Math.abs(x - berg.x) > near || Math.abs(z - berg.z) > near) continue;
        const breadth = breadthAt(berg, time);
        if (breadth === 0) continue;
        const [bx, bz] = placeAt(berg, time);
        const off = Math.hypot(x - bx, z - bz);
        const depth = berg.r * breadth + room - off;
        if (depth <= 0 || (which && !which(berg))) continue;
        yield { berg, depth, nx: off > 0 ? (x - bx) / off : 1, nz: off > 0 ? (z - bz) / off : 0 };
      }
    }
  }

  return {
    /** The standing bergs of a newly loaded window (atlas.front.bergs), in place of the last ones. */
    setStanding(bergs) {
      standing = bergs;
    },

    /** Add calved bergs, `born` now; the oldest melt away when there are too many. */
    add(bergs) {
      calved = [...calved, ...bergs.map((b) => ({ ...b }))].sort((a, b) => a.born - b.born);
      const now = Math.max(time, calved.at(-1)?.born ?? 0);
      for (const berg of calved.slice(0, -MAX_CALVED)) berg.crowded ??= now;
    },

    step(dt, now) {
      time = now;
      calved = calved.filter((berg) => scaleAt(berg, now) > 0);
      for (const berg of calved) drift(berg, dt);
    },

    /** Every berg where it is at time `now`, with `scale`, how much of it is left. */
    list(now) {
      const out = [];
      for (const berg of standing.concat(calved)) {
        const scale = scaleAt(berg, now);
        if (scale === 0) continue;
        const [x, z] = placeAt(berg, now);
        out.push({ ...berg, x, z, scale });
      }
      return out;
    },

    /**
     * How deep a point is inside the nearest berg, as it was at the last step; 0 outside them all.
     * @param {number} [room]  how far off a berg's side one is already inside: a boat's by default
     * @param {(berg: Berg) => boolean} [which]  the bergs that count: all by default
     */
    obstacle(x, z, room = BOAT_ROOM, which = undefined) {
      return touching(x, z, room, which)?.depth ?? 0;
    },

    touching,

    /** The bergs within whose radius a point is, where they were at the last step: each `berg`
     *  itself, and what `list` would give for it. */
    around(x, z) {
      const out = [];
      for (const bergs of [standing, calved]) {
        for (const berg of bergs) {
          const near = berg.r + SWAY;
          if (Math.abs(x - berg.x) > near || Math.abs(z - berg.z) > near) continue;
          const scale = scaleAt(berg, time);
          const [bx, bz] = placeAt(berg, time);
          if (scale > 0 && Math.hypot(x - bx, z - bz) <= berg.r * scale) out.push({ ...berg, berg, x: bx, z: bz, scale });
        }
      }
      return out;
    },

    /** Where a berg was at the last step, as [x, z]. */
    placeOf(berg) {
      return placeAt(berg, time);
    },

    /** Have all the bergs touching a point wait where they are for a moment: what they have come up
     *  against cannot get away. For `room` and `which`, see obstacle. */
    hold(x, z, room = BOAT_ROOM, which = undefined) {
      for (const { berg } of allTouching(x, z, room, which)) berg.heldTill = time + HOLD;
    },

    /** The time of the last step. */
    get time() {
      return time;
    },

    /** Take the calved bergs away: this is another world, or another map of it. */
    clear() {
      calved = [];
    },
  };
}
