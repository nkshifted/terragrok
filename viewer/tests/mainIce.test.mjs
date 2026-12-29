// main.js and createEarth.js need a page and a GPU, so no test runs them. These read their source instead: the ground, the
// props and the stream must each be handed the mapped ice (iceLayer.js), or the page draws without it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildWithin, decorSignature, nearestFirst } from '../src/chartWork.js';
import { cellItems } from '../src/closeTreeCells.js';
import { makeFetchFile } from '../src/earth/fetchFile.js';
import { iceCoverFromAlpha } from '../src/iceShading.js';
import { LOOK, LOOKS, seasonOf } from '../src/landLooks.js';
import { isColdRock } from '../src/snowLine.js';
import { canGrow, LOW_SHORE_M } from '../src/treeRules.js';
import { loadTileRasters } from '../src/tilePack.js';
import { farTilesNow } from '../src/tileStream.js';
import { landMetresPerUnit } from '../src/zones.js';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/(^|\s)\/\/.*$/gm, '$1');
const main = read('../src/main.js');
const earth = read('../src/earth/createEarth.js');

/** The source of one of the Earth's functions or main.js's (none is in both), without its // comments:
 *  up to the brace that stands as far in as the function does. */
function source(name) {
  const pattern = new RegExp(`^( *)(async )?function ${name}\\([\\s\\S]*?^\\1}`, 'm');
  const [found] = earth.match(pattern) ?? main.match(pattern) ?? [];
  assert.ok(found, `neither createEarth.js nor main.js has a function ${name}`);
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
  const props = objectsGivenTo('buildWorldProps', earth).filter((given) => given.includes('e.slot.'));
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
  const built = earth.match(/\b(\S+) = buildWorldProps\(/g).map((m) => m.split(' ')[0]);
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
  assert.match(earth, /const \{ heights, masks, climate, ice\b[^}]*\} = data;\s*const home = \{[^}]*\bice\b[^}]*\};/);
  assert.match(earth, /const \{[^}]*\bice\b[^}]*\} = data;\s*world = \{[^}]*\brock: swap\.rock, ice\b[^}]*\};/);
});

test("the home tile's look is worked out and given to the stream", () => {
  assert.match(source('fetchWorldData'), /return \{[^}]*\blook: tileLook\(meta, climate, await inTime\(regionsComing\)\)/);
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

test("every file of the home tile is checked with the server, not taken from the browser's cache", async () => {
  /** The home tile as fetchWorldData gives it, and [address, cache mode] of all it asked for. */
  const load = async (missing) => {
    const asked = [];
    const fetchFile = makeFetchFile({
      tiles: '/w',
      fetch: async (url, { cache }) => {
        asked.push([url, cache]);
        if (url.endsWith(missing)) return new Response('', { status: 404 });
        return new Response(url === '/w/t.json' ? JSON.stringify({ size: 2, hasClimate: true, hasRock: true }) : url.endsWith('.json') ? '[]' : new Uint8Array(16));
      },
    });
    const given = { fetchFile, loadTileRasters, regions: { forTile: () => null }, tileIce: () => null, tileLook: () => null, inTime: (r) => r };
    const fetchWorldData = new Function(...Object.keys(given), `${source('fetchWorldData')}; return fetchWorldData;`)(...Object.values(given));
    return { data: await fetchWorldData('t'), asked };
  };
  const { data, asked } = await load('.rock.u8');
  assert.equal(data.rockBuf, null, 'it does without its rock');
  const files = ['json', 'height.f32', 'masks.u8', 'climate.u8', 'rivers.json', 'lakes.json', 'rock.u8'];
  assert.deepEqual(asked, files.map((suffix) => [`/w/t.${suffix}`, 'no-cache']));
  for (const needed of ['t.json', '.masks.u8', '.rivers.json', '.lakes.json']) await assert.rejects(load(needed), /t\.[\w.]+: HTTP 404/);
});

test('a rebuild draws the far ground that was on screen at once, so a move leaves no holes', () => {
  assert.match(source('rebuildChart'), /\brebuildFarTiles\(farLimit, shown\);/);
  assert.match(source('rebuildFarTiles'), /disposeFar\(d\);\s*farDecor\.delete\(key\);\s*shown\?\.add\(key\);/);
  assert.match(earth, /\brebuildChart\(swap\.stitched, swap\.win, \{[^}]*\bnewMap: true\b[^}]*\}\);/);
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
  assert.match(source('rebuildTileDecor'), /decorPending = built < jobs\.length;/);
  assert.match(source('rebuildChart'), /if \(entering\) built = rebuildTileDecor\(win, 2\);\s*else decorPending = true;/);
  assert.match(source('rebuildFarTiles'), /farPending = missing\.length > now\.length \|\| undressedFar\(\)\.length > 0;/);
  assert.match(source('topUpFarTiles'), /rebuildFarTiles\(FAR_TILES_PER_FRAME\) \|\| dressFarTiles\(\)/);
  assert.match(source('topUpTileDecor'), /if \(rebuildTileDecor\(atlasWin\)\) showNewDecor\(\);/);
  assert.match(source('workOnChart'), /else if \(decorPending\) topUpTileDecor\(\);\s*else if \(farPending\) topUpFarTiles\(\);/);
});

