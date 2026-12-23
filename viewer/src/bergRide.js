/**
 * Standing on icebergs, and riding along with one: the explorer on foot.
 *
 * The feet are on the ice as it is drawn: a vertical line is met with the berg's own shape
 * (icebergShape.js), lying as bergPose has it, on the water's level under its middle.
 *
 * Pure JS (no three.js, no DOM). Heights here are the explorer's: times the vertical scale.
 */
import { buildBergShape } from './icebergShape.js';
import { bergKind, bergPose } from './icebergs.js';

const LEAST_RADIUS = 1.5; // units: less than any that calves. What is left of one that melts carries nobody
const SETTLED = 5; // seconds after calving before one can be boarded: until then it comes up and bobs
const LOWEST = 0.1; // ice lower than this over the water is awash
const CLIMB = 7; // units a second up steep ice
const STEP_DOWN = 1.2; // units that a foot reaches down in a step; further is a fall,
const STEP_TIME = 0.025; // but a longer frame than this, in seconds, is a longer step
const LANDING = 0.5; // units between the places looked at, from a berg's edge to its middle, to step off a boat
const EVEN = 0.6; // units that the ice may rise from one of them to the next where one steps down

const shapes = [];
function shapeOf(kind) {
  return (shapes[kind] ??= buildBergShape(kind));
}

/**
 * How high a berg's ice stands at (dx, dz) from its middle, before the vertical scale and over the
 * water's level, or null where there is none.
 * @param {object} berg  from createBergField's list or around
 */
export function bergTop(berg, dx, dz, now) {
  const { turnX, turnY, turnZ, y, across, up } = bergPose(berg, now);
  const [a, b] = [Math.cos(turnX), Math.sin(turnX)];
  const [c, d] = [Math.cos(turnY), Math.sin(turnY)];
  const [e, f] = [Math.cos(turnZ), Math.sin(turnZ)];
  // The columns of three.js's matrix for these turns, in the order XYZ, are where the shape's own x,
  // y and z point. The vertical line is brought into the shape: a point `o` on it, and its way `w`
  const X = [c * e, a * f + b * e * d, b * f - a * e * d];
  const Y = [-c * f, a * e - b * f * d, b * e + a * f * d];
  const Z = [d, -b * c, a * c];
  const into = ([px, py, pz], over) => (px * dx - py * y + pz * dz) / over;
  const [ox, oy, oz] = [into(X, across), into(Y, up), into(Z, across)];
  const [wx, wy, wz] = [X[1] / across, Y[1] / up, Z[1] / across];
  const { position: p, index } = shapeOf(bergKind(berg));
  let top = null;
  for (let i = 0; i < index.length; i += 3) {
    const [k, l, m] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3];
    const [ux, uy, uz] = [p[l] - p[k], p[l + 1] - p[k + 1], p[l + 2] - p[k + 2]];
    const [vx, vy, vz] = [p[m] - p[k], p[m + 1] - p[k + 1], p[m + 2] - p[k + 2]];
    // Where the line crosses the triangle's plane, as shares of its sides u and v
    const [hx, hy, hz] = [wy * vz - wz * vy, wz * vx - wx * vz, wx * vy - wy * vx];
    const det = ux * hx + uy * hy + uz * hz;
    if (Math.abs(det) < 1e-12) continue;
    const [sx, sy, sz] = [ox - p[k], oy - p[k + 1], oz - p[k + 2]];
    const su = (sx * hx + sy * hy + sz * hz) / det;
    if (su < -1e-6 || su > 1 + 1e-6) continue;
    const [qx, qy, qz] = [sy * uz - sz * uy, sz * ux - sx * uz, sx * uy - sy * ux];
    const sv = (wx * qx + wy * qy + wz * qz) / det;
    if (sv < -1e-6 || su + sv > 1 + 1e-6) continue;
    const at = (vx * qx + vy * qy + vz * qz) / det;
    if (top === null || at > top) top = at;
  }
  return top;
}

/**
 * The explorer's footing on the bergs. `walker` below is the explorer: `pos` {x, y, z}, `velY` and
 * `grounded`. Each frame, after the field's step: carry; then, on foot, move for a step of theirs,
 * settle in place of falling if they are on the ice and not in the air, or meet after a fall; and last,
 * done.
 *
 * @param {object} opts
 * @param {ReturnType<typeof import('./icebergs.js').createBergField>} opts.field
 * @param {(x: number, z: number) => number} opts.waterAt  the height of the water's surface
 * @param {() => number} opts.vScale  the vertical scale
 */
