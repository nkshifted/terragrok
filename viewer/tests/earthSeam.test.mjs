// What a game asks of the Earth (src/earth/): things placed on it, code run each frame, distances and
// what the ground is like at a point.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import * as THREE from 'three';
import { createCloseTrees } from '../src/closeTrees.js';
import { createFrameCalls } from '../src/earth/frameCalls.js';
import { distanceMetres } from '../src/earth/geo.js';
import { createPlaced } from '../src/earth/placed.js';
import { frameOf } from '../src/earthFrame.js';
import { mercToLonLat } from '../src/earthGrid.js';
import { footFloor } from '../src/vehiclePhysics.js';
import { createVolcanoFx } from '../src/volcanoFx.js';
import { tileAt } from '../src/seamAtlas.js';
import { isSeaCell, LAKE_ZONE_MASK } from '../src/zones.js';

const near = (value, expected, within) => assert.ok(Math.abs(value - expected) <= within, `${value} is not within ${within} of ${expected}`);

// ---------- Distance ----------
test('distanceMetres is the great circle, the short way round', () => {
  near(distanceMetres({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }), 111195, 1);
  assert.equal(distanceMetres({ lat: 47.3, lon: 8.5 }, { lat: 47.3, lon: 8.5 }), 0);
  near(distanceMetres({ lat: 89, lon: 0 }, { lat: 89, lon: 180 }), 222390, 1000);
  assert.ok(distanceMetres({ lat: 10, lon: 179.5 }, { lat: 10, lon: -179.5 }) < 120000);
});

test('distanceMetres to the other side of the Earth is half its girth, not NaN', () => {
  for (const lat of [0, 12.3, 45, 89.9]) near(distanceMetres({ lat, lon: 20 }, { lat: -lat, lon: -160 }), Math.PI * 6371008.8, 1);
});

// ---------- Placed things ----------
/** A stand-in for a three.js object; `at` is where it was last put. */
function newThing() {
  const object = { visible: true, at: null };
  object.position = {
    set(x, y, z) {
      object.at = [x, y, z];
    },
  };
  return object;
}

/** Things placed on a stand-in map, which holds every place or (`map.here` false) none. */
function onMap(here = true) {
  const map = { here, added: [], removed: [] };
  const placed = createPlaced({
    positionAt: (lat, lon) => (map.here ? { x: lon * 10, z: lat * -10 } : null),
    heightAt: (x, z) => x + z,
    add: (object) => map.added.push(object),
    remove: (object) => map.removed.push(object),
  });
  return { map, placed };
}

test('a placed thing stands at its place at once', () => {
  const { map, placed } = onMap();
  const object = newThing();
  assert.equal(placed.size, 0);
  const handle = placed.place(object, { lat: 1, lon: 5 });
  assert.equal(handle.object, object);
  assert.deepEqual(map.added, [object]);
  assert.deepEqual(object.at, [50, 40, -10]);
  assert.equal(object.visible, true);
  assert.equal(placed.size, 1);
});

test('a thing whose place is not on the map is hidden until it is', () => {
  const { map, placed } = onMap(false);
  const object = newThing();
  placed.place(object, { lat: 1, lon: 5 }, { lift: 2 });
  assert.deepEqual(map.added, [object]);
  assert.equal(object.visible, false);
  assert.equal(object.at, null);
  map.here = true;
  placed.settle();
  assert.equal(object.visible, true);
  assert.deepEqual(object.at, [50, 42, -10]);
  map.here = false;
  placed.settle();
  assert.equal(object.visible, false);
});

test('moveTo moves a thing the next time they are settled, and keeps its lift', () => {
  const { placed } = onMap();
  const object = newThing();
  const handle = placed.place(object, { lat: 1, lon: 5 }, { lift: 2 });
  handle.moveTo({ lat: 2, lon: 7 });
  placed.settle();
  assert.deepEqual(object.at, [70, 52, -20]);
});

test('a removed thing is taken away once and not touched again', () => {
  const { map, placed } = onMap();
  const object = newThing();
  const handle = placed.place(object, { lat: 1, lon: 5 });
  handle.remove();
  handle.remove();
  assert.deepEqual(map.removed, [object]);
  assert.equal(placed.size, 0);
  object.at = null;
  placed.settle();
  assert.equal(object.at, null);
});

