import * as THREE from 'three';
import { SWELL, splashAt } from './iceCalving.js';
import { CREST_GLSL, FACE_FRAGMENT, MOST_NOTCHES, SEA_GLSL } from './iceShaders.js';
import { buildSlab } from './iceSlabShape.js';
import { hash } from './iceWallShape.js';

/**
 * What is drawn when an ice front calves (the rules are in iceCalving.js): the crack, the slab as
 * it drops and tips, the splash, the ring of swell with the foam it leaves, and which notches the
 * wall is drawn with.
 *
 * There is one of each, for the latest calving: they come at least 45 s apart, and all of one is
 * over within 30 s of its splash. Everything moves in the shaders, by the time since the crack.
 *
 * Heights: what is ice is drawn as high as the wall is, by the vertical scale, and so is the splash,
 * that goes as high as the wall. The swell is not, as the sea's own is not.
 */

const FALL_AT = splashAt(0); // seconds from the crack to when the slab moves
const NOTCH_EASE = 1.2; // seconds for a notch to come or go when there are too many: less than FALL_AT
const SPLASH_LIFE = 4; // seconds
const FOAM_LIFE = 24;

// The ice of a slab: the wall's own shader (FACE_FRAGMENT) on blocks that drop and tip out to sea.
const SLAB_VERTEX = /* glsl */ `
attribute float share;
attribute vec2 along;
attribute vec4 block; // the foot of its block on the front line, and two numbers of its own
attribute float fresh;
uniform vec4 uSlab; // x, z, height of the top as drawn, and seconds since it came loose
uniform vec2 uOut; // the way out to sea
uniform float uFall; // seconds that it falls
uniform float uVScale;
uniform vec2 uHome;
varying vec3 vFromEye;
varying vec3 vNormalW;
varying float vShare;
varying float vRaw;
varying vec2 vFront;
varying float vFresh;
varying vec3 vIcePos;
${CREST_GLSL}
void main() {
  // Its markings stay where they were on it
  vShare = share;
  vFront = along - uHome;
  vFresh = fresh;
  vec3 pos = position;
  pos.y += crest(along, share, share > 0.01 ? position.y / share : 0.0);
  vRaw = pos.y;
  vIcePos = vec3(pos.x - uHome.x, pos.y, pos.z - uHome.y);
  pos.y *= uVScale;

  // The blocks go one after the other, slowly at first
  float p = max(uSlab.w - block.z * 0.28 * uFall, 0.0) / uFall;
  float past = max(p - 1.0, 0.0);
  float start = min(p, 1.0);
  start *= start;
  float drop = uSlab.z * (0.55 * start + 1.3 * (1.0 - exp(-0.85 * past)));
  float tip = (0.85 + 0.4 * block.w) * (start + 0.55 * (1.0 - exp(-3.6 * past)));
  float lean = (block.z - 0.5) * 0.55 * start; // along the front
  vec2 beside = vec2(-uOut.y, uOut.x);
  vec3 q = vec3(dot(pos.xz - block.xy, beside), pos.y, dot(pos.xz - block.xy, uOut));
  vec3 n = vec3(dot(normal.xz, beside), normal.y, dot(normal.xz, uOut));
  mat2 leaning = mat2(cos(lean), -sin(lean), sin(lean), cos(lean));
  mat2 tipping = mat2(cos(tip), -sin(tip), sin(tip), cos(tip));
  q.xy = leaning * q.xy;
  n.xy = leaning * n.xy;
  q.zy = tipping * q.zy;
  n.zy = tipping * n.zy;
  q.z += 2.5 * start;
  q.y -= drop;
  vNormalW = vec3(beside.x * n.x + uOut.x * n.z, n.y, beside.y * n.x + uOut.y * n.z);
  vec3 at = vec3(block.x + beside.x * q.x + uOut.x * q.z, q.y, block.y + beside.y * q.x + uOut.y * q.z);
  vFromEye = at - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.0);
}
`;

