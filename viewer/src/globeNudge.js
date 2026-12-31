// The nudge behind the globe's surface detail (terragrok-ixf), in plain JavaScript: no three.js,
// so the globe page and node (experiments/stage1_patch.mjs) both run it.
//
// The globe's shader reads the planet's grids at a direction pushed about by noise, which is what
// makes coasts wander instead of following the grid's cells. Stage 2 has to be given the same
// pushed-about planet, or a patch's coast would not be where the globe drew it. So the noise, the
// octaves and the push are defined once, here: the shader's lines are written out from this table
// (nudgeGlsl) and nudgeDir does the same sum on the CPU.

export const NOISE_SIZE = 64;

/**
 * One octave reads the noise volume at `freq` turns per unit of the unit sphere's coordinates and
 * pushes the direction by `amp` times three of its four channels, in `swizzle` order.
 */
// Sized for a planet of 384 cells a face (a cell is 0.0041 radians): the widest octave wanders
// over a few cells and pushes by up to a cell or two, the finest is a fortieth of a cell. They
// were three times as wide and as strong when the planet had 128 cells a face (terragrok-ul3).
export const NUDGE_OCTAVES = [
  { name: 'nA', freq: 2.4, offset: [0.13, 0.71, 0.37], amp: 0.01, swizzle: 'xyz' },
  { name: 'nB', freq: 6.9, offset: [0.57, 0.19, 0.83], amp: 0.005, swizzle: 'xyz' },
  { name: 'nC', freq: 19.2, offset: [0.31, 0.47, 0.05], amp: 0.0022, swizzle: 'yzx' },
  { name: 'nD', freq: 54, offset: [0.91, 0.23, 0.61], amp: 0.00087, swizzle: 'zxy' },
  { name: 'nE', freq: 156, offset: [0.43, 0.67, 0.29], amp: 0.00033, swizzle: 'xyz' },
];

let noiseBytes = null;

/** The 64^3 RGBA volume of random bytes the shader's noise texture holds: the same on every planet. */
export function globeNoiseBytes() {
  if (noiseBytes) return noiseBytes;
  const data = new Uint8Array(NOISE_SIZE ** 3 * 4);
  let s = 429;
  for (let i = 0; i < data.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    data[i] = s >>> 24;
  }
  noiseBytes = data;
  return data;
}

const glslFloat = (v) => (Number.isInteger(v) ? `${v}.0` : String(v));

/**
 * The shader's side: assigns each octave's `vec4` (which the shader declares) and sums `warp`.
 * `detailNoise(p, freq, offset)` is in globeDetail.js.
 */
export function nudgeGlsl(dir = 'U') {
  const reads = NUDGE_OCTAVES.map(
    (o) => `${o.name} = detailNoise(${dir}, ${glslFloat(o.freq)}, vec3(${o.offset.map(glslFloat).join(', ')}));`
  );
  const sum = NUDGE_OCTAVES.map((o) => `${o.name}.${o.swizzle} * ${glslFloat(o.amp)}`).join(' + ');
  return `${reads.join('\n')}\nvec3 warp = ${sum};`;
}

const AXIS = { x: 0, y: 1, z: 2 };
const tmp = [0, 0, 0, 0];

/** The volume at (x, y, z) in turns, as the graphics card reads its finest level: tiled, blended between the eight texels round the point. */
function readNoise(data, x, y, z, out) {
  const S = NOISE_SIZE;
  const gx = x * S - 0.5;
  const gy = y * S - 0.5;
  const gz = z * S - 0.5;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const z0 = Math.floor(gz);
  const fx = gx - x0;
  const fy = gy - y0;
  const fz = gz - z0;
  const xa = ((x0 % S) + S) % S;
  const ya = ((y0 % S) + S) % S;
  const za = ((z0 % S) + S) % S;
  const xb = (xa + 1) % S;
  const yb = (ya + 1) % S;
  const zb = (za + 1) % S;
  const i000 = ((za * S + ya) * S + xa) * 4;
  const i100 = ((za * S + ya) * S + xb) * 4;
  const i010 = ((za * S + yb) * S + xa) * 4;
  const i110 = ((za * S + yb) * S + xb) * 4;
  const i001 = ((zb * S + ya) * S + xa) * 4;
  const i101 = ((zb * S + ya) * S + xb) * 4;
  const i011 = ((zb * S + yb) * S + xa) * 4;
  const i111 = ((zb * S + yb) * S + xb) * 4;
  for (let c = 0; c < 4; c++) {
    const near =
      (data[i000 + c] * (1 - fx) + data[i100 + c] * fx) * (1 - fy) + (data[i010 + c] * (1 - fx) + data[i110 + c] * fx) * fy;
    const far =
      (data[i001 + c] * (1 - fx) + data[i101 + c] * fx) * (1 - fy) + (data[i011 + c] * (1 - fx) + data[i111 + c] * fx) * fy;
    out[c] = (near * (1 - fz) + far * fz) / 255 - 0.5;
  }
  return out;
}

/** How far apart an octave's texels are, in radians on the unit sphere. */
export const octaveTexelRad = (o) => 1 / (NOISE_SIZE * o.freq);

/**
 * The direction the globe reads the planet at, for the point drawn at (x, y, z).
 *
 * `cellRad` is how far apart the caller's samples are. A grid cannot hold a wiggle narrower than
 * two of its cells, so an octave whose texels are finer than that is left out (the graphics card
 * does much the same, fading an octave out when a pixel covers many texels). Kept, such an octave
 * reached Stage 2 as speckle along the coast that its coast lock then smoothed away, and the patch
 * followed the nudged coast less well for it (terragrok-ixf). The default keeps every octave (the
 * globe seen from close up).
 */
export const NUDGE_CELLS_PER_TEXEL = 2;

export function nudgeDir(x, y, z, out = [0, 0, 0], cellRad = 0) {
  const data = globeNoiseBytes();
  let wx = 0;
  let wy = 0;
  let wz = 0;
  for (const o of NUDGE_OCTAVES) {
    if (octaveTexelRad(o) < cellRad * NUDGE_CELLS_PER_TEXEL) break;
    readNoise(data, x * o.freq + o.offset[0], y * o.freq + o.offset[1], z * o.freq + o.offset[2], tmp);
    wx += tmp[AXIS[o.swizzle[0]]] * o.amp;
    wy += tmp[AXIS[o.swizzle[1]]] * o.amp;
    wz += tmp[AXIS[o.swizzle[2]]] * o.amp;
  }
  const px = x + wx;
  const py = y + wy;
  const pz = z + wz;
  const l = Math.hypot(px, py, pz) || 1;
  out[0] = px / l;
  out[1] = py / l;
  out[2] = pz / l;
  return out;
}
