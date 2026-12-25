// The camera that follows the explorer, kept where the ground does not hide them. Pure: no three.js, no DOM.

const STEP = 2; // units between the places looked at along the line of sight
const CLEAR = 0.4; // units that the line stays above the ground
// How steeply the camera may be raised to look over the ground, in radians. Where that is not enough, as
// before a cliff at one's back, it comes nearer instead
const STEEPEST = 0.95;
const TOP = 1.25; // as steep as one can turn it by hand: for a cliff that is nearer still
// How quickly it gives way and comes back, a second: soon out from behind a crest, slowly down after it
const GIVE_WAY = 15;
const COME_BACK = 2.2;
const SWING = 3; // radians a second that it goes up at most: on a cliff it would lurch

/**
 * Where the camera can see the explorer from: { pitch, dist }, the pitch no lower and the distance no
 * longer than asked.
 * @param {(x: number, z: number) => number} height  the ground's
 * @param {{x: number, y: number, z: number}} target  what the camera turns about
 * @param {number} seenY  the height of what is to be seen, straight below the target
 * @param {{yaw: number, pitch: number, dist: number}} rig  where it would like to be
 * @param {number} floor  the nearest it may come
 */
export function seeOver(height, target, seenY, { yaw, pitch, dist }, floor) {
  const [sx, sz] = [Math.sin(yaw), Math.cos(yaw)];
  const drop = target.y - seenY;
  // The pitch from which a camera d away looks along a line rising by `slope` from what is to be seen
  const pitchFor = (slope, d) => Math.atan(slope) - Math.asin(Math.min(1, drop / (d * Math.hypot(1, slope))));
  const far = Math.cos(pitch) * dist;
  const points = Math.max(1, Math.ceil(far / STEP));
  let slope = -Infinity;
  for (let i = 1; i <= points; i++) {
    const d = (far * i) / points;
    const next = Math.max(slope, (height(target.x + sx * d, target.z + sz * d) + CLEAR - seenY) / d);
    if (next > slope && pitchFor(next, dist) > Math.max(pitch, STEEPEST)) {
      // Too steep to look over from here on: stop short of it
      const nearer = Math.max(floor, (far * (i - 1)) / points / Math.cos(pitch));
      if (nearer <= floor) slope = next;
      return { pitch: Math.max(pitch, Math.min(TOP, pitchFor(slope, nearer))), dist: Math.min(dist, nearer) };
    }
    slope = next;
  }
  return { pitch: Math.max(pitch, Math.min(TOP, pitchFor(slope, dist))), dist };
}

/** Moves `now`, { lift, cut } (what the ground adds to the pitch and takes from the distance), towards
 *  `want` over dt seconds. */
export function easeSight(now, want, dt) {
  for (const key of ['lift', 'cut']) {
    const rate = want[key] > now[key] ? GIVE_WAY : COME_BACK;
    const step = (want[key] - now[key]) * (1 - Math.exp(-rate * dt));
    now[key] += key === 'lift' ? Math.min(step, SWING * dt) : step;
  }
  return now;
}
