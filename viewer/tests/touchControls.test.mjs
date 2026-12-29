import assert from 'node:assert/strict';
import { test } from 'node:test';

import { STICK_PX, aroundPoints, buttonsFor, createClimb, fullScreenWay, createThumb, inStickArea, layoutFor, menuItems, menuPlaces, noClickAfter, paceLabels, paceMove, stickMove, wantsTouch } from '../src/touchControls.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ''} ${a} is not ${b}`);

test('the touch controls are for a screen whose main pointer is a finger, or by ?touch=', () => {
  assert.equal(wantsTouch('', true), true);
  assert.equal(wantsTouch('?world=x', false), false);
  assert.equal(wantsTouch('?touch=1', false), true);
  assert.equal(wantsTouch('?touch=0', true), false);
});

test('the stick is for the lower left of the view', () => {
  assert.equal(inStickArea(80, 600, 390, 760), true);
  assert.equal(inStickArea(300, 600, 390, 760), false);
  assert.equal(inStickArea(80, 100, 390, 760), false);
});

test('on foot the stick gives a direction and a pace, and past its edge a run', () => {
  assert.deepEqual(stickMove(3, 3, null), { forward: 0, right: 0, sprint: false });
  const up = stickMove(0, -STICK_PX, null);
  near(up.forward, 1);
  near(up.right, 0);
  assert.equal(up.sprint, false);
  const half = stickMove(0, -STICK_PX / 2, null);
  assert.ok(half.forward > 0.25 && half.forward < 0.6);
  const run = stickMove(0, -STICK_PX * 1.4, null);
  near(run.forward, 1);
  assert.equal(run.sprint, true);
  const slant = stickMove(STICK_PX, STICK_PX, null);
  near(Math.hypot(slant.forward, slant.right), 1);
  assert.ok(slant.forward < 0 && slant.right > 0);
});

test('riding, a push roughly ahead has no sideways part, so that the view steers', () => {
  for (const medium of ['land', 'water']) {
    assert.equal(stickMove(18, -STICK_PX, medium).right, 0);
    assert.ok(stickMove(18, -STICK_PX, medium).forward > 0.9);
    near(stickMove(STICK_PX, 0, medium).right, 1);
    near(stickMove(-STICK_PX, 0, medium).right, -1);
    near(stickMove(0, STICK_PX, medium).forward, -1);
  }
});

test('gliding, a gentle push ahead does not dive; a full one does', () => {
  assert.equal(stickMove(0, -STICK_PX * 0.5, 'air').forward, 0);
  near(stickMove(0, -STICK_PX, 'air').forward, 1);
  near(stickMove(STICK_PX, 0, 'air').right, 1);
});

const labels = (s) => {
  const { main, near: other } = buttonsFor({ view: 'third', riding: null, medium: null, jumps: false, near: null, sitting: false, climbing: false, ...s });
  return [main?.label, other?.label];
};

test('the buttons fit the moment', () => {
  assert.deepEqual(labels({}), ['Jump', undefined]);
  assert.deepEqual(labels({ sitting: true }), ['Stand', undefined]);
  assert.deepEqual(labels({ near: 'horse' }), ['Jump', 'Get on']);
  assert.deepEqual(labels({ riding: 'horse', medium: 'land', jumps: true }), ['Jump', 'Get off']);
  assert.deepEqual(labels({ riding: 'boat', medium: 'water' }), ['Get off', undefined]);
  assert.deepEqual(labels({ riding: 'glider', medium: 'air' }), ['Climb', 'Let go']);
  assert.deepEqual(labels({ riding: 'glider', medium: 'air', climbing: true }), ['Glide', 'Let go']);
  assert.deepEqual(labels({ view: 'diorama', riding: 'horse', medium: 'land', jumps: true }), ['Explore', undefined]);
});

