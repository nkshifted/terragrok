// Ice class carried in the climate raster's alpha (see experiments/chart.py pack_climate):
// 255 = no BedMachine coverage, otherwise 254 - round(254 * ice/cover) (254 bare, 0 all ice).
// The glaciers mapped outside it come in a layer of their own (iceLayer.js says what its codes mean).
// Pure: no three.js, no DOM.

/** Ice fraction 0..1 from a 0..255 alpha, or null where BedMachine does not cover the point. */
export function iceCoverFromAlpha(a) {
  if (a >= 254.5) return null;
  return Math.min(1, Math.max(0, (254 - a) / 254));
}

/** The warmest month, roughly, in JavaScript: iceSummerC() below. `season` is the season strength, 0..1. */
export function iceSummerC(tempC, season) {
  return tempC + 21 * season;
}

/** The warmest month, in °C, at which summerGuess() below is half. */
export const SUMMER_GUESS_C = 4;

/**
 * GLSL for Earth's ice (used where the terrain / grass shaders' uEarthIce is 1).
 * The including shader must already declare `float vnoise(vec2)` and `float fbm3(vec2)` (as
 * terrainShader.js does). Nothing here calls fwidth / dFdx, so a vertex shader can include it:
 * screen-space sizes come in as arguments.
 */
