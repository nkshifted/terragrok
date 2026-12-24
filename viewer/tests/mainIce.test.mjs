// main.js needs a page and a GPU, so no test runs it. These read its source instead: the ground, the
// props and the stream must each be handed the mapped ice (iceLayer.js), or the page draws without it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildWithin, decorSignature, nearestFirst } from '../src/chartWork.js';
import { seasonOf } from '../src/landLooks.js';
import { farTilesNow } from '../src/tileStream.js';
import { landMetresPerUnit } from '../src/zones.js';

const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8').replace(/(^|\s)\/\/.*$/gm, '$1');

/** The source of one of main.js's functions, without its // comments. */
function source(name) {
  const [found] = main.match(new RegExp(`^(async )?function ${name}\\([\\s\\S]*?^}`, 'm')) ?? [];
  assert.ok(found, `main.js has no function ${name}`);
  return found;
}

/** The first argument, an object, of each call of `fn` in `code`. */
const objectsGivenTo = (fn, code) => [...code.matchAll(new RegExp(`${fn}\\(\\s*\\{([\\s\\S]*?)\\n\\s*\\}`, 'g'))].map((m) => m[1]);

test('an ice layer gets a texture of its own size, and one of a single cell none', () => {
  const made = [];
  const THREE = { RedFormat: 'red', UnsignedByteType: 'byte' };
  const makeAtlasTexture = (...args) => made.push(args) && 'texture';
  const make = new Function('THREE', 'makeAtlasTexture', `${source('makeIceTexture')}; return makeIceTexture;`)(THREE, makeAtlasTexture);
  const data = Uint8Array.of(1, 255, 128, 1);
  assert.equal(make({ data, n: 2 }), 'texture');
  assert.deepEqual(made, [[data, 2, 'red', 'byte', true]]);
  assert.equal(make({ data: Uint8Array.of(1), n: 1 }), null);
  assert.equal(made.length, 1);
});

test("the stitched ground and its grass draw the atlas's ice", () => {
  const code = source('rebuildChart');
  assert.match(code, /if \(!atlas\.ice\) \{\s*iceTex\?\.dispose\(\);\s*iceTex = null;\s*\} else if \(iceTex\) replaceTextureData\(iceTex, atlas\.ice\);\s*else iceTex = makeIceTexture\(\{ data: atlas\.ice, n: W \}\);/);
  assert.match(code, /\btu = terrainMat\.uniforms;/);
  assert.match(code, /\btu\.uIceLayer\.value = iceTex \?\? oneCellIceTexture\(\);/);
  assert.match(code, /\bgu\.uIceLayer\.value = tu\.uIceLayer\.value;/);
});

test("a far tile's ground and trees have its ice", () => {
  const code = source('rebuildFarTiles');
  assert.match(code, /\biTex = makeIceTexture\(e\.ice\);/);
  assert.match(code, /\bmat\.uniforms\.uIceLayer\.value = iTex \?\? oneCellIceTexture\(e\.ice\.data\[0\]\);/);
  assert.match(code, /\btile: e\.ghost \? null : \{ \.\.\.e, masks \}/);
  const props = objectsGivenTo('buildWorldProps', source('dressFarTiles'));
  assert.equal(props.length, 1);
  assert.match(props[0], /\bice: e\.ice,/);
  assert.match(props[0], /\blook: e\.look,/);
});

test("the trees near the player have their tile's ice and look", () => {
  const props = objectsGivenTo('buildWorldProps', main).filter((given) => given.includes('e.slot.'));
  assert.equal(props.length, 1);
  assert.match(props[0], /\bice: e\.slot\.ice,/);
  assert.match(props[0], /\blook: e\.slot\.look,/);
});

test('trees and rocks give back their instances, not the shapes and materials that all tiles share', () => {
  const dispose = new Function(`${source('disposeProps')}; return disposeProps;`)();
  const freed = [];
  const shared = { dispose: () => freed.push('shared') };
  const mesh = { isInstancedMesh: true, geometry: shared, material: shared, dispose: () => freed.push('mesh') };
  dispose({ traverse: (f) => [{}, mesh, mesh].forEach(f) });
  assert.deepEqual(freed, ['mesh', 'mesh']);
  assert.match(source('disposeWorldScene'), /\bdisposeProps\(propsGroup\);/);
});

