import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  COAST_REACH,
  coastBelow,
  coastSearchPoints,
  heightOverLake,
  isCoast,
  isSeaCell,
  isSnowy,
  landZone,
  onGlacier,
  seaMetresPerUnit,
  seaZone,
  wadingInSea,
} from '../src/zones.js';
import { LOOK, LOOKS, lookByClimate } from '../src/landLooks.js';
import { snowShare } from '../src/snowLine.js';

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

const places = JSON.parse(readFileSync(new URL('./fixtures/lookPlaces.json', import.meta.url)));
const lookAt = (name) => {
  const p = places.find((q) => q.place === name);
  return lookByClimate(p.t, p.p, p.s, Math.abs(p.lat));
};

test('the land is named for snow, then cliff, then coast, then its look', () => {
  const all = { snowy: true, slopeDeg: 40, onCoast: true, look: lookAt('Amazon') };
  assert.equal(landZone(all), 'Glacial Alpine');
  assert.equal(landZone({ ...all, snowy: false }), 'Mountain Cliff');
  assert.equal(landZone({ ...all, snowy: false, slopeDeg: 28 }), 'Sandy Coast');
  assert.equal(landZone({ ...all, snowy: false, slopeDeg: 28, onCoast: false }), 'Rainforest');
});

test('by the sea a marsh and a mangrove are called what they are: they have no sand', () => {
  const coast = { snowy: false, slopeDeg: 3, onCoast: true };
  assert.equal(landZone({ ...coast, look: LOOK.WETLAND }), 'Wetland');
  assert.equal(landZone({ ...coast, look: LOOK.MANGROVE }), 'Mangrove');
  for (let code = 0; code < LOOKS.length; code++) {
    if (![LOOK.WETLAND, LOOK.MANGROVE].includes(code)) assert.equal(landZone({ ...coast, look: code }), 'Sandy Coast');
  }
  assert.equal(landZone({ ...coast, look: LOOK.MANGROVE, slopeDeg: 40 }), 'Mountain Cliff');
});

test('every look gives its own name, and ground not mapped is a meadow', () => {
  const ground = { snowy: false, slopeDeg: 3, onCoast: false };
  for (let code = 1; code < LOOKS.length; code++) assert.equal(landZone({ ...ground, look: code }), LOOKS[code].name);
  assert.equal(landZone({ ...ground, look: 0 }), 'Meadow Plains');
});

test('Siberia is Conifer Forest and the Serengeti Savanna', () => {
  const ground = { snowy: false, slopeDeg: 3, onCoast: false };
  assert.equal(landZone({ ...ground, look: lookAt('Siberia') }), 'Conifer Forest');
  assert.equal(landZone({ ...ground, look: lookAt('Serengeti') }), 'Savanna');
});

// Warm ground with no snow on it
const bare = { tempC: 15, season: 0.4, elevRealM: 100, shiftC: 0, macroNoise: 0.5, heightUnits: 40, slopeDeg: 3, iceCover: null };
// The warmest month is 2 C: under the line of 4
const cold = { ...bare, tempC: -6.4 };

test('snow by the line names ground the snow stays on: under 48 degrees, where the shader has half of it', () => {
  assert.equal(isSnowy(bare), false);
  assert.equal(isSnowy(cold), true);
  assert.equal(isSnowy({ ...cold, slopeDeg: 47.9 }), true);
  assert.equal(isSnowy({ ...cold, slopeDeg: 48 }), false);
});

test('steep white ground is Glacial Alpine, steep bare ground a cliff', () => {
  const at = (ground) => landZone({ snowy: isSnowy(ground), slopeDeg: ground.slopeDeg, onCoast: false, look: LOOK.TUNDRA });
  assert.equal(at({ ...cold, slopeDeg: 40 }), 'Glacial Alpine');
  assert.equal(at({ ...bare, slopeDeg: 40 }), 'Mountain Cliff');
  assert.equal(at({ ...cold, slopeDeg: 60 }), 'Mountain Cliff');
});

test('no snow is named by the water, where the shader fades it out', () => {
  assert.equal(isSnowy({ ...cold, heightUnits: 2.1 }), true);
  assert.equal(isSnowy({ ...cold, heightUnits: 2 }), false);
  assert.equal(isSnowy({ ...cold, heightUnits: 2, iceCover: 1 }), true); // an ice sheet goes by its cover
});

test('the name changes where the snow is half', () => {
  // At 1800 m the line is 8.5 C, and the snow whole 1.2 below it
  for (const [warmest, snowy] of [[7.8, true], [8, false]]) {
    const at = { ...bare, elevRealM: 1800, tempC: warmest - 21 * 0.4 };
    assert.equal(snowShare(at) >= 0.5, snowy);
    assert.equal(isSnowy(at), snowy);
  }
});

test("the snow line goes by the look's season, height, shift and noise", () => {
  const cool = { ...bare, tempC: -2 }; // warmest month 6.4
  assert.equal(isSnowy(cool), false);
  assert.equal(isSnowy({ ...cool, season: 0.1 }), true);
  assert.equal(isSnowy({ ...cool, elevRealM: 1800 }), true);
  assert.equal(isSnowy({ ...cool, shiftC: -4.5 }), true); // a line 4.5 higher
  assert.equal(isSnowy({ ...cool, tempC: -4.2, macroNoise: 1 }), true); // 4.2 C, over (c)'s 4
  assert.equal(isSnowy({ ...cool, tempC: -4.2, macroNoise: 1, shiftC: 4.5 }), false);
});

test("a warmest month under 4 C is white whatever the line's noise", () => {
  // Noise at its lowest drops the line to 2.9, so the line gives no snow at 3.9
  const chill = { ...bare, tempC: 3.9 - 21 * 0.4, macroNoise: 0 };
  assert.equal(snowShare(chill) >= 0.5, false);
  assert.equal(isSnowy(chill), true);
  assert.equal(isSnowy({ ...chill, slopeDeg: 48 }), false);
  assert.equal(isSnowy({ ...chill, heightUnits: 2 }), false);
  assert.equal(isSnowy({ ...chill, season: 0.41 }), false);
});

test('where BedMachine covers a point, only its ice is white ground', () => {
  const frozen = { ...bare, tempC: -30 };
  assert.equal(isSnowy({ ...frozen, iceCover: 0 }), false); // bare: only drifts lie there
  assert.equal(isSnowy({ ...frozen, iceCover: 0.49 }), false);
  assert.equal(isSnowy({ ...frozen, iceCover: 0.5 }), true);
  assert.equal(isSnowy({ ...bare, iceCover: 0.5, slopeDeg: 60 }), true);
});

test('ice-free ground too cold for the tundra is Polar Desert, after snow, cliff and coast', () => {
  const rock = { snowy: false, slopeDeg: 3, onCoast: false, coldRock: true, look: LOOK.TUNDRA };
  assert.equal(landZone(rock), 'Polar Desert');
  assert.equal(landZone({ ...rock, snowy: true }), 'Glacial Alpine');
  assert.equal(landZone({ ...rock, slopeDeg: 40 }), 'Mountain Cliff');
  assert.equal(landZone({ ...rock, onCoast: true }), 'Sandy Coast');
  assert.equal(landZone({ ...rock, coldRock: false }), 'Tundra');
});
