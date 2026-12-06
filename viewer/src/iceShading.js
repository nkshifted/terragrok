// Ice class carried in the climate raster's alpha (see experiments/chart.py pack_climate):
// 255 = no BedMachine coverage, otherwise 254 - round(254 * ice/cover) (254 bare, 0 all ice).
// Pure: no three.js, no DOM.

/** Ice fraction 0..1 from a 0..255 alpha, or null where BedMachine does not cover the point. */
export function iceCoverFromAlpha(a) {
  if (a >= 254.5) return null;
  return Math.min(1, Math.max(0, (254 - a) / 254));
}

/** GLSL counterpart: takes the texture's 0..1 alpha, returns -1.0 for "not covered". */
export const ICE_GLSL = /* glsl */ `
float iceCoverFromAlpha(float a01) {
  float a = a01 * 255.0;
  if (a >= 254.5) return -1.0;
  return clamp((254.0 - a) / 254.0, 0.0, 1.0);
}
`;
