import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shouldCopy } from '../build/copyPublic.js';

test('worlds and everything in it stay out', () => {
  assert.equal(shouldCopy('worlds'), false);
  assert.equal(shouldCopy('worlds/earth_x40_y30.height.u16z'), false);
});
test('the rest of public is copied', () => {
  for (const p of ['app-config.json', 'characters/x.glb', 'vehicles/y.glb', 'planet/z.png', 'worldsmith.txt'])
    assert.equal(shouldCopy(p), true, p);
});
