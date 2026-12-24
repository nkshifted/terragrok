import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EARTH_WORLD_SPAN } from '../src/earthGrid.js';
import { ICE_GLSL, iceCoverFromAlpha, iceSummerC, SUMMER_GUESS_C } from '../src/iceShading.js';
import { FAR_N } from '../src/tileStream.js';
import { iceFunctions, vectorFunctions } from './glslToJs.mjs';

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

const wave = ([x, y]) => 0.5 + 0.5 * Math.sin(x * 1.3 + y * 2.1); // in place of the shader's noise
const mountain = vectorFunctions(
  ICE_GLSL,
  ['mountainCrevassePhase', 'mountainFirn', 'mountainFace', 'mountainCrevasses', 'groundGradient', 'mountainPhaseGradient', 'crackShown', 'iceSurfaceColor'],
  { vnoise: wave, fbm3: wave },
);
const near = (got, want, message, by = 1e-5) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < by, `${message}: ${got} is not ${want}`));

test("the ice sheets' ice is as it was before there were mapped glaciers", () => {
  // Values of iceSurfaceColor at commit ccdf241, which had no mountain ice: cracks in cold and in
  // warm ice, a calving face, and level firn from afar
  const slope = [0.06, 0.998, 0];
  for (const [args, want] of [
    [[[2, 12, 3.4], [0.05, 0.02, 0.05], 1.02, 0.05, slope, 0, 0.5, 0.6, 0.4, 0], [0.237861, 0.350638, 0.459102]],
    [[[-20, 40, 20], [0.1, 0.02, 0.1], 4.99, 0.1, slope, 5, 0.3, 0.4, 0.7, 0], [0.177194, 0.291669, 0.400346]],
    [[[-33, 2, 410], [0.4, 0.1, 0.3], 1.5, 0.3, slope, 3, 0.6, 0.5, 0.2, 0.7], [0.684822, 0.825187, 0.904413]],
    [[[1000, 9, 1000], [2, 0.5, 2], 4, 0.6, slope, -9, 0.5, 0.5, 0.5, 0], [0.94, 0.96, 0.99]],
  ]) {
    // Whatever the mountain's own values are
    for (const mountains of [[0, 0, 0], [0.5, 1, 1], [0.01, 0.3, 0.05]]) {
      near(mountain.iceSurfaceColor(...args, 0, ...mountains), want, 'inventory 0');
    }
  }
});

test('mountain ice: faces and crests are white however low, valley ice is blue however high', () => {
  const { mountainFirn, mountainFace } = mountain;
  assert.equal(mountainFace(0.1, 0), 0, 'a gentle slope');
  assert.equal(mountainFace(0.7, 0), 1, 'a steep face');
  assert.equal(mountainFace(0, -0.6), 1, 'a crest: level, but the ground falls away');
  assert.ok(mountainFace(0.5, 0.3) < 0.1, 'a steep tongue between valley sides');
  assert.ok(mountainFirn(12, 1) > 0.85);
  assert.ok(mountainFirn(-5, 1) > 0.99, 'a white summit');
  assert.equal(mountainFirn(10, 0), 0, 'a tongue');
  assert.ok(mountainFirn(-10, 0) < 0.5, 'a high ice field');
  for (const face of [0, 0.3, 0.7]) {
    for (const summerC of [-3, 0, 3, 5, 7]) {
      assert.ok(mountainFirn(summerC, face + 0.3) > mountainFirn(summerC, face), 'whiter when steeper');
      assert.ok(mountainFirn(summerC + 1, face) <= mountainFirn(summerC, face), 'bluer when warmer');
    }
  }
});

test('mountain ice: from above, valley ice is told from the snow beside it, and a face is not', () => {
  const snow = [0.95, 0.97, 1]; // the ground shader's snowCol
  const colour = (summerC, face) =>
    mountain.iceSurfaceColor([50, 60, 70], [1.5, 0.5, 1.5], 0.5, 2, [0, 1, 0], summerC, 0.5, 0.5, 0.5, 0, 1, 0, face, 0.1);
  for (const summerC of [-3, 1, 4, 9]) {
    const [r, , b] = colour(summerC, 0);
    assert.ok(snow[0] - r > 0.1 && b - r > 0.1, `valley ice at ${summerC} C: ${colour(summerC, 0)}`);
    near(colour(summerC, 1), snow, `a face at ${summerC} C`, 0.08);
  }
});

