import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ICE_GLSL, iceCoverFromAlpha } from '../src/iceShading.js';

test('the climate alpha decodes to an ice fraction, or null when BedMachine does not cover the point', () => {
  assert.equal(iceCoverFromAlpha(255), null);
  assert.equal(iceCoverFromAlpha(254.6), null);
  assert.equal(iceCoverFromAlpha(254), 0);
  assert.equal(iceCoverFromAlpha(127), 0.5);
  assert.equal(iceCoverFromAlpha(0), 1);
});

test('the GLSL decoder is present', () => {
  assert.match(ICE_GLSL, /float iceCoverFromAlpha\(float a01\)/);
});
