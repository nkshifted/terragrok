import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createGrassField } from '../src/grass.js';
import { LOOK, LOOKS, LOOK_GLSL, lookPaletteData, PALETTE_CODES } from '../src/landLooks.js';
import { SNOW_GLSL } from '../src/snowLine.js';
import { iceFunctions, vectorFunctions } from './glslToJs.mjs';

// What grows where, by running the grass shader's own lines

const { vertexShader, fragmentShader } = createGrassField(null, null, 4800, 1, 1).material;
const piece = (source, from, to) => {
  const [a, b] = [source.indexOf(from), source.indexOf(to, source.indexOf(from))];
  assert.ok(a > 0 && b > a, `${from} ... ${to}`);
  return source.slice(a, b);
};

const BLADE = `\nvoid blade() {
${piece(vertexShader, 'float valid =', '// Rotate blade randomly')}
return vec3(valid, vigour, cold, bladeScale, code, lookBase, lookTip);\n}`;

const ice = iceFunctions('iceSummerC', 'iceEdgeWobble', 'iceCoverFromAlpha', 'iceShareOfCode', 'isInventory', 'summerGuess', 'earthIceMask', 'coldGroundSnow');
const { snowShare } = vectorFunctions(SNOW_GLSL, ['snowLineC', 'snowShare']);
const EARTH_SCALE = 100 / 3; // real metres a unit
const NO_ICE = 1 / 255;

/** The blade at a place of level, open ground: what is left of it, its height and its look. */
function blade({
  code = 0, hash = 0.5, tempC = 20, precipMm = 800, season = 0.1, moisture = 0.6, elev = 9,
  climate = 1, metres = EARTH_SCALE, uSeasonFixed = -1, ice: iceCode = NO_ICE, earthIce = 0,
  lake = 0, riverWet = 0, slope = 0, rock = 0,
} = {}) {
  const palette = lookPaletteData();
  const given = {
    inBounds: true, lake, moisture, riverWet, slope, elevRaw: elev, hNorm: 0.1, ringFade: 1,
    uv: [0.5, 0.5], wxz: [10, 20], aInst: [1, 2, 0, 1],
    uHasClimate: climate, uMetresPerUnit: metres, uSeasonFixed, uSnowShiftC: 0, uEarthIce: earthIce,
    uTempRange: [-40, 40], uPrecipRange: [0, 2000], uBladeHeight: 0.36,
    uClimate: 'climate', uIceLayer: 'ice', uRock: 'rock', uLook: 'look', uLookPalette: 'palette',
    texture2D: (texture) => ({
      climate: [(tempC + 40) / 80, precipMm / 2000, season, 1],
      ice: [iceCode, 0, 0, 1],
      rock: [0, rock, 0, 0],
    })[texture],
    texelFetch: (texture, [x, y]) =>
      texture === 'look' ? [code / 255, 0, 0, 1] : [...palette.subarray((y * PALETTE_CODES + x) * 4, (y * PALETTE_CODES + x) * 4 + 4)],
    textureSize: () => [256, 256],
    lookUv: (uv) => uv,
    hash21: () => hash,
    fbm3: () => 0.5,
    ...ice,
    snowShare,
  };
  const [valid, vigour, cold, bladeScale, look, ...colours] = vectorFunctions(LOOK_GLSL + BLADE, ['lookCell', 'lookCodeOf', 'lowShoreShare', 'blade'], given).blade();
  return { valid, vigour, cold, bladeScale, look, base: colours.slice(0, 3), tip: colours.slice(3, 6) };
}

const near = (got, want) => [got].flat().forEach((v, i) => assert.ok(Math.abs(v - [want].flat()[i]) < 1e-6, `${got}, not ${want}`));
const smooth = (a, b, x) => ((t) => t * t * (3 - 2 * t))(Math.min(1, Math.max(0, (x - a) / (b - a))));
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