test('mountain ice: crevasses on gentle ice only, for on steep faces they are straight lines', () => {
  const steepness = (degrees) => 1 - Math.cos((degrees * Math.PI) / 180);
  assert.equal(mountain.mountainCrevasses(steepness(10)), 1);
  assert.ok(mountain.mountainCrevasses(steepness(18)) > 0.3, 'no sudden end');
  assert.equal(mountain.mountainCrevasses(steepness(27)), 0);
  assert.equal(mountain.mountainCrevasses(steepness(60)), 0);
});

test('mountain ice: a crack is as wide from any side and distance, and gone before it is a pixel wide', () => {
  const [gx, gz] = [0.03, -0.07]; // how the phase changes over the ground
  for (const turn of [0, 0.4, 1.1, 2.5, 4]) {
    // One pixel across and one up, on ground seen aslant: longer up than across
    for (const [across, up] of [[0.05, 0.05], [0.05, 0.6], [2, 7]]) {
      const [ax, az, bx, bz] = [across * Math.cos(turn), across * Math.sin(turn), -up * Math.sin(turn), up * Math.cos(turn)];
      near(mountain.groundGradient([ax, az], [bx, bz], gx * ax + gz * az, gx * bx + gz * bz), [gx, gz], `turned by ${turn}`, 1e-9);
    }
  }
  assert.deepEqual(mountain.groundGradient([1, 0], [2, 0], 1, 2), [0, 0], 'seen edge on');
  assert.equal(mountain.crackShown(0.02, 0.01), 1);
  assert.equal(mountain.crackShown(0.02, 0.04), 0, 'a pixel as wide as the whole crack');
  assert.equal(mountain.crackShown(0, 0), 0);
});

test('mountain ice: the gradient of the crevasse phase on the smooth ground is that of the phase itself', () => {
  // Ground that rises by 0.3 to the east and falls by 0.2 to the south, under noise that changes too
  const [east, south, noise] = [0.3, -0.2, [0.05, 0.04]];
  const long = Math.hypot(east, 1, south);
  const phase = (x, z) => mountain.mountainCrevassePhase([x, 50 + x * east + z * south, z], x * noise[0] + z * noise[1]);
  const got = mountain.mountainPhaseGradient([-east / long, 1 / long, -south / long], noise);
  assert.ok(Math.abs(got - Math.hypot(phase(1, 0) - phase(0, 0), phase(0, 1) - phase(0, 0))) < 1e-9);
});

test('mountain ice: no crack is narrowed on a slope that shows cracks', () => {
  for (let degrees = 0; degrees < 30; degrees++) {
    const [run, rise] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
    if (mountain.mountainCrevasses(1 - run) > 0) {
      assert.ok(0.35 * mountain.mountainPhaseGradient([rise, run, 0], [0, 0]) <= 0.21, `${degrees} degrees`);
    }
  }
  assert.match(ICE_GLSL, /min\(CRACK_HALF_WIDTH \* crevGrad, 0\.21\)/);
});

test("mountain ice: the shader's far cell is a far copy's", () => {
  assert.equal(Number(ICE_GLSL.match(/const float FAR_CELL = ([\d.]+);/)[1]), EARTH_WORLD_SPAN / FAR_N);
});

test("JavaScript's warmest month, and the one summer never frees of snow, are the shader's", () => {
  const glsl = iceFunctions('iceSummerC', 'summerGuess');
  for (const [tempC, season] of [[-16, 0.6], [3.2, 0.6], [20, 0]]) assert.ok(Math.abs(glsl.iceSummerC(tempC, season) - iceSummerC(tempC, season)) < 1e-9);
  assert.ok(Math.abs(glsl.summerGuess(SUMMER_GUESS_C, 0) - 0.5) < 1e-9);
});
