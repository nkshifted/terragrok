// Spike (terragrok-ixf): detail finer than the planet's grid, made in the globe's fragment shader.
// The simulation is untouched: the shader reads the same height, climate and mask grids, but at a
// direction pushed about by noise, so coasts, biome edges and ranges stop following the grid's
// straight cell edges, and it adds noise to colour and to the lighting normal.
// The idea is from Bob's sphere prototype (per-pixel noise below the simulation's resolution).
import * as THREE from 'three';
import { NOISE_SIZE, globeNoiseBytes } from './globeNudge.js';
import { CONE_ROWS, INDEX_FACE, MAX_VOLCANOES, coneIndexCube, coneTextureData } from './globeVolcano.js';

let noiseTexture = null;

/** One 64^3 RGBA volume of random bytes, tiled and mipmapped: four noise fields a fetch. */
export function globeNoiseTexture() {
  if (noiseTexture) return noiseTexture;
  // The bytes are globeNudge.js's, so the nudge Stage 2 is given is the one drawn here
  const tex = new THREE.Data3DTexture(globeNoiseBytes(), NOISE_SIZE, NOISE_SIZE, NOISE_SIZE);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  noiseTexture = tex;
  return tex;
}

function cubeOf(faces, N, format, type) {
  const images = faces.map((data) => new THREE.DataTexture(data, N, N, format, type));
  const cube = new THREE.CubeTexture(images);
  cube.format = format;
  cube.type = type;
  cube.minFilter = cube.magFilter = THREE.LinearFilter;
  cube.generateMipmaps = false;
  cube.needsUpdate = true;
  return cube;
}

/**
 * The volcanoes the shader draws (globeVolcano.js coneParams), as its two lookup textures: every
 * volcano's numbers, and which volcanoes are near each direction.
 */
export function createGlobeVolcanoTextures(params) {
  const { count, data: bytes } = coneTextureData(params);
  const data = new THREE.DataTexture(bytes, MAX_VOLCANOES, CONE_ROWS, THREE.RGBAFormat, THREE.FloatType);
  data.minFilter = data.magFilter = THREE.NearestFilter;
  data.needsUpdate = true;
  const index = cubeOf(coneIndexCube(params), INDEX_FACE, THREE.RGBAFormat, THREE.UnsignedByteType);
  index.minFilter = index.magFilter = THREE.NearestFilter;
  return {
    count,
    data,
    index,
    dispose() {
      data.dispose();
      index.dispose();
    },
  };
}

/**
 * The planet's grids as cube maps, so the shader can read them at any direction, across face
 * edges. CUBE_FACES in tectonics.js is in WebGL's cube face order and orientation.
 */
export function createGlobeDetailTextures(planet) {
  const N = planet.meta.faceSize;
  const heights = planet.faces.map((f) => {
    const half = new Uint16Array(N * N);
    for (let i = 0; i < half.length; i++) half[i] = THREE.DataUtils.toHalfFloat(f.heights[i]);
    return half;
  });
  return {
    height: cubeOf(heights, N, THREE.RedFormat, THREE.HalfFloatType),
    climate: cubeOf(planet.faces.map((f) => f.climate), N, THREE.RGBAFormat, THREE.UnsignedByteType),
    masks: cubeOf(planet.faces.map((f) => f.masks), N, THREE.RGBAFormat, THREE.UnsignedByteType),
    noise: globeNoiseTexture(),
    dispose() {
      this.height.dispose();
      this.climate.dispose();
      this.masks.dispose();
    },
  };
}

export const GLOBE_DETAIL_UNIFORMS_GLSL = /* glsl */ `
  uniform samplerCube uHeightCube;
  uniform samplerCube uClimateCube;
  uniform samplerCube uMasksCube;
  uniform sampler3D uNoise;
  uniform float uDetail;
  uniform float uGridN;
  uniform float uRelief;
  uniform float uRadius;

  // The grids have a sample on each face edge (the mesh's vertices), where a cube map has its
  // texel centres half a texel in. Shrinking the two minor axes makes the two agree.
  vec3 gridDir(vec3 d) {
    vec3 a = abs(d);
    float m = max(a.x, max(a.y, a.z));
    float s = (uGridN - 1.0) / uGridN;
    vec3 r = d * s;
    if (a.x == m) r.x = d.x;
    else if (a.y == m) r.y = d.y;
    else r.z = d.z;
    return r;
  }
  // Four noise fields about zero; the mip chain fades each to nothing as it gets too fine to see
  vec4 detailNoise(vec3 p, float freq, vec3 offset) {
    return texture(uNoise, p * freq + offset) - 0.5;
  }
  float gridHeight(vec3 p) {
    float h = texture(uHeightCube, gridDir(p)).r;
    return h > 0.0 ? h * uRelief : h;
  }
`;
