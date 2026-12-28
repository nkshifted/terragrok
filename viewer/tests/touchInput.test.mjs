import assert from 'node:assert/strict';
import test from 'node:test';

import { createFingers, dragOverGround, onMouse, readMove, steersByView } from '../src/touchInput.js';

function rig() {
  const log = [];
  const fingers = createFingers({
    onDrag: (dx, dy, touch) => log.push(['drag', dx, dy, touch]),
    onPinch: (scale, turn) => log.push(['pinch', +scale.toFixed(3), +turn.toFixed(3)]),
    onTap: (x, y) => log.push(['tap', x, y]),
  });
  const ev = (pointerId, clientX, clientY, timeStamp = 0, pointerType = 'touch') => ({ pointerId, clientX, clientY, timeStamp, pointerType });
  return { log, fingers, ev, take: () => log.splice(0) };
}

test('a mouse drag moves from its first pixel, and a mouse click is no tap', () => {
  const { fingers, ev, take } = rig();
  fingers.move(ev(1, 5, 5, 0, 'mouse'));
  assert.deepEqual(take(), []); // no button down
  fingers.down(ev(1, 10, 10, 0, 'mouse'));
  assert.equal(fingers.count, 1);
  fingers.move(ev(1, 11, 12, 10, 'mouse'));
  assert.deepEqual(take(), [['drag', 1, 2, false]]);
  fingers.up(ev(1, 11, 12, 20, 'mouse'));
  fingers.down(ev(1, 10, 10, 30, 'mouse'));
  fingers.up(ev(1, 10, 10, 40, 'mouse'));
  assert.deepEqual(take(), []);
  assert.equal(fingers.count, 0);
});

test('a finger drags once it has left its place, without a jump', () => {
  const { fingers, ev, take } = rig();
  fingers.down(ev(1, 100, 100));
  fingers.move(ev(1, 104, 100));
  assert.deepEqual(take(), []);
  fingers.move(ev(1, 110, 100));
  fingers.move(ev(1, 113, 101));
  assert.deepEqual(take(), [['drag', 6, 0, true], ['drag', 3, 1, true]]);
});

test('a short still touch is a tap; a long one, a moved one and a cancelled one are not', () => {
  const { fingers, ev, take } = rig();
  fingers.down(ev(1, 100, 100, 0));
  fingers.move(ev(1, 103, 102, 50));
  fingers.up(ev(1, 103, 102, 200));
  assert.deepEqual(take(), [['tap', 103, 102]]);
  fingers.down(ev(1, 100, 100, 1000));
  fingers.up(ev(1, 100, 100, 1600));
  fingers.down(ev(1, 100, 100, 2000));
  fingers.move(ev(1, 130, 100, 2020));
  fingers.move(ev(1, 100, 100, 2040));
  take();
  fingers.up(ev(1, 100, 100, 2060));
  fingers.down(ev(1, 100, 100, 3000));
  fingers.cancel(ev(1, 100, 100, 3050));
  assert.deepEqual(take(), []);
  assert.equal(fingers.count, 0);
});

test('two fingers pinch and twist, and drag nothing', () => {
  const { fingers, ev, take } = rig();
  fingers.down(ev(1, 0, 0));
  fingers.down(ev(2, 100, 0));
  fingers.move(ev(2, 200, 0)); // twice as far apart
  fingers.move(ev(2, 0, 200)); // a quarter turn clockwise on the screen
  assert.deepEqual(take(), [['pinch', 2, 0], ['pinch', 1, 1.571]]);
});

test('a twist past half a turn takes the short way', () => {
  const { fingers, ev, take } = rig();
  fingers.down(ev(1, 0, 0));
  fingers.down(ev(2, -100, 1));
  fingers.move(ev(2, -100, -1));
  assert.deepEqual(take(), [['pinch', 1, 0.02]]);
});

test('after a pinch the finger that stays drags on from where it is, and neither taps', () => {
  const { fingers, ev, take } = rig();
  fingers.down(ev(1, 0, 0, 0));
  fingers.down(ev(2, 100, 0, 10));
  fingers.move(ev(1, 20, 0, 20));
  take();
  fingers.up(ev(2, 100, 0, 30));
  fingers.move(ev(1, 25, 0, 40));
  assert.deepEqual(take(), [['drag', 5, 0, true]]);
  fingers.up(ev(1, 25, 0, 50));
  assert.deepEqual(take(), []);
});

