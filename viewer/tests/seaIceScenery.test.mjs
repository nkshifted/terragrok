import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { frameOf } from '../src/earthFrame.js';
import { lonLatToMerc } from '../src/earthGrid.js';
import { createIceGrid, ICE_TOP, SEA_ICE_GLSL } from '../src/seaIce.js';
import { createSeaIceScenery, ICE_LAP, reachesSeaIce } from '../src/seaIceScenery.js';
import { createWaterMaterial } from '../src/terrainShader.js';
import { vectorFunctions } from './glslToJs.mjs';

const pattern = { n: 2, edge: new Uint8Array(4), floe: new Uint8Array(16) };
const newGrid = (more = {}) => ({ n: 2, x0: -10, z0: -20, step: 30, data: new Float32Array(16), squareX: -1, squareZ: 18, ...more });
const ground = { heightTex: new THREE.Texture(), maskTex: new THREE.Texture(), span: 14400, centerX: 4800, centerZ: -9600 };

function newScenery() {
  const scene = new THREE.Scene();
  const ice = createSeaIceScenery(scene);
  return { scene, ice, mesh: () => scene.children[0] };
}
function shownScenery() {
  const made = newScenery();
  made.ice.setPattern(pattern);
  made.ice.setGround(ground);
  made.ice.setGrid(newGrid());
  return made;
}
const SHARED = ['uFloeEdge', 'uFloe', 'uIceGrid', 'uIceGridAt', 'uHasSeaIce', 'uIceHome'];

test('the sheet and the water share one set of uniforms', () => {
  const { ice, mesh } = shownScenery();
  const water = createWaterMaterial(null, null, 1, 1, ice.uniforms);
  assert.deepEqual(Object.keys(ice.uniforms).sort(), [...SHARED].sort());
  for (const name of SHARED) {
    assert.equal(mesh().material.uniforms[name], ice.uniforms[name], name);
    assert.equal(water.uniforms[name], ice.uniforms[name], name);
  }
  assert.deepEqual(ice.uniforms.uIceGridAt.value.toArray(), [-10, -20, 30, 2]);
  assert.deepEqual(ice.uniforms.uIceHome.value.toArray(), [15, 2]);
});

test('the textures are read as the rule wants them', () => {
  const { uFloeEdge, uFloe, uIceGrid } = shownScenery().ice.uniforms;
  for (const [{ value }, format, type, filter] of [
    [uFloeEdge, THREE.RedFormat, THREE.UnsignedByteType, THREE.LinearFilter],
    [uFloe, THREE.RGBAFormat, THREE.UnsignedByteType, THREE.NearestFilter],
    [uIceGrid, THREE.RGBAFormat, THREE.FloatType, THREE.NearestFilter],
  ]) {
    assert.deepEqual([value.format, value.type, value.minFilter, value.magFilter], [format, type, filter, filter]);
    assert.deepEqual([value.flipY, value.generateMipmaps, value.colorSpace], [false, false, THREE.NoColorSpace]);
    assert.ok(value.version > 0);
  }
  assert.deepEqual([uFloeEdge.value.wrapS, uFloeEdge.value.wrapT], [THREE.RepeatWrapping, THREE.RepeatWrapping]);
});

test('no grid, nothing drawn', () => {
  const { ice, mesh } = newScenery();
  assert.equal(mesh()?.visible ?? false, false);
  assert.equal(ice.uniforms.uHasSeaIce.value, 0);
  const shown = shownScenery();
  assert.equal(shown.mesh().visible, true);
  assert.equal(shown.ice.uniforms.uHasSeaIce.value, 1);
  shown.ice.setGrid(null);
  assert.equal(shown.mesh().visible, false);
  assert.equal(shown.ice.uniforms.uHasSeaIce.value, 0);
});

