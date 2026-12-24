import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOOKS } from '../src/landLooks.js';
import { clumpGeometry, KINDS, kindGeometry, treeMaterial } from '../src/treeKinds.js';

const TABLE = {
  // height, triangles at most, tall
  pine: [8, 110, true],
  broadleaf: [6, 110, true],
  jungleTall: [17, 70, true],
  palm: [8, 60, true],
  acacia: [7, 70, true],
  olive: [5, 70, true],
  cypress: [9, 40, true],
  spruce: [10, 70, true],
  birch: [8, 70, true],
  giant: [32, 90, true],
  cactus: [4.5, 70, true],
  scrub: [1, 40, false],
  shrub: [0.6, 40, false],
  fern: [0.8, 40, false],
  bigLeaf: [1.6, 40, false],
  stone: [0.5, 40, false],
};

const triangles = (g) => g.index.count / 3;
const near = (got, want, what) => assert.ok(Math.abs(got - want) <= want * 0.1 + 1e-6, `${what}: ${got}, not ${want}`);

test('each kind has its height, stands on the ground and keeps to its triangles', () => {
  assert.deepEqual(Object.keys(KINDS).sort(), Object.keys(TABLE).sort());
  for (const [kind, [height, most, tall]] of Object.entries(TABLE)) {
    const g = kindGeometry(kind);
    g.computeBoundingBox();
    const { min, max } = g.boundingBox;
    assert.equal(KINDS[kind].height, height);
    assert.equal(KINDS[kind].tall, tall);
    near(max.y - min.y, height, `${kind}, height`);
    assert.ok(min.y <= 1e-6 && min.y >= -0.1, `${kind}, foot at ${min.y}`);
    assert.ok(triangles(g) <= most, `${kind}, ${triangles(g)} triangles`);
    const p = g.attributes.position;
    const reach = Math.max(...Array.from({ length: p.count }, (_, i) => Math.hypot(p.getX(i), p.getZ(i))));
    near(reach, KINDS[kind].reach, `${kind}, reach`);
    assert.equal(g.attributes.color.count, p.count);
  }
});

/** How many separate trees a shape holds: its unjoined parts that go below the ground. */
function stems(g) {
  const to = Array.from({ length: g.attributes.position.count }, (_, i) => i);
  const root = (i) => (to[i] === i ? i : (to[i] = root(to[i])));
  for (let i = 0; i < g.index.count; i += 3) {
    to[root(g.index.getX(i))] = root(g.index.getX(i + 1));
    to[root(g.index.getX(i + 1))] = root(g.index.getX(i + 2));
  }
  return new Set(to.map((_, i) => i).filter((i) => g.attributes.position.getY(i) < -1).map(root)).size;
}

test('each tree of a dense look has a clump of three to five; the others have none', () => {
  const dense = new Set(LOOKS.filter((l) => l?.dense).flatMap((l) => l.trees.map(([kind]) => kind)));
  for (const kind of Object.keys(KINDS)) {
    const g = clumpGeometry(kind);
    if (!dense.has(kind)) {
      assert.equal(g, null, kind);
      continue;
    }
    assert.ok(triangles(g) <= 110, `${kind}, ${triangles(g)} triangles`);
    assert.ok(stems(g) >= 3 && stems(g) <= 5, `${kind}, ${stems(g)} trees`);
  }
});

test('shapes and material are made once', () => {
  assert.equal(kindGeometry('spruce'), kindGeometry('spruce'));
  assert.equal(clumpGeometry('spruce'), clumpGeometry('spruce'));
  assert.equal(treeMaterial(), treeMaterial());
  assert.ok(treeMaterial().vertexColors && treeMaterial().flatShading);
});

test('every kind that a look names has a shape', () => {
  for (const look of LOOKS.filter(Boolean)) {
    for (const [kind] of [...look.trees, ...(look.treesAmericas ?? []), ...look.plants]) assert.ok(KINDS[kind], kind);
  }
});

test("every corner of a tree carries its crown's radius, single or in a clump, and a low plant's 0", () => {
  for (const [kind, { reach, tall }] of Object.entries(KINDS)) {
    for (const g of [kindGeometry(kind), clumpGeometry(kind)].filter(Boolean)) {
      const a = g.attributes.aReach;
      assert.ok(a, `${kind} has no aReach`);
      assert.equal(a.itemSize, 1);
      assert.equal(a.count, g.attributes.position.count);
      assert.ok(a.array.every((v) => v === Math.fround(tall ? reach : 0)), kind);
    }
  }
});
