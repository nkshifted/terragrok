import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isColdRock, SNOW_GLSL, snowLineC, snowShare } from '../src/snowLine.js';
import { vectorFunctions } from './glslToJs.mjs';

const near = (got, want) => assert.ok(Math.abs(got - want) < 1e-9, `${got}, not ${want}`);

test('the snow line: 4 °C on low ground, rising evenly to 8.5 °C at 1800 m', () => {
  for (const [elev, line] of [[-50, 4], [0, 4], [499, 4], [1150, 6.25], [1800, 8.5], [5000, 8.5]]) near(snowLineC(elev, 0, 0.5), line);
});

test('the snow line: a close-up sits 4.5 °C colder, and noise moves the edge', () => {
  near(snowLineC(0, 4.5, 0.5), -0.5);
  near(snowLineC(5000, 4.5, 0.5), 4);
  for (const noise of [0, 0.3, 0.875]) near(snowLineC(1150, 0, noise), 6.25 + (noise - 0.5) * 2.2);
});

test('snow lies by the warmest month: none on the Siberian forest or the Alps at 1500 m, all over a cold peak', () => {
  const at = (tempC, season, elevRealM) => snowShare({ tempC, season, elevRealM, shiftC: 0, macroNoise: 0.5 });
  assert.equal(at(-6.8, 1, 300), 0); // Siberia
  assert.equal(at(-5, 0.5, 3500), 1);
  assert.equal(at(0.4, 0.51, 1500), 0); // the Alps
  const edge = at(-4, 0.35, 0); // 3.35 °C, on the edge
  assert.ok(edge > 0 && edge < 1, `${edge}`);
});

test('the snow line in GLSL is the one in JavaScript', () => {
  const glsl = vectorFunctions(SNOW_GLSL, ['snowLineC']);
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < 200; i++) {
    const place = [random() * 4000 - 200, random() < 0.5 ? 0 : 4.5, random()];
    near(glsl.snowLineC(...place), snowLineC(...place));
  }
});

test('the share of snow in GLSL, by the warmest month, is the one in JavaScript', () => {
  const glsl = vectorFunctions(SNOW_GLSL, ['snowLineC', 'snowShare']);
  let seed = 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  let edge = 0;
  for (let i = 0; i < 200; i++) {
    const [elevRealM, shiftC, macroNoise, season] = [random() * 4000 - 200, random() < 0.5 ? 0 : 4.5, random(), random()];
    const summerC = snowLineC(elevRealM, shiftC, macroNoise) - 2 + random() * 3; // about the edge
    const want = snowShare({ tempC: summerC - 21 * season, season, elevRealM, shiftC, macroNoise });
    near(glsl.snowShare(summerC, elevRealM, shiftC, macroNoise), want);
    if (want > 0 && want < 1) edge++;
  }
  assert.ok(edge > 40, `${edge}`);
});

test("cold rock: ice-free ground BedMachine maps, where the warmest month is under 3 °C", () => {
  const dryValleys = { tempC: -16, season: 12.5 / 21, iceCover: 0 }; // warmest month -3.5
  assert.equal(isColdRock(dryValleys), true);
  assert.equal(isColdRock({ tempC: -5, season: 0.5, iceCover: 0 }), false, 'as Kangerlussuaq: 5.5 in summer');
  assert.equal(isColdRock({ ...dryValleys, iceCover: null }), false, 'BedMachine does not cover it');
  assert.equal(isColdRock({ ...dryValleys, iceCover: 0.49 }), true);
  assert.equal(isColdRock({ ...dryValleys, iceCover: 0.5 }), false, 'ice');
  assert.equal(isColdRock({ tempC: 2.9, season: 0, iceCover: 0 }), true);
  assert.equal(isColdRock({ tempC: 3, season: 0, iceCover: 0 }), false);
});
