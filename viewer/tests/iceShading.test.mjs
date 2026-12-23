import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ICE_GLSL, iceCoverFromAlpha } from '../src/iceShading.js';
import { iceFunctions } from './glslToJs.mjs';

test('the climate alpha decodes to an ice fraction, or null when BedMachine does not cover the point', () => {
  assert.equal(iceCoverFromAlpha(255), null);
  assert.equal(iceCoverFromAlpha(254.6), null);
  assert.equal(iceCoverFromAlpha(254), 0);
  assert.equal(iceCoverFromAlpha(127), 0.5);
  assert.equal(iceCoverFromAlpha(0), 1);
});

test('the GLSL decoder is present', () => {
  assert.match(ICE_GLSL, /float iceCoverFromAlpha\(float a01\)/);
});

const glsl = iceFunctions(
  'iceCoverFromAlpha', 'iceShareOfCode', 'iceShareAt', 'isInventory', 'summerGuess', 'earthIceMask', 'earthBareGround', 'coldGroundSnow',
);
const NOT_COVERED = 1; // the climate's alpha, 0..1, where BedMachine has nothing
const code = (c) => c / 255; // as the texture gives it

test('GLSL: a code is a share of ice, or -1 where the tile is not mapped', () => {
  assert.equal(glsl.iceShareOfCode(0), -1);
  assert.equal(glsl.iceShareOfCode(code(0.4)), -1);
  assert.equal(glsl.iceShareOfCode(code(0.6)), 0, 'between a tile without a map and one with: no ice, not less than none');
  assert.equal(glsl.iceShareOfCode(code(1)), 0);
  assert.ok(Math.abs(glsl.iceShareOfCode(code(128)) - 0.5) < 1e-9);
  assert.equal(glsl.iceShareOfCode(1), 1);
});

test('GLSL: the inventory answers where a tile is mapped and BedMachine has nothing', () => {
  assert.equal(glsl.isInventory(NOT_COVERED, code(1)), 1);
  assert.equal(glsl.isInventory(NOT_COVERED, 1), 1);
  assert.equal(glsl.isInventory(NOT_COVERED, 0), 0);
  assert.equal(glsl.isInventory(code(254), 1), 0, 'covered, and bare');
  assert.equal(glsl.isInventory(0, 1), 0);
});

test('GLSL: BedMachine and the guess by summer warmth do not change with a map', () => {
  for (const wobble of [-1, 0, 1]) {
    for (const alpha of [0, 100, 127, 160, 254]) {
      const old = glsl.earthIceMask(code(alpha), 0, 10, wobble);
      for (const c of [1, 128, 255]) assert.equal(glsl.earthIceMask(code(alpha), code(c), 10, wobble), old);
      assert.equal(glsl.coldGroundSnow(code(alpha), 1, -20, wobble, old), 0);
    }
    assert.equal(glsl.coldGroundSnow(NOT_COVERED, 0, -20, wobble, 1), 0);
  }
  assert.equal(glsl.earthIceMask(NOT_COVERED, 0, 3, 0), 1, 'no map: cold is ice');
  assert.equal(glsl.earthIceMask(NOT_COVERED, 0, 5, 0), 0);
});

test('GLSL: on mapped ground ice is where the map has it, and other cold ground is snow', () => {
  assert.equal(glsl.earthIceMask(NOT_COVERED, 1, 15, 0), 1, 'however warm the valley');
  assert.equal(glsl.earthIceMask(NOT_COVERED, code(1), -20, 0), 0, 'however cold the summit');
  assert.equal(glsl.coldGroundSnow(NOT_COVERED, code(1), -20, 0, 0), 1);
  assert.equal(glsl.coldGroundSnow(NOT_COVERED, code(1), 10, 0, 0), 0);
  assert.equal(glsl.coldGroundSnow(NOT_COVERED, 1, -20, 0, 1), 0, 'the ice is not under snow');
  assert.equal(glsl.earthBareGround(NOT_COVERED, 0), 0, '"no ice here" is not bare rock');
  // The wobble is at most about 1: it must not open a gap in a tongue that fills its cells
  for (const wobble of [-1, 1]) assert.ok(glsl.earthIceMask(NOT_COVERED, code(180), 10, wobble) > 0.9);
});

test('GLSL: the ice sheets keep their widths, and mapped glaciers have their own', () => {
  const body = (name) => ICE_GLSL.match(new RegExp(`\\nfloat ${name}\\([\\s\\S]*?\\n\\}`))[0];
  assert.match(body('earthIceMask'), /smoothstep\(0\.38, 0\.62, cover \+ wobble \* 0\.22\)/);
  assert.match(body('earthIceMask'), /smoothstep\(0\.38, 0\.62, share \+ wobble \* 0\.05\)/);
  const moraine = body('moraineAmount');
  for (const distance of ['14.0', '28.0', '6.0', '12.0']) assert.ok(moraine.includes(distance), distance);
  assert.match(moraine, /texture2D\(iceLayer,/);
});

const mountain = iceFunctions('mountainFirn', 'mountainCrevasses');

test('mountain ice: white old snow high up and on steep faces, blue low down on the tongues', () => {
  assert.ok(mountain.mountainFirn(2, 0) > 0.95, 'high');
  assert.equal(mountain.mountainFirn(10, 0.02), 0, 'a tongue');
  assert.ok(mountain.mountainFirn(10, 0.35) > 0.7, 'a steep face, however low');
  for (const slope of [0, 0.1, 0.2, 0.3, 0.4]) {
    for (const summerC of [0, 3, 5, 7, 12]) {
      assert.ok(mountain.mountainFirn(summerC, slope + 0.1) >= mountain.mountainFirn(summerC, slope), 'whiter when steeper');
      assert.ok(mountain.mountainFirn(summerC + 1, slope) <= mountain.mountainFirn(summerC, slope), 'bluer when warmer');
    }
  }
});

test('mountain ice: crevasses on gentle ice only, for on steep faces they are straight lines', () => {
  const steepness = (degrees) => 1 - Math.cos((degrees * Math.PI) / 180);
  assert.equal(mountain.mountainCrevasses(steepness(10)), 1);
  assert.equal(mountain.mountainCrevasses(steepness(27)), 0);
  assert.equal(mountain.mountainCrevasses(steepness(60)), 0);
});
