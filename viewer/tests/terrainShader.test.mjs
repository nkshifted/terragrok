import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ICE_GLSL } from '../src/iceShading.js';
import { createTerrainMaterial, createWaterMaterial } from '../src/terrainShader.js';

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
