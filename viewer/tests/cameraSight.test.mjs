import assert from 'node:assert/strict';
import test from 'node:test';
import { easeSight, seeOver, TOP } from '../src/cameraSight.js';

const RIG = { yaw: 0.7, pitch: 0.09, dist: 18 };
const FLOOR = 6;
const SEEN = 0.9; // as main.js has it

/** The explorer at the origin on ground height(u), u being how far towards the camera. */
function look(height, rig = RIG, floor = FLOOR) {
  const [sx, sz] = [Math.sin(rig.yaw), Math.cos(rig.yaw)];
  const ground = (x, z) => height(x * sx + z * sz);
  const feet = height(0);
  const target = { x: 0, y: feet + 4.2, z: 0 };
  const got = seeOver(ground, target, feet + SEEN, rig, floor);
  const far = Math.cos(got.pitch) * got.dist;
  const eye = target.y + Math.sin(got.pitch) * got.dist;
  let clear = Infinity; // how far the ground stays under the line from the camera to their middle
  for (let k = 1; k <= 200; k++) {
    const t = k / 200;
    clear = Math.min(clear, feet + SEEN + (eye - feet - SEEN) * t - height(far * t));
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

test('before a cliff at their back it comes nearer, and goes up only as far as it must', () => {
  const cliff = (at) => (u) => (u > at ? 60 : 0);
  for (const at of [7, 9, 12, 16]) {
    const got = look(cliff(at));
    assert.ok(got.clear > 0 && got.dist < at + 0.1 + RIG.dist * 0.05, `${at}: ${got.dist}`);
    assert.ok(got.pitch < RIG.pitch + 0.55, `${at}: ${got.pitch}`);
  }
  for (const at of [3, 5, 5.9]) {
    const close = look(cliff(at));
    assert.ok(close.clear > 0 && close.pitch <= TOP && close.dist >= FLOOR, `${at}: ${close.clear}`);
  }
  // A ship's camera comes no nearer than it is
  const ship = look(cliff(30), { ...RIG, dist: 40 }, 40);
  assert.ok(ship.clear > 0 && ship.dist === 40 && ship.pitch < 0.85, `${ship.pitch}`);
});

test('as they walk away from a cliff the camera never leaps', () => {
  let last = null;
  for (let at = 2; at < 24; at += 0.05) {
    const got = look((u) => (u > at ? 60 : 0));
    if (last && at > 6) assert.ok(Math.abs(got.pitch - last.pitch) < 0.45, `${at}: ${last.pitch} to ${got.pitch}`);
    last = got;
  }
});

test('it gives way quickly, comes back slowly, and never past what is wanted', () => {
  const now = { lift: 0, cut: 0 };
  for (let i = 0; i < 15; i++) easeSight(now, { lift: 0.5, cut: 4 }, 1 / 60);
  assert.ok(now.lift > 0.42 && now.lift < 0.5 && now.cut > 3.4 && now.cut < 4);
  const quick = easeSight({ lift: 0, cut: 0 }, { lift: 1.2, cut: 12 }, 1 / 60);
  assert.ok(quick.lift <= 0.0501 && quick.cut <= 0.42, 'no lurch');
  const was = now.lift;
  for (let i = 0; i < 15; i++) easeSight(now, { lift: 0, cut: 0 }, 1 / 60);
  assert.ok(now.lift < was && now.lift > was * 0.5);
  easeSight(now, { lift: 0, cut: 0 }, 60);
  assert.ok(now.lift >= 0 && now.lift < 1e-6);
});