test('clear takes every placed thing away, and their handles are harmless after it', () => {
  const { map, placed } = onMap();
  const [a, b] = [newThing(), newThing()];
  const handle = placed.place(a, { lat: 1, lon: 5 });
  placed.place(b, { lat: 2, lon: 5 });
  placed.clear();
  handle.remove();
  assert.deepEqual(map.removed, [a, b]);
  assert.equal(placed.size, 0);
});

test('a place that is no number is refused by name, and nothing is added or moved', () => {
  const { map, placed } = onMap();
  assert.throws(() => placed.place(newThing(), { lat: NaN, lon: 0 }), { name: 'TypeError', message: /\blat\b/ });
  assert.throws(() => placed.place(newThing(), { lat: 0, lon: '7' }), { name: 'TypeError', message: /\blon\b/ });
  assert.deepEqual(map.added, []);
  const object = newThing();
  const handle = placed.place(object, { lat: 1, lon: 5 });
  assert.throws(() => handle.moveTo({ lat: 1 }), { name: 'TypeError', message: /\blon\b/ });
  placed.settle();
  assert.deepEqual(object.at, [50, 40, -10]);
});

// ---------- Code run each frame ----------
test('frame calls run in the order added, with the frame time and the clock', () => {
  const calls = createFrameCalls();
  const said = [];
  calls.add((dt, t) => said.push(['a', dt, t]));
  const off = calls.add((dt, t) => said.push(['b', dt, t]));
  calls.run(0.016, 3);
  assert.deepEqual(said.splice(0), [['a', 0.016, 3], ['b', 0.016, 3]]);
  off();
  off();
  calls.run(0.02, 4);
  assert.deepEqual(said, [['a', 0.02, 4]]);
});

test('a frame call may remove itself or a later one, or add one, during a run', () => {
  const calls = createFrameCalls();
  const said = [];
  const offSelf = calls.add(() => {
    said.push('once');
    offSelf();
    offLater();
    calls.add(() => said.push('new'));
  });
  calls.add(() => said.push('next'));
  const offLater = calls.add(() => said.push('later'));
  calls.run(0, 0);
  assert.deepEqual(said.splice(0), ['once', 'next']);
  calls.run(0, 0);
  assert.deepEqual(said, ['next', 'new']);
});

test('the same function added twice runs twice, and each removal takes one away', () => {
  const calls = createFrameCalls();
  let n = 0;
  const count = () => n++;
  const off = calls.add(count);
  calls.add(count);
  calls.run(0, 0);
  assert.equal(n, 2);
  off();
  calls.run(0, 0);
  assert.equal(n, 3);
});

test('a frame call that throws is logged, and the next still runs', (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const calls = createFrameCalls();
  const said = [];
  const err = new Error('broken');
  calls.add(() => {
    throw err;
  });
  calls.add(() => said.push('next'));
  calls.run(0, 0);
  assert.deepEqual(said, ['next']);
  assert.equal(logged.mock.callCount(), 1);
  assert.ok(logged.mock.calls[0].arguments.includes(err));
});

test('a frame call that always throws is logged once and called every time, and so for each', (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const calls = createFrameCalls();
  let n = 0;
  const fail = () => {
    n += 1;
    throw new Error('broken');
  };
  calls.add(fail);
  for (let i = 0; i < 3; i++) calls.run(0, 0);
  assert.deepEqual([n, logged.mock.callCount()], [3, 1]);
  calls.add(fail);
  for (let i = 0; i < 3; i++) calls.run(0, 0);
  assert.deepEqual([n, logged.mock.callCount()], [9, 2]);
});

// ---------- In the Earth itself ----------
// createEarth needs a GPU, so its functions are lifted out and run on stand-ins (as in earthBoundary)
const earthCode = readFileSync(new URL('../src/earth/createEarth.js', import.meta.url), 'utf8');
const lifted = (name) => earthCode.match(new RegExp(`^( *)function ${name}\\([\\s\\S]*?^\\1}`, 'm'))[0];

