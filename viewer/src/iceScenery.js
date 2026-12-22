import * as THREE from 'three';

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
  gl_Position = projectionMatrix * viewMatrix * wp;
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
  vec2 xz = vWorldPos.xz;
  float y = vRaw;
  vec3 p = vec3(xz.x, y, xz.y);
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
  vec3 baseN = normalize(mix(flatN, smoothN, 0.75));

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

/**
 * What stands at the ice fronts: so far, the walls (iceWallShape.js).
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
      renderer.compile(new THREE.Mesh(new THREE.BufferGeometry(), materialsFor(groundMat)), camera, scene);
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

    update(t) {
      faceMat.uniforms.uTime.value = t;
    },

    /** Change any of the sun, fog, drawing style and vertical scale. */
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
      }
    },

    /** Take the walls away; a later setFront brings new ones. */
    dispose() {
      removeWall();
      capMat?.dispose();
      capMat = null;
      faceMat.dispose();
    },
  };
}
