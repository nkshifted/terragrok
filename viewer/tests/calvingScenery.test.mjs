import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createNotchSlots } from '../src/calvingScenery.js';
import { createCalving } from '../src/iceCalving.js';
import { createIceScenery } from '../src/iceScenery.js';

const SPAN = 4800;
const HERE = { x: 0, z: 0 };

/** A notch `off` from HERE. */
const notch = (off, age = 100) => ({ x: off, z: 0, width: 30, depth: 1, age, closing: false });
const drawn = (slots) => new Map(slots.map((s) => [s.notch, s.drawn]));

test('a notch is there at once when its slab goes, one that comes near eases in', () => {
  const slots = createNotchSlots();
  const fresh = notch(100, 0);
  assert.equal(drawn(slots.step([fresh], [], HERE, 0.1)).get(fresh), 1);
  const many = Array.from({ length: 9 }, (_, i) => notch(100 * (i + 1)));
  slots.step(many, [], HERE, 0.1);
  for (let t = 0; t < 2; t += 0.1) slots.step(many, [], HERE, 0.1);
  let now = drawn(slots.step(many, [], HERE, 0.1));
  assert.equal(now.size, 8);
  assert.ok(!now.has(many[8]), 'the furthest has no room');
  // From the other end, it is the first that goes: neither jumps
  let before = now;
  for (let t = 0; t < 3; t += 0.1) {
    now = drawn(slots.step(many, [], { x: 1000, z: 0 }, 0.1));
    assert.ok(now.size <= 8);
    for (const n of many) assert.ok(Math.abs((now.get(n) ?? 0) - (before.get(n) ?? 0)) < 0.1, 'no jump');
    before = now;
  }
  assert.ok(!now.has(many[0]));
  assert.equal(now.get(many[8]), 1);
});

test('room is made while a slab cracks, for the notch it will leave', () => {
  const slots = createNotchSlots();
  const many = Array.from({ length: 8 }, (_, i) => notch(100 * (i + 1)));
  for (let t = 0; t < 2; t += 0.1) slots.step(many, [], HERE, 0.1);
  for (let t = 0; t < 1.4; t += 0.1) slots.step(many, [{ x: 50, z: 0 }], HERE, 0.1);
  const fresh = notch(50, 0);
  const now = drawn(slots.step([...many, fresh], [], HERE, 0.1));
  assert.equal(now.get(fresh), 1);
  assert.ok(!now.has(many[7]));
});

test('a notch that has closed is let go', () => {
  const slots = createNotchSlots();
  slots.step([notch(100, 0)], [], HERE, 0.1);
  assert.equal(slots.step([], [], HERE, 0.1).length, 0);
});

/** An ice front along x, with a scene that draws what breaks off it. */
function atFront() {
  const count = 200;
  const line = {
    x: Float32Array.from({ length: count }, (_, i) => i * 4.5),
    z: new Float32Array(count),
    nx: new Float32Array(count),
    nz: new Float32Array(count).fill(-1),
    top: new Float32Array(count).fill(18),
    closed: false,
    length: 199 * 4.5,
  };
  const scene = new THREE.Scene();
  const scenery = createIceScenery(scene);
  const u = (value) => ({ value });
  const ground = new THREE.ShaderMaterial({
    fragmentShader: 'void main() {}',
    uniforms: { uHeightTex: u(null), uMasks: u(null), uEdge: u(null), uHasEdge: u(1), uTileOrigin: u(new THREE.Vector2()), uWorldSpan: u(SPAN) },
  });
  const wall = { position: new Float32Array(9), normal: new Float32Array(9), face: new Float32Array(6), along: new Float32Array(6), index: Uint32Array.of(0, 1, 2), faceCount: 3 };
  scenery.setFront(wall, { meta: { worldSpan: SPAN } }, ground);
  const calving = createCalving({ random: () => 0.5 });
  const player = { x: 450, z: -100 };
  const ctx = { player, viewX: 0, viewZ: 1, lines: [line], active: true, now: 0 };
  const run = (seconds, dt = 0.05) => {
    for (let t = 0; t < seconds - 1e-9; t += dt) {
      calving.step(dt, ctx);
      scenery.setCalving(calving, { lines: ctx.lines, near: player, dt });
    }
  };
  /** What of the calving is on the screen. */
  const seen = () => scene.children.slice(1).filter((m) => m.visible);
  /** The uniforms that the wall and the bergs are drawn with. */
  const uniforms = scene.children[0].material[0].uniforms;
  return { scene, scenery, calving, run, seen, uniforms, ctx, player, stand: () => scenery.setFront(wall, { meta: { worldSpan: SPAN } }, ground) };
}