test('all trees and rocks are sized for the view they are built in', () => {
  const built = main.match(/\b(\S+) = buildWorldProps\(/g).map((m) => m.split(' ')[0]);
  assert.deepEqual(built, ['d.props', 'd.props', 'propsGroup']);
  assert.match(source('dressFarTiles'), /\bsizeNewProps\(d\.props\);/);
  assert.match(source('rebuildTileDecor'), /\bsizeNewProps\(d\.props\);/);
  assert.match(source('installWorld'), /\bpropsGroup = buildWorldProps\(world, state\.vScale\);\s*sizeNewProps\(propsGroup\);/);
});

test("the home tile's ice is read, drawn, and given to the props and the stream", () => {
  assert.match(source('fetchWorldData'), /\{ heights, masks, climate, ice \}[^;]*= await Promise\.all\(fetches\);\s*return \{[^}]*\bice: tileIce\(meta, ice\)/);
  const code = source('installWorld');
  assert.match(code, /const \{[^}]*\bice\b[^}]*\} = data;/);
  assert.match(code, /\bworld = \{[^}]*\bice\b[^}]*\};/); // buildWorldProps(world) and sampleIceCode read it
  assert.match(code, /\biceTex = makeIceTexture\(ice\);\s*terrainMat\.uniforms\.uIceLayer\.value = iceTex \?\? oneCellIceTexture\(ice\.data\[0\]\);/);
  assert.match(code, /\bgrassObj\.material\.uniforms\.uIceLayer\.value = terrainMat\.uniforms\.uIceLayer\.value;/);
  assert.match(code, /\btileStream\.start\(meta, \{[^}]*\bice\b[^}]*\}\);/);
});

test("a map switch brings the new home tile's ice", () => {
  assert.match(main, /const \{ heights, masks, climate, ice\b[^}]*\} = data;\s*const home = \{[^}]*\bice\b[^}]*\};/);
  assert.match(main, /const \{[^}]*\bice\b[^}]*\} = data;\s*world = \{[^}]*\brock: swap\.rock, ice\b[^}]*\};/);
});

test("the home tile's look is worked out and given to the stream", () => {
  assert.match(source('fetchWorldData'), /return \{[^}]*\blook: tileLook\(meta, climate\)/);
  const code = source('installWorld');
  assert.match(code, /const \{[^}]*\blook\b[^}]*\} = data;/);
  assert.match(code, /\bworld = \{[^}]*\blook\b[^}]*\};/);
  assert.match(code, /\btileStream\.start\(meta, \{[^}]*\blook\b[^}]*\}\);/);
});

test("a map switch brings the new home tile's look", () => {
  assert.match(source('prepareSwap'), /const \{[^}]*\blook\b[^}]*\} = data;\s*const home = \{[^}]*\blook,[^}]*\};/);
  assert.match(source('swapWorld'), /const \{[^}]*\blook\b[^}]*\} = data;\s*world = \{[^}]*\blook\b[^}]*\};/);
});

test('a look layer gets a texture read cell by cell, and one of a single cell none', () => {
  const made = [];
  const THREE = { RedFormat: 'red', UnsignedByteType: 'byte' };
  const make = new Function('THREE', 'makeAtlasTexture', `${source('makeLookTexture')}; return makeLookTexture;`)(THREE, (...args) => made.push(args) && 'texture');
  const data = Uint8Array.of(1, 2, 2, 1);
  assert.equal(make({ data, n: 2 }), 'texture');
  assert.deepEqual(made, [[data, 2, 'red', 'byte', false]]);
  assert.equal(make({ data: Uint8Array.of(1), n: 1 }), null);
  assert.equal(made.length, 1);
});

