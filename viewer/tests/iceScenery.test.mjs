import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createIceScenery } from '../src/iceScenery.js';
import { buildWall } from '../src/iceWallShape.js';

const SPAN = 4800;

const newGround = () => new THREE.ShaderMaterial({ fragmentShader: 'void main() {}' });

/** A wall one step long. */
function shortWall() {
  const line = {
    x: Float32Array.of(0, 4.5),
    z: new Float32Array(2),
    nx: new Float32Array(2),
    nz: Float32Array.of(-1, -1),
    top: Float32Array.of(12, 12),
    closed: false,
  };
  return buildWall({ lines: [line], heightAt: (x, z) => (z < 0 ? -1 : 12), span: SPAN });
}

/** The sources of the shaders on a wall. */
function wallShaders() {
  const scene = new THREE.Scene();
  createIceScenery(scene).setFront(shortWall(), { meta: { worldSpan: SPAN } }, newGround());
  return scene.children[0].material.flatMap((m) => [m.vertexShader, m.fragmentShader]);
}

/** The arguments of every call of `name` in a source. */
function callsOf(name, source) {
  const calls = [];
  for (const { index, 0: start } of source.matchAll(new RegExp(`\\b${name}\\(`, 'g'))) {
    const args = [''];
    for (let i = index + start.length, depth = 1; depth > 0; i++) {
      const ch = source[i];
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 1) args.push('');
      else if (depth > 0) args[args.length - 1] += ch;
    }
    calls.push(args.map((a) => a.trim()));
  }
  return calls;
}

test('the noise on a wall repeats after a tile', () => {
  const cells = [];
  for (const source of wallShaders()) {
    for (const [name, place] of [['pnoise', 1], ['onWall', 2], ['onWallTurned', 2], ['cracks', 1]]) {
      for (const args of callsOf(name, source)) {
        if (/^[\d.]+$/.test(args[place])) cells.push(Number(args[place]));
        else assert.match(args[place], /^(float )?cell$/, `the cell of ${name}(${args})`);
      }
    }
  }
  assert.ok(cells.length > 15, `${cells.length} cells found`);
  for (const cell of cells) {
    const count = SPAN / cell;
    assert.ok(Math.abs(count - Math.round(count)) < 1e-6, `${cell} does not go into ${SPAN}`);
  }
});

test('the ice is as smooth far from the middle of the map as near it', () => {
  // A float at 46,000 goes in steps of 0.004: too coarse for the slopes that a shader reads off it
  const scene = new THREE.Scene();
  const scenery = createIceScenery(scene);
  const ground = newGround();
  ground.uniforms.uTileOrigin = { value: new THREE.Vector2(-38400, 48000) };
  scenery.setFront(shortWall(), { meta: { worldSpan: SPAN } }, ground);
  scenery.setBergs([{ x: 0, z: 0, r: 8, h: 6, seed: 0.3, born: null, scale: 1 }], 0);
  const [face] = scene.children[0].material;
  assert.deepEqual(face.uniforms.uHome.value.toArray(), [-38400, 48000]);
  // Whole tiles, or the markings would jump: the noise repeats after one
  ground.uniforms.uTileOrigin.value.set(-38400 + 1000, 48000 - 1000);
  scenery.setFront(shortWall(), { meta: { worldSpan: SPAN } }, ground);
  assert.deepEqual(face.uniforms.uHome.value.toArray(), [-38400, 48000]);

  const berg = drawn(scene).find((m) => m.material.defines?.BERG).material;
  for (const { vertexShader, fragmentShader } of [face, berg]) {
    for (const name of ['dFdx', 'dFdy', 'fwidth']) {
      for (const [of] of callsOf(name, fragmentShader)) assert.match(of, /^(vFromEye|bump)$/, `${name}(${of})`);
    }
    assert.match(vertexShader, /vFromEye = wp\.xyz - cameraPosition;/);
  }
  assert.match(face.vertexShader, /vFront = along - uHome;/);
  assert.match(face.vertexShader, /vIcePos = vec3\(wp\.x - uHome\.x, vRaw, wp\.z - uHome\.y\);/);
});

