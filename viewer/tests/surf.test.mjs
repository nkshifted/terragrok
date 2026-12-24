import assert from 'node:assert/strict';
import { test } from 'node:test';

import { surfRaster } from '../src/surf.js';

const SIZE = 256;
const CELLS = 16; // of 16 x 16 texels

/** The surf raster of ground where `at(x, y)` gives { h, river, lake }, and how to read it by texel. */
function surf(at) {
  const heights = new Float32Array(SIZE * SIZE);
  const masks = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const { h, river = 0, lake = 0 } = at(x, y);
      heights[y * SIZE + x] = h;
      masks[(y * SIZE + x) * 4] = river;
      masks[(y * SIZE + x) * 4 + 1] = lake;
    }
  }
  const out = surfRaster(heights, masks, SIZE, CELLS);
  return { out, near: (x, y) => out[Math.floor(y / 16) * CELLS + Math.floor(x / 16)] > 0 };
}

test('surf: on both sides of a sea coast, and not far inland', () => {
  const { near } = surf((x) => ({ h: x < 100 ? -2 : 0.15 }));
  assert.ok(near(50, 128));
  assert.ok(near(99, 128));
  assert.ok(near(101, 128));
  assert.equal(near(140, 128), false);
});

test('surf: none by a river, however wide its channel', () => {
  const { out } = surf((x) => (x > 60 && x < 200 ? { h: -0.6, river: 255 } : { h: 0.15 }));
  assert.ok(out.every((v) => v === 0));
});

test('surf: none by a narrow reach of water that the river mask misses', () => {
  const { out } = surf((x) => ({ h: x > 100 && x < 112 ? -0.6 : 0.15 }));
  assert.ok(out.every((v) => v === 0));
});

test('surf: none by dry ground below sea level, or a lake with a sheet of its own', () => {
  const { out } = surf(() => ({ h: -3, lake: 32 }));
  assert.ok(out.every((v) => v === 0));
});