test('all the ground and the grass are given the look, and the figures that go with it', () => {
  const chart = source('rebuildChart');
  assert.match(chart, /if \(!atlas\.look\) \{\s*lookTex\?\.dispose\(\);\s*lookTex = null;\s*\} else if \(lookTex\) replaceTextureData\(lookTex, atlas\.look\.data\);\s*else lookTex = makeLookTexture\(atlas\.look\);/);
  assert.match(chart, /\bsetLook\(tu, lookTex \?\? oneCellLookTexture\(\)\);/);
  assert.match(chart, /\bsetLook\(gu, tu\.uLook\.value\);/);
  const far = source('rebuildFarTiles');
  assert.match(far, /\blTex = makeLookTexture\(e\.look\);\s*setLook\(mat\.uniforms, lTex \?\? oneCellLookTexture\(e\.look\.data\[0\]\)\);/);
  assert.match(far, /textures: \[[^\]]*\blTex\b[^\]]*\]/);
  const home = source('installWorld');
  assert.match(home, /\blookTex = makeLookTexture\(look\);\s*setLook\(terrainMat\.uniforms, lookTex \?\? oneCellLookTexture\(look\.data\[0\]\)\);/);
  assert.match(home, /\bsetLook\(grassObj\.material\.uniforms, terrainMat\.uniforms\.uLook\.value\);/);
  assert.match(source('disposeWorldScene'), /lookTex\?\.dispose\(\);\s*lookTex = null;/);

  const set = new Function('world', 'landMetresPerUnit', 'seasonOf', `${source('setLook')}; return setLook;`);
  const given = (meta) => {
    const uniforms = Object.fromEntries(['uLook', 'uTileSpan', 'uMetresPerUnit', 'uSeasonFixed'].map((k) => [k, {}]));
    set({ meta }, landMetresPerUnit, seasonOf)(uniforms, 'texture');
    return Object.values(uniforms).map((u) => u.value);
  };
  assert.deepEqual(given({ worldSpan: 4800, earth: { vScale: 0.03 }, climateVersion: 2 }), ['texture', 4800, 1 / 0.03, -1]);
  assert.deepEqual(given({ worldSpan: 1200 }), ['texture', 1200, 1, 0.4]);
});

test("every file of the home tile is checked with the server, not taken from the browser's cache", () => {
  const fetches = [...source('fetchWorldData').matchAll(/\bfetch\(.*/g)].map(([line]) => line);
  assert.equal(fetches.length, 3); // the JSON files, the rasters, the rock
  for (const line of fetches) assert.match(line, /, \{ cache: 'no-cache' \}\)/);
});

test('a rebuild draws the far ground that was on screen at once, so a move leaves no holes', () => {
  assert.match(source('rebuildChart'), /\brebuildFarTiles\(farLimit, shown\);/);
  assert.match(source('rebuildFarTiles'), /disposeFar\(d\);\s*farDecor\.delete\(key\);\s*shown\?\.add\(key\);/);
  assert.match(main, /\brebuildChart\(swap\.stitched, swap\.win, \{[^}]*\bnewMap: true\b[^}]*\}\);/);
});

test('ground whose own tiles did not change is not stitched again', () => {
  const code = source('restitchChart');
  assert.match(code, /if \(atlas && \(!atlas\.plain \|\| iceWorkerRecord\.givenUp\) && sameWindow\(win, atlasWin\)\) \{\s*farPending = true;[^}]*return;\s*\}[^]*stitchAtlas\(win\)/);
  // Ground shown before its ice was raised must be, though its tiles are the same
  assert.match(source('showPlainChart'), /plain\.plain = true;\s*rebuildChart\(plain, win\);/);
  assert.match(source('prepareSwap'), /stitched\.front = null;\s*stitched\.plain = true;/);
});

test("a tile that comes into the window keeps its far copy's lakes and trees until its own are built", () => {
  const code = source('rebuildChart');
  assert.ok(code.indexOf('rebuildFarTiles(') < code.indexOf('rebuildTileDecor('), 'the far tiles hand them over first');
  assert.match(source('rebuildFarTiles'), /if \(atlasWin\.tiles\.has\(key\) && !tileDecor\.has\(key\)\) \{[^]*?sig: null[^]*?d\.lake = null;\s*d\.props = null;\s*\}\s*disposeFar\(d\);/);
  assert.match(code, /if \(newMap\) clearTileDecor\(\);/);
});

test('the decor a rebuild leaves out is built in the frames after it', () => {
  assert.match(source('rebuildTileDecor'), /decorPending = built < missing\.length;/);
  assert.match(source('rebuildChart'), /if \(entering\) built = rebuildTileDecor\(win\);\s*else decorPending = true;/);
  assert.match(source('rebuildFarTiles'), /farPending = missing\.length > now\.length \|\| undressedFar\(\)\.length > 0;/);
  assert.match(source('topUpFarTiles'), /rebuildFarTiles\(FAR_TILES_PER_FRAME\) \|\| dressFarTiles\(\)/);
  assert.match(source('topUpTileDecor'), /if \(rebuildTileDecor\(atlasWin\)\) showNewDecor\(\);/);
  assert.match(source('animate'), /else if \(decorPending\) topUpTileDecor\(\);\s*else if \(farPending\) topUpFarTiles\(\);/);
});