test('ground.at tells what is at a point: loaded or not, height, water, climate and slope', () => {
  const at = ({ height = 5, lake = 0, river = 0, floe = false, loaded = true }) =>
    new Function(
      'groundInFull', 'sampleHeight', 'sampleMasks', 'sampleClimate', 'sampleSlopeDeg', 'seaIceUnder', 'isSeaCell', 'LAKE_ZONE_MASK',
      `const RIVER_WATER_MASK = ${earthCode.match(/const RIVER_WATER_MASK = ([\d.]+);/)[1]}; ${lifted('groundAt')}; return groundAt;`
    )(() => loaded, () => height, () => ({ lake, river }), () => null, () => 12, () => floe, isSeaCell, LAKE_ZONE_MASK)(1, 2);
  assert.deepEqual(at({}), { loaded: true, height: 5, water: null, climate: null, slopeDeg: 12 });
  assert.equal(at({ loaded: false }).loaded, false);
  assert.equal(at({ height: -1 }).water, 'sea');
  assert.equal(at({ height: -1, lake: 0.3 }).water, null); // a dry basin below sea level
  assert.equal(at({ lake: LAKE_ZONE_MASK }).water, 'lake');
  assert.equal(at({ height: -1, lake: 1 }).water, 'lake');
  assert.equal(at({ river: 0.43 }).water, 'river');
  assert.equal(at({ river: 0.42 }).water, null); // its bank
  assert.equal(at({ river: 0.9, floe: true }).water, null); // on the sea ice over a river's mouth
});

test('ground.at calls ground loaded only where it is there in full detail, not on the low-detail tiles around it', () => {
  const fullAt = (atlas) => {
    const make = new Function('atlas', 'tileAt', `
      const world = { meta: { worldSpan: 10 } }, atlasWin = { centerQi: 1, centerQj: 0 };
      const tileStream = { farRing: 3, sampleFarHeight: (x) => (x < 25 ? 7 : null) };
      ${lifted('groundKnown')}
      ${lifted('groundInFull')}
      return { groundKnown, groundInFull };`);
    return make(atlas, tileAt);
  };
  const { groundKnown, groundInFull } = fullAt({ meta: { worldSpan: 10 }, slots: new Map([['1,0', {}]]) });
  assert.deepEqual([10, 20, 30].map((x) => groundInFull(x, 0)), [true, false, false]);
  assert.equal(groundKnown(20, 0), true); // a low-detail tile: ground enough for vehicles
  const home = fullAt(null);
  assert.deepEqual([home.groundInFull(4, -4), home.groundInFull(6, 0)], [true, false]);
});

test("the river mark of ground.at is the explorer's own", () => {
  const [, mark] = earthCode.match(/const RIVER_WATER_MASK = ([\d.]+);/);
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const [, inWater] = main.match(/const inWater = .*m\.river > ([\d.]+)/);
  assert.equal(mark, inWater);
});

test("the Earth stands placed things where the explorer's feet would rest, and drops them when disposed of", () => {
  const [, setup] = earthCode.match(/const placed = createPlaced\((\{[\s\S]*?\})\);/);
  const terrain = { height: () => 6, lake: () => 0, lakeLevel: () => null, river: () => 0, seaMetresPerUnit: () => 20, ice: () => false };
  const { heightAt } = new Function('placedXZAt', 'footFloor', 'groundTerrain', 'scene', `return ${setup};`)(null, footFloor, terrain, null);
  assert.equal(heightAt(1, 2), 6);
  assert.match(lifted('dispose'), /placed\.clear\(\);/);
});

test('a placed thing past the end of the Mercator map is not on it, and on a polar map it is', () => {
  const [, limit] = earthCode.match(/^const MERCATOR_LIMIT_DEG = (.*);$/m);
  const on = (meta) =>
    new Function('world', 'frameOf', 'mercToLonLat', `const MERCATOR_LIMIT_DEG = ${limit}; ${lifted('worldXZAt')}; ${lifted('placedXZAt')}; return placedXZAt;`)(
      meta && { meta }, frameOf, mercToLonLat);
  const mercator = on({ earth: { gi: 41, gj: 5 } });
  for (const lat of [89, -89, 85.06]) assert.equal(mercator(lat, 10), null, `${lat}`);
  for (const lat of [60, -60, 85.05]) {
    assert.deepEqual(mercator(lat, 10), frameOf({ earth: { gi: 41, gj: 5 } }).toXZ(lat, 10));
    assert.ok(Number.isFinite(mercator(lat, 10).z), `${lat}`);
  }
  const polar = on({ earth: { polar: 'n', pi: 17, pj: 17 } });
  for (const lat of [89, 60]) assert.ok(Number.isFinite(polar(lat, 10).x), `${lat}`);
  assert.equal(polar(-89, 10), null);
  assert.equal(on(null)(60, 10), null); // no world yet
});

