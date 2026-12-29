// One round of the quest: when the beacon is lit, and when the chest is found.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRound } from '../round.js';

const quest = { id: 'a-quest', lat: 15.612, lon: 32.5, beaconMetres: 30000, foundMetres: 1500 };
const HERE = { lat: 15, lon: 32 };

/** A round, and `at(metres)`: a step taken that far from the chest. */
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
  return {
    at(far) {
      metres = far;
      return round.step(HERE);
    },
    nowhere: () => round.step(null),
  };
};

test('the beacon is lit from afar, and the chest is found up close, once', () => {
  const { at } = play();
  assert.deepEqual(at(50000), { beacon: false, found: false, justFound: false, metres: 50000 });
  assert.deepEqual(at(20000), { beacon: true, found: false, justFound: false, metres: 20000 });
  assert.deepEqual(at(1000), { beacon: true, found: true, justFound: true, metres: 1000 });
  assert.deepEqual(at(1000), { beacon: true, found: true, justFound: false, metres: 1000 });
  assert.deepEqual(at(50000), { beacon: true, found: true, justFound: false, metres: 50000 });
});

test('the distances themselves count as within', () => {
  const { at } = play();
  assert.equal(at(30001).beacon, false);
  assert.equal(at(30000).beacon, true);
  assert.equal(at(1501).found, false);
  assert.equal(at(1500).found, true);
});

test('the beacon goes out again for a player who leaves without the chest', () => {
  const { at } = play();
  at(20000);
  assert.equal(at(50000).beacon, false);
});

test('while it is not known where the player is, the last answer stands', () => {
  const { at, nowhere } = play();
  assert.deepEqual(nowhere(), { beacon: false, found: false, justFound: false, metres: null });
  at(20000);
  assert.deepEqual(nowhere(), { beacon: true, found: false, justFound: false, metres: null });
  assert.equal(at(1000).justFound, true);
  assert.deepEqual(nowhere(), { beacon: true, found: true, justFound: false, metres: null });
  assert.equal(at(1000).justFound, false);
});

test('a chest found before is found from the start, and not found again', () => {
  const { at, nowhere } = play({ found: true });
  assert.deepEqual(nowhere(), { beacon: true, found: true, justFound: false, metres: null });
  for (const far of [50000, 1000]) assert.deepEqual(at(far), { beacon: true, found: true, justFound: false, metres: far });
});
