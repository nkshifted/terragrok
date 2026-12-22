import { SWELL } from './iceCalving.js';
import { SWELL_GLSL } from './terrainShader.js';

/**
 * GLSL that more than one of the things at an ice front is drawn with: the walls and bergs of
 * iceScenery.js, and the slabs, splash and swell of calvingScenery.js.
 */

/** A number as a GLSL float. */
const glf = (v) => v.toFixed(6);

/** The most notches that are drawn at once. */
export const MOST_NOTCHES = 8;

// The edge of the ice stands up in blocks and is broken down between them, so that the skyline is
// jagged. Only what is out beyond the front line moves, and nobody can stand there. The face and
// the cap both use this, so that they stay joined. share: how far up the wall; top: its height.
export const CREST_GLSL = /* glsl */ `
uniform float uSpan;

// Value noise on squares "cell" wide that repeats every uSpan, a multiple of the cell
float phash(vec2 i) {
  vec2 p = fract(i * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x * 7.13);
}
float pnoise(vec2 xz, float cell) {
  vec2 p = xz / cell;
  vec2 n = vec2(floor(uSpan / cell + 0.5));
  vec2 i = mod(floor(p), n);
  vec2 j = mod(i + 1.0, n);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(phash(i), phash(vec2(j.x, i.y)), f.x), mix(phash(vec2(i.x, j.y)), phash(j), f.x), f.y);
}

float crest(vec2 front, float share, float top) {
  float n = pnoise(front, 5.0) * 0.65 + pnoise(front, 24.0) * 0.35;
  return (n - 0.4) * min(top * 0.4, 5.5) * smoothstep(0.45, 1.0, share);
}
`;

// Where slabs have broken off: the face and the cap both use this too. front: the point of the front
// line that a vertex belongs to
export const NOTCH_GLSL = /* glsl */ `
uniform vec4 uNotches[${MOST_NOTCHES}]; // x and z, half the width, and the depth, 1 to 0

float notchAt(vec2 front) {
  float depth = 0.0;
  for (int i = 0; i < ${MOST_NOTCHES}; i++) {
    if (distance(front, uNotches[i].xy) < uNotches[i].z) depth = max(depth, uNotches[i].w);
  }
  return depth;
}

// Back to 0.3 units from the line
vec2 intoNotch(vec2 at, vec2 front, float notch) {
  float out0 = distance(at, front);
  return out0 > 0.3 ? front + (at - front) * mix(1.0, 0.3 / out0, notch) : at;
}
`;

// The sea as it is drawn, with the swell of a calving on it. ringSwell(at) is swellAt's height
// (iceCalving.js), and seaLevel(at) the whole of it, at world XZ.
export const SEA_GLSL = /* glsl */ `
uniform float uTime;
uniform float uLandCut;
uniform vec3 uSea; // middle x and z of the water mesh, and its scale
uniform vec4 uRing; // the ring of swell: middle x and z, height, and seconds since the splash
${SWELL_GLSL}
float ringSwell(vec2 at) {
  float r = distance(at, uRing.xy);
  float behind = ${glf(SWELL.speed)} * uRing.w - r;
  if (uRing.z <= 0.0 || behind <= 0.0 || behind >= ${glf(SWELL.packet)}) return 0.0;
  return uRing.z * exp(-r / ${glf(SWELL.fade)}) * sin(behind * ${glf(Math.PI / SWELL.packet)}) * (0.5 + 0.5 * sin(behind * ${glf((2 * Math.PI * SWELL.waves) / SWELL.packet)}));
}
float seaLevel(vec2 at) {
  return swell((at - uSea.xy) / uSea.z, uTime) * (1.0 - uLandCut) + ringSwell(at);
}
`;

export const FACE_FRAGMENT = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform vec3 uMistColor;
uniform float uFogDensity;
uniform int uStyleMode;
uniform float uTime;
uniform vec2 uHome; // whole tiles to near here: see vFront and vIcePos
varying vec3 vFromEye; // from the camera, in the world: a slope read off large numbers would be all grain
varying vec3 vNormalW;
varying float vShare; // height as a share of the wall
varying float vRaw; // height above the water, before the vertical scale
varying vec2 vFront; // the point of the front line it belongs to, from uHome
varying float vFresh; // 1 where a slab has just broken off, and on the sides of the slab
varying vec3 vIcePos; // where its markings are read: its place from uHome, before the vertical scale
${CREST_GLSL}
#ifdef WALL
uniform vec4 uCrack; // where a slab is about to break: x and z, half its width, and how far open, 0 to 1
uniform vec2 uCrackWay; // along the front there

