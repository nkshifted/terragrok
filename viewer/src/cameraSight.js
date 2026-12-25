// The camera that follows the explorer, kept where the ground does not hide them. Pure: no three.js, no DOM.

const STEP = 2; // units between the places looked at along the line of sight
const CLEAR = 0.4; // units that the line stays above the ground
/** As steep as the camera is ever turned, in radians. */
export const TOP = 1.25;
// How quickly it gives way and comes back, a second: soon out from behind a crest, slowly down after it
const GIVE_WAY = 15;
const COME_BACK = 2.2;
// ...but no faster than this, in radians and in units a second: by a cliff it would lurch
const SWING = 3;
const DRAW_IN = 25;

/**
 * Where the camera can see the explorer from: { pitch, dist }, the pitch no lower and the distance no
 * longer than asked. Of a higher camera and a nearer one it takes what moves it least: over a crest it
 * goes up, and from a cliff at the explorer's back it comes nearer.
 * @param {(x: number, z: number) => number} height  the ground's
 * @param {{x: number, y: number, z: number}} target  what the camera turns about
 * @param {number} seenY  the height of what is to be seen, straight below the target
 * @param {{yaw: number, pitch: number, dist: number}} rig  where it would like to be
 * @param {number} floor  the nearest it may come
 */
export function seeOver(height, target, seenY, { yaw, pitch, dist }, floor) {
  const [sx, sz] = [Math.sin(yaw), Math.cos(yaw)];
  const drop = target.y - seenY;
  // How steeply a line from what is to be seen must rise to clear the ground at each place. Only a place
  // steeper than all before it counts: the camera is either short of it or over it
  const steps = [];
  const far = Math.cos(Math.max(pitch, 0)) * dist;
  const points = Math.max(1, Math.ceil(far / STEP));
  let steepest = -Infinity;
  for (let i = 1; i <= points; i++) {
    const d = (far * i) / points;
    const slope = (height(target.x + sx * d, target.z + sz * d) + CLEAR - seenY) / d;
    if (slope <= steepest) continue;
    steepest = slope;
    steps.push({ slope, before: (far * (i - 1)) / points });
  }
  /** The least pitch from which a camera d away sees them. */
  const pitchAt = (d) => {
    let least = pitch;
    for (const { slope, before } of steps) {
      const over = Math.atan(slope) - Math.asin(Math.min(1, drop / (d * Math.hypot(1, slope))));
      const short = Math.acos(Math.min(1, before / d));
      least = Math.max(least, Math.min(over, short));
    }
    return least;
  };
  // What a place costs: how far it is turned up and brought in, and more where it is steeper than allowed
  const top = Math.max(TOP, pitch);
  const place = (d) => {
    const least = pitchAt(d);
    return { pitch: Math.min(least, top), dist: d, cost: Math.min(least, top) - pitch + (dist - d) / dist + (least > top ? 9 : 0) };
  };
  let best = place(dist);
  for (let d = dist - STEP; best.cost > 0 && d > floor - STEP; d -= STEP) {
    const nearer = place(Math.min(dist, Math.max(d, floor)));
    if (nearer.cost < best.cost) best = nearer;
  }
  return { pitch: best.pitch, dist: best.dist };
}

/** Moves `now`, { lift, cut } (what the ground adds to the pitch and takes from the distance), towards
 *  `want` over dt seconds. */
export function easeSight(now, want, dt) {
  for (const key of ['lift', 'cut']) {
    const rate = want[key] > now[key] ? GIVE_WAY : COME_BACK;
    const step = (want[key] - now[key]) * (1 - Math.exp(-rate * dt));
    now[key] += Math.min(step, (key === 'lift' ? SWING : DRAW_IN) * dt);
  }
  return now;
}