test('grass with no look: the climate sets its gates and height, as before', () => {
  const mild = blade();
  near([mild.valid, mild.vigour, mild.cold, mild.look], [1, 1, 0, 0]);
  near(mild.bladeScale, 0.36 * (0.72 + 0.4 * 0.6));
  assert.equal(blade({ moisture: 0.1 }).valid, 0, 'too dry a ground');
  near(blade({ moisture: 0.3 }).valid, smooth(0.18, 0.42, 0.3));
  assert.equal(blade({ tempC: 26, precipMm: 80 }).valid, 0, 'desert');
  near(blade({ tempC: 18, precipMm: 260 }).vigour, 1 - 0.45 * (1 - smooth(0.22, 0.54, 0.4)));
  // The cold's short olive grass, by the year's mean, from the old edge
  const cold = 1 - smooth(2.9 + 1.4 + 1, 2.9 + 1.4 + 7, 7);
  near(blade({ tempC: 7, season: 0.5 }).cold, cold);
  near(blade({ tempC: 7, season: 0.5 }).vigour, 1 - 0.55 * cold);
});

test('grass with a look: the palette gives its height and colours', () => {
  for (const code of [LOOK.SAVANNA, LOOK.PRAIRIE, LOOK.TUNDRA]) {
    const { valid, vigour, cold, bladeScale, look, base, tip } = blade({ code, hash: 0, tempC: 7, precipMm: 260, season: 0.5 });
    near([valid, vigour, cold, look], [1, LOOKS[code].grassHeight, 0, code]);
    near(bladeScale, 0.36 * (0.72 + 0.4 * 0.6) * LOOKS[code].grassHeight);
    near(base, channels(LOOKS[code].grass[0]));
    near(tip, channels(LOOKS[code].grass[1]));
  }
});

test('grass with a look: a blade is dropped where its hash is over the share', () => {
  for (let code = 1; code < LOOKS.length; code++) {
    const share = LOOKS[code].grassShare;
    assert.equal(blade({ code, hash: share - 0.001 }).valid, 1, LOOKS[code].name);
    if (share < 1) assert.equal(blade({ code, hash: share + 0.001 }).valid, 0, LOOKS[code].name);
  }
  assert.match(vertexShader, /hash21\(aInst\.xy\)/);
});

test('grass with a look: the moisture, desert and cold gates do not apply', () => {
  const { SAVANNA, TUNDRA } = LOOK;
  assert.equal(blade({ code: SAVANNA, hash: 0, moisture: 0, tempC: 26, precipMm: 80 }).valid, 1);
  assert.equal(blade({ code: TUNDRA, hash: 0, tempC: -5, season: 0.8 }).valid, 1); // 11.8 °C in summer
});

test('grass: none where the snow is over half, by the warmest month, with a look or without', () => {
  for (const code of [0, LOOK.TUNDRA]) {
    const at = (summerC, more = {}) => blade({ code, hash: 0, tempC: summerC - 21, season: 1, ...more });
    for (const summer of [0, 3.3, 3.39]) assert.equal(at(summer).valid, 0, `${code}: ${summer}`); // half snow at 3.4
    assert.equal(at(12).valid, 1);
    assert.equal(at(12, { season: 0 }).valid, 0, 'the season counts');
    assert.equal(blade({ code, hash: 0, tempC: -9, season: 0, uSeasonFixed: 1 }).valid, 1, 'a world with one season');
  }
  assert.equal(blade({ tempC: 1, season: 0.25, elev: 45 }).valid, 0, 'the line is higher up a mountain');
  assert.equal(blade({ tempC: 1, season: 0.25, elev: 9 }).valid, 1);
});

test('grass: none on mapped ice, and the ice goes by the climate raster’s season', () => {
  for (const code of [0, LOOK.TUNDRA]) {
    assert.equal(blade({ code, hash: 0, earthIce: 1, ice: 1 }).valid, 0);
    assert.equal(blade({ code, hash: 0, earthIce: 1 }).valid, 1);
  }
  // Unmapped ground that the raster's summer keeps frozen, whatever the world's one season
  assert.equal(blade({ tempC: -9, season: 0, uSeasonFixed: 1, earthIce: 1, ice: 0 }).valid, 0);
});