// A line of straight pieces, each "piece" high: how far it is to the side at y
float zigzag(float y, float piece, float reach, float seed) {
  float i = floor(y / piece);
  float a = phash(vec2(i + 50.0, seed));
  float b = phash(vec2(i + 51.0, seed));
  return (mix(a, b, y / piece - i) - 0.5) * reach;
}

// 1 inside a split, "off" to the side of its line and "wide" to each side
float split(float off, float wide, float px) {
  return (1.0 - smoothstep(wide, wide + 0.05 + px * 0.8, abs(off))) * smoothstep(0.0, 0.06, wide);
}

// The cracks a slab breaks at: at its two ends, and finer ones between. Each runs down from the
// crest in jagged steps, thinning as it goes, and forks on its way.
float breaking(vec2 front, float y, float share, float px) {
  vec2 off = front - (uCrack.xy - uHome);
  float at = dot(off, uCrackWay) < 0.0 ? -length(off) : length(off);
  float top = y / max(share, 0.05);
  float most = 0.0;
  for (int i = 0; i < 4; i++) {
    float k = float(i);
    bool end = i < 2;
    float middle = uCrack.z * (i == 0 ? -1.0 : i == 1 ? 1.0 : i == 2 ? -0.38 : 0.3);
    if (abs(at - middle) > 7.0) continue;
    float open = end ? uCrack.w : max(uCrack.w * 1.3 - 0.3 - 0.12 * k, 0.0); // the ends go first
    float tip = 1.0 - 1.12 * pow(open, 0.8); // the share of the wall it has come down to
    float seed = floor(mod(abs(uCrack.x) + abs(uCrack.y), 89.0)) + k * 17.0;
    float line = middle + zigzag(y, 2.7, 2.8, seed) + zigzag(y + 0.7, 0.8, 0.7, seed + 5.0);
    float down = clamp((share - tip) / max(1.0 - tip, 0.01), 0.0, 1.2);
    float wide = (end ? 0.60 : 0.26) * open * pow(down, 1.3);
    most = max(most, split(at - line, wide, px));
    for (int j = 0; j < 2; j++) {
      float b = float(j);
      float fork = 0.86 - 0.34 * b - 0.18 * phash(vec2(seed, 3.0 + b));
      float past = (fork - share) * top; // units under the fork
      float reach = (0.22 + 0.16 * phash(vec2(seed, 7.0 + b))) * top;
      if (past < 0.0 || past > reach || share < tip) continue;
      float way = mod(k + b, 2.0) < 0.5 ? 1.0 : -1.0;
      float branch = line + way * past * 0.6 + zigzag(y, 1.1, 1.0, seed + 11.0 + b) * min(past, 1.0);
      most = max(most, split(at - branch, (end ? 0.26 : 0.14) * open * (1.0 - past / reach), px));
    }
  }
  return most;
}
#endif

// 1 in a crack, 0 outside: cracks run where noise crosses its middle, so they stand upright.
// Dividing by the noise's own slope keeps them one width all along. Where such a line runs along
// the wall and not across it (tangent), it would draw loops: there it is left out.
float cracks(vec2 xz, float cell, float width, float px, vec2 tangent) {
  float n = pnoise(xz, cell);
  float e = cell * 0.05;
  vec2 slope = vec2(pnoise(xz + vec2(e, 0.0), cell), pnoise(xz + vec2(0.0, e), cell)) - n;
  float d = abs(n - 0.5) * e / max(length(slope), 0.008);
  float across = smoothstep(0.3, 0.6, abs(dot(slope, tangent)) / max(length(slope), 0.0001));
  return across * (1.0 - smoothstep(width * 0.3, width + px * 0.7, d)) * (1.0 - smoothstep(0.08, 0.4, px / cell));
}

// Noise as if painted on the wall: seen from the side it faces, or a mix of two sides
float onWall(vec3 p, vec2 side, float cell) {
  return pnoise(p.zy, cell) * side.x + pnoise(p.xy, cell) * side.y;
}

// The same turned by 37 degrees, so that small pieces do not line up in rows. The turn also makes
// it five times as large, so what is drawn is a fifth of the cell. Its entries are whole numbers:
// then a step of one span is a whole number of spans after it too, and the noise still repeats.
float onWallTurned(vec3 p, vec2 side, float cell) {
  mat2 turn = mat2(4.0, -3.0, 3.0, 4.0);
  return pnoise(turn * p.zy, cell) * side.x + pnoise(turn * p.xy, cell) * side.y;
}