test('createEarth gives what a game asks of it, and has placed things found by placedXZAt', () => {
  const given = earthCode.match(/^  return \{[\s\S]*?^  \};/gm).at(-1);
  assert.match(given, /^    place: placed\.place,$/m);
  assert.match(given, /^    onFrame: frameCalls\.add,$/m);
  assert.match(given, /^    distanceMetres,$/m);
  assert.match(given, /^    ground: \{[\s\S]*?^      at: groundAt,$[\s\S]*?^    \},$/m);
  assert.match(earthCode, /const placed = createPlaced\(\{\s*positionAt: placedXZAt,/);
});

// ---------- Switches for optional scenery ----------
/** The part of the Earth that shows and hides scenery, made with the options given: its own signature, holders,
 *  settings and functions, on a stand-in ground. `tile()` has a tile's trees arrive. */
function sceneryOf(options = {}) {
  const [, signature] = earthCode.match(/export function createEarth\((\{.*\})\) \{/);
  const [holders] = earthCode.match(/const volcanoHolder = [\s\S]*?const closeTrees = .*;/);
  const [settings] = earthCode.match(/^  const state = \{[\s\S]*?^  \};/m);
  const [table] = earthCode.match(/^  const applySetting = \{[\s\S]*?^  \};/m);
  const names = ['sceneryHolder', 'allProps', 'showProps', 'showGrass', 'sizeNewProps', 'applyStyle', 'setOverhead', 'set'];
  const make = new Function('THREE', 'createVolcanoFx', 'createCloseTrees', 'WORLDS_BASE', `return (${signature}) => {
    const closeGround = () => null, scene = new THREE.Scene();
    const nothing = () => {}, none = () => [];
    const [applyVScale, updateSun, applySimple, syncFogDensity, updatePropsTransformAll, updatePropsTransform] = Array(6).fill(nothing);
    const [farMats, allRivers, allLakes] = [none, none, none];
    const iceScenery = { setLook: nothing }, seaIceScenery = iceScenery, terrainMat = null, waterMat = null;
    const tileDecor = new Map(), farDecor = new Map(), view = { overhead: false };
    const propsGroup = new THREE.Group(), grassObj = { mesh: new THREE.Group() };
    ${holders}
    ${settings}
    ${table}
    ${names.map(lifted).join('\n')}
    const tile = (decor = tileDecor) => {
      const props = new THREE.Group();
      sizeNewProps(props);
      decor.set(decor.size, { props });
      return props;
    };
    return { scene, state, set, setOverhead, applyStyle, showGrass, allProps, tile, farDecor, propsGroup, grass: grassObj.mesh, closeTrees, volcanoFx };
  };`)(THREE, createVolcanoFx, createCloseTrees, '');
  return make(options);
}

/** Is it drawn: itself and all it is in? */
function drawn(object) {
  for (let o = object; o; o = o.parent) if (!o.visible) return false;
  return true;
}

const volcano = (id) => ({ id, kind: 'stratovolcano', x: id, z: 0, y: 10, radiusM: 100 });
/** The smoke that is in the scene now. */
function smokeOf(scene) {
  let smoke = null;
  scene.traverse((o) => {
    if (o.isPoints) smoke ??= o;
  });
  return smoke;
}
const byTheTrees = { x: 0, z: 0, vScale: 1, isometric: false, topographic: false, height: 0 };

test('all scenery is shown unless an option or a switch says otherwise', () => {
  const { state, closeTrees, volcanoFx, scene, tile, grass, showGrass } = sceneryOf();
  assert.deepEqual([state.trees, state.grass, state.volcanoes], [true, true, true]);
  closeTrees.update(byTheTrees);
  volcanoFx.set([volcano(1)]);
  showGrass();
  for (const o of [closeTrees.group, smokeOf(scene), tile(), grass]) assert.equal(drawn(o), true);
});

test("the trees switch hides every tile's trees and the close trees, and shows them again", () => {
  const { set, allProps, tile, farDecor, closeTrees } = sceneryOf();
  tile();
  tile(farDecor);
  closeTrees.update(byTheTrees);
  set('trees', false);
  assert.deepEqual(allProps().map((g) => g.visible), [false, false, false]);
  assert.equal(drawn(closeTrees.group), false);
  closeTrees.update(byTheTrees); // which shows its own group, each frame
  assert.equal(drawn(closeTrees.group), false);
  set('trees', true);
  assert.deepEqual(allProps().map((g) => g.visible), [true, true, true]);
  assert.equal(drawn(closeTrees.group), true);
});

test('trees that arrive while they are switched off are hidden, and no change of style shows them', () => {
  const { set, tile, applyStyle } = sceneryOf();
  set('trees', false);
  const props = tile();
  assert.equal(props.visible, false);
  applyStyle(0);
  assert.equal(props.visible, false);
  set('trees', true);
  assert.equal(props.visible, true);
  // Every place that builds a tile's trees has them made ready so, and the finish of new tiles asks too
  for (const name of ['installWorld', 'rebuildTileDecor', 'dressFarTiles']) {
    assert.match(lifted(name), /buildWorldProps\([\s\S]*?sizeNewProps\((propsGroup|d\.props)\);\s*scene\.add\(\1\);/);
  }
  assert.match(lifted('showNewDecor'), /\bshowProps\(\);/);
});

test('trees switched on stay hidden in the topographic style', () => {
  const { set, tile } = sceneryOf();
  const props = tile();
  set('styleMode', 2);
  set('trees', false);
  set('trees', true);
  assert.equal(props.visible, false);
  assert.equal(tile().visible, false);
  set('styleMode', 0);
  assert.equal(props.visible, true);
});

test('grass switched off is not shown by the view or the style; switched on, it goes by them', () => {
  const { set, setOverhead, applyStyle, grass } = sceneryOf();
  set('grass', false);
  assert.equal(grass.visible, false);
  setOverhead(true);
  setOverhead(false);
  assert.equal(grass.visible, false);
  applyStyle(0);
  assert.equal(grass.visible, false);
  set('grass', true);
  assert.equal(grass.visible, true);
  setOverhead(true);
  assert.equal(grass.visible, false);
  set('grass', true);
  assert.equal(grass.visible, false);
  setOverhead(false);
  assert.equal(grass.visible, true);
  set('styleMode', 1);
  assert.equal(grass.visible, false);
});

test('the volcanoes switch hides their smoke, and that of volcanoes that come later', () => {
  const { set, scene, volcanoFx } = sceneryOf();
  volcanoFx.set([volcano(1)]);
  set('volcanoes', false);
  assert.equal(drawn(smokeOf(scene)), false);
  volcanoFx.set([volcano(1), volcano(2)]);
  assert.equal(drawn(smokeOf(scene)), false);
  set('volcanoes', true);
  assert.equal(drawn(smokeOf(scene)), true);
});

test('scenery left out by the options is hidden from the first', () => {
  const { state, scene, propsGroup, tile, showGrass, grass, closeTrees, volcanoFx, applyStyle } = sceneryOf({ trees: false, grass: false, volcanoes: false });
  assert.deepEqual([state.trees, state.grass, state.volcanoes], [false, false, false]);
  closeTrees.update(byTheTrees);
  volcanoFx.set([volcano(1)]);
  assert.equal(tile().visible, false);
  showGrass();
  assert.equal(grass.visible, false);
  applyStyle(0);
  for (const o of [propsGroup, grass, closeTrees.group, smokeOf(scene)]) assert.equal(drawn(o), false);
  assert.match(lifted('installWorld'), /scene\.add\(grassObj\.mesh\);\s*showGrass\(\);/);
});

test('a setting there is not is refused', () => {
  const { set, state } = sceneryOf();
  assert.throws(() => set('nope', true), /no setting nope/);
  assert.equal('nope' in state, false);
});

test('no trunk stops a walker while the trees are switched off', () => {
  const [code] = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8').match(/^function trunksHere\([\s\S]*?^}/m);
  const settings = { vScale: 1, trees: false };
  const trunksHere = new Function('player', 'settings', 'closeTrees', 'allProps', 'trunksNear', 'TRUNK_REACH', `${code}; return trunksHere;`)(
    { pos: { x: 0, y: 0, z: 0 } }, settings, { trunksNear: (...args) => args[5].push('close') }, () => [{ visible: true }], (...args) => args[6].push('tile'), 8);
  assert.deepEqual(trunksHere(), []);
  settings.trees = true;
  assert.deepEqual(trunksHere(), ['close', 'tile']);
});
