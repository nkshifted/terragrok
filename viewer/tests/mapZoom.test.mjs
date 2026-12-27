// Pinching and dragging on the globe page's flat map and globe
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FLAT_MAX_ZOOM, GLOBE_FAR, GLOBE_NEAR, flatBox, pinchFlat, pinchGlobe } from '../src/mapZoom.js';

const near = (a, b, what = '') => assert.ok(Math.abs(a - b) < 1e-9, `${what} ${a} != ${b}`);
const PHONE = { w: 400, h: 700 };
const whole = { zoom: 1, u: 0.5, v: 0.5 };

test('the whole flat map is the largest square that fits, in the middle', () => {
  assert.deepEqual(flatBox(whole, PHONE), { left: 0, top: 150, side: 400 });
  assert.deepEqual(flatBox(whole, { w: 750, h: 340 }), { left: 205, top: 0, side: 340 });
});

test('a pinch on the flat map keeps the ground under the fingers', () => {
  const at = { x: 260, y: 380 };
  const before = flatBox(whole, PHONE);
  const after = flatBox(pinchFlat(whole, PHONE, 3, { ...at, dx: 0, dy: 0 }), PHONE);
  assert.equal(after.side, 1200);
  near((at.x - after.left) / after.side, (at.x - before.left) / before.side, 'u');
  near((at.y - after.top) / after.side, (at.y - before.top) / before.side, 'v');
});

test('so does one made of many small steps, from the whole map on a tall screen', () => {
  const at = { x: 260, y: 280, dx: 0, dy: 0 };
  const before = flatBox(whole, PHONE);
  let view = whole;
  for (let i = 0; i < 20; i++) view = pinchFlat(view, PHONE, 1.1, at);
  const after = flatBox(view, PHONE);
  near((at.y - after.top) / after.side, (at.y - before.top) / before.side, 'v');
});

test('fingers that move together take the flat map with them', () => {
  const zoomed = { zoom: 4, u: 0.5, v: 0.5 };
  const a = flatBox(zoomed, PHONE);
  const b = flatBox(pinchFlat(zoomed, PHONE, 1, { x: 200, y: 350, dx: 30, dy: -20 }), PHONE);
  near(b.left - a.left, 30);
  near(b.top - a.top, -20);
});

test('an edge of the flat map comes no further in than on the whole map; it stops at its closest and whole', () => {
  const corner = pinchFlat({ zoom: 4, u: 0.5, v: 0.5 }, PHONE, 1, { x: 0, y: 0, dx: 9999, dy: 9999 });
  assert.deepEqual(flatBox(corner, PHONE), { left: 0, top: 150, side: 1600 });
  assert.equal(pinchFlat(whole, PHONE, 1000, { x: 200, y: 350, dx: 0, dy: 0 }).zoom, FLAT_MAX_ZOOM);
  assert.deepEqual(flatBox(pinchFlat(corner, PHONE, 0.001, { x: 0, y: 0, dx: 0, dy: 0 }), PHONE), flatBox(whole, PHONE));
});

test('a pinch brings the globe\'s ground nearer by as much as the fingers spread, within its limits', () => {
  assert.equal(pinchGlobe(4, 2), 2.5); // 3 above the ground, then 1.5
  assert.equal(pinchGlobe(4, 1000), GLOBE_NEAR);
  assert.equal(pinchGlobe(4, 0.001), GLOBE_FAR);
});
