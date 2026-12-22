import * as THREE from 'three';
import { BERG_KINDS, bergKind } from './icebergs.js';
import { buildBergShape } from './icebergShape.js';
import { SWELL_GLSL } from './terrainShader.js';

// The edge of the ice stands up in blocks and is broken down between them, so that the skyline is
// jagged. Only what is out beyond the front line moves, and nobody can stand there. The face and
// the cap both use this, so that they stay joined. share: how far up the wall; top: its height.
const CREST_GLSL = /* glsl */ `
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

const FACE_VERTEX = /* glsl */ `
attribute vec2 face;
attribute vec2 along;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vShare;
varying float vRaw;
varying vec2 vFront;
varying vec3 vIcePos;
${CREST_GLSL}
void main() {
  vec3 pos = position;
  float top = face.x > 0.01 ? position.y / face.x : 0.0;
  pos.y += crest(along, face.x, top);
  vShare = face.x;
  vFront = along;
  vRaw = pos.y;
  vNormalW = normal;
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vWorldPos = wp.xyz;
  vIcePos = vec3(wp.x, vRaw, wp.z);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// The sea under a berg. seaLevel(at): its height at world XZ
const SEA_GLSL = /* glsl */ `
uniform float uTime;
uniform float uLandCut;
uniform vec3 uSea; // middle x and z of the water mesh, and its scale
${SWELL_GLSL}
float seaLevel(vec2 at) {
  return swell((at - uSea.xy) / uSea.z, uTime) * (1.0 - uLandCut);
}
`;

// An iceberg: an instance of one of the shapes of icebergShape.js, riding on the swell
const BERG_VERTEX = /* glsl */ `
attribute vec2 instancePlace; // where the markings of its ice are read, as they go with it
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vShare;
varying float vRaw;
varying vec2 vFront;
varying vec3 vIcePos;
${SEA_GLSL}
void main() {
  vec4 ice = instanceMatrix * vec4(position, 1.0);
  vec2 middle = instanceMatrix[3].xz;
  vShare = clamp(position.y, 0.0, 1.0);
  vRaw = ice.y;
  vFront = ice.xz - middle + instancePlace;
  vIcePos = vec3(vFront.x, vRaw, vFront.y);
  mat3 turn = mat3(instanceMatrix);
  vNormalW = turn * (normal / vec3(dot(turn[0], turn[0]), dot(turn[1], turn[1]), dot(turn[2], turn[2])));
  vec4 wp = modelMatrix * ice;
  wp.y += seaLevel(middle);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// The part of a berg under the water, seen as a pale glow round its foot. The sea itself is nearly
// opaque, so this lies on it.
const GLOW_VERTEX = /* glsl */ `
attribute vec2 instancePlace;
varying vec3 vWorldPos;
varying float vOut;
varying vec2 vPlace;
${SEA_GLSL}
void main() {
  vec4 ice = instanceMatrix * vec4(position.x, 0.0, position.z, 1.0);
  vec2 middle = instanceMatrix[3].xz;
  vOut = position.y;
  vPlace = ice.xz - middle + instancePlace;
  vWorldPos = vec3(ice.x, seaLevel(middle) + 0.05, ice.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
}
`;

const GLOW_FRAGMENT = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform int uStyleMode;
uniform float uTime;
varying vec3 vWorldPos;
varying float vOut; // 0 at the berg's own edge, 1 at the rim
varying vec2 vPlace;
${CREST_GLSL}
void main() {
  // The ice goes down unevenly, and the ripples bend what is seen of it
  vec2 at = vPlace + vec2(sin(uTime * 0.7 + vPlace.y * 0.9), cos(uTime * 0.6 + vPlace.x * 0.8)) * 0.35;
  float lumps = pnoise(at, 4.0) * 0.6 + pnoise(at, 1.5) * 0.4;
  float depth = clamp(vOut * (1.25 - 0.5 * lumps) + (lumps - 0.5) * 0.25, 0.0, 1.0);
  vec3 color = mix(vec3(0.50, 0.82, 0.86), vec3(0.12, 0.50, 0.62), smoothstep(0.0, 0.7, depth));
  color *= 0.55 + 0.45 * smoothstep(0.0, 0.5, uSunDir.y);
  float alpha = 0.78 * pow(1.0 - depth, 1.5) * (1.0 - smoothstep(0.75, 1.0, vOut));
  // From low down one sees the sky in the water, not into it
  vec3 V = normalize(cameraPosition - vWorldPos);
  alpha *= 1.0 - 0.65 * pow(1.0 - max(V.y, 0.0), 4.0);
  // The sea's fog
  float dist = length(cameraPosition - vWorldPos);
  float density = uFogDensity * (uStyleMode == 0 ? 1.0 : 0.35);
  color = mix(color, uFogColor, clamp(1.0 - exp(-pow(dist * density, 1.5)), 0.0, 0.90));
  gl_FragColor = vec4(color, alpha);
}
`;

const FACE_FRAGMENT = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform vec3 uMistColor;
uniform float uFogDensity;
uniform int uStyleMode;
uniform float uTime;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vShare; // height as a share of the wall
varying float vRaw; // height above the water, before the vertical scale
varying vec2 vFront; // the point of the front line it belongs to
varying vec3 vIcePos; // where its markings are read: its place in the world, before the vertical scale
${CREST_GLSL}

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

// The same turned by 37 degrees, so that small pieces do not line up in rows. (0.75 of a span is
// a whole number of cells too, so it still repeats.)
float onWallTurned(vec3 p, vec2 side, float cell) {
  mat2 turn = mat2(1.0, -0.75, 0.75, 1.0);
  return pnoise(turn * p.zy, cell) * side.x + pnoise(turn * p.xy, cell) * side.y;
}

void main() {
  vec3 p = vIcePos;
  vec2 xz = p.xz;
  float y = vRaw;
  // Derivatives first, before any branch
  vec3 fw = fwidth(vWorldPos);
  float px = max(length(fw.xz), fw.y);
  vec3 dx = dFdx(vWorldPos);
  vec3 dy = dFdy(vWorldPos);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 flatN = normalize(cross(dx, dy));
  if (dot(flatN, V) < 0.0) flatN = -flatN;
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
  float chip = mix(0.5, abs(onWallTurned(p, side, 2.5) * 0.65 + onWall(p, side, 1.0) * 0.35 - 0.5) * 2.0, fineFade);
  float grain = mix(0.5, onWallTurned(p, side, 0.4) * 0.5 + onWall(p, side, 0.25) * 0.5, nearFade);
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
  col = mix(col, vec3(0.95, 0.97, 1.0), brow * 0.9);
  // Dark and wet where the sea reaches
  float reach = 1.2 + (flute - 0.5) * 0.9 + sin(uTime * 0.6 + xz.x * 0.05 + xz.y * 0.05) * 0.12;
  float wet = 1.0 - smoothstep(reach - 0.45, reach + 0.25, y);
  col = mix(col, vec3(0.10, 0.26, 0.36), wet * 0.78);

  // The ground's light (terrainShader.js)
  vec3 sunDir = normalize(uSunDir);
  float NdotL = dot(N, sunDir);
  vec3 sunColor = mix(vec3(1.0, 0.72, 0.46), vec3(1.0, 0.96, 0.89), smoothstep(0.10, 0.52, sunDir.y));
  vec3 skyAmbient = mix(vec3(0.28, 0.36, 0.52), vec3(0.42, 0.58, 0.80), smoothstep(0.10, 0.52, sunDir.y));
  float dist = length(cameraPosition - vWorldPos);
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
    float mist = (1.0 - exp(-dist * 0.00065)) * exp(-max(vWorldPos.y, 0.0) * 0.014) * 0.48;
    color = mix(color, uMistColor, clamp(mist, 0.0, 0.55));
    color = mix(color, uFogColor, clamp(1.0 - exp(-pow(dist * uFogDensity, 1.5)), 0.0, 0.90));
  } else {
    float density = uFogDensity * (uStyleMode == 1 ? 0.34 : 0.22);
    color = mix(color, uFogColor, clamp(1.0 - exp(-pow(dist * density, 1.5)), 0.0, 0.88));
  }
  gl_FragColor = vec4(color, 1.0);
}
`;

// The ground's own fragment shader draws the cap, so there is no seam between the two in colour,
// light or fog; this gives it what the ground's vertex shader does.
const CAP_VERTEX = /* glsl */ `
attribute vec2 face;
attribute vec2 along;
uniform float uWorldSpan;
uniform vec2 uTileOrigin;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vElevRaw;
varying float vRim;
${CREST_GLSL}
void main() {
  vec3 pos = position;
  pos.y += crest(along, face.x, position.y);
  vElevRaw = position.y;
  vRim = face.x;
  vNormalW = normal;
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vWorldPos = wp.xyz;
  vUv = clamp((wp.xz - uTileOrigin) / uWorldSpan + 0.5, 0.0, 1.0);
  vUv.y = 1.0 - vUv.y;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const ROCK = 0.02; // radians that a berg tips as it floats

/**
 * What stands at the ice fronts: the walls (iceWallShape.js), and the icebergs off them.
 */
export function createIceScenery(scene) {
  const span = { value: 1 };
  const faceMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: {
      uSpan: span,
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uFogColor: { value: new THREE.Color() },
      uMistColor: { value: new THREE.Color() },
      uFogDensity: { value: 0 },
      uStyleMode: { value: 0 },
      uTime: { value: 0 },
    },
    vertexShader: FACE_VERTEX,
    fragmentShader: FACE_FRAGMENT,
  });
  let capMat = null;
  let mesh = null;
  let vScale = 1;

  const { uTime, uSunDir, uFogColor, uFogDensity, uStyleMode } = faceMat.uniforms;
  // Where the water is, for the bergs to float on it; from setFront
  const sea = { uSea: { value: new THREE.Vector3(0, 0, 1) }, uLandCut: { value: 0 } };
  const bergMat = new THREE.ShaderMaterial({
    defines: { BERG: 1 },
    uniforms: { ...faceMat.uniforms, ...sea },
    vertexShader: BERG_VERTEX,
    fragmentShader: FACE_FRAGMENT,
  });
  const glowMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uSpan: span, uTime, uSunDir, uFogColor, uFogDensity, uStyleMode, ...sea },
    vertexShader: GLOW_VERTEX,
    fragmentShader: GLOW_FRAGMENT,
  });
  /** The meshes that draw the bergs, two for each kind: the ice and the glow. Null until needed. */
  let bergMeshes = null;
  let bergRoom = 64; // how many of one kind they have room for

  function makeBergMeshes() {
    bergMeshes = BERG_KINDS.map((_, kind) => {
      const shape = buildBergShape(kind);
      const ice = new THREE.BufferGeometry();
      ice.setAttribute('position', new THREE.BufferAttribute(shape.position, 3));
      ice.setAttribute('normal', new THREE.BufferAttribute(shape.normal, 3));
      ice.setIndex(new THREE.BufferAttribute(shape.index, 1));
      const glow = new THREE.BufferGeometry();
      glow.setAttribute('position', new THREE.BufferAttribute(shape.glow.position, 3));
      glow.setIndex(new THREE.BufferAttribute(shape.glow.index, 1));
      const places = new THREE.InstancedBufferAttribute(new Float32Array(bergRoom * 2), 2);
      places.setUsage(THREE.DynamicDrawUsage);
      ice.setAttribute('instancePlace', places);
      glow.setAttribute('instancePlace', places);
      const meshes = [new THREE.InstancedMesh(ice, bergMat, bergRoom), new THREE.InstancedMesh(glow, glowMat, bergRoom)];
      meshes[0].instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      meshes[1].instanceMatrix = meshes[0].instanceMatrix; // both are drawn in the same places
      meshes[0].scale.y = vScale;
      meshes[1].renderOrder = 1; // over the sea
      for (const m of meshes) {
        m.frustumCulled = false; // they are all round
        m.visible = false;
      }
      return meshes;
    });
  }

  function removeBergs() {
    for (const m of (bergMeshes ?? []).flat()) {
      m.removeFromParent();
      m.dispose();
      m.geometry.dispose();
    }
    bergMeshes = null;
  }

  const matrix = new THREE.Matrix4();
  const spot = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const angles = new THREE.Euler();
  const size = new THREE.Vector3();

  /** Put a berg into place `n` of the meshes of its kind. */
  function placeBerg([ice], n, { x, z, r, h, seed, scale }, t) {
    // Each its own way round, tipping slowly
    const phase = seed * 2 * Math.PI;
    angles.set(ROCK * Math.sin(t * 0.45 + phase * 5), phase * 13, ROCK * Math.sin(t * 0.37 + phase * 3));
    matrix.compose(spot.set(x, 0, z), turn.setFromEuler(angles), size.set(r * scale, h * scale, r * scale));
    ice.setMatrixAt(n, matrix);
    ice.geometry.attributes.instancePlace.setXY(n, seed * span.value, ((seed * 97) % 1) * span.value);
  }

  /** The face's and the cap's material. The cap's is made anew for another ground. */
  function materialsFor(groundMat) {
    if (capMat?.userData.groundMat !== groundMat) {
      capMat?.dispose();
      capMat = new THREE.ShaderMaterial({
        uniforms: { ...groundMat.uniforms, uSpan: span },
        defines: { ICE_CAP: 1 },
        vertexShader: CAP_VERTEX,
        fragmentShader: groundMat.fragmentShader,
      });
      capMat.userData.groundMat = groundMat;
    }
    return [faceMat, capMat];
  }

  function removeWall() {
    if (!mesh) return;
    scene.remove(mesh);
    mesh.geometry.dispose();
    mesh = null;
  }

  return {
    /**
     * Have the graphics driver compile the shaders in the background, when a wall may be on its way:
     * left to the first frame with a wall, that frame would take a third of a second longer.
     */
    warmUp(groundMat, renderer, camera) {
      if (capMat?.userData.groundMat === groundMat) return;
      const all = new THREE.Mesh(new THREE.BufferGeometry(), materialsFor(groundMat));
      if (!bergMeshes) {
        makeBergMeshes();
        all.add(...bergMeshes[0]);
      }
      renderer.compile(all, camera, scene);
    },

    /**
     * Stand the walls of an atlas in the scene, in place of the last ones.
     * @param {object | null} wall  from buildWall; null for none
     * @param {object} atlas  the atlas it was built on
     * @param {THREE.ShaderMaterial} groundMat  the ground's material: the caps are drawn with its
     *        shader and share its uniforms, so they need no setLook
     */
    setFront(wall, atlas, groundMat) {
      removeWall();
      if (!wall) return;
      span.value = atlas.meta.worldSpan;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(wall.position, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(wall.normal, 3));
      geometry.setAttribute('face', new THREE.BufferAttribute(wall.face, 2));
      geometry.setAttribute('along', new THREE.BufferAttribute(wall.along, 2));
      geometry.setIndex(new THREE.BufferAttribute(wall.index, 1));
      geometry.addGroup(0, wall.faceCount, 0);
      geometry.addGroup(wall.faceCount, wall.index.length - wall.faceCount, 1);
      mesh = new THREE.Mesh(geometry, materialsFor(groundMat));
      mesh.frustumCulled = false; // it runs all round the loaded ground
      mesh.scale.y = vScale;
      scene.add(mesh);
    },

    /**
     * Draw these icebergs and no others.
     * @param {object[]} list  from createBergField's list: each a Berg with `scale`
     * @param {number} t  the time in seconds, for how they tip
     */
    setBergs(list, t) {
      if (!bergMeshes && !list.length) return;
      const counts = BERG_KINDS.map(() => 0);
      for (const berg of list) counts[bergKind(berg)]++;
      const most = Math.max(...counts);
      if (most > bergRoom) {
        removeBergs();
        while (most > bergRoom) bergRoom *= 2;
      }
      if (!bergMeshes) makeBergMeshes();
      const placed = counts.map(() => 0);
      for (const berg of list) {
        const kind = bergKind(berg);
        placeBerg(bergMeshes[kind], placed[kind]++, berg, t);
      }
      bergMeshes.forEach((meshes, kind) => {
        for (const m of meshes) {
          if (m.parent !== scene) scene.add(m);
          m.count = counts[kind];
          m.visible = counts[kind] > 0;
        }
        meshes[0].instanceMatrix.needsUpdate = true;
        meshes[0].geometry.attributes.instancePlace.needsUpdate = true;
      });
    },

    update(t) {
      faceMat.uniforms.uTime.value = t;
    },

    /**
     * Change any of the sun, fog, drawing style and vertical scale; and `sea`, the water mesh, that
     * the bergs float on, with `landCut`, 1 where it lies still (terrainShader.js).
     */
    setLook(look) {
      const u = faceMat.uniforms;
      if (look.sunDir) u.uSunDir.value.copy(look.sunDir);
      if (look.fogColor) u.uFogColor.value.copy(look.fogColor);
      if (look.mistColor) u.uMistColor.value.copy(look.mistColor);
      if (look.fogDensity !== undefined) u.uFogDensity.value = look.fogDensity;
      if (look.styleMode !== undefined) u.uStyleMode.value = look.styleMode;
      if (look.vScale !== undefined) {
        vScale = look.vScale;
        if (mesh) mesh.scale.y = vScale;
        for (const [ice] of bergMeshes ?? []) ice.scale.y = vScale;
      }
      if (look.sea) sea.uSea.value.set(look.sea.position.x, look.sea.position.z, look.sea.scale.x);
      if (look.landCut !== undefined) sea.uLandCut.value = look.landCut;
    },

    /** Take the walls and the bergs away; a later setFront and setBergs bring new ones. */
    dispose() {
      removeWall();
      removeBergs();
      bergMat.dispose();
      glowMat.dispose();
      capMat?.dispose();
      capMat = null;
      faceMat.dispose();
    },
  };
}
