import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createCloseTrees } from '../src/closeTrees.js';
import { CELL, RING } from '../src/closeTreeCells.js';
import { LOOK } from '../src/landLooks.js';
import { aimTrees, KINDS, kindGeometry, treeDepthMaterial, treeMaterial } from '../src/treeKinds.js';

const FLAT = { elevUnits: 12, look: LOOK.JUNGLE, inAmericas: false, metresPerUnit: 33, lake: 0, river: 0, young: false, ice: false, slopeDeg: 0, snowy: false, moisture: 0.7, hNorm: 0.1 };

/** A ring over flat jungle, with a clock that moves `cost` ms each time the ground is asked. */
function ring({ cost = 0, look = LOOK.JUNGLE } = {}) {
  const at = { ms: 0, asked: [], up: 0 };
  const scene = new THREE.Scene();
  const ground = (x, z) => {
    at.ms += cost;
    at.asked.push([x, z]);
    return { ...FLAT, look, elevUnits: FLAT.elevUnits + at.up };
  };
  const trees = createCloseTrees(scene, ground, () => at.ms);
  const update = (more = {}) => trees.update({ x: 0, z: 0, vScale: 1, show: true, ...more });
  const settle = (more) => {
    for (let n = -1; n !== at.asked.length; ) {
      n = at.asked.length;
      update(more);
      update(more);
    }
  };
  return { at, scene, trees, update, settle };
}

/** What is drawn, as text, sorted. */
function drawn({ group }) {
  const out = [];
  for (const mesh of group.children) {
    const fade = mesh.geometry.attributes.aFade;
    for (let i = 0; i < mesh.count; i++) {
      const m = mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16);
      const c = mesh.instanceColor.array.slice(i * 3, i * 3 + 3);
      out.push([mesh.name, ...m, ...c, fade.array[i]].join(' '));
    }
  }
  return out.sort();
}
const heights = (trees) => drawn(trees).map((line) => Number(line.split(' ')[14]));

test('walking 500 units away and back finds the same trees', () => {
  const { trees, settle } = ring();
  settle();
  const first = drawn(trees);
  assert.ok(first.length > 1000);
  for (let x = 5; x <= 500; x += 5) settle({ x });
  assert.notDeepEqual(drawn(trees), first);
  for (let x = 495; x >= 0; x -= 5) settle({ x });
  assert.deepEqual(drawn(trees), first);
});

test('every tree that is not wholly faded is there, wherever in its cell the explorer stands', () => {
  const { trees, settle } = ring();
  const places = (x, z) => {
    settle({ x, z });
    return new Set(drawn(trees).filter((line) => {
      const p = line.split(' ').map(Number);
      return Math.hypot(p[13] - x, p[15] - z) < p[20];
    }));
  };
  const corner = places(1e-9, 1e-9);
  const next = places(-1e-9, -1e-9); // another cell, the same place
  assert.deepEqual([...next].sort(), [...corner].sort());
});

test('clear leaves nothing at once', () => {
  const { trees, settle } = ring();
  settle();
  trees.clear();
  assert.equal(drawn(trees).length, 0);
  settle();
  assert.ok(drawn(trees).length > 1000);
});

test('refresh keeps the old trees until each cell is made again, and rests in the frame it is called', () => {
  const { at, trees, update, settle } = ring({ cost: 0.05 });
  settle();
  const before = heights(trees);
  at.up = 5;
  trees.refresh();
  const asked = at.asked.length;
  update();
  assert.equal(at.asked.length, asked);
  update();
  const during = heights(trees);
  assert.equal(during.length, before.length);
  const raised = during.filter((y) => y > 15).length;
  assert.ok(raised > 0 && raised < during.length);
  settle();
  assert.ok(heights(trees).every((y) => y > 15));
});

