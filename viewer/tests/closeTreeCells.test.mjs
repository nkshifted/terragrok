import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CELL, cellItems, RING, ringShown } from '../src/closeTreeCells.js';
import { LOOK, LOOKS } from '../src/landLooks.js';
import { KINDS } from '../src/treeKinds.js';

/** Open flat ground of one look. */
const flat = (look, more = {}) => () => ({
  elevUnits: 12, look, inAmericas: false, metresPerUnit: 33, lake: 0, river: 0, young: false, ice: false, slopeDeg: 0, snowy: false, ...more,
});

/** The items of every cell within `reach` of the origin. */
function around(ground, reach = RING) {
  const items = [];
  const n = Math.ceil(reach / CELL);
  for (let ci = -n; ci < n; ci++) for (let cj = -n; cj < n; cj++) items.push(...cellItems(ci, cj, ground));
  return items.filter((p) => Math.hypot(p.x, p.z) < reach);
}
const isTree = (p) => p.fadeAt >= 250;

test('a cell gives the same items each time, whatever was asked before', () => {
  const ground = flat(LOOK.JUNGLE);
  const cells = [[0, 0], [3, -7], [-480, 912], [-1, 0]];
  const first = cells.map(([ci, cj]) => cellItems(ci, cj, ground));
  const again = [...cells].reverse().map(([ci, cj]) => cellItems(ci, cj, ground)).reverse();
  assert.deepEqual(again, first);
  assert.notDeepEqual(first[0].map((p) => p.scale), first[3].map((p) => p.scale));
});

test('what one place refuses moves nothing else', () => {
  const open = around(flat(LOOK.BROADLEAF), 60);
  const half = around((x, z) => (x < 0 ? null : flat(LOOK.BROADLEAF)(x, z)), 60);
  assert.deepEqual(half, open.filter((p) => p.x >= 0));
});

test('items lie inside their cell, on its ground, as large as in the scatter', () => {
  for (const [ci, cj] of [[0, 0], [-1, -1], [12, -30]]) {
    for (const p of cellItems(ci, cj, (x, z) => flat(LOOK.CONIFER, { elevUnits: 20 + x * 0.1 + z * 0.01 })())) {
      assert.ok(p.x >= ci * CELL && p.x < (ci + 1) * CELL && p.z >= cj * CELL && p.z < (cj + 1) * CELL);
      assert.equal(p.y, 20 + p.x * 0.1 + p.z * 0.01);
      assert.ok(p.scale >= 0.72 && p.scale <= 1.5);
      assert.ok(p.rotY >= 0 && p.rotY < 2 * Math.PI);
    }
  }
});

test('nothing grows off the map, on snow, or where no tree can stand', () => {
  assert.equal(around(() => null).length, 0);
  assert.equal(around(flat(0)).length, 0);
  for (const no of [{ snowy: true }, { ice: true }, { young: true }, { river: 0.5 }, { lake: 0.5 }, { slopeDeg: 30 }, { elevUnits: 0.5 / 33 }]) {
    assert.equal(around(flat(LOOK.JUNGLE, no)).length, 0, JSON.stringify(no));
  }
});

test('plants stand nearer the shore than trees', () => {
  const items = around(flat(LOOK.JUNGLE, { elevUnits: 3 / 33 }));
  assert.ok(items.length > 100);
  assert.ok(!items.some(isTree));
});

test('the trees of a wetland and mangroves stand at the water, those of every other look 5.5 m up', () => {
  LOOKS.forEach((look, code) => {
    if (!look?.trees.length) return;
    const trees = (m) => around(flat(code, { elevUnits: m / 33 })).filter(isTree).length;
    const shore = [LOOK.WETLAND, LOOK.MANGROVE].includes(code) ? 0.5 : 5.5;
    assert.equal(trees(shore - 0.05), 0, look.name);
    assert.ok(trees(shore + 0.05) > 0, look.name);
    assert.equal(trees(shore + 0.05), trees(400), look.name);
  });
});

test('reeds go down to the water with the marsh, other plants to a metre', () => {
  const plants = (look, m) => around(flat(look, { elevUnits: m / 33 })).filter((p) => !isTree(p)).length;
  assert.ok(plants(LOOK.WETLAND, 0.55) > 100);
  assert.equal(plants(LOOK.WETLAND, 0.45), 0);
  assert.equal(plants(LOOK.JUNGLE, 0.95), 0);
  assert.ok(plants(LOOK.JUNGLE, 1.05) > 100);
});