// Three kinds of points: chips that fall from the cracks, jets of water thrown up along the foot,
// and the mist that hangs after them.
const CHIPS = 90;
const JETS = 170;
const MISTS = 40;
const SPRAY_VERTEX = /* glsl */ `
attribute float kind; // 0 chip, 1 jet, 2 mist
attribute vec4 rand;
attribute vec4 rand2;
uniform vec4 uSlab;
uniform vec2 uOut;
uniform float uFall;
uniform float uWidth;
uniform float uPixels; // pixels to a unit, one unit off
varying float vKind;
varying float vAlpha;
varying float vSeed;
varying float vAge;
varying vec3 vWorldPos;
const float G = 20.0;
void main() {
  float H = uSlab.z;
  float since = uSlab.w - uFall; // the splash
  float size = 0.0;
  float t;
  vec3 q; // along the front, up, out
  vKind = kind;
  vSeed = rand.x * 61.0 + rand.y * 17.0;
  vAlpha = 0.0;
  if (kind < 0.5) {
    // From the two ends first, then from all of it as it goes
    t = uSlab.w + ${FALL_AT.toFixed(2)} - rand.x * (${FALL_AT.toFixed(2)} + uFall * 0.8);
    float a = rand.y - 0.5;
    a = rand.x < 0.45 ? sign(a) * (0.5 - 0.06 * rand2.x) : a;
    float from = H * (0.35 + 0.65 * sqrt(rand.z));
    q = vec3(a * uWidth, from - 0.5 * G * t * t, 4.0 + 1.5 * rand.w + (1.0 + 4.0 * rand2.y) * t);
    size = 0.3 + 1.5 * rand2.z * rand2.z * rand2.z; // mostly crumbs, and a few lumps
    vAlpha = t > 0.0 && q.y > -0.3 ? 1.0 : 0.0;
  } else if (kind < 1.5) {
    // The foot goes under first: the water rises all the way down, and most of it at the end
    t = since + 0.65 * uFall - rand.x * (0.65 * uFall + 0.35);
    float a = rand.y * 2.0 - 1.0;
    float peak = H * (0.15 + 0.95 * pow(rand.z, 1.7)) * (1.0 - 0.6 * a * a) * mix(0.3, 1.0, smoothstep(0.1, 0.6, rand.x));
    float up = sqrt(2.0 * G * peak);
    float slow = (1.0 - exp(-0.8 * max(t, 0.0))) / 0.8;
    q = vec3(a * uWidth * 0.55 + (a * 6.0 + (rand.w - 0.5) * 5.0) * slow, up * t - 0.5 * G * t * t, 4.0 + 5.0 * rand2.x + (2.0 + 11.0 * rand2.y * rand2.y) * slow);
    float life = 2.0 * up / G;
    size = (0.20 + 0.18 * rand2.z) * H * (0.7 + 0.9 * clamp(t / life, 0.0, 1.0)) + 1.0;
    vAlpha = t > 0.0 && t < life ? smoothstep(0.0, 0.12, t) * (1.0 - smoothstep(0.6, 1.0, t / life)) * 0.9 : 0.0;
  } else {
    float born = rand.x * 0.9 - 0.25 * uFall;
    t = since - born;
    float share = clamp(t / (${SPLASH_LIFE.toFixed(1)} - born), 0.0, 1.0);
    q = vec3((rand.y - 0.5) * uWidth * 1.3, H * (0.08 + 0.6 * rand.z * (1.0 - exp(-1.3 * max(t, 0.0)))), 5.0 + 14.0 * rand.w * (0.35 + share));
    size = H * (0.3 + 0.35 * rand2.x) * (0.5 + 1.1 * share) + 1.5;
    vAlpha = t > 0.0 ? smoothstep(0.0, 0.35, t) * (1.0 - share) * (1.0 - share) * 0.6 : 0.0;
  }
  vAge = max(t, 0.0);
  vWorldPos = vec3(uSlab.x - uOut.y * q.x + uOut.x * q.z, q.y, uSlab.y + uOut.x * q.x + uOut.y * q.z);
  if (vAlpha <= 0.0) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // off the screen
    gl_PointSize = 0.0;
    return;
  }
  vec4 mv = viewMatrix * vec4(vWorldPos, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(size * uPixels / max(-mv.z, 1.0), 1.5, 500.0);
}
`;

