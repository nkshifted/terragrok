import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KINDS } from '../src/treeKinds.js';
import { BODY, TRUNK_REACH, walkPast } from '../src/trunks.js';

const TREE = { x: 0, z: 0, r: 1 };
const off = (p, t = TREE) => Math.hypot(p.x - t.x, p.z - t.z);

/** Steps of `length` towards +x from (x, z), as many as given. */
function walk(x, z, length, steps, trunks) {
  let at = { x, z };
  for (let i = 0; i < steps; i++) at = walkPast(at.x, at.z, at.x + length, at.z, trunks);
  return at;
}

test('open ground stops nobody', () => {
  assert.deepEqual(walkPast(1, 2, 3, 4, []), { x: 3, z: 4 });
  assert.deepEqual(walkPast(-9, 0, -8, 0, [TREE]), { x: -8, z: 0 });
});

test('head on, one comes up to the bark and stops', () => {
  const at = walk(-5, 0, 0.47, 60, [TREE]);
  assert.ok(Math.abs(at.x + 1 + BODY) < 1e-6 && at.z === 0, JSON.stringify(at));
});

test('off its middle, one slides round and goes on', () => {
  const at = walk(-5, 0.4, 0.47, 60, [TREE]);
  assert.ok(at.x > 5, JSON.stringify(at));
});

test('no step, however long, goes through a trunk, however thin', () => {
  for (const r of [0.16, 1]) {
    const tree = { ...TREE, r };
    for (const length of [0.47, 1, 3, 6]) {
      for (let z = -1.5; z <= 1.5; z += 0.25) {
        let at = { x: -5.1, z };
        for (let i = 0; i < 40; i++) {
          const was = at;
          at = walkPast(at.x, at.z, at.x + length, at.z, [tree]);
          assert.ok(off(at) >= r + BODY - 1e-5, `${length} at ${z}`);
          if (Math.abs(z) < 0.01 && was.x < 0) assert.ok(at.x < 0, `${length} through ${r}`);
        }
      }
    }
  }
});

test('a step sees every trunk that it could reach', () => {
  const longest = 128 * 0.05; // off a diving glider, in the longest frame
  const thickest = Math.max(...Object.values(KINDS).map((kind) => (kind.trunk ?? 0) * 1.5));
  assert.ok(TRUNK_REACH > longest + thickest + BODY);
});

test('one who is in a trunk walks out, and is not thrown out', () => {
  const deeper = walkPast(-0.9, 0, -0.5, 0, [TREE]);
  assert.ok(Math.abs(deeper.x + 0.9) < 1e-6);
  const out = walkPast(-0.9, 0, -1.2, 0, [TREE]);
  assert.ok(Math.abs(out.x + 1.2) < 1e-6);
  const still = walkPast(-0.9, 0, -0.9, 0, [TREE]);
  assert.ok(Math.abs(still.x + 0.9) < 1e-6);
  const middle = walkPast(0, 0, 0.3, 0, [TREE]);
  assert.ok(Number.isFinite(middle.x) && middle.x > 0.29);
});

test('between two trunks one squeezes through any gap, and stays out of both', () => {
  for (const [half, through] of [[1.15, true], [1.4, true], [0.9, false]]) {
    const pair = [{ x: 0, z: half, r: 1 }, { x: 0, z: -half, r: 1 }];
    const at = walk(-5, 0.1, 0.47, 80, pair);
    assert.equal(at.x > 5, through, `${half}: ${JSON.stringify(at)}`);
    for (const t of pair) assert.ok(off(at, t) >= 1);
  }
});