test('dispose frees every texture, and the next world can have ice', () => {
  const { ice, mesh } = shownScenery();
  const freed = new Set();
  const own = [ice.uniforms.uFloeEdge.value, ice.uniforms.uFloe.value, ice.uniforms.uIceGrid.value];
  for (const o of [...own, mesh().geometry, mesh().material]) o.addEventListener('dispose', () => freed.add(o));
  for (const tex of [ground.heightTex, ground.maskTex]) tex.addEventListener('dispose', () => assert.fail("the ground's are not its own"));
  const { geometry, material } = mesh();
  ice.dispose();
  assert.deepEqual(freed, new Set([...own, geometry, material]));
  assert.equal(ice.uniforms.uHasSeaIce.value, 0);
  assert.equal(mesh().visible, false);
  ice.setGround(ground);
  ice.setGrid(newGrid());
  assert.equal(mesh().visible, true);
  assert.equal(ice.uniforms.uFloeEdge.value, own[0], 'the pattern is made once');
});

test('a new grid of the same size goes into the same texture', () => {
  const { ice } = shownScenery();
  const tex = ice.uniforms.uIceGrid.value;
  const { version } = tex;
  const next = newGrid();
  ice.setGrid(next);
  assert.equal(ice.uniforms.uIceGrid.value, tex);
  assert.equal(tex.image.data, next.data);
  assert.ok(tex.version > version);
  let freed = 0;
  tex.addEventListener('dispose', () => freed++);
  ice.setGrid(newGrid({ n: 3, data: new Float32Array(36) }));
  assert.equal(freed, 1);
  assert.equal(ice.uniforms.uIceGrid.value.image.width, 3);
});

test('the sheet lies over the window, at the height of the ice', () => {
  const { ice, mesh } = shownScenery();
  ice.setLook({ vScale: 2 });
  mesh().geometry.computeBoundingBox();
  mesh().updateMatrixWorld();
  const box = mesh().geometry.boundingBox.clone().applyMatrix4(mesh().matrixWorld);
  assert.deepEqual([box.min.x, box.max.x, box.min.z, box.max.z], [-2400, 12000, -16800, -2400]);
  assert.ok(Math.abs(box.max.y - ICE_TOP * 2) < 1e-6 && box.min.y === box.max.y);
  assert.equal(mesh().material.uniforms.uVScale.value, 2);
  const { depthWrite, depthTest, transparent } = mesh().material;
  assert.deepEqual([depthWrite, depthTest, transparent], [true, true, false]);
});

test('sun, fog and style are set one by one', () => {
  const { ice, mesh } = shownScenery();
  const u = mesh().material.uniforms;
  const sun = new THREE.Vector3(0, 0.6, 0.8);
  ice.setLook({ sun, fogColor: new THREE.Color(1, 0, 0) });
  ice.setLook({ fogDensity: 0.5 });
  ice.setLook({ style: 2 });
  assert.deepEqual(u.uSunDir.value, sun);
  assert.notEqual(u.uSunDir.value, sun);
  assert.equal(u.uFogColor.value.r, 1);
  assert.deepEqual([u.uFogDensity.value, u.uStyleMode.value], [0.5, 2]);
});

const sheet = () => shownScenery().mesh().material;
const water = () => createWaterMaterial(null, null, 1, 1, createSeaIceScenery(new THREE.Scene()).uniforms);

