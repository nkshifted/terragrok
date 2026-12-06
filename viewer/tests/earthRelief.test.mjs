import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RELIEF_DEFAULTS, readoutReliefFactor, reliefConstants, reliefFactor } from '../src/earthRelief.js';

const relief = { target: 1.5, kMax: 3, base: 3.13086 };

test('relief factor matches the bake: 1 at the equator, ~2.403 at Vinson, capped at kMax near the pole', () => {
  assert.equal(reliefFactor(0, 1, relief), 1);
  assert.ok(Math.abs(reliefFactor(-78.5, 1, relief) - 2.40309) < 1e-3);
  assert.equal(reliefFactor(84, 1, relief), 3);
  assert.equal(reliefFactor(84, 0, relief), 1);
});

test('cover below a half is beyond BedMachine: the factor uses clip(2 cover - 1, 0, 1)', () => {
  assert.equal(reliefFactor(84, 0.3, relief), 1);
  assert.equal(reliefFactor(84, 0.5, relief), 1);
  assert.ok(Math.abs(reliefFactor(84, 0.75, relief) - 2) < 1e-12);
});

test('the defaults are the bake\'s constants (tests/test_earth_bake_relief.py pins the same numbers)', () => {
  assert.deepEqual({ ...RELIEF_DEFAULTS }, { target: 1.5, kMax: 3, base: 3.13086 });
});

test('the constants are planet-wide: a tile without earth.relief (marked, not re-baked) takes the defaults', () => {
  const own = { target: 1.5, kMax: 3, base: 3.1 };
  assert.equal(reliefConstants({ gi: 1, gj: 2, relief: own }), own);
  assert.equal(reliefConstants({ gi: 1, gj: 2 }), RELIEF_DEFAULTS);
  assert.equal(reliefConstants(undefined), null); // not Earth: a close-up or a generated world
});

test('the readout divides only over land: a glider above covered sea keeps its altitude', () => {
  assert.equal(readoutReliefFactor(84, true, false, relief), 1); // sea under the point, covered
  assert.equal(readoutReliefFactor(84, true, true, relief), 3); // covered land
  assert.equal(readoutReliefFactor(84, false, true, relief), 1); // land beyond BedMachine
  assert.equal(readoutReliefFactor(84, true, true, null), 1); // not an Earth tile
});