const SPRAY_FRAGMENT = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform int uStyleMode;
varying float vKind;
varying float vAlpha;
varying float vSeed;
varying float vAge;
varying vec3 vWorldPos;
${CREST_GLSL}
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float alpha;
  float light = 0.5 - c.y; // from above
  // (the noise wraps round uSpan: any place on it will do)
  if (vKind < 0.5) {
    // A shard with five uneven sides, that spins, and tumbles: narrow as it comes edge on, and
    // now its bright side to one, now its dark one
    float spin = vSeed + (fract(vSeed * 3.7) - 0.5) * 9.0 * vAge;
    float tumble = vSeed * 2.3 + (2.0 + 5.0 * fract(vSeed * 5.3)) * vAge;
    vec2 e = mat2(cos(spin), sin(spin), -sin(spin), cos(spin)) * c * 2.0;
    e.y /= max(abs(cos(tumble)), 0.3);
    float edge = 0.0;
    for (int i = 0; i < 5; i++) {
      float n = float(i);
      float turn = (n + 0.7 * fract(vSeed * (1.3 + n))) * 1.2566;
      edge = max(edge, dot(e, vec2(cos(turn), sin(turn))) / (0.28 + 0.5 * fract(vSeed * (2.1 + 1.7 * n))));
    }
    alpha = 1.0 - step(1.0, edge);
    light = 0.5 + 0.5 * cos(tumble + 0.8);
  } else if (vKind < 1.5) {
    // Drops drawn out up and down, that come apart as they go
    float d = length(c * vec2(2.5, 2.0));
    float drops = pnoise(c * vec2(11.0, 5.5) + vSeed * 7.0, 1.0) * 0.6 + pnoise(c * vec2(23.0, 13.0) + vSeed * 3.0, 1.0) * 0.4;
    alpha = smoothstep(0.30, 0.62, (1.0 - d) * 1.15 + (drops - 0.5) * (1.1 + 0.5 * vAge)) * smoothstep(1.0, 0.8, d);
    light = light * 0.6 + drops * 0.5;
  } else {
    float d = length(c) * 2.0;
    float puffs = pnoise(c * 4.0 + vSeed * 5.0, 1.0) * 0.65 + pnoise(c * 9.0 + vSeed, 1.0) * 0.35;
    alpha = smoothstep(1.0, 0.15, d + (puffs - 0.5) * 0.7) * smoothstep(1.0, 0.75, d);
  }
  alpha *= vAlpha;
  if (alpha < 0.01) discard;
  float up = smoothstep(0.0, 0.5, uSunDir.y);
  vec3 sun = mix(vec3(1.0, 0.80, 0.62), vec3(1.0), smoothstep(0.10, 0.52, uSunDir.y));
  vec3 color = mix(vec3(0.62, 0.74, 0.85), sun, clamp(light, 0.0, 1.0)) * (0.6 + 0.4 * up);
  float density = uFogDensity * (uStyleMode == 0 ? 1.0 : 0.35);
  color = mix(color, uFogColor, clamp(1.0 - exp(-pow(length(cameraPosition - vWorldPos) * density, 1.5)), 0.0, 0.90));
  gl_FragColor = vec4(color, alpha);
}
`;

// The ring of swell, and the foam where the slab went in, both lying on the sea.
const WATER_VERTEX = /* glsl */ `
attribute vec3 place; // turn, 0 to 1 outwards, and 1 for the ring, 0 for the foam
varying vec3 vWorldPos;
varying vec2 vPart;
varying vec2 vWay;
${SEA_GLSL}
void main() {
  vWay = vec2(cos(place.x), sin(place.x));
  float front = ${SWELL.speed.toFixed(1)} * uRing.w;
  float reach = 0.55 * uRing.z * ${(SWELL.widest / SWELL.height).toFixed(3)} + 14.0;
  float r = place.z > 0.5 ? max(front - ${SWELL.packet.toFixed(1)} * (1.0 - place.y), 0.0) : place.y * reach * (0.45 + 0.75 * (1.0 - exp(-0.55 * uRing.w)));
  vec2 at = uRing.xy + vWay * r;
  vPart = place.yz;
  vWorldPos = vec3(at.x, seaLevel(at) + 0.06, at.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
}
`;

const WATER_FRAGMENT = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform int uStyleMode;
uniform sampler2D uHeightTex;
uniform sampler2D uMasks;
uniform sampler2D uEdge;
uniform int uHasEdge;
uniform vec2 uTileOrigin;
uniform float uWorldSpan;
varying vec3 vWorldPos;
varying vec2 vPart;
varying vec2 vWay;
${CREST_GLSL}
${SEA_GLSL}
void main() {
  // Only on the sea, as the water itself is (terrainShader.js)
  vec2 uv = (vWorldPos.xz - uTileOrigin) / uWorldSpan + 0.5;
  uv.y = 1.0 - uv.y;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || texture2D(uMasks, uv).g > 0.05) discard;
  vec2 edge = uHasEdge == 1 ? texture2D(uEdge, uv).rg : vec2(0.0);
  bool offWall = edge.g > 0.5 && edge.r < 0.5;
  float shore = offWall ? 1.0 : smoothstep(0.0, -0.2, texture2D(uHeightTex, uv).r);
  if (shore <= 0.0) discard;

  vec2 xz = vWorldPos.xz;
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 sunDir = normalize(uSunDir);
  float day = 0.6 + 0.4 * smoothstep(0.0, 0.5, uSunDir.y);
  float fine = pnoise(xz + uTime * 0.3, 1.6) * 0.5 + pnoise(xz - uTime * 0.2, 0.6) * 0.5;
  float coarse = pnoise(xz + uTime * 0.25, 6.0);
  vec3 white = vec3(0.93, 0.97, 1.0) * day;
  vec3 color;
  float alpha;
  if (vPart.y > 0.5) {
    // How steep it is outwards, and how high it swells here
    float r = distance(xz, uRing.xy);
    float behind = ${SWELL.speed.toFixed(1)} * uRing.w - r;
    float across = clamp(behind / ${SWELL.packet.toFixed(1)}, 0.0, 1.0);
    float high = uRing.z * exp(-r / ${SWELL.fade.toFixed(1)});
    float k = ${((2 * Math.PI * SWELL.waves) / SWELL.packet).toFixed(6)};
    float swelling = sin(3.14159 * across);
    float wave = 0.5 + 0.5 * sin(k * behind);
    float steep = -high * (${(Math.PI / SWELL.packet).toFixed(6)} * cos(3.14159 * across) * wave + swelling * 0.5 * k * cos(k * behind));
    vec3 N = normalize(vec3(-vWay.x * steep + (coarse - 0.5) * 0.16, 1.0, -vWay.y * steep + (fine - 0.5) * 0.16));
    // Water that faces one is dark, for one sees into it; what faces away has the sky in it
    float facing = -steep * dot(vWay, normalize(V.xz + 0.0001));
    float glint = pow(max(dot(N, normalize(sunDir + V)), 0.0), 96.0);
    color = mix(vec3(0.03, 0.15, 0.25) * day, uFogColor, smoothstep(0.01, -0.04, facing));
    alpha = clamp(abs(facing) * 5.5, 0.0, 0.62);
    // Foam on the crests, less of it the further it has come
    float threads = 1.0 - abs(pnoise(xz + (fine - 0.5) * 1.2, 3.0) - 0.5) * 2.0;
    float foam = smoothstep(0.98, 1.34, swelling * wave * 0.75 + threads * 0.35 + coarse * 0.3 + fine * 0.12) * smoothstep(0.12, 1.0, high);
    color = mix(color, white, foam);
    alpha = max(alpha, foam * 0.9);
    color += vec3(1.0, 0.96, 0.86) * glint * 0.8;
    alpha = clamp(alpha + glint * 0.6, 0.0, 1.0) * smoothstep(0.0, 0.12, across) * smoothstep(1.0, 0.88, across);
    alpha *= 1.0 - smoothstep(${(SWELL.life - 6).toFixed(1)}, ${SWELL.life.toFixed(1)}, uRing.w);
  } else {
    // White at first, then in patches and threads that thin out
    float gone = clamp(uRing.w / ${FOAM_LIFE.toFixed(1)}, 0.0, 1.0);
    float web = 1.0 - abs(pnoise(xz + (fine - 0.5) * 0.8, 3.0) - 0.5) * 2.0;
    float body = web * 0.5 + coarse * 0.38 + fine * 0.12 + 0.55 * (1.0 - vPart.x);
    float limit = mix(0.42, 1.25, pow(gone, 0.6));
    alpha = smoothstep(limit, limit + 0.22, body) * smoothstep(1.0, 0.75, vPart.x + (coarse - 0.5) * 0.3);
    alpha *= 0.92 * smoothstep(1.0, 0.7, gone) * smoothstep(0.0, 0.25, uRing.w);
    color = mix(vec3(0.62, 0.84, 0.90) * day, white, smoothstep(0.35, 0.65, fine + 0.3 * (1.0 - gone)));
  }
  float dist = length(cameraPosition - vWorldPos);
  float density = uFogDensity * (uStyleMode == 0 ? 1.0 : 0.35);
  color = mix(color, uFogColor, clamp(1.0 - exp(-pow(dist * density, 1.5)), 0.0, 0.90));
  gl_FragColor = vec4(color, alpha * shore);
}
`;

/** Points with nothing but numbers of their own: the shader puts them in place. */
function sprayGeometry() {
  const count = CHIPS + JETS + MISTS;
  const geometry = new THREE.BufferGeometry();
  let n = 0;
  const random = () => hash(n++, 5, 13);
  const randoms = () => new THREE.BufferAttribute(Float32Array.from({ length: count * 4 }, random), 4);
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute('kind', new THREE.BufferAttribute(Float32Array.from({ length: count }, (_, i) => (i < CHIPS ? 0 : i < CHIPS + JETS ? 1 : 2)), 1));
  geometry.setAttribute('rand', randoms());
  geometry.setAttribute('rand2', randoms());
  return geometry;
}

/** Two discs in polar steps: the ring, and the foam over it. */
function waterGeometry() {
  const place = [];
  const index = [];
  for (const [ring, around, rows] of [[1, 160, 28], [0, 48, 8]]) {
    const first = place.length / 3;
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= around; c++) place.push((c / around) * 2 * Math.PI, r / rows, ring);
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < around; c++) {
        const a = first + r * (around + 1) + c;
        index.push(a, a + 1, a + around + 1, a + 1, a + around + 2, a + around + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(place.length), 3));
  geometry.setAttribute('place', new THREE.BufferAttribute(Float32Array.from(place), 3));
  geometry.setIndex(index);
  return geometry;
}