export const ICE_GLSL = /* glsl */ `
// Takes the texture's 0..1 alpha, returns -1.0 for "not covered"
float iceCoverFromAlpha(float a01) {
  float a = a01 * 255.0;
  if (a >= 254.5) return -1.0;
  return clamp((254.0 - a) / 254.0, 0.0, 1.0);
}

// Warmest month, roughly: the mean plus 1.4 standard deviations of the months (the climate's
// blue channel holds the deviation / 15 C), as the overview map's ice tint
float iceSummerC(float tempC, float season01) {
  return tempC + 1.4 * season01 * 15.0;
}

// Low-frequency wobble of the ice edge, in degrees of summer warmth. macroNoise and midNoise are
// fbm3(xz * 0.008) and fbm3(xz * 0.045) of world XZ, as the terrain shader's
float iceEdgeWobble(float macroNoise, float midNoise) {
  return (macroNoise - 0.5) * 1.4 + (midNoise - 0.5) * 0.6;
}

// Takes the ice layer's 0..1 code (iceLayer.js), returns -1.0 for "not mapped"
float iceShareOfCode(float code01) {
  float code = code01 * 255.0;
  if (code < 0.5) return -1.0;
  return clamp((code - 1.0) / 254.0, 0.0, 1.0);
}

// 0..1 share of ice from whichever knows, the climate's alpha first; -1.0 where neither does
float iceShareAt(float alpha01, float code01) {
  float cover = iceCoverFromAlpha(alpha01);
  if (cover < 0.0) return iceShareOfCode(code01);
  return cover;
}

// 1.0 where the glacier inventory answers: the tile is mapped, and BedMachine does not cover the point
float isInventory(float alpha01, float code01) {
  if (iceCoverFromAlpha(alpha01) >= 0.0) return 0.0;
  if (iceShareOfCode(code01) < 0.0) return 0.0;
  return 1.0;
}

// 0..1 ground that summer never frees of snow: it stays below ~4 C
float summerGuess(float summerC, float wobble) {
  return 1.0 - smoothstep(3.7, 4.3, summerC + wobble);
}

// 0..1 ice. Where BedMachine covers the point, its ice fraction (the edge nudged by the wobble);
// elsewhere the mapped glaciers' (nudged less, or a narrow tongue would break up); on a tile
// without a map, ice wherever summer stays below ~4 C
float earthIceMask(float alpha01, float code01, float summerC, float wobble) {
  float cover = iceCoverFromAlpha(alpha01);
  if (cover >= 0.0) return smoothstep(0.38, 0.62, cover + wobble * 0.22);
  float share = iceShareOfCode(code01);
  if (share >= 0.0) return smoothstep(0.38, 0.62, share + wobble * 0.05);
  return summerGuess(summerC, wobble);
}

// 0..1 ground that the guess by summer warmth whitens and the inventory calls free of ice: it is
// drawn as plain snow. 0 where the inventory does not answer.
float coldGroundSnow(float alpha01, float code01, float summerC, float wobble, float iceMask) {
  if (isInventory(alpha01, code01) < 0.5) return 0.0;
  return summerGuess(summerC, wobble) * (1.0 - iceMask);
}

// 0..1 how much BedMachine says the ground here is free of ice: rock (nunataks, dry valleys, the
// mountains round Greenland), however cold the climate. 0 where it does not cover the point.
float earthBareGround(float alpha01, float iceMask) {
  return iceCoverFromAlpha(alpha01) < 0.0 ? 0.0 : 1.0 - iceMask;
}

// Crevasses run across the flow, i.e. along the contours: height is their phase (a per-pixel
// flow direction times world position swirled). The caller passes fwidth() of this.
float iceCrevassePhase(vec3 wp) {
  return wp.y * 5.0 + fbm3(wp.xz * 0.05) * 1.2;
}

// The same for mapped glaciers. Their ground is drawn so steep that lines of equal height run dead
// straight across each of its triangles. So here height counts for less and the noise for more: the
// lines lie further apart, and bend.
const float PHASE_PER_UNIT = 1.2;
float mountainCrevassePhase(vec3 wp, float noise) {
  return wp.y * PHASE_PER_UNIT + noise;
}

// 0..1 how far a mapped glacier's crevasses show, by the smooth ground's slope (0 level, 1 upright):
// all of them up to about 11 degrees, none from about 26, where no noise would hide the triangles.
// Never by the triangle's own slope, which jumps at its edges and would cut a crack off there
float mountainCrevasses(float slope) {
  return 1.0 - smoothstep(0.02, 0.10, slope);
}

// How a value changes over the ground, per unit east and south: from its change (va, vb) from this
// pixel to the next across and the next up, and how far (a, b) those lie on the ground. The same from
// any side and distance. 0 where the ground is seen edge on.
vec2 groundGradient(vec2 a, vec2 b, float va, float vb) {
  float det = a.x * b.y - a.y * b.x;
  if (abs(det) < 0.0000001) return vec2(0.0);
  return vec2(va * b.y - vb * a.y, vb * a.x - va * b.x) / det;
}

// How fast mountainCrevassePhase() changes over the smooth ground, whose normal is n, where its noise
// changes by noiseGrad. Not over the triangle drawn: its slope jumps at its edges, and a crack across
// one would change its width there
float mountainPhaseGradient(vec3 n, vec2 noiseGrad) {
  return length(noiseGrad - n.xz * PHASE_PER_UNIT / max(n.y, 0.1));
}

// 0..1 how far a crack shows, by its half-width and a pixel's, both in units of its phase: it is gone
// before it is thinner than a pixel, or it would shimmer
float crackShown(float halfWidth, float pixel) {
  return smoothstep(0.5, 1.2, halfWidth / max(pixel, 0.0001));
}

// 0..1 how much of a mapped glacier here is a face or a crest, white with snow, and not the ice of a
// valley or a field. grade: the rise per unit of the broad ground; hollow: how far that ground lies
// above this point, per unit (negative on a crest)
float mountainFace(float grade, float hollow) {
  return smoothstep(0.22, 0.55, grade - hollow);
}

// 0..1 white old snow on a mapped glacier, by face: mountainFace(). Faces and crests are white,
// however low: bare ice in shade would pass for rock. All else is blue, paler where summer is cool,
// or from above it would not be told from the snow beside it.
float mountainFirn(float summerC, float face) {
  float high = 1.0 - smoothstep(-2.0, 5.0, summerC);
  return mix(high * 0.42, 0.88 + high * 0.12, face);
}

// 0..1 how much of the ice is calving face: steep ice just above the sea
float iceCliffFace(float slope, float elev) {
  return smoothstep(0.10, 0.30, slope) * (1.0 - smoothstep(3.0, 10.0, elev)) * smoothstep(-0.5, 0.4, elev);
}

const float CRACK_HALF_WIDTH = 0.35; // units: a mapped glacier's crevasses
const float FAR_CELL = 18.75; // units: a cell of a far tile's copy, an Earth tile's span / FAR_N (tileStream.js)

// Colour of the ice surface: firn, bare ice (banded, crusted, dusty), crevasses and, just above
// the sea, a calving face. wp: world position; fw: fwidth(wp); crevPhase: the crevasse phase at wp
// and crevFw its fwidth (the caller takes derivatives before branching); n: the smooth terrain
// normal; cliffFace: iceCliffFace(). Patterns fade to their average before they get smaller than
// a pixel. inventory: isInventory(), 1 on mapped glaciers, with their own firn, blue and crevasses;
// only there count slope, the smooth ground's, face: mountainFace(), and crevGrad:
// mountainPhaseGradient().
vec3 iceSurfaceColor(vec3 wp, vec3 fw, float crevPhase, float crevFw, vec3 n, float summerC,
                     float macroNoise, float midNoise, float fineNoise, float cliffFace,
                     float inventory, float slope, float face, float crevGrad) {
  vec2 xz = wp.xz;
  float px = max(fw.x, fw.z);
  // Cold enough that summer never melts it: firn (old snow). Warmer: bare ice (ablation)
  float accum = 1.0 - smoothstep(-1.0, 1.2, summerC + (midNoise - 0.5) * 1.2);
  if (inventory > 0.5) accum = mountainFirn(summerC + (midNoise - 0.5) * 2.0, face);

  // Firn: bright snow carved by the wind into long low ridges (sastrugi)
  vec2 wind = normalize(vec2(0.82, 0.57));
  float sastFade = 1.0 - smoothstep(0.15, 0.9, px * 1.4);
  float sast = 0.5;
  if (sastFade > 0.0 && accum > 0.0) sast = 0.5 + 0.5 * sin(dot(xz, wind) * 2.4 + fbm3(xz * vec2(0.06, 0.18)) * 7.0);
  vec3 firn = mix(vec3(0.90, 0.93, 0.98), vec3(0.98, 0.99, 1.0), mix(0.5, sast, sastFade) * 0.7 + macroNoise * 0.3);

  // Bare ice: blue-grey, banded, streaked with dust. Noise that would not show is not worked out
  vec3 iceCol = firn;
  if (accum < 1.0) {
    float bandFade = 1.0 - smoothstep(0.3, 1.4, px * 0.3);
    float foliation = 0.5;
    if (bandFade > 0.0) foliation = 0.5 + 0.5 * sin(fbm3(xz * vec2(0.004, 0.012)) * 9.0 + wp.y * 0.15) * bandFade;
    vec3 blueIce = mix(vec3(0.52, 0.68, 0.78), vec3(0.74, 0.85, 0.91), foliation * 0.35 + fineNoise * 0.08 + macroNoise * 0.35);
    // Mapped glaciers are a clearer blue: they lie among snow and grey rock
    if (inventory > 0.5) blueIce = mix(blueIce, vec3(0.48, 0.77, 0.94), 0.5);
    // White weathering crust on the flats between
    blueIce = mix(blueIce, vec3(0.86, 0.90, 0.93), smoothstep(0.55, 0.75, fbm3(xz * 0.03 + 5.0)) * 0.6);
    // Dust (cryoconite) collects lower down, nearer the margin
    float dirty = smoothstep(2.4, 4.0, summerC);
    if (dirty > 0.0) dirty *= smoothstep(0.45, 0.7, fbm3(xz * vec2(0.02, 0.05) + 17.0));
    blueIce = mix(blueIce, vec3(0.42, 0.44, 0.44), dirty * 0.55);
    iceCol = mix(blueIce, firn, accum);
  }

  // Crevasses: dark blue cracks where the ice surface slopes (it speeds up or is pulled apart)
  float crevZone = smoothstep(0.008, 0.03, length(n.xz));
  float along = crevPhase;
  float crevFade = 1.0 - smoothstep(0.12, 0.45, crevFw);
  // Of one width on the smooth ground, or a crack would spread to a blot where the phase hardly
  // changes. The limit is more than any slope that shows cracks comes to without the noise
  float halfWidth = min(CRACK_HALF_WIDTH * crevGrad, 0.21);
  if (inventory > 0.5) {
    crevZone *= mountainCrevasses(slope);
    crevFade = crackShown(halfWidth, crevFw);
  }
  if (crevZone > 0.01 && crevFade > 0.01) {
    float crack = smoothstep(0.88, 0.97, abs(fract(along) - 0.5) * 2.0);
    if (inventory > 0.5) crack = 1.0 - smoothstep(0.25 * halfWidth, halfWidth, 0.5 - abs(fract(along) - 0.5));
    // Break them into staggered segments rather than endless lines
    crack *= smoothstep(0.5, 0.62, vnoise(xz * 0.16 + floor(along + 0.5) * 7.3));
    iceCol = mix(iceCol, vec3(0.12, 0.24, 0.36), crack * crevZone * crevFade * 0.85);
  }

  // Ice cliff at the sea: steep ice just above the water is a pale-blue calving face
  if (cliffFace > 0.0) {
    float cliffStreak = vnoise(vec2((xz.x + xz.y) * 0.9, wp.y * 0.05));
    vec3 calving = mix(vec3(0.48, 0.72, 0.86), vec3(0.85, 0.93, 0.97), cliffStreak * 0.6);
    iceCol = mix(iceCol, calving, cliffFace);
  }
  return iceCol;
}

// 0..1 moraine: a band of rubble just outside the ice, on land. Where BedMachine covers the
// point, "just outside" is ice within ~3 climate texels (eight taps of the raster around uv;
// uvPerM converts world units to uv); by mapped glaciers it is nearer, in taps of the ice layer;
// without a map, a band of summer warmth above the ice's.
// bandPos (out): 0 at the ice, 1 at the band's outer edge.
float moraineAmount(sampler2D clim, sampler2D iceLayer, vec2 uv, float uvPerM, float iceHere,
                    float alpha01, float code01, float summerC, float wobble, float elev,
                    out float bandPos) {
  float land = smoothstep(0.5, 2.0, elev);
  bool mapped = isInventory(alpha01, code01) > 0.5;
  if (!mapped && iceCoverFromAlpha(alpha01) < 0.0) {
    float sW = summerC + wobble;
    bandPos = clamp((sW - 3.9) / 1.4, 0.0, 1.0);
    return smoothstep(3.9, 4.25, sW) * (1.0 - smoothstep(4.4, 5.3, sW)) * land;
  }
  float near = 0.0;
  for (int k = 0; k < 8; k++) {
    float ang = float(k) * 0.785398 + (k >= 4 ? 0.392699 : 0.0);
    float r = (mapped ? (k >= 4 ? 12.0 : 6.0) : (k >= 4 ? 28.0 : 14.0)) * uvPerM;
    vec2 at = uv + r * vec2(cos(ang), sin(ang));
    float c = mapped ? iceShareOfCode(texture2D(iceLayer, at).r) : iceCoverFromAlpha(texture2D(clim, at).a);
    near += max(c, 0.0) * (k >= 4 ? 0.6 : 1.0);
  }
  near /= 6.4;
  bandPos = clamp(1.0 - near / 0.5, 0.0, 1.0);
  return smoothstep(0.06, 0.2, near + wobble * 0.05) * (1.0 - iceHere) * land;
}

// Frost-shattered rubble: the surface of ice-free ground that is not steep
vec3 rubbleColor(vec2 xz, float macroNoise) {
  float rub = vnoise(xz * 0.9) * 0.5 + vnoise(xz * 0.23 + 3.0) * 0.5;
  return mix(vec3(0.33, 0.32, 0.30), vec3(0.58, 0.55, 0.50), rub) * mix(0.72, 1.12, macroNoise);
}

// Rubble colour: grey, in low ridges along the band, crossed by meltwater channels where the
// ground slopes (flowAmt)
vec3 moraineColor(vec2 xz, float bandPos, float flowAmt) {
  float rub = vnoise(xz * 0.9) * 0.5 + vnoise(xz * 0.23 + 3.0) * 0.5;
  vec3 rubble = mix(vec3(0.33, 0.32, 0.30), vec3(0.58, 0.55, 0.50), rub);
  float ridge = 0.5 + 0.5 * sin(bandPos * 25.0 + fbm3(xz * 0.05) * 3.0);
  rubble *= mix(0.85, 1.1, ridge);
  float melt = 1.0 - smoothstep(0.02, 0.08, abs(fract(fbm3(xz * 0.012) * 6.0) - 0.5));
  return mix(rubble, vec3(0.20, 0.30, 0.34), melt * flowAmt * 0.7);
}
`;
