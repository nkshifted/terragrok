/**
 * Calving: when and where a slab breaks off an ice front, the swell that its splash sends out, the
 * bergs it leaves, and when the notch in the wall closes again.
 *
 * Pure JS (no three.js, no DOM) so it is unit-testable under node. calvingScenery.js draws it.
 * Everything is held by place, never by a number of a line or a point: the lines are traced anew
 * when the window of loaded tiles moves.
 *
 * @typedef {{x: number, z: number, nx: number, nz: number, width: number, top: number, seed: number, age: number}} Slab
 *        middle of its face on the front line, the way out to sea, width along the line, the raw
 *        height of the wall's top, a number 0..1 for its looks, and seconds since it cracked.
 * @typedef {{type: 'crack' | 'fall' | 'splash' | 'bergs', slab: Slab, bergs?: import('./icebergs.js').Berg[]}} CalvingEvent
 * @typedef {{x: number, z: number, width: number, depth: number, age: number, closing: boolean}} Notch
 *        the gap a slab left: depth 1 when fresh, going to 0 once it is closing; age in seconds.
 * @typedef {{x: number, z: number, width: number, age: number, slab: Slab}} Ring
 *        the ring of swell that a slab's splash sends out; age in seconds since the splash.
 */

const HEAR = 600; // units from the player to a front: the clock runs, and slabs break, only so near
const LOOK_EVERY = 0.5; // seconds between looks for a front that near
const FIRST_WAIT = [20, 60]; // seconds of the clock to the first slab,
const WAIT = [45, 150]; // and from one to the next
const RETRY = 5; // seconds, when there is nowhere for one to break

const CLEAR_OF_PLAYER = 40; // units from the player to a slab
const END_ROOM = 25; // units from a line's end to a slab's middle,
const END_SHARE = 0.3; // or this share of its length, on a mountain glacier's line
const SHORT_FRONT = 60; // that is shorter than this: a slab of the least width fits on 25 units
const LEAST_TOP = 6; // a lower front has nothing to drop
const CLEAR_OF_NOTCH = 60; // units from an open notch
const IN_VIEW = Math.SQRT1_2; // cosine of 45 degrees: places this far off the view are preferred
const WIDTH = [10, 40];

const FALL_AT = 1.5; // seconds after the crack
const FALL_GRAVITY = 58 * 0.35; // less than the game's, so that a big slab looks slow
const BERGS_AFTER = 1.5; // seconds after the splash

const PIECES = [3, 7];
const PIECE_RADIUS = [2, 9]; // and no more than a third of the slab's width
const PIECE_STEEPNESS = [0.5, 1.1]; // height as a share of the radius, as the standing bergs have
const PIECE_OUT = [15, 40]; // units out to sea of the line
const PIECE_DRIFT = [0.6, 1.2]; // units a second

/** The shape of the swell, for whoever draws it as swellAt has it. */
export const SWELL = {
  speed: 22, // units a second
  packet: 44, // units from the front of the ring to its back
  waves: 2, // in the packet: each takes a second to pass, so that a boat rocks and does not shake
  height: 1.6, // off a slab `widest` wide, at the splash
  widest: WIDTH[1],
  fade: 250, // units over which the height falls by 1/e
  life: 30, // seconds
};
const PUSH = 2; // units a second of push for each unit of swell height
const MOST_TILT = 0.35; // radians
const MOST_PUSH = 3; // units a second

const NOTCH_HOLDS = 240; // seconds before a notch may close
const NOTCH_CLOSES = 30; // seconds it takes
const NOTCH_VIEW = 0.5; // cosine of 60 degrees: further off the view than this is out of it
const NOTCH_FAR = 900; // units: further off than this is out of it too

/** When a slab from under a top this high splashes, in seconds after its crack. */
export function splashAt(top) {
  return FALL_AT + Math.sqrt((2 * top) / FALL_GRAVITY);
}

/** Is there a front point within HEAR of the player? */
function frontNear(lines, { x, z }) {
  for (const line of lines ?? []) {
    for (let i = 0; i < line.x.length; i++) {
      if ((line.x[i] - x) ** 2 + (line.z[i] - z) ** 2 <= HEAR * HEAR) return true;
    }
  }
  return false;
}

function lengthOf({ x, z }) {
  let length = 0;
  for (let i = 1; i < x.length; i++) length += Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
  return length;
}

/** Units from an open line's ends to the middle of a slab. */
function endRoom({ mountain }, length) {
  return mountain && length < SHORT_FRONT ? END_SHARE * length : END_ROOM;
}

