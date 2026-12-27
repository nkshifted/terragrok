// The Show box button of Create Close-up: what a press does, and how far off the map shows the whole box
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { aimAfterPress, boxViewDist } from '../src/closeupAim.js';

test('a press shows the box unless it is on screen, and only then hides it', () => {
  assert.equal(aimAfterPress({ aiming: false, onMap: false }), true);
  assert.equal(aimAfterPress({ aiming: false, onMap: true }), true);
  assert.equal(aimAfterPress({ aiming: true, onMap: true }), false);
  // Left on when the map was left: not on screen, so the next press shows it again
  assert.equal(aimAfterPress({ aiming: true, onMap: false }), true);
});

const RAD = Math.PI / 180;

/** The box's corners on the screen, each axis -1..1, seen from `dist` and turned by `yaw`. */
function corners(span, dist, { fov, aspect, pitch }, yaw) {
  const t = Math.tan((fov / 2) * RAD);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => {
    const [x, z] = [(sx * span) / 2, (sz * span) / 2];
    const right = x * Math.cos(yaw) - z * Math.sin(yaw);
    const ahead = x * Math.sin(yaw) + z * Math.cos(yaw);
    const depth = dist + ahead * Math.cos(pitch * RAD);
    return [right / (depth * t * aspect), (ahead * Math.sin(pitch * RAD)) / (depth * t)];
  });
}

test('the whole box is in view and fills much of it, however the map is turned', () => {
  for (const aspect of [402 / 874, 874 / 402, 1280 / 800]) {
    const view = { fov: 24, aspect, pitch: 40 };
    const dist = boxViewDist(300, view);
    let widest = 0;
    for (let yaw = 0; yaw < Math.PI * 2; yaw += 0.1) {
      for (const p of corners(300, dist, view, yaw)) {
        const out = Math.max(Math.abs(p[0]), Math.abs(p[1]));
        assert.ok(out <= 0.95, `aspect ${aspect} yaw ${yaw}: ${out}`);
        widest = Math.max(widest, out);
      }
    }
    assert.ok(widest > 0.7, `aspect ${aspect}: only ${widest} of the view`);
  }
});