test('an update takes 4 ms at most, and the nearest cells come first', () => {
  const { at, update } = ring({ cost: 0.05 });
  const far = []; // how far off the cells made in each update are, from the explorer's
  const corner = (w) => Math.floor(w / CELL) * CELL;
  for (let i = 0; i < 400; i++) {
    const [t0, n] = [at.ms, at.asked.length];
    update();
    assert.ok(at.ms - t0 <= 4, `${at.ms - t0} ms`);
    if (at.asked.length === n) break;
    far.push(at.asked.slice(n).map(([x, z]) => Math.hypot(corner(x), corner(z))));
  }
  assert.ok(far.length > 20);
  const all = far.flat();
  for (let i = 1; i < all.length; i++) assert.ok(all[i] > all[i - 1] - 1e-6, `${all[i - 1]} then ${all[i]}`);
  assert.ok(all.at(-1) > RING);
});

test('hidden, it does no work', () => {
  const { at, trees, update, settle } = ring();
  update({ show: false });
  assert.equal(at.asked.length, 0);
  assert.equal(trees.group.visible, false);
  settle();
  assert.equal(trees.group.visible, true);
  const asked = at.asked.length;
  update({ show: false, x: 900 });
  assert.equal(trees.group.visible, false);
  assert.equal(at.asked.length, asked);
});

test('a new vertical scale moves all without asking the ground again', () => {
  const { at, trees, update, settle } = ring();
  settle();
  const asked = at.asked.length;
  const before = heights(trees);
  update({ vScale: 2 });
  assert.equal(at.asked.length, asked);
  const after = heights(trees);
  assert.equal(after.length, before.length);
  assert.ok(Math.min(...before) > 11 && Math.min(...after) > 23);
});

test('the ring grows in over half a second each time it is shown', () => {
  const { at, trees, update, settle } = ring();
  const shader = { uniforms: {}, vertexShader: '' };
  treeMaterial().onBeforeCompile(shader);
  const grown = () => shader.uniforms.uGrown.value;
  settle();
  assert.equal(grown(), 0);
  at.ms += 250;
  update();
  assert.ok(grown() > 0.3 && grown() < 0.7);
  at.ms += 300;
  update();
  assert.equal(grown(), 1);
  trees.refresh();
  update();
  assert.equal(grown(), 1);
  update({ show: false });
  update();
  assert.equal(grown(), 0);
  at.ms += 600;
  update();
  trees.clear();
  update();
  assert.equal(grown(), 0);
});

test('one mesh a kind, never culled, on shapes of its own that share the corners', () => {
  const { trees, settle } = ring();
  settle();
  const names = trees.group.children.map((mesh) => mesh.name);
  assert.deepEqual([...names].sort(), ['bigLeaf', 'broadleaf', 'jungleTall', 'palm']);
  for (const mesh of trees.group.children) {
    const { tall } = KINDS[mesh.name];
    const shared = kindGeometry(mesh.name);
    assert.equal(mesh.material, treeMaterial());
    assert.equal(mesh.customDepthMaterial, treeDepthMaterial());
    assert.equal(mesh.castShadow, tall);
    assert.equal(mesh.receiveShadow, true);
    assert.equal(mesh.frustumCulled, false);
    assert.notEqual(mesh.geometry, shared);
    assert.equal(shared.attributes.aFade, undefined);
    for (const [name, attribute] of Object.entries(shared.attributes)) assert.equal(mesh.geometry.attributes[name], attribute);
    assert.equal(mesh.geometry.index, shared.index);
  }
});

test('plants further than they are seen are not drawn', () => {
  const { trees, settle } = ring({ look: LOOK.TUNDRA });
  settle();
  const lines = drawn(trees).map((line) => line.split(' ').map(Number));
  assert.ok(lines.length > 300 && lines.length < 1000, `${lines.length}`);
  assert.ok(lines.every((p) => Math.hypot(p[13], p[15]) < 90));
});

test('the buffers double when they are full', () => {
  const { trees, settle } = ring();
  settle();
  const mesh = trees.group.children[0];
  assert.equal(mesh.instanceMatrix.count, 3000);
  const small = createCloseTrees(new THREE.Scene(), () => FLAT, () => 0, 100);
  for (let i = 0; i < 3; i++) small.update({ x: 0, z: 0, vScale: 1, show: true });
  assert.equal(drawn(small).length, drawn(trees).length);
  assert.deepEqual(drawn(small), drawn(trees));
  for (const { count, instanceMatrix, instanceColor, geometry } of small.group.children) {
    assert.ok(count <= instanceMatrix.count && [100, 200, 400, 800, 1600].includes(instanceMatrix.count));
    assert.equal(instanceColor.count, instanceMatrix.count);
    assert.equal(geometry.attributes.aFade.count, instanceMatrix.count);
  }
});

