/**
 * The shapes of icebergs (icebergs.js): one mesh for each kind, drawn many times over. A shape is
 * blocks of ice, each cut out by flat planes, run into one: that gives the sharp edges and flat
 * faces of broken ice. It is 1 high and 1 in radius over the water, whose surface is y = 0, and goes
 * on down below it.
 *
 * Pure JS (no three.js, no DOM).
 */
import { hash, normals } from './iceWallShape.js';

const AROUND = 44; // columns of vertices round a shape
const ROWS = 15; // and rows, from its underside to its top
const CORE = 0.16; // height of the point inside a shape that all of it can be seen from
const BASE = -0.75; // how far down it goes
const GLOW_REACH = 0.42; // how far the glow round it reaches

/** A plane by the way it faces (`turn` round the shape, `tilt` up from level, in radians) and a
 *  point on it: [nx, ny, nz, distance from the core]. */
function plane(turn, tilt, x, y, z) {
  const n = [Math.cos(turn) * Math.cos(tilt), Math.sin(tilt), Math.sin(turn) * Math.cos(tilt)];
  return [...n, n[0] * x + n[1] * (y - CORE) + n[2] * z];
}

/** Steep sides round a block, `count` of them, `out` from the core and up to `rough` nearer. */
function sides(random, count, out, rough, tilt) {
  return Array.from({ length: count }, (_, k) => {
    const turn = ((k + 0.7 * random()) / count) * 2 * Math.PI;
    const d = out - rough * random();
    return plane(turn, tilt * (0.4 + 0.9 * random()), Math.cos(turn) * d, 0, Math.sin(turn) * d);
  });
}

/** A peak at (x, y, z): `count` steep planes that all pass through it. */
function peak(random, count, x, y, z, steep) {
  return Array.from({ length: count }, (_, k) => {
    const turn = ((k + 0.7 * random()) / count) * 2 * Math.PI;
    return plane(turn, steep * (0.6 + 0.8 * random()), x, y, z);
  });
}

/** The blocks of each kind, in the order of BERG_KINDS: lists of planes. */
const BLOCKS = [
  // Tabular: a level top with cliffs round it, and a lower step
  (random) => [
    [...sides(random, 9, 0.9, 0.2, 0.1), plane(0.6, 1.5, 0, 1, 0), plane(2.2, 0.75, 0.62, 1, 0.5)],
    [...sides(random, 7, 1, 0.25, 0.14), plane(3.6, 1.42, 0, 0.62, 0)],
  ],
  // Low: worn down, with a few broad faces
  (random) => [
    [...sides(random, 8, 1, 0.25, 0.3), plane(0.4, 1.2, 0, 0.72, 0), plane(2.7, 1.05, 0, 0.75, 0), plane(4.6, 1.0, 0, 0.8, 0)],
    [...sides(random, 6, 0.62, 0.15, 0.25), plane(1.5, 1.2, 0.1, 1, 0.1), plane(4.2, 0.9, 0, 1, 0)],
  ],
  // Wedge: a tilted table, high on one side, and a fallen block against it
  (random) => [
    [...sides(random, 8, 0.86, 0.2, 0.12), plane(0.2, 1.05, -0.5, 0.92, 0)],
    [...sides(random, 5, 0.98, 0.2, 0.3), plane(3.5, 1.15, 0, 0.4, 0)],
    peak(random, 5, -0.36, 1, 0.2, 0.6),
  ],
  // Pinnacle: peaks of different heights on a broad foot
  (random) => [
    peak(random, 6, -0.12, 1.05, -0.1, 0.36),
    peak(random, 5, 0.42, 0.72, 0.22, 0.4),
    peak(random, 5, -0.5, 0.55, 0.4, 0.45),
    [...sides(random, 8, 1, 0.3, 0.35), plane(1.2, 1.2, 0, 0.3, 0)],
  ],
];

/** How far it is from the core to the outside of a shape, along a unit vector. */
function outwards(blocks, x, y, z) {
  let far = 0;
  for (const planes of blocks) {
    let near = Infinity;
    for (const [nx, ny, nz, d] of planes) {
      const facing = nx * x + ny * y + nz * z;
      if (facing > 1e-6) near = Math.min(near, d / facing);
    }
    far = Math.max(far, near);
  }
  return y < 0 ? Math.min(far, (BASE - CORE) / y) : far;
}

/**
 * @param {number} kind  0 to 3: a place in BERG_KINDS
 * @returns {{position: Float32Array, normal: Float32Array, index: Uint16Array, glow: {position: Float32Array, index: Uint16Array}}}
 *        `glow` is a flat patch at the water: x and z, and in place of y how far out it is from the
 *        ice's own edge, 0 there and within, 1 at its rim.
 */
export function buildBergShape(kind) {
  let count = 0;
  const random = () => hash(kind, count++, 7);
  const blocks = BLOCKS[kind](random);
  const position = [];
  const index = [];
  const turnOf = (c) => (c / AROUND) * 2 * Math.PI;
  for (let r = 0; r <= ROWS; r++) {
    const up = ((r / ROWS) * 2 - 1) * (Math.PI / 2);
    for (let c = 0; c < AROUND; c++) {
      const [x, y, z] = [Math.cos(turnOf(c)) * Math.cos(up), Math.sin(up), Math.sin(turnOf(c)) * Math.cos(up)];
      // Chipped a little, but whole at its two poles
      const chip = 1 - 0.05 * hash(c, r, 40 + kind) * Math.cos(up);
      const d = outwards(blocks, x, y, z) * chip;
      position.push(x * d, CORE + y * d, z * d);
    }
  }
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < AROUND; c++) {
      const a = r * AROUND + c;
      const b = r * AROUND + ((c + 1) % AROUND);
      index.push(a, a + AROUND, b, b, a + AROUND, b + AROUND);
    }
  }

  // To its proper size: 1 high, and nowhere further out than 1 over the water
  let high = 0;
  let wide = 0;
  for (let i = 0; i < position.length; i += 3) {
    high = Math.max(high, position[i + 1]);
    if (position[i + 1] > -0.1) wide = Math.max(wide, Math.hypot(position[i], position[i + 2]));
  }
  for (let i = 0; i < position.length; i += 3) {
    position[i] /= wide;
    position[i + 2] /= wide;
    if (position[i + 1] > 0) position[i + 1] /= high;
  }

  const glow = { position: [0, 0, 0], index: [] };
  const level = -CORE;
  for (let c = 0; c < AROUND; c++) {
    const [x, z] = [Math.cos(turnOf(c)), Math.sin(turnOf(c))];
    // The edge at the water: out from the core until the ray is as low as the surface
    let edge = 0;
    for (let d = 0.02; d < 1.6; d += 0.02) {
      const length = Math.hypot(d, level);
      if (outwards(blocks, (x * d) / length, level / length, (z * d) / length) >= length) edge = d;
    }
    for (const out of [0, 0.35, 1]) {
      const d = edge / wide + GLOW_REACH * out * (out < 1 ? 1 : 0.8 + 0.2 * hash(c >> 1, kind, 9));
      glow.position.push(x * d, out, z * d);
    }
    const a = 1 + c * 3;
    const b = 1 + ((c + 1) % AROUND) * 3;
    glow.index.push(0, b, a);
    for (const k of [0, 1]) glow.index.push(a + k, b + k, a + k + 1, a + k + 1, b + k, b + k + 1);
  }
  return {
    position: Float32Array.from(position),
    normal: normals(position, index),
    index: Uint16Array.from(index),
    glow: { position: Float32Array.from(glow.position), index: Uint16Array.from(glow.index) },
  };
}
