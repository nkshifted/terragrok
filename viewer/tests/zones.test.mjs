import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COAST_REACH,
  coastBelow,
  coastSearchPoints,
  heightOverLake,
  isCoast,
  isSeaCell,
  onGlacier,
  seaMetresPerUnit,
  seaZone,
  wadingInSea,
} from '../src/zones.js';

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

test('a close-up names its own sea scale; an older one reads as before', () => {
  assert.equal(seaMetresPerUnit({ closeup: { realMetresPerUnit: 6.25, seaMetresPerUnit: 12.5 } }), 12.5);
  assert.equal(seaMetresPerUnit({ closeup: { realMetresPerUnit: 6.25 } }), 1);
  assert.equal(seaMetresPerUnit({ earth: { bake: 16 } }), 20);
});

test('on a lake the height shown is the water surface, not the bed cut under it', () => {
  assert.equal(heightOverLake(-1.3, -0.87), -0.87); // wading the Caspian's bed
  assert.equal(heightOverLake(-0.5, -0.87), -0.5); // in a boat, or gliding, above the surface
  assert.equal(heightOverLake(-1.3, null), -1.3); // no lake here, or its level is not known
});

test('a coast is low ground with the sea close by, and low is judged in real metres on Earth', () => {
  assert.ok(Math.abs(coastBelow({ earth: { vScale: 0.03 } }) - 0.9) < 1e-9); // 30 m
  assert.equal(coastBelow({}), 8); // a generated world, in its own metres
  assert.equal(isCoast(0.72, 0.9, false), false); // Marajo's interior: low, but far from the sea
  assert.equal(isCoast(0.72, 0.9, true), true);
  assert.equal(isCoast(3, 0.9, true), false); // 100 m up beside the sea is a hill, not a beach
  assert.equal(isCoast(3, 8, true), true);
});

test('the points searched for sea ring the place out to the coast reach', () => {
  const pts = coastSearchPoints(100, -50);
  assert.equal(pts.length, 24);
  assert.ok(pts.every(([x, z]) => Math.hypot(x - 100, z + 50) <= COAST_REACH + 1e-9));
  assert.ok(pts.some(([x, z]) => Math.abs(Math.hypot(x - 100, z + 50) - COAST_REACH) < 1e-9));
});

test('mapped mountain ice reads as a glacier, but not on a lake, the sea or an ice sheet', () => {
  const at = { elev: 40, lake: 0, code: 255, alpha: 255 };
  assert.equal(onGlacier(at), true);
  assert.equal(onGlacier({ ...at, code: 128 }), true); // half ice
  assert.equal(onGlacier({ ...at, code: 127 }), false);
  assert.equal(onGlacier({ ...at, code: 0 }), false); // not mapped
  assert.equal(onGlacier({ ...at, elev: -2, lake: 0.13 }), true); // dry ground below sea level
  assert.equal(onGlacier({ ...at, lake: 1 }), false);
  assert.equal(onGlacier({ ...at, elev: -2 }), false); // the sea
  assert.equal(onGlacier({ ...at, alpha: 100 }), false); // BedMachine's ice sheet: Glacial Alpine
});