test('a third finger is left out of the pinch', () => {
  const { fingers, ev, take } = rig();
  fingers.down(ev(1, 0, 0));
  fingers.down(ev(2, 100, 0));
  fingers.down(ev(3, 50, 50));
  fingers.move(ev(3, 80, 90));
  assert.deepEqual(take(), []);
});

const keys = (...k) => new Set(k);
const REST = { forward: 0, right: 0, sprint: false, jump: false };

test('keys give whole amounts, as before', () => {
  assert.deepEqual(readMove(keys(), null, false), REST);
  assert.deepEqual(readMove(keys('w', 'd', 'shift'), null, false), { forward: 1, right: 1, sprint: true, jump: false });
  assert.deepEqual(readMove(keys('arrowdown', 'arrowleft', ' '), null, false), { forward: -1, right: -1, sprint: false, jump: true });
  assert.deepEqual(readMove(keys('w', 's'), null, false), REST);
  assert.equal(readMove(keys(), null, true).forward, 1);
  assert.equal(readMove(keys('w'), null, true).forward, 1);
  assert.equal(readMove(keys('s'), null, true).forward, -1);
});

test('a joystick gives part amounts; a key on the same axis wins, and it wins over auto-walk', () => {
  const stick = { forward: 0.4, right: -0.3, sprint: true, jump: true };
  assert.deepEqual(readMove(keys(), stick, false), stick);
  assert.deepEqual(readMove(keys('d'), stick, false), { ...stick, right: 1 });
  assert.equal(readMove(keys(), stick, true).forward, 0.4);
  assert.equal(readMove(keys(), REST, true).forward, 1);
});

test('dragging over the isometric ground keeps the place under the finger', () => {
  // A camera 40 degrees up, 1000 away, 56 degrees of view on a screen 800 high
  const view = { yaw: 0, dist: 1000, fov: 56, pitch: 40, height: 800 };
  const unit = (2 * 1000 * Math.tan((28 * Math.PI) / 180)) / 800;
  const right = dragOverGround(10, 0, view); // the map follows the finger right: the centre goes left
  assert.ok(Math.abs(right.x + 10 * unit) < 1e-9 && Math.abs(right.z) < 1e-9);
  const down = dragOverGround(0, 10, view); // and down: the centre goes forward, to -z
  assert.ok(Math.abs(down.x) < 1e-9 && Math.abs(down.z + (10 * unit) / Math.sin((40 * Math.PI) / 180)) < 1e-9);
  const turned = dragOverGround(10, 0, { ...view, yaw: Math.PI / 2 });
  assert.ok(Math.abs(turned.x) < 1e-9 && Math.abs(turned.z - 10 * unit) < 1e-9);
});

test('a pinch says where the middle of the two fingers is, and how far it moved', () => {
  const seen = [];
  const f = createFingers({ onDrag() {}, onTap() {}, onPinch: (scale, turn, middle) => seen.push(middle) });
  const ev = (pointerId, clientX, clientY) => ({ pointerId, clientX, clientY, timeStamp: 0, pointerType: 'touch' });
  f.down(ev(1, 100, 100));
  f.down(ev(2, 200, 100));
  f.move(ev(2, 220, 140));
  assert.deepEqual(seen, [{ x: 160, y: 120, dx: 10, dy: 20 }]);
});

test('a ride going ahead comes round to the view; the glider only with One hand', () => {
  assert.equal(steersByView(1, 0, 'land', false), true);
  assert.equal(steersByView(0, 0, 'land', true), false); // stopped: look around freely
  assert.equal(steersByView(-1, 0, 'water', true), false);
  assert.equal(steersByView(1, 0.5, 'land', false), false); // steered by hand
  assert.equal(steersByView(1, 0, 'air', false), false);
  for (const forward of [-1, 0, 1]) assert.equal(steersByView(forward, 0, 'air', true), true);
});

test('mouse listeners hear no finger, not even the pointerleave that follows its lift', () => {
  const el = new EventTarget();
  const heard = [];
  onMouse(el, {
    pointerup: () => heard.push('up'),
    pointerleave: () => heard.push('leave'),
  });
  const send = (type, pointerType) => el.dispatchEvent(Object.assign(new Event(type), { pointerType }));
  send('pointerup', 'touch');
  send('pointerleave', 'touch');
  send('pointerleave', 'pen');
  assert.deepEqual(heard, []);
  send('pointerup', 'mouse');
  send('pointerleave', 'mouse');
  assert.deepEqual(heard, ['up', 'leave']);
});
