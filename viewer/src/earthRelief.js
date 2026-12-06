// How far the bake stretched BedMachine-covered land at a latitude (experiments/earth_ice.py
// relief_factor): k = clip(target / (base * cos lat), 1, kMax), factor = 1 + (k - 1) * c, where
// c = clip(2 * cover - 1, 0, 1): land with cover below a half lies beyond BedMachine and is not
// stretched. The explorer's readout divides by it to show true metres. Pure: no three.js, no DOM.

/** @param {number} latDeg @param {number} cover 0..1 @param {{target:number,kMax:number,base:number}} relief */
export function reliefFactor(latDeg, cover, relief) {
  const c = Math.cos((latDeg * Math.PI) / 180);
  const k = Math.min(relief.kMax, Math.max(1, relief.target / (relief.base * c)));
  const eff = Math.min(1, Math.max(0, 2 * cover - 1));
  return 1 + (k - 1) * eff;
}

/** The bake's constants (earth_ice.RELIEF_TARGET, RELIEF_K_MAX, round(base_exaggeration(V_SCALE), 5)).
 *  Planet-wide, so they serve tiles whose metadata predates them. Kept in step with Python by
 *  tests that pin the same numbers on both sides (tests/test_earth_bake_relief.py). */
export const RELIEF_DEFAULTS = Object.freeze({ target: 1.5, kMax: 3, base: 3.13086 });

/** The relief constants for a tile's `meta.earth`: its own record, else the defaults; null when
 *  the world is not an Earth tile. @param {{relief?:{target:number,kMax:number,base:number}}|undefined|null} earth */
export function reliefConstants(earth) {
  if (!earth) return null;
  return earth.relief ?? RELIEF_DEFAULTS;
}

/** What the elevation readout divides by: the factor where the ground under the point is land
 *  BedMachine covers, else 1. The bake stretched land only, so a glider's altitude over covered
 *  sea is not divided. @param {number} latDeg @param {boolean} covered @param {boolean} groundIsLand
 *  @param {{target:number,kMax:number,base:number}|null} relief */
export function readoutReliefFactor(latDeg, covered, groundIsLand, relief) {
  if (!relief || !groundIsLand) return 1;
  return reliefFactor(latDeg, covered ? 1 : 0, relief);
}
