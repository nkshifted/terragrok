import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canGrow, inAmericas, isYoung, MANGROVE_SHORE_M, pickKind, PLANT_SHORE_M } from '../src/treeRules.js';

const good = { elevUnits: 20, metresPerUnit: 1, lake: 0, river: 0, young: false, ice: false, slopeDeg: 0 };
const grows = (change) => canGrow({ ...good, ...change });

test('trees keep off beaches, water, fresh lava, ice and steep ground', () => {
  assert.equal(grows({}), true);
  assert.equal(grows({ elevUnits: 5.4 }), false);
  assert.equal(grows({ elevUnits: 5.6 }), true);
  // Real metres: 0.2 units are 6.7 m on the map of the Earth, 0.1 are 3.3 m
  assert.equal(grows({ elevUnits: 0.2, metresPerUnit: 1 / 0.03 }), true);
  assert.equal(grows({ elevUnits: 0.1, metresPerUnit: 1 / 0.03 }), false);
  // Dry ground below sea level beside a lake
  assert.equal(grows({ elevUnits: -30, lake: 0.05 }), false);
  assert.equal(grows({ elevUnits: -30, lake: 0.06 }), true);
  assert.equal(grows({ lake: 0.2 }), true);
  assert.equal(grows({ lake: 0.21 }), false);
  assert.equal(grows({ river: 0.26 }), true);
  assert.equal(grows({ river: 0.27 }), false);
  assert.equal(grows({ slopeDeg: 27 }), true);
  assert.equal(grows({ slopeDeg: 27.1 }), false);
  assert.equal(grows({ young: true }), false);
  assert.equal(grows({ ice: true }), false);
});

test('kinds are picked by their shares', () => {
  const list = [['jungleTall', 0.6], ['broadleaf', 0.15], ['palm', 0.25]];
  const got = {};
  for (let i = 0; i < 1000; i++) {
    const kind = pickKind(list, (i + 0.5) / 1000, false);
    got[kind] = (got[kind] ?? 0) + 1;
  }
  assert.deepEqual(got, { jungleTall: 600, broadleaf: 150, palm: 250 });
  assert.equal(pickKind(list, 1 - 1e-12, false), 'palm');
  assert.equal(pickKind([], 0.5, true), null);
});

test('cactus grows in the Americas only', () => {
  const list = [['cactus', 0.6], ['scrub', 0.4]];
  assert.equal(pickKind(list, 0.3, true), 'cactus');
  assert.equal(pickKind(list, 0.7, true), 'scrub');
  for (const r of [0, 0.3, 0.7, 0.99]) assert.equal(pickKind(list, r, false), 'scrub');
  assert.equal(pickKind([['cactus', 1]], 0.3, false), null);
});

test('the Americas run from 170 to 34 west, on the Earth only', () => {
  const tile = (gi) => ({ earth: { gi, gj: 33 } }); // 4.5 degrees wide, from 180 west
  assert.equal(inAmericas(tile(15), 0), true); // 110 west
  assert.equal(inAmericas(tile(40), 0), false); // 2 east
  assert.equal(inAmericas(tile(32), 0), false); // 33.75 west
  assert.equal(inAmericas(tile(32), -1000), true); // 34.7 west
  assert.equal(inAmericas(tile(2), 0), true); // 168.75 west
  assert.equal(inAmericas(tile(1), 0), false); // 173.25 west
});

test('a close-up and other worlds', () => {
  assert.equal(inAmericas({ closeup: { latDeg: 32.3, lonDeg: -112, km: 30 } }, 0), true);
  assert.equal(inAmericas({ closeup: { latDeg: 25, lonDeg: 15, km: 30 } }, 0), false);
  assert.equal(inAmericas({}, 0), false);
});

test('low plants stand from a metre up', () => {
  const at = (m) => ({ elevUnits: m / 33, metresPerUnit: 33, lake: 0, river: 0, young: false, ice: false, slopeDeg: 0 });
  assert.equal(canGrow(at(3)), false);
  assert.equal(canGrow(at(3), PLANT_SHORE_M), true);
  assert.equal(canGrow(at(0.9), PLANT_SHORE_M), false);
});

test('a mangrove stands down to half a metre above the sea', () => {
  const at = (m) => ({ ...good, elevUnits: m / 33, metresPerUnit: 33 });
  assert.equal(MANGROVE_SHORE_M, 0.5);
  assert.equal(canGrow(at(0.51), MANGROVE_SHORE_M), true);
  assert.equal(canGrow(at(0.49), MANGROVE_SHORE_M), false);
  assert.equal(canGrow(at(5.4), undefined), false); // a look without a shore of its own
});

test('ground is young where any of three rock channels is over 214', () => {
  assert.equal(isYoung(214, 214, 214), false);
  assert.equal(isYoung(215, 0, 0), true);
  assert.equal(isYoung(0, 215, 0), true);
  assert.equal(isYoung(0, 0, 215), true);
});

test('that rule is written once', () => {
  for (const file of ['props', 'main']) {
    const code = readFileSync(new URL(`../src/${file}.js`, import.meta.url), 'utf8');
    assert.match(code, /\bisYoung\(/);
    assert.doesNotMatch(code, /> 214/);
  }
});