test('the round menu has every ride, and leaves out sitting where one cannot', () => {
  const ids = (s) => menuItems(s).map((i) => i.id);
  const all = ids({ view: 'third', riding: null });
  for (const id of ['globe', 'view', 'more', 'sit', 'horse', 'jeep', 'boat', 'canoe', 'glider', 'explorer', 'layout']) assert.ok(all.includes(id), id);
  assert.ok(!ids({ view: 'diorama', riding: null }).includes('sit'));
  assert.ok(!ids({ view: 'third', riding: 'horse' }).includes('sit'));
});

test('the round menu fits a 360 px wide screen and a 320 px high one, its buttons apart', () => {
  // The main button's middle is 57 px from the right and 59 px from the bottom (touchControls.css)
  const places = menuPlaces(menuItems({ view: 'third', riding: null }));
  const R = 32;
  for (const p of places) {
    assert.ok(p.x + 360 - 57 - R >= 0 && p.x + R <= 57, `${p.id} x ${p.x}`);
    assert.ok(p.y + 320 - 59 - R >= 0 && p.y + R <= 59, `${p.id} y ${p.y}`);
    assert.ok(Math.hypot(p.x, p.y) > R + 39, `${p.id} lies on the main button`);
    for (const q of places) if (q !== p) assert.ok(Math.hypot(p.x - q.x, p.y - q.y) >= 2 * R + 2, `${p.id} and ${q.id}`);
  }
});

function thumbRig(sustained = false) {
  const log = [];
  let due = null;
  const thumb = createThumb({
    after: (fn) => ((due = fn), () => (due = null)),
    sustained: () => sustained,
    onSustain: (on, tapped) => log.push(['sustain', on, tapped]),
    onPress: () => log.push('press'),
    onOpen: () => log.push('open'),
    onSlide: (x, y) => log.push(['slide', x, y]),
    onChoose: (x, y) => log.push(['choose', x, y]),
  });
  return { thumb, log, hold: () => due?.() };
}

test('a tap on a button presses it, and a moved one still does', () => {
  const { thumb, log } = thumbRig();
  thumb.down(10, 10);
  thumb.move(14, 10);
  thumb.up(14, 10);
  assert.deepEqual(log, ['press']);
});

test('a held button opens the menu; sliding and letting go chooses, letting go in place does not', () => {
  const a = thumbRig();
  a.thumb.down(10, 10);
  a.hold();
  a.thumb.move(15, 10);
  a.thumb.up(15, 10);
  assert.deepEqual(a.log, ['open']);
  const b = thumbRig();
  b.thumb.down(10, 10);
  b.hold();
  b.thumb.move(-60, 10);
  b.thumb.up(-60, 10);
  assert.deepEqual(b.log, ['open', ['slide', -60, 10], ['choose', -60, 10]]);
});

test('a touch the browser takes away presses and opens nothing', () => {
  const { thumb, log, hold } = thumbRig();
  thumb.down(10, 10);
  thumb.cancel();
  hold();
  thumb.up(10, 10);
  assert.deepEqual(log, []);
});

test('a tap counts for a ride when it lands on it or close by', () => {
  const box = [[100, 200], [180, 200], [100, 300], [180, 300]];
  assert.equal(aroundPoints(box, 140, 250, 20), true);
  assert.equal(aroundPoints(box, 85, 250, 20), true);
  assert.equal(aroundPoints(box, 60, 250, 20), false);
  assert.equal(aroundPoints(box, 140, 340, 20), false);
});

test('full screen: the browser does it where it can, an iPhone from its home screen, and an app has it', () => {
  assert.equal(fullScreenWay({ asApp: true, canAsk: true }), 'none');
  assert.equal(fullScreenWay({ asApp: false, canAsk: true }), 'ask');
  assert.equal(fullScreenWay({ asApp: false, canAsk: false }), 'home-screen');
});

test('One hand is for an upright phone; sideways it is always Two thumbs', () => {
  assert.equal(layoutFor('one', false), 'one');
  assert.equal(layoutFor('one', true), 'two');
  assert.equal(layoutFor('two', false), 'two');
  assert.equal(layoutFor(null, false), 'two'); // a new visitor
});