test('the shaders are compiled before there is a wall, once, and are the ones it gets', () => {
  const scene = new THREE.Scene();
  const compiled = [];
  const renderer = {
    compile(object, camera, target) {
      assert.equal(target, scene);
      compiled.push(object.material);
    },
  };
  const scenery = createIceScenery(scene);
  const ground = newGround();
  scenery.warmUp(ground, renderer, new THREE.PerspectiveCamera());
  scenery.warmUp(ground, renderer, new THREE.PerspectiveCamera());
  assert.equal(compiled.length, 1);
  assert.equal(scene.children.length, 0);
  scenery.setFront(shortWall(), { meta: { worldSpan: SPAN } }, ground);
  assert.deepEqual(scene.children[0].material, compiled[0]);
  scene.children[0].material.forEach((m, i) => assert.equal(m, compiled[0][i]));
});

/** Bergs of every kind, `count` of them, as createBergField lists them. */
const bergList = (count) =>
  Array.from({ length: count }, (_, i) => ({ x: i * 50, z: -40, r: 8, h: 8 * [0.55, 0.7, 0.85, 1][i % 4], seed: i / count, born: null, scale: 1 }));

const drawn = (scene) => scene.children.filter((m) => m.isInstancedMesh && m.visible);

test('the bergs are drawn from the same meshes time after time', () => {
  const scene = new THREE.Scene();
  const scenery = createIceScenery(scene);
  scenery.setBergs([], 0);
  assert.equal(scene.children.length, 0, 'nothing where there are none');
  scenery.setBergs(bergList(40), 0);
  const meshes = [...scene.children];
  assert.equal(drawn(scene).length, 8, 'ice and glow of each of 4 kinds');
  for (const m of meshes) assert.equal(m.count, 10);
  scenery.setBergs(bergList(20), 1);
  assert.deepEqual(scene.children, meshes);
  for (const m of meshes) assert.equal(m.count, 5);
  scenery.setBergs([], 2);
  assert.equal(drawn(scene).length, 0);
});

test('meshes that are outgrown or put away are freed', () => {
  const scene = new THREE.Scene();
  const scenery = createIceScenery(scene);
  scenery.setBergs(bergList(8), 0);
  const freed = [];
  for (const m of scene.children) m.geometry.addEventListener('dispose', () => freed.push(m));
  const first = [...scene.children];
  scenery.setBergs(bergList(1000), 0);
  assert.deepEqual(freed, first);
  assert.equal(scene.children.length, 8);
  assert.equal(drawn(scene).reduce((sum, m) => sum + m.count, 0), 2000);
  scenery.dispose();
  assert.equal(scene.children.length, 0);
});

test('a berg is drawn where it is, at its size, its height by the vertical scale', () => {
  const scene = new THREE.Scene();
  const scenery = createIceScenery(scene);
  scenery.setLook({ vScale: 2 });
  scenery.setBergs([{ x: 100, z: -30, r: 10, h: 6, seed: 0.3, born: 5, scale: 0.5 }], 50);
  const [ice] = drawn(scene);
  scene.updateMatrixWorld();
  const matrix = new THREE.Matrix4();
  ice.getMatrixAt(0, matrix);
  const top = new THREE.Vector3(0, 1, 0).applyMatrix4(matrix).applyMatrix4(ice.matrixWorld);
  assert.ok(Math.abs(top.x - 100) < 0.2 && Math.abs(top.z + 30) < 0.2, `at ${top.x}, ${top.z}`);
  assert.ok(Math.abs(top.y - 6) < 0.05, `${top.y} high`);
  scenery.setLook({ vScale: 1 });
  assert.equal(ice.scale.y, 1);
});

test('a berg that has just calved comes up from under the water, and lies still in the end', () => {
  const scene = new THREE.Scene();
  const scenery = createIceScenery(scene);
  const matrix = new THREE.Matrix4();
  const topAt = (t) => {
    scenery.setBergs([{ x: 0, z: 0, r: 8, h: 6, seed: 0.3, born: 100, scale: 1 }], t);
    drawn(scene)[0].getMatrixAt(0, matrix);
    return new THREE.Vector3(0, 1, 0).applyMatrix4(matrix).y;
  };
  assert.ok(topAt(100) < 0, 'hidden at first');
  let most = 0;
  for (let t = 100; t < 104; t += 0.05) most = Math.max(most, topAt(t));
  assert.ok(most > 6.2 && most < 9, `up to ${most}`);
  assert.ok(Math.abs(topAt(115) - 6) < 0.05);
});