/**
 * Which notches the wall is drawn with: it has room for MOST_NOTCHES, and the nearest get it. One
 * that comes or goes for that reason eases in or out, as it may be in view; a new one is there at
 * once, behind the slab that falls out of it.
 */
export function createNotchSlots() {
  /** @type {{notch: object, drawn: number}[]} drawn: the share of its depth, 0..1 */
  let slots = [];
  return {
    /**
     * @param {import('./iceCalving.js').Notch[]} notches
     * @param {{x: number, z: number}[]} cracking  slabs that will leave one: room is made for them
     * @returns {{notch: import('./iceCalving.js').Notch, drawn: number}[]} at most MOST_NOTCHES
     */
    step(notches, cracking, near, dt) {
      const off = (n) => Math.hypot(n.x - near.x, n.z - near.z);
      const room = MOST_NOTCHES - cracking.length;
      const wanted = new Set(notches.length <= room ? notches : [...notches].sort((a, b) => off(a) - off(b)).slice(0, room));
      const ease = dt / NOTCH_EASE;
      for (const slot of slots) slot.drawn = Math.max(0, Math.min(1, slot.drawn + (wanted.has(slot.notch) ? ease : -ease)));
      slots = slots.filter((slot) => notches.includes(slot.notch) && (slot.drawn > 0 || wanted.has(slot.notch)));
      for (const notch of wanted) {
        if (slots.length >= MOST_NOTCHES) break;
        if (!slots.some((slot) => slot.notch === notch)) slots.push({ notch, drawn: notch.age < 1 ? 1 : 0 });
      }
      return slots;
    },

    clear() {
      slots = [];
    },
  };
}

