import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createGrassField } from '../src/grass.js';
import { ICE_GLSL, iceCoverFromAlpha } from '../src/iceShading.js';
import { LOOK, LOOKS, LOOK_GLSL, lookPaletteData, PALETTE_CODES } from '../src/landLooks.js';
import { isColdRock, SNOW_GLSL } from '../src/snowLine.js';
import { createTerrainMaterial, createWaterMaterial, lookPaletteTexture, oneCellIceTexture, oneCellLookTexture } from '../src/terrainShader.js';
import { iceFunctions, runnable, vectorFunctions } from './glslToJs.mjs';

const frag = createTerrainMaterial(null, null, 1, 1, 1).fragmentShader;
const own = frag.replace(ICE_GLSL, '');
// The Earth ice block: from its guard to the next section
const iceBlock = own.slice(own.indexOf('if (uHasClimate == 1 && uEarthIce == 1)'), own.indexOf('// Wet riverbanks'));

test('Earth ice: the ice surface is shaded only where there is ice', () => {
  assert.match(iceBlock, /if \(iceMask > 0\.001\) \{[^}]*iceSurfaceColor\(/);
});

test('Earth ice: the moraine taps the raster only on land short of full ice', () => {
  assert.match(iceBlock, /if \(elev > 0\.5 && iceMask < 0\.99 && groundSnow < 1\.0\) \{[^}]*moraineAmount\(/);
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

test('mountain ice: nothing in its look goes by the triangle drawn, whose slope jumps at its edges', () => {
  assert.equal(iceBlock.includes('nFlat'), false);
  assert.match(iceBlock, /iceSurfaceColor\([^;]*inventory, baseSlope, face, mountainGrad\);/);
});

test("mountain ice: a crack keeps its width where the triangle's slope jumps, or it would break off there", () => {
  const source = iceBlock.slice(iceBlock.indexOf('vec3 across ='), iceBlock.indexOf('float inventory ='));
  // One pixel across and one up on the ground, on triangles that rise differently under one smooth ground
  const widthOn = (riseX, riseZ) => {
    const [across, up] = [[0.05, 0.01], [-0.02, 0.4]];
    const step = ([x, z]) => (v) => (Array.isArray(v) ? [x, x * riseX + z * riseZ, z] : x * 0.05 + z * 0.03);
    const names = ['mountainCrevassePhase', 'groundGradient', 'mountainPhaseGradient', 'crackGradient'];
    return vectorFunctions(`${ICE_GLSL}\nfloat crackGradient() {\n${source}\nreturn mountainGrad;\n}`, names, {
      vWorldPos: [0, 80, 0], midNoise: 0.4, fineNoise: 0.6, baseN: [0.1, 0.98, 0.17],
      dFdx: step(across), dFdy: step(up), fwidth: () => 0,
    }).crackGradient();
  };
  assert.ok(widthOn(0, 0) > 0.1);
  for (const [riseX, riseZ] of [[0.4, 0], [-0.2, 0.3], [0.1, -0.5]]) {
    assert.ok(Math.abs(widthOn(riseX, riseZ) - widthOn(0, 0)) < 1e-12);
  }
});

test('mountain ice: only there is the broad ground read, or the relief under the ice smoothed', () => {
  assert.match(iceBlock, /float face = inventory > 0\.5 && atEdge < 1\.0 \? iceFaceAt\(vWorldPos\.xz\) \* \(1\.0 - atEdge\) : 0\.0;/);
  assert.match(iceBlock, /if \(inventory > 0\.5\) N = /);
  assert.equal(own.match(/iceFaceAt\(/g).length, 2); // its definition and the one use
});

// iceFaceAt() run on a made-up ground, on the near tiles' grid and as their far copies hold it
const NEAR_CELL = 4800 / 1024;
const FAR_CELL = 4800 / 256;
const faceGlsl = own.slice(own.lastIndexOf('\n', own.indexOf('float iceFaceAt(')), own.indexOf('// Real mountain self-shadowing')).replaceAll('\n      ', '\n');
const faceOn = (height, cell) =>
  vectorFunctions(ICE_GLSL + faceGlsl, ['mountainFace', 'iceFaceAt'], {
    sampleHeightAtWorld: ([x, z]) => height(x, z),
    uWorldSpan: 4800,
    uGridSize: 4800 / cell,
    uTileOrigin: [0, 0],
  }).iceFaceAt;

// Ridges 90 to 250 units apart
const ridges = (x, z) => 80 + 24 * Math.sin(x * 0.03) * Math.cos(z * 0.025) + 5 * Math.sin(x * 0.06 + z * 0.04);
/** A ground as a raster of cells holds it: read between their middles, and level past the outermost. */
const rasterOf = (ground, cell) => (x, z) => {
  const last = 4800 / cell - 1;
  const at = (v) => Math.min(last, Math.max(0, (v + 2400) / cell - 0.5));
  const [c, r] = [Math.min(last - 1, Math.floor(at(x))), Math.min(last - 1, Math.floor(at(z)))];
  const [u, v] = [at(x) - c, at(z) - r];
  const middle = (i) => (i + 0.5) * cell - 2400;
  const of = (i, j) => ground(middle(c + i), middle(r + j));
  return (of(0, 0) * (1 - u) + of(1, 0) * u) * (1 - v) + (of(0, 1) * (1 - u) + of(1, 1) * u) * v;
};
/** The mean of 4 x 4 near cells, which is what a far copy holds. */
const mean = (x, z) => {
  let sum = 0;
  for (let i = -1.5; i < 2; i++) for (let j = -1.5; j < 2; j++) sum += ridges(x + i * NEAR_CELL, z + j * NEAR_CELL);
  return sum / 16;
};

test('mountain ice: near tiles and far copies agree on what is a face, at the edge of a tile too', () => {
  const here = faceOn(rasterOf(ridges, NEAR_CELL), NEAR_CELL);
  const far = faceOn(rasterOf(mean, FAR_CELL), FAR_CELL);
  const compare = (places) => {
    const faces = places.map((at) => [here(at), far(at)]);
    assert.ok(Math.min(...faces.map(([a]) => a)) < 0.05 && Math.max(...faces.map(([a]) => a)) > 0.9, 'faces and valleys both');
    return faces.reduce((sum, [a, b]) => sum + Math.abs(a - b), 0) / faces.length;
  };
  const places = (xs) => xs.flatMap((x) => Array.from({ length: 160 }, (_, i) => [x, -2390 + i * 30]));
  const inside = compare(places([-300, -210, -120, 10, 95, 180]));
  assert.ok(inside < 0.08, `apart by ${inside}`);
  for (const out of [0, 3, 8, 14, 20]) {
    const edge = compare(places([-2400 + out, 2400 - out]));
    assert.ok(edge < 0.15, `apart by ${edge}, ${out} from the edge`);
  }
});

test('mountain ice: level ice that ends at the sea is no face, nor is it at the edge of the tile', () => {
  const shore = faceOn((x) => (x < 5 ? 12 : -40), NEAR_CELL);
  for (const x of [-30, -10, 0, 4]) assert.equal(shore([x, 0]), 0);
  const slope = faceOn((x) => 3000 + 0.4 * x, FAR_CELL);
  assert.ok(slope([0, 0]) > 0.1 && Math.abs(slope([2399, 0]) - slope([0, 0])) < 1e-6);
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

test('sea foam: only where waves break, and the swell stays off land away from open water', () => {
  assert.match(foamBlock, /shoreNear\(uv\) \* surf/);
  assert.match(water, /float surf = inMap \? texture2D\(uSurf, uv\)\.r \* offRiver\(masks\.r\) : 0\.0;/);
  assert.match(water, /seaKeep \*= mix\(1\.0, smoothstep\(0\.0, 0\.5, surf\), onLand\);/);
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
const ICE_NAMES = ['iceSummerC', 'iceCoverFromAlpha', 'iceShareOfCode', 'isInventory', 'summerGuess', 'earthIceMask', 'coldGroundSnow', 'earthBareGround'];
const ice = iceFunctions(...ICE_NAMES);
const snowAndRubble = runnable(
  own.slice(own.indexOf('float snowSummerC'), own.indexOf('} else {', own.indexOf('float snowSummerC'))) + own.match(/moraine \*= [^;]*;/)[0],
  ICE_NAMES,
  ['moraine', 'iceMask', 'coldSnow', 'glacierMask', 'bareGroundEarth', 'groundSnow', 'snowMask', 'iceAlpha', 'iceCode', 'summerC', 'edgeWobble',
    'tempC', 'cl', 'baseSlope', 'elev', 'realElev', 'lake', 'macroNoise', 'uSnowShiftC', 'uSeasonFixed', 'sinter', 'vWorldPos', 'fbm3', 'snowShare'],
  '{ rubble: moraine, snow: snowMask }',
);

const { snowShare } = vectorFunctions(SNOW_GLSL, ['snowLineC', 'snowShare']);
const NO_ICE = 1 / 255;
const HALF = 128 / 255;
const EARTH_SCALE = 100 / 3; // real metres a unit

/** At a place: the share of the rubble drawn, of all there would be without ice or snow, and the snow under the ice. */
function groundAt({ code = NO_ICE, alpha = 1, summerC, tempC, baseSlope = 0, elev = 80, season = (summerC - tempC) / 21, uSeasonFixed = -1 }) {
  const iceMask = ice.earthIceMask(alpha, code, summerC, 0);
  const coldSnow = ice.coldGroundSnow(alpha, code, summerC, 0, iceMask);
  return snowAndRubble({
    moraine: 1 - iceMask, iceMask, coldSnow, glacierMask: iceMask + coldSnow, bareGroundEarth: ice.earthBareGround(alpha, iceMask),
    groundSnow: 0, snowMask: 0, iceAlpha: alpha, iceCode: code, summerC, edgeWobble: 0, tempC, baseSlope, elev,
    cl: { b: season }, realElev: elev * EARTH_SCALE, uSeasonFixed, snowShare,
    lake: 0, macroNoise: 0.5, uSnowShiftC: 0, sinter: 0, vWorldPos: { xz: 0 }, fbm3: () => 0.5,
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
  assert.equal(rubbleAt({ code: HALF, summerC: 7, tempC: -4 }), 0);
  for (const code of EDGE) assert.equal(rubbleAt({ code, summerC: 7, tempC: -4 }), 0);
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

test('snow lies where the warmest month is cold, however cold the year', () => {
  assert.equal(groundAt({ summerC: 14.2, tempC: -6.8, elev: 9 }).snow, 0, 'the Siberian forest');
  assert.equal(groundAt({ summerC: 11, tempC: 0.4, elev: 45 }).snow, 0, 'the Alps at 1500 m');
  assert.equal(groundAt({ summerC: 5.5, tempC: -5, elev: 105 }).snow, 1, 'a cold peak');
  assert.equal(groundAt({ code: 0, summerC: 2, tempC: -5, elev: 0.3 }).snow, 0, 'not on the shore');
});

test('snow: a world off the Earth scale has one season strength for all of it', () => {
  const place = { summerC: 20, tempC: -3, season: 0, elev: 9 }; // summerC is Earth's alone
  assert.equal(groundAt(place).snow, 1);
  assert.equal(groundAt({ ...place, uSeasonFixed: 0.4 }).snow, 0); // 5.4 °C in summer
});

test('a world not of the Earth has its year-round white by the snow line\'s summer, not the mean', () => {
  const line = own.match(/\} else \{\s*(?:\/\/[^\n]*\s*)*(glacierMask = [^;]*;)\s*\}\s*grassCol = mix\(grassCol, mix\(snowCol/)[1];
  const run = runnable(line, ['iceSummerC', 'iceEdgeWobble', 'summerGuess'], ['glacierMask', 'tempC', 'cl', 'uSeasonFixed', 'macroNoise', 'midNoise'], 'glacierMask');
  const at = (tempC, season, uSeasonFixed = -1, noise = 0.5) => run({ glacierMask: 0, tempC, cl: { b: season }, uSeasonFixed, macroNoise: noise, midNoise: noise });
  assert.equal(at(-6.8, 1), 0, 'a boreal forest');
  assert.equal(at(-30, 0.5), 1);
  assert.ok(Math.abs(at(-4.4, 0.4) - 0.5) < 1e-6, 'half at a summer of 4 C');
  assert.equal(at(-6.8, 1, 0.4), 1, 'the world\'s one season, not the raster\'s');
  assert.ok(at(-4.4, 0.4, -1, 0) > 0.9 && at(-4.4, 0.4, -1, 1) < 0.1, "the edge wobbles as on Earth");
});

test("cold rock is named and left unplanted where the ground's is half drawn", () => {
  const line = own.match(/float coldRock = [^;]*;/)[0];
  const run = runnable(line, [], ['bareGroundEarth', 'summerC', 'inland'], 'coldRock');
  // Ground with no ice on it: half drawn where the rule's warmest month is
  for (let summerC = -5.05; summerC < 9; summerC += 0.2) {
    const drawn = run({ bareGroundEarth: ice.earthBareGround(254 / 255, 0), summerC, inland: 1 });
    assert.equal(isColdRock({ tempC: summerC - 10.5, season: 0.5, iceCover: 0 }), drawn > 0.5, `summer ${summerC}`);
  }
  // And half a cover of ice is where the ground is half ice
  for (const alpha of [200, 140, 128, 126, 60, 0].map((a) => a / 255)) {
    const bare = ice.earthBareGround(alpha, ice.earthIceMask(alpha, NO_ICE, -5, 0));
    assert.equal(isColdRock({ tempC: -20, season: 0.5, iceCover: iceCoverFromAlpha(alpha * 255) }), bare > 0.5, `alpha ${alpha * 255}`);
  }
});

// The looks in the ground's colour (landLooks.js)
const lines = own.replaceAll('\n      ', '\n');
const between = (from, to) => {
  const [a, b] = [own.indexOf(from), own.indexOf(to, own.indexOf(from))];
  assert.ok(a > 0 && b > a, `${from} ... ${to}`);
  return own.slice(a, b);
};
const near = (got, want) => [got].flat().forEach((v, i) => assert.ok(Math.abs(v - [want].flat()[i]) < 1e-6, `${got}, not ${want}`));

test('ground and grass have no look until they are given one, and one palette', () => {
  for (const { uniforms } of [createTerrainMaterial(null, null, 4800, 1, 1), createGrassField(null, null, 4800, 1, 1).material]) {
    assert.deepEqual([...uniforms.uLook.value.image.data], [0]);
    assert.equal(uniforms.uLookPalette.value, lookPaletteTexture());
    assert.equal(uniforms.uTileSpan.value, 4800);
    assert.equal(uniforms.uMetresPerUnit.value, 1);
    assert.equal(uniforms.uSeasonFixed.value, -1);
  }
  const { image } = lookPaletteTexture();
  assert.deepEqual([image.width, image.height, image.data], [PALETTE_CODES, 4, lookPaletteData()]);
  assert.equal(oneCellLookTexture(5), oneCellLookTexture(5));
  assert.deepEqual([...oneCellLookTexture(5).image.data], [5]);
});

const { lowShoreShare } = vectorFunctions(LOOK_GLSL, ['lowShoreShare']);

/** blendLooks() over a layer of 2 x 2 codes, [south-west, south-east, north-west, north-east]. */
function blendOf(codes, at, mottle = 0.25) {
  const palette = lookPaletteData();
  let reads = 0;
  const given = {
    vnoise: () => 0.5, uLook: 'look', uLookPalette: 'palette', uTileSpan: 4800, uWorldSpan: 4800,
    textureSize: () => [2, 2],
    texelFetch(texture, [x, y]) {
      if (texture === 'look') return [codes[y * 2 + x] / 255, 0, 0, 1];
      reads++;
      return [...palette.subarray((y * PALETTE_CODES + x) * 4, (y * PALETTE_CODES + x) * 4 + 4)];
    },
  };
  const names = ['lookCell', 'lookCodeOf', 'addLook', 'blendLooks'];
  const [ground, known] = vectorFunctions(LOOK_GLSL + lines, names, given).blendLooks(at, mottle, [0, 0, 0, 0], [0, 0, 0]);
  return { ground, known, reads };
}
const groundOf = (code, mottle = 0.25) => {
  const [a, b] = LOOKS[code].ground.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255));
  return a.map((v, i) => v * (1 - mottle) + b[i] * mottle);
};

test('looks: one look all round is its own mottle, and the palette is read for one cell, not four', () => {
  const { SAVANNA } = LOOK;
  const { ground, known, reads } = blendOf([SAVANNA, SAVANNA, SAVANNA, SAVANNA], [0.4, 0.6]);
  near(ground, [...groundOf(SAVANNA).map((v) => v * 0.85), 0.85]);
  near(known, [1, 0, 0]);
  assert.equal(reads, 2, 'its two colours');
});

test('looks: the four nearest cells are blended by how near they are', () => {
  const { JUNGLE, TUNDRA } = LOOK;
  const codes = [JUNGLE, TUNDRA, JUNGLE, TUNDRA];
  near(blendOf(codes, [0.25, 0.5]).ground, [...groundOf(JUNGLE).map((v) => v * 0.95), 0.95]);
  near(blendOf(codes, [0.1, 0.9]).ground, blendOf(codes, [0.25, 0.5]).ground); // out past the last middles
  const share = (code, w) => groundOf(code).map((v) => v * 0.95 * w);
  const mixed = blendOf(codes, [0.4, 0.5]).ground; // 0.3 of the way over
  near(mixed.slice(0, 3), share(JUNGLE, 0.7).map((v, i) => v + share(TUNDRA, 0.3)[i]));
});

test('looks: ground that is not mapped has no part in it, and the desert keeps its sand', () => {
  const none = blendOf([0, 0, 0, 0], [0.4, 0.6]);
  assert.deepEqual(none, { ground: [0, 0, 0, 0], known: [0, 0, 0], reads: 0 });
  const { DESERT } = LOOK;
  const half = blendOf([0, DESERT, 0, DESERT], [0.5, 0.5]);
  near(half.ground, [0, 0, 0, 0]);
  near(half.known, [0.5, 0.5, 0]);
  assert.match(lines, /if \(code != 0\) \{[^}]*uLookPalette[^}]*\}/);
  assert.equal(lines.match(/texelFetch\(uLookPalette/g).length, 2);
});

test('looks: how much of the ground has a low shore', () => {
  const { WETLAND, MANGROVE, JUNGLE } = LOOK;
  for (const code of [WETLAND, MANGROVE]) {
    const { ground, known } = blendOf([code, code, code, code], [0.4, 0.6]);
    near(known, [1, 0, 1]);
    near(ground, [...groundOf(code).map((v) => v * 0.95), 0.95]);
  }
  near(blendOf([JUNGLE, MANGROVE, JUNGLE, MANGROVE], [0.5, 0.5]).known, [1, 0, 0.5]);
});

test('looks: the desert mask is the climate\'s only where no look is known', () => {
  const line = lines.match(/desertMask = desertMask \*[^;]*;/)[0];
  const mask = new Function('desertMask', 'lookKnown', `${line} return desertMask;`);
  assert.equal(mask(0.6, { x: 0, y: 0 }), 0.6);
  assert.equal(mask(0.6, { x: 1, y: 0 }), 0);
  assert.equal(mask(0.1, { x: 1, y: 1 }), 1);
});

test('looks: the topographic style keeps its own colours, and the beach and sea bed are not looked up', () => {
  const glsl = `\nvoid blendLooks(vec2 at, float mottle, inout vec4 ground, inout vec3 known) {
ground = vec4(1.0);
known = vec3(1.0, 0.0, 0.0);
}
vec2 looks() {
float lowShore = 0.0;
${between('vec4 lookGround =', 'float duneRipple')}
return vec2(lookGround.a, desertMask);\n}`;
  const at = (uStyleMode, realElev) => {
    const given = { uStyleMode, realElev, vUv: [0, 0], vWorldPos: [0, 0, 0], midNoise: 0.5, lookUv: (uv) => uv, lowShoreShare };
    return vectorFunctions(glsl.replace('desertMask = ', 'float desertMask = ').replace('desertMask * (', '0.6 * ('), ['blendLooks', 'looks'], given).looks();
  };
  for (const style of [0, 1]) assert.deepEqual(at(style, 60), [1, 0]);
  assert.deepEqual(at(2, 60), [0, 0.6]);
  assert.deepEqual(at(0, 0.5), [0, 0.6]);
});

test('looks: laid after the climate\'s colours, before the ice and the mottling', () => {
  const order = ['coldTundra * 0.85', 'grassCol * (1.0 - lookGround.a)', 'glacierMask * 0.96', 'grassCol * 0.84'].map((s) => own.indexOf(s));
  assert.ok(order[0] > 0);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

/** The ground at `m` real metres over the sea, one look all round: how much of it is not sand, its colour
 *  by the look with that colour's share, and the desert mask, which the climate has at 0.6. */
function lookShoreAt(code, m, uMetresPerUnit) {
  const palette = lookPaletteData();
  const glsl = `\nvec4 ground() {
${between('float realElev', '// Triplanar rock')}
float lowShore = 0.0;
float desertMask = 0.6;
${between('vec4 lookGround =', 'float duneRipple')}
${between('float inland', 'albedo = mix(albedo, grassCol')}
return vec4(inland, desertMask, lookGround);\n}`;
  const given = {
    elev: m / uMetresPerUnit, uMetresPerUnit, uHasClimate: 1, uStyleMode: 0, vUv: [0.4, 0.6], vWorldPos: [0, 0, 0], midNoise: 0.25,
    lookUv: (uv) => uv, uLook: 'look', uLookPalette: 'palette', textureSize: () => [2, 2],
    texelFetch: (texture, [x, y]) => (texture === 'look' ? [code / 255, 0, 0, 1] : [...palette.subarray((y * PALETTE_CODES + x) * 4, (y * PALETTE_CODES + x) * 4 + 4)]),
  };
  const names = ['lowShoreShare', 'lookCell', 'lookCodeOf', 'addLook', 'blendLooks', 'ground'];
  const [inland, desertMask, ...look] = vectorFunctions(LOOK_GLSL + lines + glsl, names, given).ground();
  return { inland, desertMask, look };
}
const SCALES = [100 / 3, 6.25, 1]; // the map, a close-up, a world drawn 1:1
const smoothly = (a, b, x) => ((t) => t * t * (3 - 2 * t))(Math.min(1, Math.max(0, (x - a) / (b - a))));

test('the shore: a marsh and a mangrove have their own ground down to the water', () => {
  for (const code of [LOOK.WETLAND, LOOK.MANGROVE]) {
    for (const scale of SCALES) {
      for (let m = 0; m <= 8; m += 0.1) near(lookShoreAt(code, m, scale).inland, smoothly(0.3, 0.8, m));
      near(lookShoreAt(code, 0.4, scale).look, [...groundOf(code).map((v) => v * 0.95), 0.95]);
    }
  }
});

test('the shore: every other look has its ground and its beach as before', () => {
  for (let code = 0; code < LOOKS.length; code++) {
    if (code === LOOK.WETLAND || code === LOOK.MANGROVE) continue;
    const own = code && LOOKS[code].own;
    for (const scale of SCALES) {
      for (let m = 0.05; m <= 8; m += 0.1) {
        const { inland, desertMask, look } = lookShoreAt(code, m, scale);
        const known = code && m > 1; // no look was read on the beach
        near(inland, smoothly(2, 7.5, m));
        near(desertMask, known ? Number(code === LOOK.DESERT) : 0.6);
        near(look, known ? [...groundOf(code).map((v) => v * own), own] : [0, 0, 0, 0]);
      }
    }
  }
});

/** The colour of the shore, sand 0 and grass 1, and the share of the ground's relief, at `elev` units. */
function shoreAt(elev, uMetresPerUnit, uHasClimate = 1) {
  const glsl = `\nvec2 shore() {
${between('float realElev', '// Triplanar rock')}
${between('float groundMask', 'vec3 N =')}
vec3 albedo = sandCol;
${between('float inland', '// Detailed stratified')}
return vec2(albedo.x, groundMask);\n}`;
  return vectorFunctions(glsl, ['shore'], { elev, uMetresPerUnit, uHasClimate, lowShore: 0, lowShoreShare, lake: 0, rockMask: 0, sandCol: [0, 0, 0], grassCol: [1, 1, 1] }).shore();
}

test('the shore: a beach is a few real metres high on the map', () => {
  const earth = 33.3;
  assert.deepEqual(shoreAt(60 / earth, earth), [1, 1]);
  assert.deepEqual(shoreAt(1 / earth, earth), [0, 0]);
});

test('the shore: as it was where a unit is a metre, and without climate', () => {
  const smooth = (a, b, x) => ((t) => t * t * (3 - 2 * t))(Math.min(1, Math.max(0, (x - a) / (b - a))));
  for (const elev of [-3, 1, 2, 3, 4.7, 6.9, 7.2, 8, 60]) {
    const was = [smooth(2, 7.5, elev), smooth(2, 7, elev)];
    near(shoreAt(elev, 1), was);
    near(shoreAt(elev, 33.3, 0), was);
  }
  assert.match(own, /bareGround \* inland\)/);
});

test('the ground has its snow from the shared function', () => {
  assert.match(own, /float alpineSnow = snowShare\(snowSummerC, realElev, uSnowShiftC, macroNoise\) \* smoothstep\(0\.4, 3\.5, elev\);/);
});

test('the snow line and the looks are in the ground\'s shader once', () => {
  assert.equal(frag.split(SNOW_GLSL).length, 2);
  assert.equal(frag.split(LOOK_GLSL).length, 2);
});

/** How dry the sand is, and how far cold ice-free ground is bare rock, at `elev` units. */
function sandAndRockAt(elev, uMetresPerUnit, uHasClimate = 1) {
  const glsl = `\nvec2 sandAndRock() {
${between('float realElev', '// Triplanar rock')}
${between('vec3 sandCol =', '// Beaches are ground-up')}
${between('float inland', 'albedo = mix(albedo, grassCol')}
${between('float coldRock =', 'if (coldRock')}
return vec2(sandCol.x, coldRock);\n}`;
  const given = { elev, uMetresPerUnit, uHasClimate, wetSand: [0, 0, 0], drySand: [1, 1, 1], bareGroundEarth: 1, summerC: 0, lowShore: 0, lowShoreShare };
  return vectorFunctions(glsl, ['sandAndRock'], given).sandAndRock();
}

test('the shore: sand dries, and cold ground is bare rock, by real metres', () => {
  const earth = 33.3;
  assert.equal(sandAndRockAt(3 / earth, earth)[0], 1);
  assert.equal(sandAndRockAt(0.3 / earth, earth)[0], 0);
  assert.equal(sandAndRockAt(60 / earth, earth)[1], 1);
  assert.equal(sandAndRockAt(1 / earth, earth)[1], 0);
});

test('the shore: sand and cold rock are as they were where a unit is a metre, and without climate', () => {
  const smooth = (a, b, x) => ((t) => t * t * (3 - 2 * t))(Math.min(1, Math.max(0, (x - a) / (b - a))));
  for (const elev of [-3, 0.5, 1, 2, 2.5, 3, 4.7, 7.2, 60]) {
    const was = [smooth(0.3, 2.8, elev), smooth(2, 7.5, elev)];
    near(sandAndRockAt(elev, 1), was);
    near(sandAndRockAt(elev, 33.3, 0), was);
  }
});