// main.js needs a page and a GPU, so its source is read instead (as in mainIce.test.mjs)
const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const source = (name) => {
  const [found] = main.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm')) ?? [];
  assert.ok(found, `main.js has no function ${name}`);
  return found;
};

test('the page makes the ring again with the ground, and drops it with the world', () => {
  assert.match(source('rebuildChart'), /closeTrees\.refresh\(\);/);
  assert.match(source('installWorld'), /disposeWorldScene\(\);/);
  for (const name of ['disposeWorldScene', 'swapWorld', 'teleportTo']) assert.match(source(name), /closeTrees\.clear\(\);/, name);
  assert.match(source('drawMinimap'), /closeTrees\.group\.visible = false;/);
  assert.match(source('animate'), /closeTrees\.update\(\{/);
});

/** main.js's closeGround on made-up ground. */
function closeGround(over = {}) {
  const asked = [];
  const given = {
    atlas: null,
    world: { meta: { worldSpan: 4800, maxElev: 100 } },
    state: { vScale: 2 },
    terrainMat: { uniforms: { uSnowShiftC: { value: 0 } } },
    LOOKS: { 1: { trees: [1], plants: [] }, 3: { trees: [1], treesAmericas: [1], plants: [] }, 5: { trees: [], plants: [] } },
    PLANT_SHORE_M: 1,
    landMetresPerUnit: () => 33,
    canGrow: () => true,
    sampleMasks: () => ({ river: 0, lake: 0, moisture: 0.5 }),
    sampleHeight: () => 40,
    sampleLook: () => 1,
    onYoungGround: () => false,
    sampleClimate: () => ({ tempC: 20, season: 0, alpha: 255 }),
    sampleIceCode: () => 1,
    isMountainIce: () => false,
    sampleSlopeDeg: () => 45,
    fbm3: () => 0.5,
    isEarthIce: () => true,
    iceCoverFromAlpha: () => null,
    isSnowy: () => false,
    inAmericas: () => true,
    THREE,
    ...over,
  };
  for (const [name, fn] of Object.entries(given)) {
    if (typeof fn === 'function' && name !== 'THREE') given[name] = (...args) => (asked.push(name), fn(...args));
  }
  const make = new Function(...Object.keys(given), `const closeGroundHere = {}; ${source('closeGround')}; return closeGround;`);
  return { ask: make(...Object.values(given)), asked };
}

test("the page's ground is unscaled, and asked once for each thing", () => {
  const { ask, asked } = closeGround();
  const g = ask(10, 20);
  assert.equal(g.elevUnits, 20);
  assert.equal(g.look, 1);
  assert.ok(Math.abs(g.slopeDeg - 26.565) < 0.01);
  assert.equal(g.snowy, false);
  assert.equal(g.inAmericas, false); // only asked where it matters
  assert.equal(new Set(asked).size, asked.length);
  assert.equal(closeGround({ sampleLook: () => 3 }).ask(0, 0).inAmericas, true);
});

test("the page's ground is null where nothing is mapped or grows, the cheap reasons first", () => {
  const water = closeGround({ canGrow: () => false });
  assert.equal(water.ask(0, 0), null);
  assert.ok(!water.asked.includes('sampleLook'));
  for (const look of [0, 5]) {
    const bare = closeGround({ sampleLook: () => look });
    assert.equal(bare.ask(0, 0), null);
    assert.ok(!bare.asked.includes('sampleSlopeDeg') && !bare.asked.includes('sampleClimate'));
  }
  assert.equal(closeGround({ sampleClimate: () => null }).ask(0, 0), null);
  assert.equal(closeGround({ world: null }).ask(0, 0), null);
  assert.equal(closeGround().ask(2401, 0), null); // past the edge of a world of one tile
  assert.ok(closeGround({ atlas: {} }).ask(2401, 0));
});