export function createBergRide({ field, waterAt, vScale }) {
  let berg = null; // the one that carries the explorer
  let middle = [0, 0]; // where it was
  let last = [0, 0, 0]; // where the explorer was at `done`: x, z and y
  let standing = false; // were they on its top, not still climbing or in a jump?
  let climbing = false;

  /** Is a berg large enough to stand on, now? */
  function carries(b) {
    const { scale } = b.scale === undefined ? (field.around(...field.placeOf(b)).find((n) => n.berg === b) ?? { scale: 0 }) : b;
    return b.r * scale >= LEAST_RADIUS && (b.born === null || field.time - b.born >= SETTLED);
  }

  /** The highest ice at a place that one can stand on: {y, berg}, or null. */
  function topAt(x, z) {
    let best = null;
    for (const b of field.around(x, z)) {
      if (!carries(b)) continue;
      const raw = bergTop(b, x - b.x, z - b.z, field.time);
      if (raw === null || raw < LOWEST) continue;
      const y = raw * vScale() + waterAt(b.x, b.z);
      if (!best || y > best.y) best = { y, berg: b.berg };
    }
    return best;
  }

  function board(next) {
    berg = next;
    middle = field.placeOf(berg);
  }

  function leave() {
    berg = null;
    standing = false;
    climbing = false;
  }

  return {
    topAt,
    carries,
    leave,

    /** Is the explorer on a berg, or in a jump off one? */
    get on() {
      return berg !== null;
    },
    /** How large the berg was that they are on, before it melted: its radius, or 0. */
    get radius() {
      return berg?.r ?? 0;
    },
    get climbing() {
      return climbing;
    },

    /** Take the explorer along with their berg. One who has been put elsewhere is off it. */
    carry(walker) {
      climbing = false;
      if (!berg) return;
      if (Math.hypot(walker.pos.x - last[0], walker.pos.z - last[1]) > 1e-3) {
        leave();
        return;
      }
      const [x, z] = field.placeOf(berg);
      walker.pos.x += x - middle[0];
      walker.pos.z += z - middle[1];
      middle = [x, z];
      const top = standing && walker.grounded && topAt(walker.pos.x, walker.pos.z);
      if (top) walker.pos.y = top.y; // up and down with it
      else if (!standing && walker.grounded) walker.pos.y = last[2]; // still climbing, from where they were
    },

    /** The frame is over: the explorer stays here until the next carry. */
    done(walker) {
      last = [walker.pos.x, walker.pos.z, walker.pos.y];
    },

    /**
     * A step on the ice, or from the water or the air against its side: that is climbed, slowly.
     * @returns {boolean} false if there is no ice for it, and it is a step like any other
     */
    move(walker, x, z, dt) {
      const { pos } = walker;
      const top = topAt(x, z);
      if (!top) return false;
      const rise = top.y - pos.y;
      // Over it in the air, or beside a jump
      if (!walker.grounded && rise <= 0) return false;
      const reach = CLIMB * dt;
      if (rise <= reach) {
        pos.x = x;
        pos.z = z;
        if (rise > 0) pos.y = top.y;
      } else {
        const share = reach / rise;
        pos.x += (x - pos.x) * share;
        pos.z += (z - pos.z) * share;
        pos.y += reach;
        climbing = true;
      }
      board(top.berg);
      walker.grounded = true;
      walker.velY = 0;
      return true;
    },

    /** Feet to the ice: up to its top at once or bit by bit, down if it is a step, else a fall. */
    settle(walker, dt) {
      const { pos } = walker;
      const top = topAt(pos.x, pos.z);
      standing = false;
      if (climbing) return; // `move` has seen to it, by ice that may be only beside them
      if (!top || pos.y - top.y > STEP_DOWN * Math.max(1, dt / STEP_TIME)) {
        if (!top) leave();
        walker.grounded = false;
        walker.velY = 0;
        return;
      }
      climbing = top.y - pos.y > CLIMB * dt;
      pos.y = Math.min(top.y, pos.y + CLIMB * dt);
      if (pos.y > top.y || !climbing) pos.y = top.y;
      standing = !climbing;
      walker.velY = 0;
      board(top.berg);
    },

    /**
     * In the air, fallen from `fromY` to where they are now: come down on the ice, or, if it is its
     * side that they have come against, hold on there and climb.
     * @returns {boolean} false if there is no ice, or they are over it
     */
    meet(walker, fromY, dt) {
      const top = topAt(walker.pos.x, walker.pos.z);
      if (!top || walker.pos.y > top.y) return false;
      this.land(walker, top);
      if (fromY < top.y - STEP_DOWN) {
        walker.pos.y = fromY + Math.min(CLIMB * dt, top.y - fromY);
        standing = false;
        climbing = true;
      }
      return true;
    },

    /** Stand on the ice at `top`, from topAt. */
    land(walker, top) {
      board(top.berg);
      walker.pos.y = top.y;
      walker.velY = 0;
      walker.grounded = true;
      standing = true;
      climbing = false;
    },

    /**
     * Where one steps off a boat at (x, z) onto a berg whose side is within `reach` of it: {x, z,
     * distance, top}, or null. The first even place in from its edge.
     */
    landing(x, z, reach) {
      const hit = field.touching(x, z, reach, carries);
      if (!hit) return null;
      const [bx, bz] = field.placeOf(hit.berg);
      const off = Math.hypot(x - bx, z - bz);
      let before = null;
      let best = null;
      for (let d = Math.min(off, hit.berg.r); d > 0; d -= LANDING) {
        const at = { x: bx + hit.nx * d, z: bz + hit.nz * d, distance: off - d };
        const top = topAt(at.x, at.z);
        if (top?.berg === hit.berg) {
          best ??= { ...at, top };
          if (before !== null && Math.abs(top.y - before) <= EVEN * vScale()) return { ...at, top };
        }
        before = top?.berg === hit.berg ? top.y : null;
      }
      return best;
    },
  };
}