/** main.js's own far and window decor, with stand-ins for what draws. A lake and trees are {of, gone}. */
function decorOfMain() {
  const any = () => new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : any()), apply: any, construct: any, set: () => true });
  const names = ['disposeProps', 'disposeDecor', 'disposeFar', 'undressedFar', 'rebuildFarTiles', 'rebuildTileDecor'];
  return new Function('any', 'decorSignature', 'nearestFirst', 'buildWithin', 'farTilesNow', `
    const THREE = any(), scene = any(), renderer = any(), world = { meta: { worldSpan: 10 } }, state = { vScale: 1 };
    const DECOR_MS = 1e9, atlas = { front: null }, tileDecor = new Map(), farDecor = new Map(), far = new Map(), near = new Map();
    let atlasWin, farPending, decorPending, farGeo = 1, homeMeanClimate = [0, 0, 0], heightFloatTex, maskTex, notSea;
    const tileStream = { getFarTiles: (w) => [...far.values()].filter((e) => !w.tiles.has(e.key)) };
    const makeAtlasTexture = any, makeIceTexture = any, makeLookTexture = any, createTerrainMaterial = any, oneCellIceTexture = any, oneCellLookTexture = any, setLook = any, isEarthIce = () => true;
    const layOnAtlas = any, sizeNewProps = any, seamOffsetAt = () => 0, liftAt = () => 0, viewFocus = () => ({ x: 0, z: 0 });
    const drawn = () => { const o = { gone: false, material: any(), mesh: { position: any(), scale: any(), geometry: { dispose() { o.gone = true; } } } }; return o; };
    const buildRiverSystem = drawn, buildLakeSystem = drawn;
    const buildWorldProps = () => { const o = { gone: false, traverse() { o.gone = true; } }; return o; };
    ${names.map(source).join('\n')}
    for (let qi = -3; qi <= 3; qi++) for (let qj = -3; qj <= 3; qj++) {
      const e = { key: qi + ',' + qj, qi, qj, version: 1, ghost: false, rivers: [[[0, 0, 0]]], lakes: [{ level: 1, cx: 0, cz: 0 }], meta: { size: 4 }, slot: {} };
      near.set(e.key, e);
      far.set(e.key, { ...e, size: 4, climateSize: 4, heights: 0, ice: { data: [1] }, look: { data: [1] } });
    }
    return {
      far, tileDecor, farDecor,
      build: () => rebuildTileDecor(atlasWin),
      topUp: () => rebuildFarTiles(4),
      show(q) {
        const shown = new Set(atlasWin?.tiles.keys());
        atlasWin = { centerQi: q, centerQj: 0, tiles: new Map([...near].filter(([, e]) => Math.abs(e.qi - q) <= 1 && Math.abs(e.qj) <= 1)) };
        rebuildFarTiles(0, shown);
      },
    };`)(any, decorSignature, nearestFirst, buildWithin, farTilesNow);
}
const dressed = (d) => Boolean(d?.lake && !d.lake.gone && d.props && !d.props.gone);

test("a tile that leaves the window keeps its lakes and trees until its far copy's are built", () => {
  const m = decorOfMain();
  m.show(0);
  m.build();
  const { river, lake, props } = m.tileDecor.get('-1,0');
  m.show(1);
  assert.equal(m.farDecor.get('-1,0').lake, lake);
  assert.equal(m.farDecor.get('-1,0').props, props);
  assert.ok(dressed(m.farDecor.get('-1,0')));
  assert.ok(river.gone, 'far tiles have no rivers');
  assert.match(source('rebuildFarTiles'), /uHeightTex\.value = hTex;\s*lu\.uMasks\.value = mTex;/);
});