test('the round menu offers the other layout, and none sideways, where there is no choice', () => {
  const offer = (s) => menuItems({ view: 'third', riding: null, ...s }).find((i) => i.id === 'layout')?.label;
  assert.equal(offer({ layout: 'two' }), 'One hand');
  assert.equal(offer({ layout: 'one' }), 'Two thumbs');
  assert.equal(offer({ layout: 'two', sideways: true }), undefined);
});

test('One hand, on foot: Stop, Walk and Run', () => {
  assert.deepEqual(paceLabels(0, null), ['Stop', 'Walk', 'Run']);
  assert.deepEqual(paceMove(0, null), { forward: 0, right: 0, sprint: false });
  assert.deepEqual(paceMove(1, null), { forward: 1, right: 0, sprint: false });
  assert.deepEqual(paceMove(2, null), { forward: 1, right: 0, sprint: true });
});

test('One hand, riding: a slow and a fast pace, and Back while held once stopped', () => {
  for (const medium of ['land', 'water']) {
    assert.deepEqual(paceLabels(1, medium), ['Stop', 'Slow', 'Fast']);
    assert.deepEqual(paceLabels(0, medium), ['Back', 'Slow', 'Fast']);
    assert.deepEqual(paceMove(1, medium), { forward: 0.5, right: 0, sprint: false });
    assert.deepEqual(paceMove(2, medium), { forward: 1, right: 0, sprint: true });
    assert.deepEqual(paceMove(0, medium, true), { forward: -1, right: 0, sprint: false });
  }
});

test('One hand, gliding: it never stops; Slow floats and Dive dives', () => {
  assert.deepEqual(paceLabels(1, 'air'), ['Slow', 'Cruise', 'Dive']);
  assert.deepEqual([0, 1, 2].map((p) => paceMove(p, 'air').forward), [-1, 0, 1]);
});

test('a button that lasts, like Climb, starts at once, ends with a long hold, and never opens the menu', () => {
  const { thumb, log, hold } = thumbRig(true);
  thumb.down(10, 10);
  assert.deepEqual(log.splice(0), [['sustain', true, false]]);
  hold();
  thumb.move(80, 10);
  thumb.up(80, 10);
  assert.deepEqual(log.splice(0), [['sustain', false, false]]);
  thumb.down(10, 10);
  thumb.up(10, 10); // a tap: the button decides what that means
  assert.deepEqual(log.splice(0), [['sustain', true, false], ['sustain', false, true]]);
  thumb.down(10, 10);
  thumb.cancel(); // the browser took the finger
  assert.deepEqual(log.splice(0), [['sustain', true, false], ['sustain', false, false]]);
});

test('Climb lasts as long as it is held; a tap leaves it on until the next', () => {
  const climb = createClimb();
  climb.press(true);
  assert.deepEqual([climb.on, climb.stays], [true, false]);
  climb.press(false, false);
  assert.deepEqual([climb.on, climb.stays], [false, false]);
  climb.press(true);
  climb.press(false, true);
  assert.deepEqual([climb.on, climb.stays], [true, true]);
  climb.press(true);
  climb.press(false, true);
  assert.deepEqual([climb.on, climb.stays], [false, false]);
  climb.press(true);
  climb.press(false, true);
  climb.press(true); // held, after a tap had left it on
  climb.press(false, false);
  assert.equal(climb.on, false);
});

test('the round menu groups the rides, the view and the layout, and leaves the rest plain', () => {
  const groups = Object.fromEntries(menuItems({ view: 'third', riding: null }).map((i) => [i.id, i.group]));
  for (const id of ['horse', 'jeep', 'boat', 'canoe', 'glider']) assert.equal(groups[id], 'ride', id);
  assert.equal(groups.view, 'view');
  assert.equal(groups.layout, 'layout');
  for (const id of ['more', 'sit', 'explorer', 'globe']) assert.equal(groups[id], undefined, id);
});

test('a touch that acts at once sends no click after it, which would press what opened under the finger', () => {
  const el = new EventTarget();
  noClickAfter(el);
  const lift = new Event('touchend', { cancelable: true });
  el.dispatchEvent(lift);
  assert.equal(lift.defaultPrevented, true);
});