/** The Earth's own far and window decor, with stand-ins for what draws. A lake and trees are {of, gone}. */
function decorOfMain() {
  const any = () => new Proxy(function () {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : any()), apply: any, construct: any, set: () => true });
  const names = ['disposeProps', 'disposeDecor', 'disposeFar', 'undressedFar', 'rebuildFarTiles', 'rebuildTileDecor'];
  return new Function('any', 'decorSignature', 'nearestFirst', 'buildWithin', 'farTilesNow', `
    const THREE = any(), scene = any(), renderer = any(), world = { meta: { worldSpan: 10 } }, state = { vScale: 1, simple: false };
    let DECOR_MS = 1e9, epoch = 0;
    const made = [], atlas = { front: null }, tileDecor = new Map(), farDecor = new Map(), far = new Map(), near = new Map();
    let atlasWin, farPending, decorPending, farGeo = 1, homeMeanClimate = [0, 0, 0], heightFloatTex, maskTex, notSea;
    const tileStream = { getFarTiles: (w) => [...far.values()].filter((e) => !w.tiles.has(e.key)) };
    const makeAtlasTexture = any, makeIceTexture = any, makeLookTexture = any, createTerrainMaterial = any, oneCellIceTexture = any, oneCellLookTexture = any, setLook = any, setSimpleGround = any, isEarthIce = () => true;
    const layOnAtlas = any, sizeNewProps = any, seamOffsetAt = () => 0, liftAt = () => 0, viewFocus = () => ({ x: 0, z: 0 });
    const drawn = (what) => () => { const o = { what, epoch, gone: false, material: any(), mesh: { position: any(), scale: any(), geometry: { dispose() { o.gone = true; } } } }; made.push(o); return o; };
    const buildRiverSystem = drawn('river'), buildLakeSystem = drawn('lake');
    const buildWorldProps = () => { const o = { what: 'props', epoch, gone: false, traverse() { o.gone = true; } }; made.push(o); return o; };
    ${names.map(source).join('\n')}
    for (let qi = -3; qi <= 3; qi++) for (let qj = -3; qj <= 3; qj++) {
      const e = { key: qi + ',' + qj, qi, qj, version: 1, ghost: false, rivers: [[[0, 0, 0]]], lakes: [{ level: 1, cx: 0, cz: 0 }], meta: { size: 4 }, slot: {} };
      near.set(e.key, e);
      far.set(e.key, { ...e, size: 4, climateSize: 4, heights: 0, ice: { data: [1] }, look: { data: [1] } });
    }
    return {
      far, tileDecor, farDecor,
      made,
      build: () => rebuildTileDecor(atlasWin),
      /** One frame that a single job fills, or \`least\` jobs. */
      step(least) {
        DECOR_MS = 0;
        rebuildTileDecor(atlasWin, least);
        DECOR_MS = 1e9;
      },
      pending: () => decorPending,
      signatureOf: (key) => decorSignature(atlasWin.tiles, atlasWin.tiles.get(key), false),
      /** A tile is loaded again; what is built from now on is of a later epoch. */
      change(key) {
        near.set(key, { ...near.get(key), version: near.get(key).version + 1 });
        epoch++;
      },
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

/** Every tile of the window has its river, lakes and props, all of today's signature, and all else is freed. */
function allDone(m, since = 0) {
  assert.equal(m.pending(), false);
  assert.equal(m.tileDecor.size, 9);
  for (const [key, d] of m.tileDecor) {
    assert.ok(dressed(d) && d.river && !d.river.gone, key);
    assert.equal(d.sig, m.signatureOf(key), key);
    assert.equal(d.propsSig, m.signatureOf(key), key);
    for (const o of [d.river, d.lake, d.props]) assert.ok(o.epoch >= since, `${key} is old`);
  }
  noneLost(m);
}
/** What is drawn is what the entries hold: nothing doubled, nothing left behind. */
function noneLost(m) {
  const held = new Set([...m.tileDecor.values(), ...m.farDecor.values()].flatMap((d) => [d.river, d.lake, d.props]).filter(Boolean));
  assert.deepEqual(new Set(m.made.filter((o) => !o.gone)), held);
}

test("a tile's river and lakes come first, its props in the next frame, then the next tile's", () => {
  const m = decorOfMain();
  m.show(0);
  const kinds = [];
  for (let i = 0; i < 18; i++) {
    const n = m.made.length;
    m.step();
    kinds.push(m.made.slice(n).map((o) => o.what).join(' '));
    assert.equal(m.pending(), i < 17);
    if (i === 1) assert.ok(dressed(m.tileDecor.get('0,0')) && m.tileDecor.size === 1);
  }
  assert.deepEqual(kinds, Array.from({ length: 18 }, (_, i) => (i % 2 ? 'props' : 'river lake')));
  allDone(m);
});

test('on entering the atlas the nearest tile gets both at once', () => {
  const m = decorOfMain();
  m.show(0);
  m.step(2);
  assert.deepEqual([...m.tileDecor.keys()], ['0,0']);
  assert.ok(dressed(m.tileDecor.get('0,0')) && m.tileDecor.get('0,0').river);
  assert.equal(m.pending(), true);
});

test('a tile keeps the props it shows until its new ones are built', () => {
  const m = decorOfMain();
  m.show(0);
  m.build();
  const old = m.tileDecor.get('0,0').props;
  m.change('0,0');
  m.show(0);
  m.step();
  const d = m.tileDecor.get('0,0');
  assert.equal(d.props, old);
  assert.ok(!old.gone && d.lake.epoch === 1 && d.river.epoch === 1);
  noneLost(m);
  m.step();
  assert.ok(old.gone && d.props.epoch === 1);
  noneLost(m);
  // A far copy's too
  for (let i = 0; i < 12; i++) m.topUp();
  const copy = { what: 'props', epoch: 0, gone: false, traverse() { this.gone = true; } };
  m.made.push(copy);
  m.farDecor.get('2,0').props = copy;
  m.show(1);
  assert.equal(m.tileDecor.get('2,0').props, copy);
  while (m.tileDecor.get('2,0').river === null) {
    assert.ok(!copy.gone);
    m.step();
  }
  assert.equal(m.tileDecor.get('2,0').props, copy);
  assert.ok(!copy.gone);
  m.build();
  assert.ok(copy.gone);
  allDone(m);
});

test('a neighbour that changes between the two jobs of a tile has both done again', () => {
  for (const steps of [1, 2, 3, 4, 5]) {
    const m = decorOfMain();
    m.show(0);
    for (let i = 0; i < steps; i++) m.step();
    m.change('0,0'); // a neighbour of all
    m.show(0);
    noneLost(m);
    for (let i = 0; i < 40 && (i === 0 || m.pending()); i++) {
      m.step();
      noneLost(m);
    }
    allDone(m, 1);
  }
});

test('a window that moves away between the two jobs, and straight back, ends with all of them', () => {
  for (const steps of [1, 2, 3, 7, 12]) {
    for (const between of [0, 1, 2]) {
      const m = decorOfMain();
      m.show(0);
      m.build();
      m.change('0,0');
      m.show(0);
      for (let i = 0; i < steps; i++) m.step();
      m.show(1);
      for (let i = 0; i < between; i++) m.step();
      m.show(0);
      noneLost(m);
      for (const [key, d] of m.tileDecor) assert.ok(dressed(d), `${key} at once`);
      for (let i = 0; i < 40 && (i === 0 || m.pending()); i++) {
        m.step();
        noneLost(m);
        for (const [key, d] of m.tileDecor) assert.ok(dressed(d), `${key} meanwhile`);
      }
      allDone(m, 1);
    }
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
  assert.match(source('workOnChart'), /if \(chartReady\) showReadyChart\(\);\s*else if \(atlasDirty/);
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
  assert.deepEqual(make(2)(0, 0), { tempC: 32, precipMm: 0, alpha: 254, season: 0.4, rasterSeason: 0.4 });
  assert.equal(make(1)(0, 0).season, 0.4);
  const own = new Function('THREE', 'world', 'atlas', 'worldToGrid', 'seasonOf', `${source('sampleClimate')}; return sampleClimate;`);
  const world = { meta: { hasClimate: true, size: 2, tempRange: [0, 1], precipRange: [0, 1], climateVersion: 1 }, climate: Uint8Array.from({ length: 16 }, () => 51) };
  const c = own(THREE, world, null, () => ({ u: 0, v: 0 }), seasonOf)(0, 0);
  assert.deepEqual([c.season, c.rasterSeason], [0.4, 0.2]);
});

test('the name shown goes by the look at the point and by the snow drawn there', () => {
  const code = source('updateTelemetry');
  assert.match(code, /const snowy = snowyAt\(pt\.x, pt\.z, elev \/ \(settings\.vScale \|\| 1\), slope, clim\);/);
  const [given] = objectsGivenTo('isSnowy', source('snowyAt'));
  assert.match(given, /\.\.\.clim,/);
  assert.match(given, /elevRealM: heightUnits \* landMetresPerUnit\(world\.meta\),/);
  assert.match(given, /shiftC: terrainMat\.uniforms\.uSnowShiftC\.value,/);
  assert.match(given, /macroNoise: fbm3\(x \* 0\.008, z \* 0\.008\),/);
  assert.match(given, /iceCover: isEarthIce\(\) \? iceCoverFromAlpha\(clim\.alpha\) : null,/);
  assert.match(given, /\bheightUnits,/);
  assert.match(code, /zone = landZone\(\{ snowy, slopeDeg: slope, onCoast, coldRock: coldRockAt\(clim\), look: sampleLook\(pt\.x, pt\.z\) \}\);/);
});

test('trees are seen through in the main view, not on the minimap', () => {
  assert.match(source('animate'), /explorerMiddle\.set\(player\.pos\.x, player\.pos\.y \+ \(vehicles\.riding \? 2\.5 : 1\.65\), player\.pos\.z\);/);
  assert.match(source('animate'), /\baimTrees\(\{\s*on: state\.camMode === 'third',\s*eye: camera\.position,\s*me: explorerMiddle,\s*riding: vehicles\.riding,\s*\}\);[\s\S]*?updateTelemetry\(\);\s*renderer\.render\(scene, camera\);/);
  assert.match(source('drawMinimap'), /openWindow\(false\);\s*try \{\s*draw\(\);\s*\} finally \{[\s\S]*?openWindow\(true\);/);
});

test('the close trees and plants of BedMachine\'s cold rock are its stones; tundra with a summer keeps its heath', () => {
  const coldRockAt = (earth) =>
    new Function('isColdRock', 'iceCoverFromAlpha', 'isEarthIce', `${source('coldRockAt')}; return coldRockAt;`)(isColdRock, iceCoverFromAlpha, () => earth);
  // alpha 254: BedMachine covers it, and none of it is ice
  const dryValleys = { tempC: -16, season: 0.4, rasterSeason: 12.5 / 21, alpha: 254 };
  const kangerlussuaq = { tempC: -5, season: 0.5, rasterSeason: 0.6, alpha: 254 };
  assert.equal(coldRockAt(true)(dryValleys), true);
  assert.equal(coldRockAt(true)({ ...dryValleys, rasterSeason: 1 }), false, "the raster's season, as the ground has it");
  assert.equal(coldRockAt(true)(kangerlussuaq), false);
  assert.equal(coldRockAt(true)({ ...dryValleys, alpha: 255 }), false, 'not covered');
  assert.equal(coldRockAt(false)(dryValleys), false, 'off Earth the alpha is no ice class');

  const itemsAt = (clim) => {
    const given = {
      world: { meta: { worldSpan: 4800, maxElev: 100 } }, atlas: {}, closeGroundHere: {}, state: { vScale: 1 }, THREE: { MathUtils: { radToDeg: (r) => (r * 180) / Math.PI, degToRad: (d) => (d * Math.PI) / 180 } },
      sampleMasks: () => ({ lake: 0, river: 0, moisture: 0.5 }), sampleBed: () => 20, sampleSlopeDeg: () => 0, sampleLook: () => LOOK.TUNDRA, sampleClimate: () => clim, sampleIceCode: () => 0,
      onYoungGround: () => false, isMountainIce: () => false, snowyAt: () => false, coldRockAt: coldRockAt(true), inAmericas: () => false, landMetresPerUnit: () => 33, canGrow, LOW_SHORE_M, LOOKS,
    };
    const closeGround = new Function(...Object.keys(given), `${source('closeGround')}; return closeGround;`)(...Object.values(given));
    return [0, 1, 2, 3, 4, 5].flatMap((i) => cellItems(i, 0, closeGround)).map((p) => p.kind);
  };
  assert.deepEqual([...new Set(itemsAt(dryValleys))], ['stone']);
  assert.ok(itemsAt(kangerlussuaq).includes('shrub') || itemsAt(kangerlussuaq).includes('heath'), `${new Set(itemsAt(kangerlussuaq))}`);
});

test('each window of ground gets its sea ice, and leaving a world drops it', () => {
  const chart = source('rebuildChart');
  assert.match(chart, /\brefreshSeaIce\(\);/);
  assert.ok(chart.indexOf('atlas = stitched;') < chart.indexOf('refreshSeaIce();'));
  assert.doesNotMatch(chart, /onSettle\(\)/, 'refreshSeaIce does that, once the ice is there');
  assert.match(source('disposeWorldScene'), /\bseaIce\.grid = null;\s*seaIceScenery\.dispose\(\);/);
  assert.match(source('installWorld'), /createWaterMaterial\([^;]*canHaveFronts\(meta\) \? seaIceScenery\.uniforms : null\);/);
});

/** The Earth's own refreshSeaIce, with stand-ins for what it calls. */
function seaIceOfMain(cover) {
  const calls = { load: 0, pattern: 0, grids: [], given: [], after: [], warm: [] };
  const make = new Function('calls', 'cover', `
    const seaIce = { pattern: null, cover: null, grid: null };
    let seaIceFile = 'none';
    const world = { meta: { earth: {}, worldSpan: 10 } }, heightFloatTex = 'h', maskTex = 'm', SEA_ICE_NODES = 9;
    let atlas = { meta: { centerX: 1, centerZ: 2, atlasSpan: 3 }, front: { lines: ['line'] } };
    const tileStream = { farRing: 3 };
    const canHaveFronts = (meta) => Boolean(meta?.earth && !meta.closeup);
    const reachesSeaIce = () => calls.near;
    const seaIceMap = { load: async () => { calls.load++; return calls.cover ?? cover; } };
    const createFloePattern = () => { calls.pattern++; return 'pattern'; };
    const createIceGrid = (o) => { calls.grids.push(o); return 'grid'; };
    const syncPoleMarker = (meta) => calls.after.push(meta === world.meta && 'flag', seaIce.grid);
    const host = { onSettle: () => calls.after.push('settled', seaIce.grid) }, refreshVolcanoFx = () => {};
    const renderer = 'renderer', camera = 'camera';
    const seaIceScenery = { warmUp: (...given) => calls.warm.push(...given, calls.load), setPattern: (p) => calls.given.push(p), setGround() {}, setGrid: (g) => calls.given.push(g) };
    ${source('seaSpan')}
    ${source('askForSeaIce')}
    ${source('loadSeaIce')}
    ${source('refreshSeaIce')}
    const chart = atlas;
    /** What installWorld does for the ice, and then its first atlas. */
    const open = () => { atlas = null; const { meta } = world; ${source('installWorld').split('\n').filter((l) => /seaIceFile|askForSeaIce/.test(l)).join('\n')} };
    return { refreshSeaIce, seaIce, open, enter: () => { atlas = chart; refreshSeaIce(); }, leave: () => { atlas = null; } };`);
  return { calls, ...make(calls, cover) };
}
const settled = () => new Promise((resolve) => setImmediate(resolve));

test('the ice file is asked for once a page, the first time the sea on screen is near the ice', async () => {
  const m = seaIceOfMain('cover');
  m.refreshSeaIce();
  assert.equal(m.calls.load, 0, 'not in the tropics');
  assert.deepEqual(m.calls.warm, []);
  m.calls.near = true;
  m.refreshSeaIce();
  m.refreshSeaIce();
  assert.deepEqual([m.calls.load, m.seaIce.grid], [1, null]);
  assert.deepEqual(m.calls.warm.slice(0, 3), ['renderer', 'camera', 0], 'the shader is on its way when the file is asked for');
  await settled();
  assert.deepEqual(m.seaIce, { pattern: 'pattern', cover: 'cover', grid: 'grid' });
  assert.deepEqual(m.calls.given.slice(-2), ['pattern', 'grid']);
  m.refreshSeaIce();
  assert.deepEqual([m.calls.load, m.calls.pattern], [1, 1]);
  const { fronts, span, centerX, centerZ } = m.calls.grids.at(-1);
  assert.deepEqual([fronts, span, centerX, centerZ], [['line'], 75, 1, 2]);
});

test('without the file no pattern is made, and a world left meanwhile gets no ice', async () => {
  const none = seaIceOfMain(null);
  none.calls.near = true;
  none.refreshSeaIce();
  await settled();
  none.refreshSeaIce();
  assert.deepEqual([none.calls.load, none.calls.pattern, none.seaIce.grid], [1, 0, null]);
  const left = seaIceOfMain('cover');
  left.calls.near = true;
  left.refreshSeaIce();
  left.leave();
  await settled();
  assert.equal(left.seaIce.grid, null);
});

test('the ice file is asked for as a world opens near the ice, not only at its first atlas', async () => {
  const m = seaIceOfMain('cover');
  m.open();
  assert.equal(m.calls.load, 0, 'not in the tropics');
  m.calls.near = true;
  m.open();
  assert.deepEqual([m.calls.load, m.calls.warm.length], [1, 3]);
  await settled();
  assert.deepEqual([m.calls.pattern, m.seaIce.cover, m.seaIce.grid], [1, 'cover', null], 'all is ready but the ground');
  m.enter();
  m.open();
  m.enter();
  assert.deepEqual([m.calls.load, m.calls.pattern, m.seaIce.grid], [1, 1, 'grid']);
});

test('after a failure the next world opened asks again, and not the next atlas', async () => {
  const m = seaIceOfMain(null);
  m.calls.near = true;
  m.open();
  m.open(); // while the first answer is still to come
  assert.equal(m.calls.load, 1);
  await settled();
  for (let i = 0; i < 3; i++) m.enter();
  await settled();
  assert.equal(m.calls.load, 1);
  m.calls.cover = 'cover';
  m.open();
  assert.equal(m.calls.load, 2);
  m.enter(); // its atlas is there before the file
  assert.equal(m.seaIce.grid, null);
  await settled();
  assert.equal(m.seaIce.grid, 'grid');
});

test('the sea ice has the light, fog, style and height of the sea', () => {
  assert.match(source('updateSun'), /seaIceScenery\.setLook\(\{ sun: dir, fogColor: fogCol \}\);/);
  assert.match(source('setFogDensity'), /seaIceScenery\.setLook\(\{ fogDensity: fogVal \}\);/);
  assert.match(source('applyStyle'), /seaIceScenery\.setLook\(\{ style: styleIdx \}\);/);
  assert.match(earth, /waterMat\.uniforms\.uVScale\.value = state\.vScale;\s*seaIceScenery\.setLook\(\{ vScale: state\.vScale \}\);\s*iceScenery\.setLook/);
});

test('when the ice comes or goes, everyone and the flag are put where they can be', async () => {
  const m = seaIceOfMain('cover');
  m.calls.near = true;
  m.refreshSeaIce();
  assert.deepEqual(m.calls.after, ['flag', null, 'settled', null], 'on open sea');
  await settled();
  assert.deepEqual(m.calls.after.slice(4), ['flag', 'grid', 'settled', 'grid'], 'the file has come');
  m.leave();
  m.refreshSeaIce();
  assert.deepEqual(m.calls.after.slice(8), ['flag', null, 'settled', null]);
});

test('bergs keep off floes: the sea they know is the one with the ice on it', () => {
  assert.match(earth, /const isOpenSea = \(x, z\) => underSea\(groundTerrain, x, z\);/);
  const terrain = earth.match(/const groundTerrain = \{[\s\S]*?\n *\};/)[0];
  assert.match(terrain, /height: \(x, z\) => sampleHeight\(x, z\),/);
  assert.match(terrain, /\bice: seaIceUnder,/);
  assert.match(terrain, /obstacle: [^\n]*seaIceGround\.depth\(x, z\)/);
  assert.match(source('sampleHeight'), /return seaIceGround\.height\(x, z\);/);
});

test('what means the bed does not see the ice', () => {
  assert.match(source('installWorld'), /const sampleRenderedMeshHeight = \(wx, wz\) => sampleBed\(wx, wz\)/);
  for (const fn of ['closeGround', 'refreshVolcanoFx']) {
    assert.match(source(fn), /sampleBed\(x, z\) \/ state\.vScale/);
    assert.doesNotMatch(source(fn), /sampleHeight/);
  }
  assert.match(source('updateTelemetry'), /isSeaCell\(sampleBed\(x, z\), near\.lake\)/, 'a coast is one in winter too');
});

test('on a floe the readout says Sea Ice, 0 m and no slope', () => {
  const code = source('updateTelemetry');
  assert.match(code, /if \(onSeaIce\) zone = 'Sea Ice';\s*else if \(isSeaCell\(elev, m\.lake\)\) zone = seaZone\(elev\);/);
  assert.match(code, /const elev = onSeaIce \? 0 : ground - lift;/);
  const slope = (ice) => new Function('seaIceUnder', 'groundTerrain', 'THREE', `${source('sampleSlopeDeg')}; return sampleSlopeDeg;`)(
    () => ice, { footing: (x) => x }, { MathUtils: { radToDeg: (r) => (r * 180) / Math.PI } })(0, 0);
  assert.equal(slope(true), 0);
  assert.ok(Math.abs(slope(false) - 45) < 1e-9);
});

test('the flag at the North Pole is planted when there is ice there, and gets its buoy back when not', () => {
  const made = [];
  const m = new Function('made', `
    const scene = { add() {}, remove() {} };
    const poleMarkerPlacement = (meta, { ice } = {}) => (meta?.earth?.polar ? { x: 5, z: 6, ice } : null);
    const createPoleMarker = (pole, { onIce }) => { const g = { pole, onIce, gone: false, userData: {}, position: {} }; made.push(g); return g; };
    const disposePoleMarker = (g) => { g.gone = true; };
    let poleMarker = null, poleMarkerAt = null, ice = false;
    let known = true;
    const groundKnown = () => known;
    const seaIceUnder = (x, z) => known && ice && x === 5 && z === 6;
    ${source('syncPoleMarker')}
    return { sync: syncPoleMarker, setIce: (on) => { ice = on; }, load: (on) => { known = on; } };`)(made);
  const north = { earth: { polar: 'n' } };
  m.sync(north);
  m.sync(north);
  m.setIce(true);
  m.sync(north);
  m.sync(north);
  m.load(false);
  m.sync(north); // the map was panned away from it: it stays as it is
  m.load(true);
  m.setIce(false);
  m.sync(north);
  assert.deepEqual(made.map((g) => [g.onIce, g.gone]), [[false, true], [true, true], [false, false]]);
  assert.deepEqual([made[2].position.x, made[2].position.z], [5, 6]);
  m.sync({ earth: {} });
  assert.ok(made[2].gone);
});

test('ground is known on the loaded tiles that the ice grid reaches, and on the home tile before there are any', () => {
  const ask = (atlas, far = []) => new Function('atlas', 'far', 'tileAt', `
    const world = { meta: { worldSpan: 10 } }, atlasWin = { centerQi: 1, centerQj: 0 };
    const tileStream = { farRing: 3, sampleFarHeight: (x) => (far.includes(Math.round(x / 10)) ? -30 : null) };
    ${source('groundKnown')}
    return groundKnown;`)(atlas, far, (span, x, z) => ({ qi: Math.round(x / span), qj: Math.round(z / span) }));
  const chart = ask({ meta: { worldSpan: 10 }, slots: new Map([['1,0', 1]]) }, [3, 4, 5]);
  assert.deepEqual([10, 30, 40, 50, 20].map((x) => chart(x, 0)), [true, true, true, false, false]);
  const home = ask(null);
  assert.deepEqual([home(4, -4), home(6, 0)], [true, false]);
  assert.match(earth, /const groundTerrain = \{[\s\S]*?\bknown: groundKnown,[\s\S]*?\n *\};/);
});

test('the vertical scale stands the vehicle on its ground too, not only the explorer', () => {
  const [slider] = main.match(/getElementById\('vscale-slider'\)[\s\S]*?\n\}\);/);
  assert.match(slider, /vehicles\.reground\(\);/);
});

test('a world opened near the ice has its shader compiled while it loads', () => {
  assert.match(source('installWorld'), /tileStream\.start\([^\n]*\);[^]*?askForSeaIce\(meta, 0, 0\);/);
});

test('when tiles come the explorer is put where their feet are already: no jump for a swimmer or a wader', () => {
  const floors = [];
  const player = { grounded: true, pos: { x: 5, y: -0.4, z: 7 } };
  const settle = new Function('player', 'footFloor', 'groundTerrain', 'vehicles', `${source('settleOnGround')}; return settleOnGround;`)(
    player, (...args) => floors.push(args) && -0.4, 'terrain', { reground() {} });
  settle();
  assert.deepEqual([player.pos.y, floors], [-0.4, [['terrain', 5, 7]]]);
  // In the air they are left to fall
  Object.assign(player, { grounded: false });
  player.pos.y = 9;
  settle();
  assert.equal(player.pos.y, 9);
  // The same floor as they fall to
  assert.match(source('updateOnFoot'), /\bfloorY = footFloor\(groundTerrain, player\.pos\.x, player\.pos\.z\);/);
});
