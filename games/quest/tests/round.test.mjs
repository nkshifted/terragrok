// One round of the quest: digging, when the beacon is lit, and when the chest is found.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QUESTS, QUEST_LEVELS } from '../quests.js';
import { MAX_DIGS, createRound, warmth } from '../round.js';

const quest = { id: 'a-quest', lat: 15.612, lon: 32.5, digMetres: 50000, foundMetres: 1500 };
const HERE = { lat: 15, lon: 32 };

/** A round, with `at(metres)`: a step taken that far from the chest, and `dig(metres)`: a dig that far from it. */
const play = (options = {}) => {
  let metres;
  const round = createRound(quest, {
    ...options,
    distance: (a, b) => {
      assert.equal(a, HERE);
      assert.deepEqual([b.lat, b.lon], [quest.lat, quest.lon]);
      return metres;
    },
  });
  const set = (far) => (metres = far);
  return {
    at: (far, onGround) => (set(far), round.step(HERE, onGround)),
    dig: (far) => (set(far), round.dig(HERE)),
    nowhere: () => round.step(null),
    digNowhere: () => round.dig(null),
  };
};

test('there are five digs', () => assert.equal(MAX_DIGS, 5));

test('arriving finds nothing: the chest has to be dug for', () => {
  const { at } = play();
  assert.deepEqual(at(20000), { beacon: false, found: false, justFound: false, metres: 20000, digsLeft: 5, failed: false });
  assert.deepEqual(at(0), { beacon: false, found: false, justFound: false, metres: 0, digsLeft: 5, failed: false });
});

test('a dig near enough lights the beacon, and walking to it finds the chest, once', () => {
  const { at, dig } = play();
  assert.deepEqual(dig(50001), { dug: true, hit: false, used: 1, lit: false, warmth: 'Hot' });
  assert.equal(at(50001).beacon, false);
  assert.deepEqual(dig(50000), { dug: true, hit: true, used: 2, lit: true, warmth: null });
  assert.deepEqual(at(50000), { beacon: true, found: false, justFound: false, metres: 50000, digsLeft: 3, failed: false });
  assert.equal(at(1501).found, false);
  assert.equal(at(1500).justFound, true);
  assert.deepEqual(at(1500), { beacon: true, found: true, justFound: false, metres: 1500, digsLeft: 3, failed: false });
  assert.equal(at(90000).beacon, true);
});

test('the chest is not found from over the map, only on the ground', () => {
  const { at, dig } = play();
  dig(1000);
  assert.equal(at(1000, false).found, false);
  assert.equal(at(1000, true).justFound, true);
});

test('after five digs with no beacon the quest has failed, and no more is dug', () => {
  const { at, dig } = play();
  for (let n = 1; n <= 5; n += 1) assert.deepEqual(dig(80000), { dug: true, hit: false, used: n, lit: false, warmth: 'Hot' });
  assert.deepEqual(at(80000), { beacon: false, found: false, justFound: false, metres: 80000, digsLeft: 0, failed: true });
  assert.deepEqual(dig(10), { dug: false, hit: false, used: 5, lit: false, warmth: null });
  assert.equal(at(10).found, false);
});

test('the fifth dig can still light the beacon, and then nothing has failed', () => {
  const { at, dig } = play({ used: 4 });
  assert.equal(dig(100).hit, true);
  assert.deepEqual(at(100), { beacon: true, found: true, justFound: true, metres: 100, digsLeft: 0, failed: false });
});

test('once the beacon is lit no dig is spent', () => {
  const { dig } = play();
  dig(100);
  assert.deepEqual(dig(90000), { dug: false, hit: false, used: 1, lit: true, warmth: null });
});

test('while it is not known where the player is, nothing is dug and the last answer stands', () => {
  const { at, dig, nowhere, digNowhere } = play();
  assert.deepEqual(digNowhere(), { dug: false, hit: false, used: 0, lit: false, warmth: null });
  assert.deepEqual(nowhere(), { beacon: false, found: false, justFound: false, metres: null, digsLeft: 5, failed: false });
  dig(100);
  assert.equal(nowhere().beacon, true);
  at(100);
  assert.equal(nowhere().found, true);
});

test('digs made on an earlier page count, and a lit beacon stays lit', () => {
  assert.equal(play({ used: 3 }).nowhere().digsLeft, 2);
  assert.equal(play({ used: 5 }).nowhere().failed, true);
  assert.deepEqual(play({ used: 5, lit: true }).nowhere(), { beacon: true, found: false, justFound: false, metres: null, digsLeft: 0, failed: false });
});

test('a chest found before is found from the start, and not found again', () => {
  const { at, nowhere } = play({ found: true });
  assert.equal(nowhere().beacon, true);
  for (const far of [50000, 1000]) assert.deepEqual(at(far), { beacon: true, found: true, justFound: false, metres: far, digsLeft: 5, failed: false });
});

test('every quest has what a round and its card need', () => {
  assert.equal(new Set(QUESTS.map((q) => q.id)).size, QUESTS.length);
  for (const q of QUESTS) {
    assert.ok(QUEST_LEVELS.includes(q.level), q.id);
    assert.ok(Number.isFinite(q.lat) && Number.isFinite(q.lon), q.id);
    assert.ok(q.digMetres > q.foundMetres && q.foundMetres > 0, q.id);
    assert.ok(q.clue && q.card.title && q.card.text.length > 80, q.id);
  }
  // easiest first on the start page, within each part of the world
  for (const region of new Set(QUESTS.map((q) => q.region))) {
    const order = QUESTS.filter((q) => q.region === region).map((q) => QUEST_LEVELS.indexOf(q.level));
    assert.deepEqual(order, [...order].sort(), region);
  }
});

test('a dig that lights no beacon says how near it was', () => {
  const words = [[9000000, 'Freezing cold'], [5000000, 'Freezing cold'], [4999999, 'Cold'], [1000000, 'Cold'], [999999, 'Cool'], [500000, 'Cool'], [499999, 'Warm'], [100000, 'Warm'], [99999, 'Hot'], [50000, 'Hot'], [49999, 'Very hot'], [0, 'Very hot']];
  for (const [metres, word] of words) assert.equal(warmth(metres), word, String(metres));
  // a quest whose beacon needs a nearer dig than 50 km: just outside it is very hot, and still a miss
  const near = createRound({ lat: 0, lon: 0, digMetres: 30000, foundMetres: 1500 }, { distance: () => 40000 });
  assert.deepEqual(near.dig({ lat: 1, lon: 1 }), { dug: true, hit: false, used: 1, lit: false, warmth: 'Very hot' });
});

test('the beacon is dim for a player standing in it, and bright again outside', async () => {
  const { beaconStrength: strengthAt } = await import('../round.js');
  assert.equal(strengthAt(0), 0.1);
  assert.equal(strengthAt(450), 0.1);
  assert.ok(strengthAt(600) > 0.1 && strengthAt(600) < strengthAt(800));
  assert.equal(strengthAt(900), 0.8);
  assert.equal(strengthAt(30000), 0.8);
});