test('a forest is a forest and open land stays open', () => {
  const trees = (look) => around(flat(look), 100).filter(isTree).length;
  const jungle = trees(LOOK.JUNGLE);
  assert.ok(jungle >= 380 && jungle <= 560, `jungle ${jungle}`);
  const savanna = trees(LOOK.SAVANNA);
  assert.ok(savanna >= 10 && savanna <= 40, `savanna ${savanna}`);
  assert.equal(trees(LOOK.TUNDRA), 0);
  const plants = around(flat(LOOK.TUNDRA), 100);
  assert.ok(plants.length > 1100 && plants.every((p) => ['shrub', 'stone'].includes(p.kind)));
  const few = around(flat(LOOK.SAVANNA), 100).filter((p) => !isTree(p)).length;
  assert.ok(few > 250 && few < 330, `savanna plants ${few}`);
});

test('trees go between 250 and 480 units off, plants between 80 and 120', () => {
  LOOKS.forEach((look, code) => {
    if (!look) return;
    const [trees, plants] = [look.trees, look.plants].map((list) => list.map(([kind]) => kind));
    for (const p of around(flat(code))) {
      if (isTree(p)) assert.ok(p.fadeAt <= 480 && trees.includes(p.kind));
      else assert.ok(p.fadeAt >= 80 && p.fadeAt <= 120 && plants.includes(p.kind) && !KINDS[p.kind].tall);
    }
  });
});

test('cactus grows in the Americas only', () => {
  const kinds = (inAmericas) => new Set(around(flat(LOOK.DESERT, { inAmericas }), 1000).filter(isTree).map((p) => p.kind));
  assert.deepEqual([...kinds(true)].sort(), ['cactus', 'scrub']);
  assert.deepEqual([...kinds(false)], ['scrub']);
});

test('the ring is drawn at every height from which a tree of it is seen, and never in the map views', () => {
  const at = (height, more) => ringShown({ isometric: false, topographic: false, height, ...more });
  for (const height of [0, 40, 80, 300, RING]) assert.equal(at(height), true);
  assert.equal(at(700), false);
  assert.equal(at(0, { isometric: true }), false);
  assert.equal(at(0, { topographic: true }), false);
});

test('cold rock grows stones only, and the same ones: no tree, and no other plant', () => {
  for (const look of [LOOK.TUNDRA, LOOK.MOUNTAIN, LOOK.CONIFER]) {
    const open = around(flat(look), 60);
    const rock = around(flat(look, { coldRock: true }), 60);
    assert.deepEqual(rock, open.filter((p) => p.kind === 'stone'), LOOKS[look].name);
    assert.ok(open.some((p) => p.kind !== 'stone'));
  }
  assert.ok(around(flat(LOOK.TUNDRA, { coldRock: true }), 60).length > 10);
});

test('mangroves: stilts in the shallows and on the bank, tall ones inland, nipa palms where they are native', () => {
  // A channel 40 units wide between two banks
  const wetAt = (x) => x > 0 && x < 40;
  const shore = (nipa, look = LOOK.MANGROVE) => (x) => ({ ...flat(look)(), elevUnits: wetAt(x) ? -0.4 : 0.15, wetAt, nipa });
  for (const nipa of [true, false]) {
    const trees = around(shore(nipa), 300).filter(isTree);
    const [water, land] = [trees.filter((p) => wetAt(p.x)), trees.filter((p) => !wetAt(p.x))];
    assert.ok(water.length > 40 && water.every((p) => (p.x <= 7 || p.x >= 33) && p.kind !== 'mangroveTall'));
    const inland = land.filter((p) => p.x < -6 || p.x > 46);
    assert.ok(inland.length > 1000 && inland.every((p) => p.kind === 'mangroveTall'));
    const bank = new Set(land.filter((p) => p.x > -4 && p.x < 44).map((p) => p.kind));
    assert.deepEqual([...bank].sort(), nipa ? ['mangrove', 'mangroveTall', 'nipa'] : ['mangrove', 'mangroveTall']);
    assert.equal(water.some((p) => p.kind === 'nipa'), nipa);
  }
  // Nothing else grows in the water, trees or plants
  assert.ok(!around(shore(true), 100).some((p) => !isTree(p) && wetAt(p.x)));
  assert.ok(!around(shore(true, LOOK.WETLAND), 100).some((p) => wetAt(p.x)));
});