test('each stage is drawn in its time, and nothing is left of it', () => {
  const { scene, scenery, calving, run, seen } = atFront();
  run(1);
  assert.equal(scene.children.length, 1, 'only the wall, before the first');
  const crack = scene.children[0].material[0].uniforms.uCrack.value;
  const notches = scene.children[0].material[1].uniforms.uNotches.value;
  assert.equal(crack.w, 0);
  calving.breakSoon();
  run(1);
  assert.ok(crack.w > 0.5 && notches[0].w === 0);
  assert.deepEqual(seen().map((m) => m.type), ['Points'], 'chips');
  run(1);
  assert.ok(crack.w === 0 && notches[0].w === 1, 'the notch opens as the slab goes');
  assert.deepEqual(seen().map((m) => m.type).sort(), ['Mesh', 'Points']);
  run(1.2);
  assert.equal(seen().length, 3, 'slab, splash and swell');
  run(2);
  assert.deepEqual([calving.events.length, calving.rings.length], [0, 1]);
  assert.equal(seen().length, 2, 'the slab has gone under');
  run(30);
  assert.equal(seen().length, 0);
  assert.equal(notches[0].w, 1);
  scenery.dispose();
  assert.equal(scene.children.length, 0);
});

/** Nothing of a calving in what the wall and the sea are drawn with. */
function assertStill(uniforms) {
  assert.equal(uniforms.uCrack.value.w, 0);
  assert.ok(uniforms.uNotches.value.every((v) => v.w === 0));
}

test('a front that goes away takes its calving with it, at any stage', () => {
  for (const age of [1, 2, 3, 6]) {
    const { scenery, calving, run, seen, uniforms, stand } = atFront();
    calving.breakSoon();
    run(age);
    assert.ok(seen().length > 0, `something to see after ${age} s`);
    const water = seen().find((m) => m.material.uniforms.uRing);
    // As main.js does when the front is dropped: nothing is stepped or drawn after it
    scenery.setFront(null);
    calving.clear();
    assert.equal(seen().length, 0, `after ${age} s`);
    assertStill(uniforms);
    assert.equal(water.material.uniforms.uRing.value.z, 0);
    // And the next front has its own
    stand();
    run(1);
    assertStill(uniforms);
    calving.breakSoon();
    run(1);
    assert.ok(uniforms.uCrack.value.w > 0.5 && seen().length === 1);
  }
});

test('a wall stood in place of another does not stop a calving', () => {
  const { calving, run, seen, stand } = atFront();
  calving.breakSoon();
  run(3);
  const before = seen().length;
  stand();
  assert.ok(before > 0);
  assert.equal(seen().length, before);
});

test('nothing is worked out while nothing breaks', () => {
  const { scenery, calving, run, uniforms, ctx, player } = atFront();
  run(1);
  uniforms.uCrack.value.w = 0.5; // would be put right by any work done
  scenery.setCalving(calving, { lines: ctx.lines, near: player, dt: 0.05 });
  assert.equal(uniforms.uCrack.value.w, 0.5);
  calving.breakSoon();
  run(2);
  assert.equal(uniforms.uCrack.value.w, 0);
});

test('one calving after another leaves no buffers behind', () => {
  const { scene, calving, run } = atFront();
  const live = new Set();
  const watch = () => {
    for (const { geometry } of scene.children) {
      if (live.has(geometry)) continue;
      live.add(geometry);
      geometry.addEventListener('dispose', () => live.delete(geometry));
    }
  };
  const counts = [];
  for (let n = 0; n < 5; n++) {
    calving.breakSoon();
    for (let t = 0; t < 5; t++) {
      run(1);
      watch();
    }
    counts.push(live.size);
  }
  assert.deepEqual(counts, Array(5).fill(4));
});