void main() {
  vec3 p = vIcePos;
  vec2 xz = p.xz;
  float y = vRaw;
  // Derivatives first, before any branch
  vec3 fw = fwidth(vFromEye);
  float px = max(length(fw.xz), fw.y);
  vec3 dx = dFdx(vFromEye);
  vec3 dy = dFdy(vFromEye);
  vec3 V = normalize(-vFromEye);
  vec3 flatN = normalize(cross(dx, dy));
  if (dot(flatN, V) < 0.0) flatN = -flatN;
  #ifdef SLAB
    if (vFromEye.y + cameraPosition.y < -2.5) discard; // gone under: the sea is not quite opaque
  #endif
  vec3 smoothN = normalize(vNormalW);
  if (dot(smoothN, flatN) < 0.0) smoothN = -smoothN;
  // Rounded a good deal, so that the mesh's own triangles do not show
  #ifdef BERG
    vec3 baseN = normalize(mix(flatN, smoothN, 0.45)); // a berg's flat faces and edges are its own
  #else
    vec3 baseN = normalize(mix(flatN, smoothN, 0.75));
  #endif

  vec2 side = smoothstep(0.3, 0.7, abs(baseN.xz) / max(abs(baseN.x) + abs(baseN.z), 0.001));
  side /= side.x + side.y;

  // The face is broken into slabs a few units across, fluted from top to bottom, and chipped
  float slab = onWall(p, side, 8.0);
  float fineFade = 1.0 - smoothstep(0.3, 1.2, px);
  float nearFade = 1.0 - smoothstep(0.03, 0.15, px);
  // Folded noise: rounded pillars with a sharp groove between them
  float pillar = abs(pnoise(xz + 0.10 * y, 5.0) - 0.5) * 2.0;
  float rib = abs(pnoise(xz - 0.07 * y, 1.6) - 0.5) * 2.0;
  float flute = mix(0.45, smoothstep(0.0, 0.7, pillar) * 0.6 + smoothstep(0.0, 0.7, rib) * 0.4, fineFade);
  float chip = mix(0.5, abs(onWallTurned(p, side, 10.0) * 0.65 + onWall(p, side, 1.0) * 0.35 - 0.5) * 2.0, fineFade);
  float grain = mix(0.5, onWallTurned(p, side, 1.6) * 0.5 + onWall(p, side, 0.25) * 0.5, nearFade);
  // Cracks open upwards, and end part of the way down
  float runs = smoothstep(0.25, 0.55, onWall(p + 700.0, side, 12.0) + vShare * 0.35);
  vec2 bent = vFront + (onWall(p + 300.0, side, 5.0) - 0.5) * 0.9;
  vec2 tangent = normalize(vec2(baseN.z, -baseN.x) + 0.0001);
  float major = cracks(bent, 20.0, 0.06 + 0.34 * vShare * vShare, px, tangent) * runs;
  // Hairlines wander, and swell and fade as they go
  vec2 wander = vFront + 0.05 * y + (onWall(p + 900.0, side, 5.0) - 0.5) * 0.9;
  float swell = onWall(p + 1100.0, side, 4.0);
  float minor = cracks(wander, 7.5, 0.04 + 0.30 * swell * swell, px, tangent) * smoothstep(0.25, 0.7, swell)
    * smoothstep(0.45, 0.65, onWall(p + 100.0, side, 16.0));
  float bump = slab * 1.2 + flute * 0.9 + chip * 0.24 + grain * 0.03 - major * 0.5;

  // The slope of the bump across the face (Mikkelsen's surface gradient)
  vec3 r1 = cross(dy, baseN);
  vec3 r2 = cross(baseN, dx);
  float det = dot(dx, r1);
  vec3 grad = sign(det) * (dFdx(bump) * r1 + dFdy(bump) * r2);
  vec3 N = normalize(abs(det) * baseN - grad * (1.0 - smoothstep(0.4, 2.0, px)));

  #ifdef BERG
    // What looks up has snow on it, that smooths the ice over
    float snow = smoothstep(0.35, 0.7, baseN.y + (slab - 0.5) * 0.3);
    N = normalize(mix(N, baseN, snow * 0.65));
  #endif
  #ifdef SLAB
    N = normalize(mix(N, baseN, 0.75 * smoothstep(0.35, 0.7, baseN.y))); // and so has the top of a slab
  #endif

  // Pale at the top, blue below
  vec3 pale = vec3(0.85, 0.93, 0.97);
  vec3 blue = vec3(0.30, 0.55, 0.74);
  vec3 col = mix(blue, pale, smoothstep(0.0, 0.95, vShare + (slab - 0.5) * 0.5));
  // Level layers, bent a little: years of snow, some of them clear blue ice
  float bed = y + (pnoise(xz, 40.0) - 0.5) * 4.0 + (slab - 0.5) * 0.5;
  float thin = mix(0.5, pnoise(vec2(bed, 7.0), 0.4), 1.0 - smoothstep(0.1, 0.4, px));
  float thick = mix(0.5, pnoise(vec2(bed, 19.0), 1.6), 1.0 - smoothstep(0.4, 1.6, px));
  col *= mix(vec3(1.05, 1.03, 1.02), vec3(0.70, 0.83, 0.92), smoothstep(0.42, 0.75, thin * 0.45 + thick * 0.55) * 0.75);
  // Where a slab has lately gone the ice is a deeper blue
  float fresh = smoothstep(0.55, 0.72, onWall(p + 500.0, side, 24.0)) * (1.0 - vShare * 0.5);
  col = mix(col, vec3(0.24, 0.54, 0.76), fresh * 0.5);
  // The ice a slab has laid bare is bluer yet, and clean
  col = mix(col, vec3(0.17, 0.47, 0.74), vFresh * (0.72 - 0.25 * vShare));
  // Hollows are bluer and darker than what stands out
  col *= mix(vec3(0.62, 0.76, 0.86), vec3(1.10, 1.08, 1.06), flute) * (0.97 + 0.06 * grain);
  col = mix(col, vec3(0.08, 0.27, 0.47), max(major * 0.85, minor * 0.38));
  // Snow lies on the brow, and has run down from it in narrow points, long and short
  float run = 1.0 - abs(pnoise(xz, 2.5) * 0.7 + pnoise(xz, 1.0) * 0.3 - 0.5) * 2.0;
  run = pow(run, 5.0) * smoothstep(0.2, 0.8, pnoise(xz, 6.0));
  float low = 0.91 - 0.34 * run;
  float brow = smoothstep(low, low + 0.07 + 0.22 * run, vShare);
  #ifdef BERG
    brow = snow;
  #endif
  col = mix(col, vec3(0.95, 0.97, 1.0), brow * 0.9 * (1.0 - 0.7 * vFresh));
  #ifdef WALL
    if (uCrack.w > 0.0) {
      col = mix(col, vec3(0.03, 0.12, 0.24), 0.93 * breaking(vFront, y, vShare, px));
    }
  #endif
  // Dark and wet where the sea reaches
  float reach = 1.2 + (flute - 0.5) * 0.9 + sin(uTime * 0.6 + (xz.x + xz.y) * ${glf(2 * Math.PI * 38)} / uSpan) * 0.12;
  float wet = 1.0 - smoothstep(reach - 0.45, reach + 0.25, y);
  col = mix(col, vec3(0.10, 0.26, 0.36), wet * 0.78);

  // The ground's light (terrainShader.js)
  vec3 sunDir = normalize(uSunDir);
  float NdotL = dot(N, sunDir);
  vec3 sunColor = mix(vec3(1.0, 0.72, 0.46), vec3(1.0, 0.96, 0.89), smoothstep(0.10, 0.52, sunDir.y));
  vec3 skyAmbient = mix(vec3(0.28, 0.36, 0.52), vec3(0.42, 0.58, 0.80), smoothstep(0.10, 0.52, sunDir.y));
  float dist = length(vFromEye);
  vec3 color;
  if (uStyleMode == 2) {
    color = vec3(0.70, 0.85, 0.94);
  } else if (uStyleMode == 1) {
    float lit = floor(max(NdotL, 0.0) * 4.0 + 0.5) / 4.0;
    color = col * mix(vec3(0.44, 0.54, 0.72), sunColor * 1.15, lit);
  } else {
    // Light goes a little way into ice: the shaded side is not black, and glows blue
    float direct = max(NdotL * 0.88 + 0.12, 0.0);
    vec3 glow = vec3(0.26, 0.30, 0.32) * (1.0 - wet * 0.6) * (1.0 - 0.7 * max(NdotL, 0.0));
    vec3 ambient = skyAmbient * (0.62 + 0.38 * max(N.y, 0.0)) * 0.85 + glow;
    ambient *= 1.0 - 0.45 * max(major, minor * 0.6);
    vec3 H = normalize(sunDir + V);
    float spec = pow(max(dot(N, H), 0.0), mix(28.0, 70.0, wet)) * mix(0.18, 0.5, wet);
    color = col * (ambient + sunColor * direct * 0.72) + sunColor * spec;
  }

  // The ground's mist and fog
  if (uStyleMode == 0) {
    float mist = (1.0 - exp(-dist * 0.00065)) * exp(-max(vFromEye.y + cameraPosition.y, 0.0) * 0.014) * 0.48;
    color = mix(color, uMistColor, clamp(mist, 0.0, 0.55));
    color = mix(color, uFogColor, clamp(1.0 - exp(-pow(dist * uFogDensity, 1.5)), 0.0, 0.90));
  } else {
    float density = uFogDensity * (uStyleMode == 1 ? 0.34 : 0.22);
    color = mix(color, uFogColor, clamp(1.0 - exp(-pow(dist * density, 1.5)), 0.0, 0.88));
  }
  gl_FragColor = vec4(color, 1.0);
}
`;
