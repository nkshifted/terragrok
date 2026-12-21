import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseAppMode } from '../src/appMode.js';
import { startWorld, worldsForMode } from '../src/explorerMode.js';

const earth = parseAppMode('{"mode":"earth"}');
const closeups = parseAppMode('{"mode":"closeups"}');
const full = parseAppMode('{"mode":"full"}');

const base = [{ id: 'island' }, { id: 'fastscape' }];
const synth = [{ id: 'planet_7_a' }];

test('worldsForMode: earth and closeups list no demo or synthesized worlds', () => {
  assert.deepEqual(worldsForMode(base, synth, earth), []);
  assert.deepEqual(worldsForMode(base, synth, closeups), []);
});

test('worldsForMode: full lists both catalogues, synthesized ones de-duplicated and without tiles', () => {
  const s = [{ id: 'planet_7_a' }, { id: 'island' }, { id: 'planet_7_a_t1_0', tileOrigin: {} }];
  assert.deepEqual(
    worldsForMode(base, s, full).map((w) => w.id),
    ['island', 'fastscape', 'planet_7_a']
  );
});

test('startWorld: earth with no world asked for goes to the landing page', () => {
  assert.deepEqual(startWorld(null, [], earth), { landing: true });
});

test('startWorld: earth with a demo world goes to the landing page', () => {
  assert.deepEqual(startWorld('island', [], earth), { landing: true });
  // even if something listed it
  assert.deepEqual(startWorld('island', base, earth), { landing: true });
});

test('startWorld: earth opens an Earth tile', () => {
  const cat = [{ id: 'earth_x41_y28' }];
  assert.deepEqual(startWorld('earth_x41_y28', cat, earth), { worldId: 'earth_x41_y28' });
});

test('startWorld: earth opens a polar map tile (where the automatic switch leaves the URL)', () => {
  for (const id of ['earth_n_x17_y17', 'earth_s_x03_y30']) {
    assert.deepEqual(startWorld(id, [{ id }], earth), { worldId: id });
  }
  assert.deepEqual(startWorld('earth_q_x17_y17', [{ id: 'earth_q_x17_y17' }], earth), { landing: true });
});

test('startWorld: earth opens an Earth close-up', () => {
  const cat = [{ id: 'earth_closeup_crater_lake' }];
  assert.deepEqual(startWorld('earth_closeup_crater_lake', cat, earth), { worldId: 'earth_closeup_crater_lake' });
});

test('startWorld: closeups follows the same rule as earth', () => {
  assert.deepEqual(startWorld(null, [], closeups), { landing: true });
  assert.deepEqual(startWorld('earth_x41_y28', [{ id: 'earth_x41_y28' }], closeups), { worldId: 'earth_x41_y28' });
});

test('startWorld: an Earth id whose files are missing (not listed) goes to the landing page', () => {
  assert.deepEqual(startWorld('earth_x99_y99', [], earth), { landing: true });
});

test('startWorld: full with no world asked for opens the first catalogue world', () => {
  assert.deepEqual(startWorld(null, base, full), { worldId: 'island' });
});

test('startWorld: full opens a listed world', () => {
  assert.deepEqual(startWorld('fastscape', base, full), { worldId: 'fastscape' });
  assert.deepEqual(startWorld('island', base, full), { worldId: 'island' });
});

test('startWorld: full falls back to the first world for an unknown one', () => {
  assert.deepEqual(startWorld('nowhere', base, full), { worldId: 'island' });
});
