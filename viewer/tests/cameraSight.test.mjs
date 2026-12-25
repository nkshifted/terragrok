import assert from 'node:assert/strict';
import test from 'node:test';
import { easeSight, seeOver } from '../src/cameraSight.js';

const RIG = { yaw: 0.7, pitch: 0.09, dist: 18 };
const FLOOR = 6;

/** The explorer at the origin on ground height(u), u being how far towards the camera. */
function look(height, rig = RIG) {
  const [sx, sz] = [Math.sin(rig.yaw), Math.cos(rig.yaw)];
  const ground = (x, z) => height(x * sx + z * sz);
  const feet = height(0);
  const target = { x: 0, y: feet + 4.2, z: 0 };
  const got = seeOver(ground, target, feet + 1.65, rig, FLOOR);
  const far = Math.cos(got.pitch) * got.dist;
  const eye = target.y + Math.sin(got.pitch) * got.dist;
  let clear = Infinity; // how far the ground stays under the line from the camera to their middle
  for (let k = 1; k <= 200; k++) {
    const t = k / 200;
    clear = Math.min(clear, feet + 1.65 + (eye - feet - 1.65) * t - height(far * t));
  }
  return { ...got, clear };
}

test('on open ground the camera stays where it is asked to be', () => {
  for (const pitch of [0, 0.09, 0.6, 1.25]) {
    for (const dist of [8, 18, 120]) {
      const got = look(() => 30, { yaw: 0.7, pitch, dist });
      assert.deepEqual([got.pitch, got.dist], [pitch, dist]);
    }
  }
  const down = look((u) => -u * 0.5);
  assert.deepEqual([down.pitch, down.dist], [RIG.pitch, RIG.dist], 'with the hill falling away behind');
});

test('it looks over a crest between it and the explorer', () => {
  for (const at of [4, 8, 14]) {
    for (const high of [2, 4, 6]) {
      const crest = (u) => high * Math.exp(-(((u - at) / 2) ** 2));
      const got = look(crest);
      assert.ok(got.clear > 0, `${high} high, ${at} off: ${got.clear}`);
      assert.ok(got.pitch >= RIG.pitch && got.dist <= RIG.dist && got.dist >= FLOOR);
    }
  }
});

test('a hillside behind them raises it no more than it must', () => {
  for (const rise of [0.3, 0.6, 1]) {
    const got = look((u) => rise * u);
    assert.ok(got.clear > 0 && got.clear < 1, `${rise}: ${got.clear}`);
    assert.equal(got.dist, RIG.dist);
  }
});

test('before a cliff at their back it comes nearer', () => {
  const got = look((u) => (u > 12 ? 60 : 0));
  assert.ok(got.dist >= 9 && got.dist < 12.5, `${got.dist}`);
  assert.ok(got.clear > 0);
  const close = look((u) => (u > 3 ? 60 : 0));
  assert.equal(close.dist, FLOOR);
  assert.ok(close.pitch <= 1.25);
});

test('it gives way quickly, comes back slowly, and never past what is wanted', () => {
  const now = { lift: 0, cut: 0 };
  for (let i = 0; i < 15; i++) easeSight(now, { lift: 0.5, cut: 4 }, 1 / 60);
  assert.ok(now.lift > 0.42 && now.lift < 0.5 && now.cut > 3.4 && now.cut < 4);
  const was = now.lift;
  for (let i = 0; i < 15; i++) easeSight(now, { lift: 0, cut: 0 }, 1 / 60);
  assert.ok(now.lift < was && now.lift > was * 0.5);
  easeSight(now, { lift: 0, cut: 0 }, 60);
  assert.ok(now.lift >= 0 && now.lift < 1e-6);
});