test('the sheet and the water ask the shared rule, and have no second copy of it', () => {
  for (const { fragmentShader } of [sheet(), water()]) {
    const parts = fragmentShader.split(SEA_ICE_GLSL);
    assert.equal(parts.length, 2);
    const own = parts.join('').replace(/\/\/.*/g, '');
    assert.match(own, /\bseaIceAt\(/);
    assert.doesNotMatch(own, /\b(uFloeEdge|uFloe|floeTexel|floeShare|floeFreeze|iceGridStep|WIDEST_HALF|LEAST_HALF|NUMBER_X|MIDDLE_STEP)\b/);
  }
});

test('only sea that can have ice is given it', () => {
  const plain = createWaterMaterial(null, null, 1);
  assert.deepEqual(plain.defines, {});
  assert.equal(plain.uniforms.uHasSeaIce, undefined);
  assert.equal(water().defines.SEA_ICE, 1);
});

test('the sheet looks along the view in at most 8 steps', () => {
  assert.match(sheet().fragmentShader, /for \(int i = 0; i < 8; i\+\+\)/);
  assert.equal(sheet().fragmentShader.match(/\bfor \(/g).length, 1);
});

test("the shaders' words are none that GLSL ES 3.00 keeps for itself", () => {
  const kept = /\b(half|input|output|sample|filter|common|partition|active|patch|fixed|smooth|flat|resource|using|long|short|double|superp|this|union|template|class)\b/;
  for (const m of [sheet(), water()]) assert.doesNotMatch(`${m.vertexShader}${m.fragmentShader}`.replace(/\/\/.*/g, ''), kept);
});

test('the place that the snow goes by stays put when the window moves', () => {
  const plane = new Uint8Array(448 * 448).fill(255);
  const cover = { n: 448, north: plane, south: plane };
  const { u, v } = lonLatToMerc(-50, -72);
  const metas = [{ earth: { polar: 'n', pi: 17, pj: 17 } }, { earth: { gi: Math.floor(u * 80), gj: Math.floor(v * 80) } }, { earth: { gi: 79, gj: Math.floor(v * 80) } }];
  const lap = (d) => Math.abs(d - ICE_LAP * Math.round(d / ICE_LAP));
  /** iceGridAt's place at (x, z) of a home tile, with whole squares, as the shaders have it. */
  const placeAt = (meta, centerX, x, z) => {
    const grid = createIceGrid({ cover, meta, centerX, centerZ: 0, span: 36000, n: 257 });
    const { ice, mesh } = shownScenery();
    ice.setGrid(grid);
    const gl = vectorFunctions(mesh().material.fragmentShader, ['iceGridNode', 'iceCoverIn', 'iceGridAt'], {
      uIceGrid: 'grid',
      uIceGridAt: ice.uniforms.uIceGridAt.value.toArray(),
      uIceHome: ice.uniforms.uIceHome.value.toArray(),
      texelFetch: (_, [c, r]) => [...grid.data.subarray((r * grid.n + c) * 4, (r * grid.n + c) * 4 + 4)],
    });
    return gl.iceGridAt([x, z]);
  };
  for (const meta of metas) {
    const here = placeAt(meta, 0, 700, 300);
    for (const center of [4800, -4800, 9600]) {
      const there = placeAt(meta, center, 700, 300);
      assert.ok(lap(here[0] - there[0]) < 0.1 && lap(here[1] - there[1]) < 0.1, `${here} ${there}`);
      assert.ok(Math.abs(here[2] - there[2]) < 1e-6);
    }
  }
  // Over 180 degrees too, where the squares are counted from 0 again
  const east = { earth: { ...metas[2].earth, gi: 0 } };
  const [a, b] = [placeAt(metas[2], 0, 4800 + 100, 50), placeAt(east, 0, 100, 50)];
  assert.ok(lap(a[0] - b[0]) < 0.1 && lap(a[1] - b[1]) < 0.1);
});

test("the snow's noise repeats with its lap, and with nothing less", () => {
  const source = sheet().fragmentShader;
  const cells = [...source.matchAll(/iceNoise\([^;]*?, ([\d.]+)\)/g)].map(([, cell]) => Number(cell));
  assert.ok(cells.length > 5);
  for (const cell of cells) assert.equal(ICE_LAP % cell, 0, `${cell}`);
  assert.ok(ICE_LAP >= 10 * 4800 && (80 * 4800) % ICE_LAP === 0, 'it joins up at 180 degrees');
});

test('the file is asked for poleward of 55 degrees', () => {
  const tile = (lat) => {
    const { u, v } = lonLatToMerc(15, lat);
    return { earth: { gi: Math.floor(u * 80), gj: Math.floor(v * 80) } };
  };
  const reaches = (meta, z = 0) => reachesSeaIce(meta, 0, z, 36000);
  for (const lat of [82, -72, 60, -60]) assert.equal(reaches(tile(lat)), true, `${lat}`);
  for (const lat of [0, 30, -30]) assert.equal(reaches(tile(lat)), false, `${lat}`);
  assert.equal(reaches({ earth: { polar: 'n', pi: 17, pj: 17 } }), true);
  assert.equal(reaches({ ...tile(72), closeup: {} }), false);
  assert.equal(reaches({}), false);
  // A journey north from the equator
  const { z } = frameOf(tile(0)).toXZ(60, 15);
  assert.equal(reaches(tile(0), z), true);
});
