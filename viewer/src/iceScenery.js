import * as THREE from 'three';
import { setSimpleGround } from './terrainShader.js';
import { BERG_KINDS, bergKind, bergPose } from './icebergs.js';
import { buildBergShape } from './icebergShape.js';
import { createCalvingScenery } from './calvingScenery.js';
import { CREST_GLSL, FACE_FRAGMENT, NOTCH_GLSL, SEA_GLSL } from './iceShaders.js';

const FACE_VERTEX = /* glsl */ `
attribute vec2 face;
attribute vec2 along;
uniform vec2 uHome;
varying vec3 vFromEye;
varying vec3 vNormalW;
varying float vShare;
varying float vRaw;
varying vec2 vFront;
varying float vFresh;
varying vec3 vIcePos;
${CREST_GLSL}
${NOTCH_GLSL}
void main() {
  vec3 pos = position;
  float top = face.x > 0.01 ? position.y / face.x : 0.0;
  float notch = notchAt(along);
  if (face.y > 1.5) {
    pos.y -= 4.0 * notch; // the broken blocks that lay there have gone under
  } else {
    pos.xz = intoNotch(pos.xz, along, notch);
  }
  pos.y += crest(along, face.x, top) * (1.0 - 0.6 * notch);
  vFresh = notch;
  vShare = face.x;
  vFront = along - uHome;
  vRaw = pos.y;
  vNormalW = normal;
  vec4 wp = modelMatrix * vec4(pos, 1.0);
  vFromEye = wp.xyz - cameraPosition;
  vIcePos = vec3(wp.x - uHome.x, vRaw, wp.z - uHome.y);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// An iceberg: an instance of one of the shapes of icebergShape.js, riding on the swell
const BERG_VERTEX = /* glsl */ `
attribute vec2 instancePlace; // where the markings of its ice are read, as they go with it
varying vec3 vFromEye;
varying vec3 vNormalW;
varying float vShare;
varying float vRaw;
varying vec2 vFront;
varying float vFresh;
varying vec3 vIcePos;
${SEA_GLSL}
void main() {
  vFresh = 0.0;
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
  vFromEye = wp.xyz - cameraPosition;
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
${NOTCH_GLSL}
void main() {
  vec3 pos = position;
  float notch = face.x > 0.5 ? notchAt(along) : 0.0; // only its edge goes back with the face
  pos.xz = intoNotch(pos.xz, along, notch);
  pos.y += crest(along, face.x, position.y) * (1.0 - 0.6 * notch);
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

/**
 * What stands at the ice fronts: the walls (iceWallShape.js), and the icebergs off them.
 */
export function createIceScenery(scene) {
  const span = { value: 1 };
  const calving = createCalvingScenery(scene);
  const faceMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    defines: { WALL: 1 },
    uniforms: {
      ...calving.wallUniforms,
      uSpan: span,
      uHome: { value: new THREE.Vector2() },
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
  const sea = { uSea: { value: new THREE.Vector3(0, 0, 1) }, uLandCut: { value: 0 }, uRing: calving.ring };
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
  calving.shareUniforms({ ...faceMat.uniforms, ...sea });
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
  function placeBerg([ice], n, berg, t) {
    const { turnX, turnY, turnZ, y, across, up } = bergPose(berg, t);
    angles.set(turnX, turnY, turnZ);
    matrix.compose(spot.set(berg.x, y, berg.z), turn.setFromEuler(angles), size.set(across, up, across));
    ice.setMatrixAt(n, matrix);
    ice.geometry.attributes.instancePlace.setXY(n, berg.seed * span.value, ((berg.seed * 97) % 1) * span.value);
  }

  /** The face's and the cap's material. The cap's is made anew for another ground. */
  function materialsFor(groundMat) {
    if (capMat?.userData.groundMat !== groundMat) {
      capMat?.dispose();
      capMat = new THREE.ShaderMaterial({
        uniforms: { ...groundMat.uniforms, uSpan: span, uNotches: calving.wallUniforms.uNotches },
        defines: { ICE_CAP: 1 },
        vertexShader: CAP_VERTEX,
        fragmentShader: groundMat.fragmentShader,
      });
      capMat.userData.groundMat = groundMat;
    }
    setSimpleGround(capMat, Boolean(groundMat.defines.SIMPLE_GROUND));
    return [faceMat, capMat];
  }

  function removeWall() {
    if (!mesh) return;
    scene.remove(mesh);
    mesh.geometry.dispose();
    mesh = null;
  }

  return {
    /** The ground changed between full and simple (setSimpleGround): so does its edge at the walls. */
    matchGround() {
      if (capMat) materialsFor(capMat.userData.groundMat);
    },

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
      all.add(...calving.meshesFor(groundMat));
      renderer.compile(all, camera, scene);
    },

    /**
     * Stand the walls of an atlas in the scene, in place of the last ones.
     * @param {object | null} wall  from buildWall; null for none, and for no calving either
     * @param {object} atlas  the atlas it was built on
     * @param {THREE.ShaderMaterial} groundMat  the ground's material: the caps are drawn with its
     *        shader and share its uniforms, so they need no setLook
     */
    setFront(wall, atlas, groundMat) {
      removeWall();
      if (!wall) {
        calving.hide(); // nothing will call setCalving without a front
        return;
      }
      calving.meshesFor(groundMat);
      span.value = atlas.meta.worldSpan;
      // Far from the middle of the map a float is too coarse to read the ice's markings by. They
      // repeat after a tile, so whole tiles can be taken off.
      const middle = groundMat.uniforms.uTileOrigin?.value;
      if (middle) faceMat.uniforms.uHome.value.copy(middle).divideScalar(span.value).round().multiplyScalar(span.value);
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

    /**
     * Draw what is breaking off, and the notches it has left (calvingScenery.js).
     * @param {ReturnType<typeof import('./iceCalving.js').createCalving>} state
     * @param {object} opts
     * @param {import('./iceFront.js').FrontLine[]} opts.lines  the fronts it goes on at
     * @param {{x: number, z: number}} opts.near  the notches nearest to here are drawn
     * @param {number} opts.dt  seconds since the last time
     */
    setCalving(state, opts) {
      calving.set(state, opts, vScale);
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
      calving.dispose();
      bergMat.dispose();
      glowMat.dispose();
      capMat?.dispose();
      capMat = null;
      faceMat.dispose();
    },
  };
}
