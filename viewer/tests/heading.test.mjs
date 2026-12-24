import assert from 'node:assert/strict';
import { test } from 'node:test';
import { headingOf, loadHeading, saveHeading, yawFor } from '../src/heading.js';

function memory() {
  const kept = new Map();
  return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) };
}

test('a heading comes back the same, on a map where north lies another way too', () => {
  for (const heading of [0, 45, 137, 359]) {
    const storage = memory();
    saveHeading(headingOf(yawFor(heading, 0), 0), storage);
    const yaw = yawFor(loadHeading(storage), 1.2);
    const off = Math.abs(headingOf(yaw, 1.2) - heading);
    assert.ok(Math.min(off, 360 - off) < 0.1, `${heading}`);
  }
});

test('on a map with north up, a camera with no yaw faces north and turns the compass way', () => {
  assert.equal(headingOf(0, 0), 0);
  assert.ok(Math.abs(headingOf(-Math.PI / 2, 0) - 90) < 1e-9, 'east');
});

test('nothing kept, nonsense kept, or no storage: no heading', () => {
  assert.equal(loadHeading(memory()), null);
  for (const bad of ['', 'north', 'NaN']) assert.equal(loadHeading({ getItem: () => bad }), null);
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(loadHeading(broken), null);
  assert.doesNotThrow(() => saveHeading(90, broken));
  const storage = memory();
  saveHeading(NaN, storage);
  assert.equal(loadHeading(storage), null);
});