test('a window that moves away and straight back has all its lakes and trees', () => {
  for (const between of [false, true]) {
    const m = decorOfMain();
    m.show(0);
    m.build();
    m.show(1);
    if (between) m.build();
    m.show(0);
    for (const [key, d] of m.tileDecor) assert.ok(dressed(d), `${key} at once`);
    m.build();
    assert.equal(m.tileDecor.size, 9);
    for (const [key, d] of m.tileDecor) assert.ok(dressed(d) && d.river, key);
  }
});

test('a far tile that is loaded again keeps its lakes and trees until its new ones are built', () => {
  const m = decorOfMain();
  m.show(0);
  m.build();
  m.show(1);
  const { lake, props } = m.farDecor.get('-1,0');
  m.far.get('-1,0').version = 2;
  m.topUp();
  assert.equal(m.farDecor.get('-1,0').sig, 2);
  assert.equal(m.farDecor.get('-1,0').lake, lake);
  assert.equal(m.farDecor.get('-1,0').props, props);
  assert.ok(dressed(m.farDecor.get('-1,0')));
});

test('an atlas waiting for its frame is dropped with the world, or the map, it is of', () => {
  assert.match(source('animate'), /if \(chartReady\) showReadyChart\(\);\s*else if \(atlasDirty/);
  for (const fn of ['disposeWorldScene', 'swapWorld']) assert.match(source(fn), /chartReady = null;\s*chartIceFronts\.cancel\(\);/);
});

test("the climate at a point says its season, as the look rules have it", () => {
  const THREE = { MathUtils: { clamp: (x, a, b) => Math.min(b, Math.max(a, x)) } };
  const make = (climateVersion) => {
    const world = { meta: { hasClimate: true, size: 2, tempRange: [-16, 32], precipRange: [0, 1800], climateVersion }, climate: new Uint8Array(4) };
    const atlas = {};
    const sample = () => [255, 0, 102, 254];
    return new Function('THREE', 'world', 'atlas', 'sampleAtlasClimate', 'seasonOf', `${source('sampleClimate')}; return sampleClimate;`)(THREE, world, atlas, sample, seasonOf);
  };
  assert.deepEqual(make(2)(0, 0), { tempC: 32, precipMm: 0, alpha: 254, season: 0.4 });
  assert.equal(make(1)(0, 0).season, 0.4);
  const own = new Function('THREE', 'world', 'atlas', 'worldToGrid', 'seasonOf', `${source('sampleClimate')}; return sampleClimate;`);
  const world = { meta: { hasClimate: true, size: 2, tempRange: [0, 1], precipRange: [0, 1], climateVersion: 1 }, climate: Uint8Array.from({ length: 16 }, () => 51) };
  const c = own(THREE, world, null, () => ({ u: 0, v: 0 }), seasonOf)(0, 0);
  assert.equal(c.season, 0.4, 'not the raster\'s 0.2');
});

test('the name shown goes by the look at the point and by the snow drawn there', () => {
  const code = source('updateTelemetry');
  assert.match(code, /const snowy = snowyAt\(pt\.x, pt\.z, elev \/ \(state\.vScale \|\| 1\), slope, clim\);/);
  const [given] = objectsGivenTo('isSnowy', source('snowyAt'));
  assert.match(given, /\.\.\.clim,/);
  assert.match(given, /elevRealM: heightUnits \* landMetresPerUnit\(world\.meta\),/);
  assert.match(given, /shiftC: terrainMat\.uniforms\.uSnowShiftC\.value,/);
  assert.match(given, /macroNoise: fbm3\(x \* 0\.008, z \* 0\.008\),/);
  assert.match(given, /iceCover: isEarthIce\(\) \? iceCoverFromAlpha\(clim\.alpha\) : null,/);
  assert.match(given, /\bheightUnits,/);
  assert.match(code, /zone = landZone\(\{ snowy, slopeDeg: slope, onCoast, look: sampleLook\(pt\.x, pt\.z\) \}\);/);
});

test('the trees sink for the main view, not for the minimap', () => {
  assert.match(source('animate'), /\baimTrees\(\{\s*on: state\.camMode !== 'diorama',[\s\S]*?\}\);\s*updateTelemetry\(\);\s*renderer\.render\(scene, camera\);/);
  assert.match(source('drawMinimap'), /sinkTrees\(false\);\s*try \{\s*draw\(\);\s*\} finally \{[\s\S]*?sinkTrees\(true\);/);
});
