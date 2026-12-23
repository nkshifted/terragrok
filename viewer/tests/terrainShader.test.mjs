import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createGrassField } from '../src/grass.js';
import { ICE_GLSL } from '../src/iceShading.js';
import { createTerrainMaterial, createWaterMaterial, oneCellIceTexture } from '../src/terrainShader.js';
import { iceFunctions, runnable } from './glslToJs.mjs';

const frag = createTerrainMaterial(null, null, 1, 1, 1).fragmentShader;
const own = frag.replace(ICE_GLSL, '');
// The Earth ice block: from its guard to the next section
const iceBlock = own.slice(own.indexOf('if (uHasClimate == 1 && uEarthIce == 1)'), own.indexOf('// Wet riverbanks'));

test('Earth ice: the ice surface is shaded only where there is ice', () => {
  assert.match(iceBlock, /if \(iceMask > 0\.001\) \{[^}]*iceSurfaceColor\(/);
});

test('Earth ice: the moraine taps the raster only on land short of full ice', () => {
  assert.match(iceBlock, /if \(elev > 0\.5 && iceMask < 0\.99\) \{[^}]*moraineAmount\(/);
});

test('Earth ice: derivatives are taken before any branch (undefined in non-uniform control flow)', () => {
  const firstBranch = iceBlock.indexOf('if (', 1);
  assert.ok(firstBranch > 0);
  assert.ok(iceBlock.indexOf('fwidth(') > 0);
  assert.equal(iceBlock.slice(firstBranch).includes('fwidth('), false);
});

test('Earth ice: the crevasse phase is evaluated once, and the climate alpha read once', () => {
  assert.equal(own.match(/iceCrevassePhase\(/g).length, 1);
  assert.equal(ICE_GLSL.match(/iceCrevassePhase\(/g).length, 1); // its definition
  assert.equal(iceBlock.includes('texture2D(uClimate, vUv)'), false);
});

test('mountain ice: its crevasses go by the triangle drawn, not only by the smooth ground', () => {
  assert.match(iceBlock, /float facetSlope = max\(baseSlope, 1\.0 - abs\(nFlat\.y\)\);/);
});

test("mountain ice: the ice sheets' crevasse phase and its fwidth are taken apart from the mountains'", () => {
  // One phase chosen by place would jump at the edge of BedMachine's cover, and change the sheet's pixels there
  assert.match(iceBlock, /float crevFw = fwidth\(crevPhase\);/);
  assert.match(iceBlock, /float mountainFw = fwidth\(mountainPhase\);/);
});

// The sea's foam: a band along the coast, not "shallow water" (a shelf a few metres deep runs for
// tens of kilometres, and a map draws depth at 1/20, so foam by depth covered Mezen Bay)
const water = createWaterMaterial(null, null, 1).fragmentShader;
const foamBlock = water.slice(water.indexOf('// Shoreline foam'), water.indexOf('// Fresnel'));

test('sea foam: the band is measured from the shore, never from the depth', () => {
  assert.ok(foamBlock.length > 0);
  assert.equal(/depthM/.test(foamBlock), false);
  assert.match(foamBlock, /shoreNear\(/);
});

test('Earth ice: ground BedMachine maps as ice-free is not buried by the snow rule', () => {
  assert.match(own, /bareGroundEarth = earthBareGround\(iceAlpha, iceMask\);/);
  const snow = own.slice(own.indexOf('float alpineSnow'), own.indexOf('albedo = mix(albedo, snowCol, snowMask)'));
  assert.match(snow, /alpineSnow \*= mix\(1\.0, drifts, bareGroundEarth\)/);
  // Off Earth it stays 0, so other worlds' snow is untouched
  assert.match(own, /float bareGroundEarth = 0\.0;/);
});

/** What is left of a shader, without its comments, when these names are defined. */
function preprocess(source, names) {
  const defined = (name) => names.includes(name);
  const kept = [true];
  const out = [];
  for (const line of source.replace(/\/\/.*/g, '').split('\n')) {
    const [, word, rest] = line.match(/^\s*#(ifdef|ifndef|if|else|endif)\b(.*)$/) ?? [];
    if (!word) {
      if (kept.every(Boolean)) out.push(line);
    } else if (word === 'endif') kept.pop();
    else if (word === 'else') kept.push(!kept.pop());
    else if (word === 'ifdef') kept.push(defined(rest.trim()));
    else if (word === 'ifndef') kept.push(!defined(rest.trim()));
    else kept.push([...rest.matchAll(/defined\((\w+)\)/g)].some(([, name]) => defined(name)));
  }
  assert.equal(kept.length, 1);
  return out.join('\n');
}

test('ground and sea that can have a front know the wall', () => {
  for (const mat of [createTerrainMaterial(null, null, 1, 1, 1), createWaterMaterial(null, null, 1)]) {
    assert.equal(mat.uniforms.uHasEdge.value, 0);
    assert.equal(mat.uniforms.uEdge.value.image.width, 1);
    const source = preprocess(mat.fragmentShader, ['ICE_FRONT']);
    assert.match(source, /uniform sampler2D uEdge;/);
    // Every read of the edge is behind the switch, so that one without a front draws as before
    const main = source.slice(source.indexOf('void main()'));
    assert.equal(main.match(/texture2D\(uEdge/g).length, 1);
    assert.match(main, /if \(uHasEdge == 1\) \{[^}]*texture2D\(uEdge/);
  }
});

test('all other ground and sea have nothing of it: a discard slows a phone though it is never reached', () => {
  const ground = createTerrainMaterial(null, null, 1, 1, 1);
  const sea = createWaterMaterial(null, null, 1);
  for (const mat of [ground, sea]) {
    assert.deepEqual(mat.defines, {}, 'not unless it is asked for');
    assert.doesNotMatch(preprocess(mat.fragmentShader, []), /uEdge|uHasEdge/);
  }
  assert.doesNotMatch(preprocess(ground.fragmentShader, []), /\bdiscard\b/);
  assert.match(preprocess(ground.fragmentShader, ['ICE_FRONT']), /\bdiscard\b/);
});

test('the cap on a wall reads the edge and is not cut off at it', () => {
  const cap = preprocess(createTerrainMaterial(null, null, 1, 1, 1).fragmentShader, ['ICE_CAP']);
  assert.match(cap, /texture2D\(uEdge/);
  assert.doesNotMatch(cap, /\bdiscard\b/);
});

test('ground and grass read the mapped ice, and have none mapped until they are given it', () => {
  const ground = createTerrainMaterial(null, null, 1, 1, 1);
  const grass = createGrassField(null, null, 1, 1, 1).material;
  for (const [mat, source] of [[ground, ground.fragmentShader], [grass, grass.vertexShader]]) {
    assert.deepEqual([...mat.uniforms.uIceLayer.value.image.data], [0]);
    assert.match(source, /uniform sampler2D uIceLayer;/);
    assert.match(source, /texture2D\(uIceLayer, (vUv|uv)\)\.r/);
    assert.match(source, /coldGroundSnow\(/);
  }
});

test('one-cell ice textures are shared, one for each code', () => {
  assert.equal(oneCellIceTexture(1), oneCellIceTexture(1));
  assert.deepEqual([...oneCellIceTexture(1).image.data], [1]);
  assert.deepEqual([...oneCellIceTexture(0).image.data], [0]);
});

test('mapped glaciers: only the steepest faces show rock, on the ice sheets as before', () => {
  assert.match(iceBlock, /smoothstep\(0\.30, 0\.48, baseSlope\)/);
  assert.match(iceBlock, /smoothstep\(0\.60, 0\.72, baseSlope\)/);
});

test('mapped glaciers: cold ground off them is snow on what the ice sheets keep white, and tints the ground', () => {
  assert.match(own, /glacierMask = iceMask \+ coldSnow;/);
  const snow = own.slice(own.indexOf('float alpineSnow'), own.indexOf('albedo = mix(albedo, snowCol, snowMask)'));
  assert.match(snow, /float coldLimits = \(1\.0 - smoothstep\(0\.30, 0\.48, baseSlope\)\)/);
  // Off Earth, and where there is no map, it stays 0
  assert.match(own, /float coldSnow = 0\.0;/);
});

test('no shader here reads more textures than a phone has units for (16)', () => {
  const source = preprocess(createTerrainMaterial(null, null, 1, 1, 1).fragmentShader, ['ICE_FRONT']);
  assert.ok(source.match(/uniform sampler2D/g).length <= 16);
});

// The snow on the ground and what it leaves of the rubble: the shader's own lines, run
const ICE_NAMES = ['iceCoverFromAlpha', 'iceShareOfCode', 'isInventory', 'summerGuess', 'earthIceMask', 'coldGroundSnow', 'earthBareGround'];
const ice = iceFunctions(...ICE_NAMES);
const snowAndRubble = runnable(
  own.slice(own.indexOf('float freezeT'), own.indexOf('} else {', own.indexOf('float freezeT'))) + own.match(/moraine \*= [^;]*;/)[0],
  ICE_NAMES,
  ['moraine', 'iceMask', 'coldSnow', 'glacierMask', 'bareGroundEarth', 'groundSnow', 'snowMask', 'iceAlpha', 'iceCode', 'summerC', 'edgeWobble',
    'tempC', 'baseSlope', 'elev', 'lake', 'macroNoise', 'precipNorm', 'uSnowShiftC', 'sinter', 'vWorldPos', 'fbm3'],
  '{ rubble: moraine, snow: snowMask }',
);

const NO_ICE = 1 / 255;
const HALF = 128 / 255;

/** At a place: the share of the rubble drawn, of all there would be without ice or snow, and the snow under the ice. */
function groundAt({ code = NO_ICE, alpha = 1, summerC, tempC, baseSlope = 0, elev = 80 }) {
  const iceMask = ice.earthIceMask(alpha, code, summerC, 0);
  const coldSnow = ice.coldGroundSnow(alpha, code, summerC, 0, iceMask);
  return snowAndRubble({
    moraine: 1 - iceMask, iceMask, coldSnow, glacierMask: iceMask + coldSnow, bareGroundEarth: ice.earthBareGround(alpha, iceMask),
    groundSnow: 0, snowMask: 0, iceAlpha: alpha, iceCode: code, summerC, edgeWobble: 0, tempC, baseSlope, elev,
    lake: 0, macroNoise: 0.5, precipNorm: 0.5, uSnowShiftC: 0, sinter: 0, vWorldPos: { xz: 0 }, fbm3: () => 0.5,
  });
}
const rubbleAt = (place) => groundAt(place).rubble;
const EDGE = [0.6, 1, 100, 110, 120, 128, 136, 146, 156, 255].map((c) => c / 255); // from no ice to all ice

test('mapped glaciers: no line of rubble between the ice and ground that a cold summer keeps white', () => {
  assert.ok(Math.abs(ice.earthIceMask(1, HALF, 0, 0) - 0.5) < 1e-6, 'the middle of the edge');
  assert.equal(rubbleAt({ code: HALF, summerC: -2, tempC: 6 }), 0);
  for (const code of EDGE) assert.equal(rubbleAt({ code, summerC: -2, tempC: 6 }), 0);
});

test('mapped glaciers: nor between the ice and the ordinary snow', () => {
  assert.equal(rubbleAt({ code: HALF, summerC: 9, tempC: -4 }), 0);
  for (const code of EDGE) assert.equal(rubbleAt({ code, summerC: 9, tempC: -4 }), 0);
});

test('mapped glaciers: nor a line of rock, where a cold slope is snow to the edge of the ice', () => {
  for (const code of EDGE) assert.ok(groundAt({ code, summerC: -2, tempC: 6, baseSlope: 0.29 }).snow > 0.99, `code ${code * 255}`);
});

test('mapped glaciers: rubble stays on bare ground beside the ice', () => {
  assert.ok(Math.abs(rubbleAt({ code: HALF, summerC: 15, tempC: 9 }) - 0.5) < 1e-6);
  assert.equal(rubbleAt({ summerC: 15, tempC: 9 }), 1);
  assert.equal(rubbleAt({ summerC: -2, tempC: -4, baseSlope: 0.5 }), 1, 'too steep for snow');
});

test('without a map, and by the ice sheets, snow leaves the rubble as it was', () => {
  for (const tempC of [-4, 9]) {
    assert.equal(rubbleAt({ code: 0, summerC: 4.5, tempC }), 1);
    assert.equal(rubbleAt({ alpha: 254 / 255, summerC: -2, tempC }), 1);
  }
});