export function createCalving({ random = Math.random } = {}) {
  /** @type {CalvingEvent[]} the calvings under way, each as its latest event */
  const events = [];
  /** @type {Notch[]} */
  const notches = [];
  /** @type {Ring[]} */
  const rings = [];
  const nothing = Object.freeze([]);
  const water = { y: 0, tiltX: 0, tiltZ: 0, pushX: 0, pushZ: 0 };

  const between = ([least, most]) => least + (most - least) * random();

  /** @type {CalvingEvent[] | null} what the step under way has to give; none until something happens */
  let out = null;
  let wait;
  let near;
  let seen; // the lines last looked through for a near front
  let since; // seconds since then

  function clear() {
    events.length = 0;
    notches.length = 0;
    rings.length = 0;
    wait = between(FIRST_WAIT);
    near = false;
    seen = null;
    since = Infinity;
  }
  clear();

  /** Somewhere for a slab to break, in view if there is such a place; null if there is none. */
  function place({ player, viewX, viewZ, lines }) {
    const ends = []; // [x, z, the room to keep there]
    const rooms = []; // the widest slab each line has room for
    for (const line of lines) {
      const { x, z, closed } = line;
      if (closed) {
        rooms.push(Infinity);
        continue;
      }
      const length = lengthOf(line);
      const room = endRoom(line, length);
      rooms.push(length - 2 * room);
      ends.push([x[0], z[0], room], [x[x.length - 1], z[z.length - 1], room]);
    }
    const inView = [];
    const elsewhere = [];
    for (const [n, line] of lines.entries()) {
      const most = Math.min(WIDTH[1], rooms[n]);
      if (most < WIDTH[0]) continue;
      for (let i = 0; i < line.x.length; i++) {
        const x = line.x[i];
        const z = line.z[i];
        const d = Math.hypot(x - player.x, z - player.z);
        if (d < CLEAR_OF_PLAYER || d > HEAR || line.top[i] < LEAST_TOP) continue;
        if (notches.some((n) => Math.hypot(x - n.x, z - n.z) < CLEAR_OF_NOTCH)) continue;
        if (ends.some(([ex, ez, room]) => Math.hypot(x - ex, z - ez) < room)) continue;
        const facing = (x - player.x) * viewX + (z - player.z) * viewZ >= IN_VIEW * d;
        (facing ? inView : elsewhere).push({ line, i, most });
      }
    }
    const places = inView.length ? inView : elsewhere;
    return places.length ? places[Math.floor(random() * places.length)] : null;
  }

  function crack({ line, i, most }) {
    return {
      type: 'crack',
      slab: {
        x: line.x[i],
        z: line.z[i],
        nx: line.nx[i],
        nz: line.nz[i],
        width: between([WIDTH[0], most]),
        top: line.top[i],
        seed: random(),
        age: 0,
      },
    };
  }

  /** The pieces that a slab breaks into, side by side along where it stood. */
  function pieces({ x, z, nx, nz, width }, born) {
    const count = PIECES[0] + Math.floor(random() * (PIECES[1] - PIECES[0] + 1));
    return Array.from({ length: count }, (_, k) => {
      const along = width * ((k + random()) / count - 0.5);
      const out = between(PIECE_OUT);
      const speed = between(PIECE_DRIFT);
      const r = between([PIECE_RADIUS[0], Math.min(PIECE_RADIUS[1], width / 3)]);
      return {
        x: x + nx * out - nz * along,
        z: z + nz * out + nx * along,
        r,
        h: r * between(PIECE_STEEPNESS),
        seed: random(),
        born,
        vx: nx * speed,
        vz: nz * speed,
      };
    });
  }

  function emit(event) {
    (out ??= []).push(event);
  }

  /** Bring calving `n` to its next stage. */
  function reach(n, type, more) {
    events[n] = { type, slab: events[n].slab, ...more };
    emit(events[n]);
  }

  /** Age a calving under way, and give each stage it has come to. */
  function advance(n, dt, now) {
    const { slab } = events[n];
    slab.age += dt;
    const splash = splashAt(slab.top);
    if (events[n].type === 'crack' && slab.age >= FALL_AT) {
      reach(n, 'fall');
      notches.push({ x: slab.x, z: slab.z, width: slab.width, depth: 1, age: slab.age - FALL_AT, closing: false });
    }
    if (events[n].type === 'fall' && slab.age >= splash) {
      reach(n, 'splash');
      rings.push({ x: slab.x, z: slab.z, width: slab.width, age: slab.age - splash, slab });
    }
    if (events[n].type === 'splash' && slab.age >= splash + BERGS_AFTER) {
      reach(n, 'bergs', { bergs: pieces(slab, now) });
      events.splice(n, 1);
    }
  }

  function ageRings(dt) {
    for (let n = rings.length - 1; n >= 0; n--) {
      rings[n].age += dt;
      if (rings[n].age >= SWELL.life) rings.splice(n, 1);
    }
  }

  function ageNotches(dt, { player, viewX, viewZ }) {
    for (let n = notches.length - 1; n >= 0; n--) {
      const notch = notches[n];
      notch.age += dt;
      if (notch.closing) {
        notch.depth = Math.max(0, notch.depth - dt / NOTCH_CLOSES);
        if (notch.depth === 0) notches.splice(n, 1);
      } else if (notch.age > NOTCH_HOLDS) {
        const dx = notch.x - player.x;
        const dz = notch.z - player.z;
        const d = Math.hypot(dx, dz);
        notch.closing = d > NOTCH_FAR || dx * viewX + dz * viewZ < NOTCH_VIEW * d;
      }
    }
  }

  return {
    events,
    notches,
    rings,
    clear,

    /** Have the next slab break as soon as there is a place for it, for looking at one. */
    breakSoon() {
      wait = 0;
    },

    /**
     * Move everything on by `dt` seconds, and give what happened, in order.
     *
     * @param {object} ctx
     * @param {{x: number, z: number}} ctx.player
     * @param {number} ctx.viewX  with viewZ, the unit way the camera faces
     * @param {number} ctx.viewZ
     * @param {import('./iceFront.js').FrontLine[] | null} ctx.lines  each with `top`
     * @param {boolean} ctx.active  may slabs break here? Those that have cracked finish anyway
     * @param {number} ctx.now  the clock of the berg field, for the bergs' `born`
     * @returns {readonly CalvingEvent[]}
     */
    step(dt, ctx) {
      // Without it the bergs would melt at the wrong time, or never be seen, and say nothing
      if (!Number.isFinite(ctx.now)) throw new TypeError('calving.step needs ctx.now');
      if (!(dt > 0)) return nothing;
      ageRings(dt);
      ageNotches(dt, ctx);
      // Backwards, as a calving that is done leaves the list
      for (let n = events.length - 1; n >= 0; n--) advance(n, dt, ctx.now);

      since += dt;
      if (!ctx.active) {
        near = false;
        since = Infinity; // look again as soon as it is active
      } else if (since >= LOOK_EVERY || ctx.lines !== seen) {
        near = frontNear(ctx.lines, ctx.player);
        seen = ctx.lines;
        since = 0;
      }
      // One at most in a step, however long: nothing is owed for the time gone by
      if (near) wait -= dt;
      if (near && wait <= 0) {
        const found = place(ctx);
        if (found) {
          const event = crack(found);
          events.push(event);
          emit(event);
        }
        wait = found ? between(WAIT) : RETRY;
      }
      const happened = out ?? nothing;
      out = null;
      return happened;
    },

    /**
     * What the swell does to the water at (x, z): `y` up, `tiltX` and `tiltZ` in radians about the
     * world's x and z axes (as three.js turns), `pushX` and `pushZ` in units a second. The answer
     * is one object, overwritten by the next call.
     */
    swellAt(x, z) {
      let y = 0;
      let slopeX = 0;
      let slopeZ = 0;
      let pushX = 0;
      let pushZ = 0;
      for (const ring of rings) {
        const dx = x - ring.x;
        const dz = z - ring.z;
        const r = Math.hypot(dx, dz);
        const behind = SWELL.speed * ring.age - r; // units behind the front of the ring
        if (behind <= 0 || behind >= SWELL.packet) continue;
        const height = SWELL.height * (ring.width / SWELL.widest) * Math.exp(-r / SWELL.fade);
        const k = (2 * Math.PI * SWELL.waves) / SWELL.packet;
        const swelling = Math.sin((Math.PI * behind) / SWELL.packet);
        // The water rises in waves and is never drawn down: the sea is drawn flat, and would cover a
        // boat in a trough
        const wave = (1 + Math.sin(k * behind)) / 2;
        y += height * swelling * wave;
        if (r === 0) continue;
        // How the water rises going outwards, which is towards the front of the ring
        const envelopeRises = (Math.PI / SWELL.packet) * Math.cos((Math.PI * behind) / SWELL.packet);
        const slope = -height * (envelopeRises * wave + swelling * (k / 2) * Math.cos(k * behind));
        slopeX += (slope * dx) / r;
        slopeZ += (slope * dz) / r;
        // Always outwards, so that a boat is nudged along and not only rocked
        pushX += (PUSH * height * swelling * dx) / r;
        pushZ += (PUSH * height * swelling * dz) / r;
      }
      const tiltX = Math.atan(0 - slopeZ); // not -atan, which gives -0 on flat water
      const tiltZ = Math.atan(slopeX);
      const tilt = Math.min(1, MOST_TILT / Math.hypot(tiltX, tiltZ));
      const push = Math.min(1, MOST_PUSH / Math.hypot(pushX, pushZ));
      water.y = y;
      water.tiltX = tiltX * tilt;
      water.tiltZ = tiltZ * tilt;
      water.pushX = pushX * push;
      water.pushZ = pushZ * push;
      return water;
    },
  };
}
