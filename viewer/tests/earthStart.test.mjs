// How the Earth starts: without 3D graphics it says so, and until it is told where to look it looks at
// the middle of the home tile.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createEarth, startFocus } from '../src/earth/createEarth.js';

test('with no 3D graphics, createEarth says so', (t) => {
  t.mock.method(console, 'error', () => {}); // three.js tells the console too
  const canvas = { getContext: () => null, addEventListener() {}, removeEventListener() {}, style: {}, width: 1, height: 1 };
  assert.throws(
    () => createEarth({ canvas, camera: {} }),
    (err) => err.message === 'This browser has no 3D graphics (WebGL)' && err.cause instanceof Error
  );
});

test("before any focus is set, detail centres on the home tile's middle", () => {
  assert.deepEqual(startFocus({ worldSpan: 4800 }), { x: 0, z: 0 });
});
