// Where snow lies outside the ice: where the warmest month stays below a line that rises with height
// (docs/superpowers/specs/2026-12-23-land-looks-design.md). In JavaScript for what is placed on the
// ground, and in GLSL for the ground itself: the two must agree. Pure: no three.js, no DOM.

const LOW_C = 4;
const HIGH_C = 8.5;
const LOW_M = 500;
const HIGH_M = 1800;
const NOISE_C = 2.2;
/** Degrees below the line at which the snow is whole. */
const EDGE_C = 1.2;

const clamp01 = (x) => Math.min(1, Math.max(0, x));

/**
 * The warmest month, in °C, below which snow lies.
 * @param {number} elevRealM  height in real metres
 * @param {number} shiftC  degrees it sits colder (uSnowShiftC: 4.5 on a close-up)
 * @param {number} macroNoise  fbm3(xz * 0.008), the ground's
 */
export function snowLineC(elevRealM, shiftC, macroNoise) {
  const height = clamp01((elevRealM - LOW_M) / (HIGH_M - LOW_M));
  return LOW_C + (HIGH_C - LOW_C) * height - shiftC + (macroNoise - 0.5) * NOISE_C;
}

/** How far snow covers level ground, 0..1. `season` is the climate's season strength, 0..1. */
export function snowShare({ tempC, season, elevRealM, shiftC, macroNoise }) {
  const line = snowLineC(elevRealM, shiftC, macroNoise);
  const t = clamp01((tempC + 21 * season - (line - EDGE_C)) / EDGE_C); // the warmest month as iceSummerC
  return 1 - t * t * (3 - 2 * t);
}

const float = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

export const SNOW_GLSL = /* glsl */ `
float snowLineC(float elevRealM, float shiftC, float macroNoise) {
  float height = clamp((elevRealM - ${float(LOW_M)}) / ${float(HIGH_M - LOW_M)}, 0.0, 1.0);
  return ${float(LOW_C)} + ${float(HIGH_C - LOW_C)} * height - shiftC + (macroNoise - 0.5) * ${float(NOISE_C)};
}

// snowShare() above, by the warmest month: iceSummerC()
float snowShare(float summerC, float elevRealM, float shiftC, float macroNoise) {
  float line = snowLineC(elevRealM, shiftC, macroNoise);
  return 1.0 - smoothstep(line - ${float(EDGE_C)}, line, summerC);
}
`;
