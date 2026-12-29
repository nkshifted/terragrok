import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSlowWatch, loadDetail, pixelRatioFor, saveDetail } from '../src/groundDetail.js';
import { createTerrainMaterial, setSimpleGround } from '../src/terrainShader.js';

const storage = (start = {}) => {
  const kept = { ...start };
  return { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; } };
};

/** Feed a watch frames of these lengths; the number of the frame it called slow, or null. */
function slowAt(watch, lengths) {
  let now = 1000;
  watch.frame(now);
  for (const [i, ms] of lengths.entries()) {
    now += ms;
    if (watch.frame(now)) return i + 1;
  }
  return null;
}

test('a phone that draws a frame a second is slow within some seconds', () => {
  const at = slowAt(createSlowWatch(), Array(20).fill(1100));
  assert.ok(at >= 4 && at <= 7, `frame ${at}`);
});

test('a phone that keeps up is not slow, nor when single frames stall while the land loads', () => {
  assert.equal(slowAt(createSlowWatch(), Array(600).fill(33)), null);
  const loading = Array.from({ length: 300 }, (_, i) => (i % 3 === 0 ? 400 : 17));
  assert.equal(slowAt(createSlowWatch(), loading), null);
});

test('a few slow frames at the start do not make it slow: it must last', () => {
  assert.equal(slowAt(createSlowWatch(), [300, 300, 300, 300, 300, 300, ...Array(300).fill(17)]), null);
});

test('time away from the page does not count: the screen off, or another tab', () => {
  const watch = createSlowWatch();
  assert.equal(slowAt(watch, [17, 60_000, 17, 45_000, 17, 60_000, 17, 60_000, 17]), null);
  const again = createSlowWatch();
  let now = 0;
  for (let i = 0; i < 40; i++) {
    again.frame((now += 1100));
    if (i % 3 === 2) again.reset(); // left and came back
    assert.equal(again.frame(now), false);
  }
});

test('it says so once', () => {
  const watch = createSlowWatch();
  assert.ok(slowAt(watch, Array(20).fill(1100)));
  assert.equal(slowAt(watch, Array(20).fill(1100)), null);
});

test('a new visitor has the full ground, and only a phone is watched', () => {
  assert.deepEqual(loadDetail({ phone: true, storage: storage() }), { simple: false, watch: true });
  assert.deepEqual(loadDetail({ phone: false, storage: storage() }), { simple: false, watch: false });
});

test('a phone found slow opens with the simple ground next time', () => {
  const kept = storage();
  saveDetail('slow', kept);
  assert.deepEqual(loadDetail({ phone: true, storage: kept }), { simple: true, watch: false });
});

test("what the visitor chose stays, whatever the phone's speed", () => {
  for (const phone of [true, false]) {
    const kept = storage();
    saveDetail('full', kept);
    assert.deepEqual(loadDetail({ phone, storage: kept }), { simple: false, watch: false });
    saveDetail('simple', kept);
    assert.deepEqual(loadDetail({ phone, storage: kept }), { simple: true, watch: false });
  }
});

test('a browser that keeps nothing still gets a ground', () => {
  const broken = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } };
  assert.deepEqual(loadDetail({ phone: true, storage: broken }), { simple: false, watch: true });
  saveDetail('simple', broken);
});

test('the simple ground draws fewer pixels, the full one as many as before', () => {
  assert.equal(pixelRatioFor(false, 3), 2);
  assert.equal(pixelRatioFor(false, 1), 1);
  assert.ok(pixelRatioFor(true, 2.6) < 1.5);
  assert.equal(pixelRatioFor(true, 1), 1);
});

/** What the graphics chip gets of the fragment shader's main() with SIMPLE_GROUND defined. */
function simpleMain() {
  const { fragmentShader } = createTerrainMaterial(null, null, 1, 1, 1);
  return fragmentShader.slice(fragmentShader.indexOf('#else // the simple ground'));
}

test('the simple ground leaves out what a slow chip cannot do', () => {
  const src = simpleMain();
  assert.match(src, /void main\(\)/);
  for (const dear of ['computeMountainShadow(', 'perturbTriplanarNormal(', 'rockPattern(', 'fbm3(', 'iceSurfaceColor(', 'moraineAmount(', 'lookUv(', 'iceCrevassePhase(']) {
    assert.equal(src.includes(dear), false, dear);
  }
  assert.ok(src.match(/vnoise\(/g).length <= 3);
});

test('the simple ground still shows glaciers, the snow line, the looks of the land, rivers and lakes', () => {
  const src = simpleMain();
  for (const kept of ['earthIceMask(', 'snowShare(', 'blendLooks(', 'riverWet', 'lake', 'discard']) assert.ok(src.includes(kept), kept);
});

test('the ground changes from one to the other and back, and keeps what else it is', () => {
  const mat = createTerrainMaterial(null, null, 1, 1, 1);
  mat.defines.ICE_FRONT = 1;
  const v = mat.version;
  setSimpleGround(mat, true);
  assert.deepEqual(mat.defines, { ICE_FRONT: 1, SIMPLE_GROUND: 1 });
  assert.ok(mat.version > v);
  const w = mat.version;
  setSimpleGround(mat, true);
  assert.equal(mat.version, w); // nothing to compile
  setSimpleGround(mat, false);
  assert.deepEqual(mat.defines, { ICE_FRONT: 1 });
});