test('grass: the beach is a few real metres high, and as it was without climate', () => {
  for (const code of [0, LOOK.SAVANNA]) {
    near(blade({ code, hash: 0, elev: 6 / EARTH_SCALE }).valid, smooth(3.8, 8.2, 6));
    assert.equal(blade({ code, hash: 0, elev: 60 / EARTH_SCALE }).valid, 1);
  }
  for (const elev of [3, 5, 9]) near(blade({ climate: 0, elev }).valid, smooth(3.8, 8.2, elev));
  assert.equal(blade({ elev: -1, lake: 0.2 }).valid, 1 - smooth(0.2, 0.45, 0.2), 'dry ground below the sea');
});

test('grass: in a marsh and under mangroves it begins at the water, with every other look where it did', () => {
  for (const metres of [EARTH_SCALE, 6.25, 1]) { // the map, a close-up, a world drawn 1:1
    for (let m = 0; m <= 8; m += 0.1) {
      for (let code = 0; code < LOOKS.length; code++) {
        const low = code === LOOK.WETLAND || code === LOOK.MANGROVE;
        near(blade({ code, hash: 0, metres, elev: m / metres }).valid, low ? smooth(0.3, 0.8, m) : smooth(3.8, 8.2, m));
      }
    }
  }
});

test('grass: cliffs, rivers, lakes and lava keep it off a look too, and reeds still stand by a river', () => {
  const at = (more) => blade({ code: LOOK.SAVANNA, hash: 0, ...more });
  for (const more of [{ slope: 0.2 }, { riverWet: 0.6 }, { lake: 0.5 }, { rock: 1 }]) assert.equal(at(more).valid, 0, JSON.stringify(more));
  assert.ok(at({ riverWet: 0.2 }).bladeScale > at({}).bladeScale * 1.3);
});

/** The fragment shader's base and tip colours. */
function colours(varyings) {
  const glsl = `\nvoid colours() {
${piece(fragmentShader, 'vec3 aridBase', 'vec3 albedo =')}
return vec3(baseCol, tipCol);\n}`;
  const all = vectorFunctions(glsl, ['colours'], { vMoisture: 0.6, vHNorm: 0.1, vWind: 0, vCold: 0, vLooked: 0, vLookBase: [0, 0, 0], vLookTip: [0, 0, 0], ...varyings }).colours();
  return { base: all.slice(0, 3), tip: all.slice(3) };
}

test('grass colours: the climate’s without a look, the look’s with one, and the wind shimmers on both', () => {
  near(colours({}).base, [0.24, 0.44, 0.18]);
  near(colours({ vCold: 1 }).base, [0.282, 0.363, 0.208]);
  const look = { vLooked: 1, vLookBase: [0.1, 0.2, 0.3], vLookTip: [0.4, 0.5, 0.6] };
  near(colours({ ...look, vMoisture: 0, vHNorm: 0.9 }).base, look.vLookBase);
  near(colours(look).tip, look.vLookTip);
  near(colours({ ...look, vWind: 1 }).tip, [0.52, 0.64, 0.65]);
});

test('grass reads the look once a blade, at the ground’s shifted place, with the ground’s functions', () => {
  assert.equal(vertexShader.split(LOOK_GLSL).length, 2);
  assert.equal(vertexShader.split(SNOW_GLSL).length, 2);
  const main = vertexShader.slice(vertexShader.indexOf('void main()'));
  assert.equal(main.split('lookCodeOf(').length, 2);
  assert.match(main, /lookCodeOf\(lookCell\(lookUv\(uv, wxz\)\)\)/);
  for (const name of ['sampler2D uLook', 'sampler2D uLookPalette', 'float uTileSpan', 'float uMetresPerUnit', 'float uSeasonFixed']) {
    assert.ok(vertexShader.includes(`uniform ${name};`), name);
  }
});

test('grass stands on none of the white of a world not of the Earth', () => {
  // A warmest month of 3.9 C: the snow line has hardly begun there, the ground is half white by summerGuess
  const at = (summerC, earthIce = 0) => blade({ tempC: summerC - 2.1, season: 0.1, elev: 9, earthIce }).valid;
  near(at(3.9), 1 - ice.summerGuess(3.9, ice.iceEdgeWobble(0.5, 0.5)));
  assert.equal(at(3.6), 0);
  assert.equal(at(6), 1);
});
