import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { createCloseTrees } from '../src/closeTrees.js';
import { CELL, RING } from '../src/closeTreeCells.js';
import { LOOK } from '../src/landLooks.js';
import { aimTrees, KINDS, kindGeometry, treeDepthMaterial, treeMaterial } from '../src/treeKinds.js';
import { canGrow } from '../src/treeRules.js';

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
  const update = (more = {}) => trees.update({ x: 0, z: 0, vScale: 1, isometric: false, topographic: false, height: 0, ...more });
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

test('a frame that fills the buffers makes no cells, and while there are cells to make they are filled ten times a second', () => {
  const { at, trees, update } = ring({ cost: 0.01 });
  let fills = 0;
  let was = '';
  for (let i = 0; i < 60; i++) {
    const n = at.asked.length;
    update();
    at.ms += 16;
    const now = trees.group.children.map((mesh) => mesh.count).join();
    if (now !== was) {
      fills++;
      assert.equal(at.asked.length, n, `update ${i}`);
    }
    was = now;
  }
  assert.ok(fills >= 7 && fills <= 11, `${fills}`);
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
  for (let i = 0; i < 8; i++) update({}, (at.ms += 16));
  const during = heights(trees);
  assert.equal(during.length, before.length);
  const raised = during.filter((y) => y > 15).length;
  assert.ok(raised > 0 && raised < during.length);
  settle();
  assert.ok(heights(trees).every((y) => y > 15));
});

test('an update stops making cells when their time is up, and the nearest come first', () => {
  const { at, update } = ring({ cost: 0.05 });
  const far = []; // how far off the cells made in each update are, from the explorer's
  const corner = (w) => Math.floor(w / CELL) * CELL;
  let idle = 0;
  for (let i = 0; i < 9000; i++) {
    const [t0, n] = [at.ms, at.asked.length];
    update();
    assert.ok(at.ms - t0 <= 4, `${at.ms - t0} ms`);
    at.ms += 16;
    if (at.asked.length === n) {
      if (at.asked.length && ++idle > 1) break; // the first idle one of two fills the buffers
      continue;
    }
    idle = 0;
    far.push(at.asked.slice(n).map(([x, z]) => Math.hypot(corner(x), corner(z))));
  }
  assert.ok(far.length > 20);
  const all = far.flat();
  for (let i = 1; i < all.length; i++) assert.ok(all[i] > all[i - 1] - 1e-6, `${all[i - 1]} then ${all[i]}`);
  assert.ok(all.at(-1) > RING);
});

