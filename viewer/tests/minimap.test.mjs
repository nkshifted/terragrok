import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MINIMAP_DEFAULT_ZOOM,
  MINIMAP_WIDTHS_M,
  clampZoom,
  loadMinimapSettings,
  minimapPose,
  saveMinimapSettings,
  zoomButtons,
} from '../src/minimap.js';

const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
};

test('there are four zoom levels, nearest first', () => {
  assert.equal(MINIMAP_WIDTHS_M.length, 4);
  for (let i = 1; i < MINIMAP_WIDTHS_M.length; i++) assert.ok(MINIMAP_WIDTHS_M[i] > MINIMAP_WIDTHS_M[i - 1]);
});

test('a zoom button greys out when its way has no level left', () => {
  assert.deepEqual(zoomButtons(0), { zoomIn: false, zoomOut: true });
  assert.deepEqual(zoomButtons(1), { zoomIn: true, zoomOut: true });
  assert.deepEqual(zoomButtons(MINIMAP_WIDTHS_M.length - 1), { zoomIn: true, zoomOut: false });
});

test('zoom levels are kept in range', () => {
  assert.equal(clampZoom(-3), 0);
  assert.equal(clampZoom(99), MINIMAP_WIDTHS_M.length - 1);
  assert.equal(clampZoom(Number.NaN), MINIMAP_DEFAULT_ZOOM);
});

test('the camera sits behind the way you face, farther out the more ground it shows', () => {
  const target = { x: 100, y: 50, z: -20 };
  const near = minimapPose(target, 0, 200);
  const far = minimapPose(target, 0, 3000);
  // yaw 0 faces -Z, so the camera is on the +Z side, above
  assert.ok(near.z > target.z && near.y > target.y);
  assert.ok(Math.abs(near.x - target.x) < 1e-9);
  assert.ok(far.dist > near.dist * 10);
  // and turns with the yaw: a quarter turn puts it on the +X side
  const turned = minimapPose(target, Math.PI / 2, 200);
  assert.ok(turned.x > target.x && Math.abs(turned.z - target.z) < 1e-6);
});

test('the setting starts off and is remembered', () => {
  const store = memoryStorage();
  assert.deepEqual(loadMinimapSettings(store), { on: false, zoom: MINIMAP_DEFAULT_ZOOM });
  saveMinimapSettings({ on: true, zoom: 3 }, store);
  assert.deepEqual(loadMinimapSettings(store), { on: true, zoom: 3 });
  store.setItem('terragrok.minimap', 'not json');
  assert.deepEqual(loadMinimapSettings(store), { on: false, zoom: MINIMAP_DEFAULT_ZOOM });
});
