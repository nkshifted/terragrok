import test from 'node:test';
import assert from 'node:assert/strict';
import { heightOverLake, isSeaCell, seaMetresPerUnit, seaZone, wadingInSea } from '../src/zones.js';

test('the sea is shallows down to the shelf edge and deep ocean below', () => {
  assert.equal(seaZone(0.3), 'Ocean Shallows');
  assert.equal(seaZone(-10), 'Ocean Shallows');
  assert.equal(seaZone(-10.01), 'Deep Ocean');
  assert.equal(seaZone(-186), 'Deep Ocean');
});

test('low dry land is not sea: only ground under the surface, with no lake mark, takes a sea name', () => {
  assert.equal(isSeaCell(0.5, 0), false); // 17 m up on an Earth tile
  assert.equal(isSeaCell(0, 0), false);
  assert.equal(isSeaCell(-0.2, 0), true);
  assert.equal(isSeaCell(-3, 0.13), false); // dry ground below sea level carries the inland mark
  assert.equal(isSeaCell(-3, 1), false); // a lake
});

test('the explorer wades in the sea only where the ground is under its surface', () => {
  assert.equal(wadingInSea(0.72, 0), false); // dry ground at 24 m
  assert.equal(wadingInSea(-0.1, 0), true);
  assert.equal(wadingInSea(-0.1, 1), false); // a lake is judged by its own mask
});

test('a sea depth on a tile with the true sea floor reads in real metres', () => {
  assert.equal(seaMetresPerUnit({ earth: { bake: 15 } }), 20); // the floor is drawn at 5% of its depth
  assert.equal(seaMetresPerUnit({ earth: { bake: 14 } }), 1); // the old flat floor was not to scale
  assert.equal(seaMetresPerUnit({ closeup: {} }), 1);
  assert.equal(seaMetresPerUnit(undefined), 1);
});

test('on a lake the height shown is the water surface, not the bed cut under it', () => {
  assert.equal(heightOverLake(-1.3, -0.87), -0.87); // wading the Caspian's bed
  assert.equal(heightOverLake(-0.5, -0.87), -0.5); // in a boat, or gliding, above the surface
  assert.equal(heightOverLake(-1.3, null), -1.3); // no lake here, or its level is not known
});