test('hidden, it does no work', () => {
  const { at, trees, update, settle } = ring();
  update({ isometric: true });
  assert.equal(at.asked.length, 0);
  assert.equal(trees.group.visible, false);
  settle();
  assert.equal(trees.group.visible, true);
  const asked = at.asked.length;
  update({ topographic: true, x: 900 });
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

/** A ring with all its cells, and how far it has grown: go(ms, how) runs frames of 10 ms. */
function growing() {
  const made = ring();
  const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' };
  treeMaterial().onBeforeCompile(shader);
  const go = (ms, more) => {
    for (let i = 0; i < ms / 10; i++) {
      made.at.ms += 10;
      made.update(more);
    }
  };
  made.settle();
  return { ...made, go, grown: () => shader.uniforms.uGrown.value };
}
const about = (got, want) => assert.ok(Math.abs(got - want) < 0.03, `${got}, not ${want}`);

test('the ring grows in over half a second each time it is shown, and a change of view hides it at once', () => {
  const { trees, update, go, grown } = growing();
  about(grown(), 0);
  go(250);
  about(grown(), 0.5);
  go(260);
  assert.equal(grown(), 1);
  trees.refresh();
  update();
  assert.equal(grown(), 1);
  for (const hidden of [{ isometric: true }, { topographic: true }]) {
    update(hidden);
    assert.equal(trees.group.visible, false);
    go(1000, hidden);
    go(10);
    assert.equal(trees.group.visible, true);
    about(grown(), 0);
    go(510);
    assert.equal(grown(), 1);
  }
  trees.clear();
  update();
  assert.equal(grown(), 0);
});

test('a long frame does not make it jump', () => {
  const { at, update, grown } = growing();
  at.ms += 400;
  update();
  assert.ok(grown() <= 0.1);
});

test('a glider over hills never changes the size of the ring', () => {
  const { trees, go, grown } = growing();
  go(600);
  for (let i = 0; i < 400; i++) {
    go(10, { height: 200 + 199 * Math.sin(i / 9) });
    assert.equal(grown(), 1);
    assert.equal(trees.group.visible, true);
  }
});

test('far up, where every tree has faded, the ring goes in half a second and is idle', () => {
  const { at, trees, go, grown } = growing();
  go(600);
  go(250, { height: 700 });
  about(grown(), 0.5);
  go(260, { height: 700 });
  assert.equal(trees.group.visible, false);
  const asked = at.asked.length;
  go(100, { height: 700, x: 700 });
  assert.equal(at.asked.length, asked);
  go(600, { height: 400, x: 700 });
  assert.equal(grown(), 1);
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
  assert.ok(lines.length > 1000 && lines.length < 2000, `${lines.length}`);
  assert.ok(lines.every((p) => Math.hypot(p[13], p[15]) < 135));
});

test('the trunks near a place are those of the trees drawn there, not of plants', () => {
  const { trees, update, settle } = ring();
  settle();
  const near = (y, vScale = 1) => {
    const out = [];
    trees.trunksNear(12, -7, 30, y, vScale, out);
    return out;
  };
  const got = near(12);
  const want = trees.group.children.filter((mesh) => KINDS[mesh.name].tall).flatMap((mesh) =>
    Array.from({ length: mesh.count }, (_, i) => {
      const m = mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16);
      return { x: m[12], z: m[14], r: KINDS[mesh.name].trunk * m[5] };
    })).filter((t) => Math.hypot(t.x - 12, t.z + 7) < 30);
  assert.ok(want.length > 20);
  for (const t of want) assert.ok(got.some((g) => Math.abs(g.x - t.x) < 1e-3 && Math.abs(g.z - t.z) < 1e-3 && Math.abs(g.r - t.r) < 1e-3));
  assert.equal(near(12 + 60).length, 0, 'over their tops');
  assert.equal(near(24 + 60, 2).length, 0);
  assert.equal(near(24, 2).length, got.length);
  update({ topographic: true });
  assert.equal(near(12).length, 0, 'none is drawn');
});

test('the buffers double when they are full', () => {
  const { trees, settle } = ring();
  settle();
  const mesh = trees.group.children[0];
  assert.equal(mesh.instanceMatrix.count, 6000);
  const small = createCloseTrees(new THREE.Scene(), () => FLAT, () => 0, 100);
  for (let i = 0; i < 3; i++) small.update({ x: 0, z: 0, vScale: 1, isometric: false, topographic: false, height: 0 });
  assert.equal(drawn(small).length, drawn(trees).length);
  assert.deepEqual(drawn(small), drawn(trees));
  for (const { count, instanceMatrix, instanceColor, geometry } of small.group.children) {
    assert.ok(count <= instanceMatrix.count && [100, 200, 400, 800, 1600, 3200, 6400].includes(instanceMatrix.count));
    assert.equal(instanceColor.count, instanceMatrix.count);
    assert.equal(geometry.attributes.aFade.count, instanceMatrix.count);
  }
});

test('growing frees the old buffers on the graphics card, and never the shared corners', () => {
  const small = createCloseTrees(new THREE.Scene(), () => FLAT, () => 0, 100);
  const update = (x) => small.update({ x, z: 0, vScale: 1, isometric: false, topographic: false, height: 0 });
  // Watch each kind's first shape as the renderer does, by its dispose event
  const freed = [];
  const { add } = small.group;
  small.group.add = (mesh) => {
    const { geometry } = mesh;
    geometry.addEventListener('dispose', () => freed.push([geometry.index, Object.keys(geometry.attributes), geometry.attributes.aFade?.count]));
    return add.call(small.group, mesh);
  };
  for (let i = 0; i < 3; i++) update(0);
  assert.ok(freed.length >= 3);
  for (const one of freed) assert.deepEqual(one, [null, ['aFade'], 100]);
});

// main.js and createEarth.js need a page and a GPU, so their source is read instead (as in mainIce.test.mjs)
const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const earth = readFileSync(new URL('../src/earth/createEarth.js', import.meta.url), 'utf8');
const source = (name) => {
  const pattern = new RegExp(`^( *)function ${name}\\([\\s\\S]*?^\\1}`, 'm');
  const [found] = earth.match(pattern) ?? main.match(pattern) ?? [];
  assert.ok(found, `neither createEarth.js nor main.js has a function ${name}`);
  return found;
};

test('the page makes the ring again with the ground, and drops it with the world', () => {
  assert.match(source('rebuildChart'), /closeTrees\.refresh\(\);/);
  assert.match(source('installWorld'), /disposeWorldScene\(\);/);
  for (const name of ['disposeWorldScene', 'swapWorld', 'teleportTo']) assert.match(source(name), /closeTrees\.clear\(\);/, name);
  assert.match(source('drawMinimap'), /closeTrees\.group\.visible = false;/);
  assert.match(source('animate'), /if \(earth\.world\) closeTrees\.update\(\{/);
});

/** The Earth's closeGround on made-up ground. */
function closeGround(over = {}) {
  const asked = [];
  const given = {
    atlas: null,
    world: { meta: { worldSpan: 4800, maxElev: 100 } },
    state: { vScale: 2 },
    terrainMat: { uniforms: { uSnowShiftC: { value: 0 } } },
    LOOKS: { 1: { trees: [1], plants: [] }, 3: { trees: [1], treesAmericas: [1], plants: [] }, 5: { trees: [], plants: [] } },
    LOW_SHORE_M: 0.5,
    landMetresPerUnit: () => 33,
    canGrow: () => true,
    sampleMasks: () => ({ river: 0, lake: 0, moisture: 0.5 }),
    sampleBed: () => 40,
    sampleLook: () => 1,
    onYoungGround: () => false,
    snowyAt: () => false,
    coldRockAt: () => false,
    sampleClimate: () => ({ tempC: 20, season: 0, alpha: 255 }),
    sampleIceCode: () => 1,
    isMountainIce: () => false,
    sampleSlopeDeg: () => 45,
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
  assert.equal(g.coldRock, false);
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

test("the page's ground goes down to the lowest shore of a look", () => {
  const at = (m) => closeGround({ canGrow, sampleBed: () => (2 * m) / 33, sampleSlopeDeg: () => 0 }).ask(0, 0);
  assert.ok(at(0.51));
  assert.equal(at(0.49), null);
});

test('the readout and the close trees ask one place whether snow lies', () => {
  assert.equal((earth + main).match(/\bisSnowy\(/g).length, 1);
  assert.match(source('snowyAt'), /\bisSnowy\(/);
  for (const name of ['closeGround', 'updateTelemetry']) assert.match(source(name), /\bsnowyAt\(/);
});

test('one on foot walks round the trunks of the trees that are drawn', () => {
  const footStep = new Function('player', 'settings', 'earth', 'walkPast', 'trunksHere', 'stopsAtBerg', 'stopsAtWall', 'resolveWalk', `${source('footStep')}; return footStep;`)(
    { pos: { x: 1, y: 2, z: 3 } }, { vScale: 4 }, { atlas: null },
    (x, z, nx, nz, trunks) => (assert.deepEqual([x, z, nx, nz, trunks], [1, 3, 5, 6, ['oak']]), { x: 2, z: 4 }),
    () => ['oak'], () => false, () => false, (x, z, nx, nz) => ({ x: nx, z: nz, blocked: false }));
  assert.deepEqual(footStep(5, 6), { x: 2, z: 4, blocked: false });
  const asked = [];
  const groups = [{ visible: true, id: 'shown' }, { visible: false, id: 'hidden' }];
  const trunksHere = new Function('player', 'settings', 'closeTrees', 'allProps', 'trunksNear', 'TRUNK_REACH', `${source('trunksHere')}; return trunksHere;`)(
    { pos: { x: 1, y: 2, z: 3 } }, { vScale: 4, trees: true },
    { trunksNear: (...args) => (asked.push(['ring', ...args.slice(0, 5)]), args[5].push('a')) },
    () => groups, (g, ...args) => (asked.push([g.id, ...args.slice(0, 5)]), args[5].push('b')), 8);
  assert.deepEqual(trunksHere(), ['a', 'b']);
  assert.deepEqual(asked, [['ring', 1, 3, 8, 2, 4], ['shown', 1, 3, 8, 2, 4]]);
});
