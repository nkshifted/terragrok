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