export function createCalvingScenery(scene) {
  /** For the wall's material: iceShaders.js's NOTCH_GLSL, and the crack. */
  const wallUniforms = {
    uNotches: { value: Array.from({ length: MOST_NOTCHES }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uCrack: { value: new THREE.Vector4(0, 0, 0, 0) },
    uCrackWay: { value: new THREE.Vector2() },
  };
  /** SEA_GLSL's uRing, for all that floats. */
  const ring = { value: new THREE.Vector4(0, 0, 0, 0) }; // (a new Vector4 has a w of 1)
  const own = {
    uSlab: { value: new THREE.Vector4() },
    uOut: { value: new THREE.Vector2() },
    uFall: { value: 1 },
    uWidth: { value: 0 },
    uVScale: { value: 1 },
    uPixels: { value: 600 },
  };
  let shared = null;
  let ground = null;
  /** @type {null | {slab: THREE.Mesh, spray: THREE.Points, water: THREE.Mesh}} */
  let meshes = null;
  let built = null; // the slab whose shape the slab mesh has
  let hidden = true; // nothing of a calving is drawn
  const notchSlots = createNotchSlots();
  const drawnSize = new THREE.Vector2();

  function makeMeshes(groundMat) {
    const { uHeightTex, uMasks, uEdge, uHasEdge, uTileOrigin, uWorldSpan } = groundMat.uniforms;
    const slab = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.ShaderMaterial({ side: THREE.DoubleSide, defines: { SLAB: 1 }, uniforms: { ...shared, ...own }, vertexShader: SLAB_VERTEX, fragmentShader: FACE_FRAGMENT })
    );
    const spray = new THREE.Points(
      sprayGeometry(),
      new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { ...shared, ...own }, vertexShader: SPRAY_VERTEX, fragmentShader: SPRAY_FRAGMENT })
    );
    spray.onBeforeRender = (renderer, _, camera) => {
      own.uPixels.value = (renderer.getDrawingBufferSize(drawnSize).y / 2) * camera.projectionMatrix.elements[5];
    };
    const water = new THREE.Mesh(
      waterGeometry(),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: { ...shared, uHeightTex, uMasks, uEdge, uHasEdge, uTileOrigin, uWorldSpan },
        vertexShader: WATER_VERTEX,
        fragmentShader: WATER_FRAGMENT,
      })
    );
    water.renderOrder = 1; // over the sea
    spray.renderOrder = 3;
    for (const m of [slab, spray, water]) {
      m.frustumCulled = false; // the shaders put them in place
      m.visible = false;
    }
    meshes = { slab, spray, water };
  }

  function removeMeshes() {
    for (const m of Object.values(meshes ?? {})) {
      m.removeFromParent();
      m.geometry.dispose();
      m.material.dispose();
    }
    meshes = null;
    built = null;
  }

  function shapeSlab(slab, lines) {
    built = slab;
    meshes.slab.geometry.dispose();
    const geometry = new THREE.BufferGeometry();
    meshes.slab.geometry = geometry;
    const shape = buildSlab({ lines, slab, span: shared.uSpan.value });
    if (!shape) return;
    for (const [name, size] of [['position', 3], ['normal', 3], ['share', 1], ['along', 2], ['block', 4], ['fresh', 1]]) {
      geometry.setAttribute(name, new THREE.BufferAttribute(shape[name], size));
    }
    geometry.setIndex(new THREE.BufferAttribute(shape.index, 1));
  }

  /** Draw nothing of any calving, and no notches. */
  function hide() {
    hidden = true;
    notchSlots.clear();
    for (const v of wallUniforms.uNotches.value) v.set(0, 0, 0, 0);
    wallUniforms.uCrack.value.w = 0;
    ring.value.set(0, 0, 0, 0);
    for (const m of Object.values(meshes ?? {})) m.visible = false;
  }

  return {
    wallUniforms,
    ring,
    hide,

    /** The uniforms of the wall and of the sea (iceScenery.js), before anything else. */
    shareUniforms(uniforms) {
      shared = uniforms;
    },

    /** The meshes that will draw it on this ground, made if there are none, to have their shaders compiled. */
    meshesFor(groundMat) {
      if (ground !== groundMat || !meshes) {
        removeMeshes();
        ground = groundMat;
        makeMeshes(groundMat);
      }
      return Object.values(meshes);
    },

    set({ events, rings, notches }, { lines, near, dt }, vScale) {
      if (!events.length && !rings.length && !notches.length) {
        if (!hidden) hide();
        return;
      }
      hidden = false;
      const event = events.at(-1);
      const splash = rings.at(-1);
      const cracking = events.filter((e) => e.type === 'crack').map((e) => e.slab);
      const slots = notchSlots.step(notches, cracking, near, dt);
      wallUniforms.uNotches.value.forEach((v, i) => {
        const slot = slots[i];
        if (slot) v.set(slot.notch.x, slot.notch.z, slot.notch.width / 2, slot.notch.depth * slot.drawn);
        else v.set(0, 0, 0, 0);
      });
      if (event?.type === 'crack') {
        const { x, z, width, age, nx, nz } = event.slab;
        wallUniforms.uCrack.value.set(x, z, width / 2, Math.min(1, age / FALL_AT + 0.05));
        wallUniforms.uCrackWay.value.set(-nz, nx);
      } else wallUniforms.uCrack.value.w = 0;
      if (splash) ring.value.set(splash.x, splash.z, SWELL.height * (splash.width / SWELL.widest), splash.age);
      else ring.value.set(0, 0, 0, 0);
      if (!meshes) return;

      const slab = event?.slab ?? splash?.slab;
      if (slab) {
        // The slab's own time stops when its bergs are out; the splash goes on
        const age = event ? slab.age : splashAt(slab.top) + splash.age;
        own.uSlab.value.set(slab.x, slab.z, slab.top * vScale, age - FALL_AT);
        own.uOut.value.set(slab.nx, slab.nz);
        own.uFall.value = splashAt(slab.top) - FALL_AT;
        own.uWidth.value = slab.width;
        own.uVScale.value = vScale;
      }
      if (event && built !== event.slab) shapeSlab(event.slab, lines);
      meshes.slab.visible = Boolean(event && event.type !== 'crack' && meshes.slab.geometry.index);
      meshes.spray.visible = Boolean(event || splash?.age < SPLASH_LIFE);
      meshes.water.visible = Boolean(splash);
      for (const m of Object.values(meshes)) if (m.visible && m.parent !== scene) scene.add(m);
    },

    dispose() {
      hide();
      removeMeshes();
      ground = null;
    },
  };
}
