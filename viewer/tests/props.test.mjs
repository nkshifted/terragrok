import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneCellIce } from '../src/iceLayer.js';
import { LOOK, LOOKS, lookShift, oneCellLook } from '../src/landLooks.js';
import { buildWorldProps, trunksNear, updatePropsTransform } from '../src/props.js';
import { clumpGeometry, KINDS, kindGeometry, treeDepthMaterial } from '../src/treeKinds.js';
import { landMetresPerUnit } from '../src/zones.js';

// A flat, warm, wet tile; `landCols` of its columns are land at `landH` world units, the rest sea.
function tile({ landCols = 64, landH = 20, earth = null } = {}) {
  const n = 64;
  const heights = new Float32Array(n * n);
  const masks = new Uint8Array(n * n * 4);
  const climate = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      heights[i] = x < landCols ? landH : -5;
      masks[i * 4 + 3] = 230; // moisture
      climate[i * 4] = Math.round(((24 + 16) / 48) * 255); // 24 C in [-16, 32]
      climate[i * 4 + 1] = 255; // 1800 mm
      climate[i * 4 + 3] = 255; // no BedMachine ice sheet
    }
  const meta = { size: n, worldSpan: 4800, maxElev: 100, hasClimate: true, climateSize: n, tempRange: [-16, 32], precipRange: [0, 1800], ...(earth ? { earth } : {}) };
  return { meta, heights, masks, climate };
}

const meshesOf = (group) => Object.values(group.userData.treeMeshes).flat();

function treeCount(group) {
  const items = Object.values(group.userData.trees).flat().length;
  const drawn = meshesOf(group).reduce((sum, m) => sum + m.count, 0);
  assert.equal(drawn, items, 'every tree is drawn once');
  return items;
}

test('a tile with a quarter of its land suited to trees gets about a quarter of the trees', () => {
  const full = treeCount(buildWorldProps(tile(), 1));
  const quarter = treeCount(buildWorldProps(tile({ landCols: 16 }), 1));
  assert.ok(full > 5000, `a lush tile is wooded (${full})`);
  const ratio = quarter / full;
  assert.ok(ratio > 0.18 && ratio < 0.32, `trees follow the land, not a fixed count (ratio ${ratio.toFixed(2)})`);
});

test('the shore line is real metres: low Earth land grows trees, a beach does not', () => {
  const earth = { vScale: 0.03 };
  // 1 world unit on the map is 33 m: lowland, well above a beach
  assert.ok(treeCount(buildWorldProps(tile({ landH: 1, earth }), 1)) > 5000);
  // 0.1 world unit is 3.3 m: a beach
  assert.equal(treeCount(buildWorldProps(tile({ landH: 0.1, earth }), 1)), 0);
  // A generated world is drawn 1:1: 3 m is a beach there too
  assert.equal(treeCount(buildWorldProps(tile({ landH: 3 }), 1)), 0);
});

test('landMetresPerUnit reads a close-up, an Earth tile and a generated world', () => {
  assert.equal(landMetresPerUnit({ closeup: { realMetresPerUnit: 6.25 } }), 6.25);
  assert.ok(Math.abs(landMetresPerUnit({ earth: { vScale: 0.03 } }) - 33.333333) < 1e-5);
  assert.equal(landMetresPerUnit({}), 1);
  assert.equal(landMetresPerUnit(null), 1);
});

// Where each tree and rock stands
const places = (list) => list.map((p) => [p.wx, p.wz]);
const trees = (group) => Object.fromEntries(Object.entries(group.userData.trees).map(([kind, list]) => [kind, places(list)]));
// A layer whose western half is code `west` and whose eastern half is mapped, no ice
function halfIce(west, n = 64) {
  return { data: Uint8Array.from({ length: n * n }, (_, i) => (i % n < n / 2 ? west : 1)), n };
}

test('no tree or boulder stands on a mapped glacier, and all others stay where they were', () => {
  const plain = buildWorldProps(tile({ landH: 60 }), 1);
  // Scattered well inside its own cell, so a tree's column is read back from its place
  const eastOnly = (list) => list.filter(([wx]) => Math.round((wx / 4800 + 0.5) * 63) >= 32);
  for (const n of [64, 16]) {
    const iced = buildWorldProps({ ...tile({ landH: 60 }), ice: halfIce(255, n) }, 1);
    for (const kind of ['pine', 'broadleaf']) {
      const want = eastOnly(trees(plain)[kind]);
      assert.ok(want.length > 1000 && want.length < trees(plain)[kind].length, `${kind} on both halves`);
      assert.deepEqual(trees(iced)[kind], want, `${kind}, ${n} cells`);
    }
    const rocks = places(plain.userData.rocks);
    assert.ok(eastOnly(rocks).length > 0 && eastOnly(rocks).length < rocks.length, 'boulders on both halves');
    assert.deepEqual(places(iced.userData.rocks), eastOnly(rocks), `boulders, ${n} cells`);
  }
});

test('trees are as before where the ice is not mapped, under half, or an ice sheet', () => {
  const plain = trees(buildWorldProps(tile(), 1));
  for (const ice of [undefined, oneCellIce(0), oneCellIce(1), oneCellIce(127)]) {
    assert.deepEqual(trees(buildWorldProps({ ...tile(), ice }, 1)), plain);
  }
  const sheet = tile();
  for (let i = 3; i < sheet.climate.length; i += 4) sheet.climate[i] = 100; // BedMachine covers it
  assert.deepEqual(trees(buildWorldProps({ ...sheet, ice: oneCellIce(255) }, 1)), plain);
  assert.equal(treeCount(buildWorldProps({ ...tile(), ice: oneCellIce(128) }, 1)), 0, 'half ice is ice');
});

// Hills, with temperature, rain and moisture that change over the tile
function varied(change = {}) {
  const t = tile();
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++) {
      const i = y * 64 + x;
      t.heights[i] = 20 + 15 * Math.sin(x * 0.3) * Math.cos(y * 0.2);
      t.masks[i * 4 + 3] = 60 + 2 * x;
      t.climate[i * 4] = 100 + 2 * y;
      t.climate[i * 4 + 1] = 40 + 3 * x;
    }
  return { ...t, ...change };
}

// Recorded from props.js before the looks (61f142f): how many, and x, z and scale of the first ten
const BEFORE = {
  climate: {
    pine: { count: 6038, first: [[1728.86, -2092.65, 0.98], [-279.72, -2244.18, 1.22], [2109.99, -2007.49, 1.37], [-1790.77, -1379.91, 0.95], [1652.87, -1548.58, 0.83], [-1349.31, 1098.14, 0.93], [1793.03, 2022.22, 0.95], [-1694.04, -2070.98, 0.88], [1455.9, -2165.41, 1.22], [437.4, 2112.64, 1.2]] },
    broadleaf: { count: 5664, first: [[2095.31, -98.23, 1.05], [912.63, -505.26, 0.74], [2115.89, -469.01, 1.08], [450.69, -853.38, 1.27], [-1101.62, 93.24, 1.19], [-215.85, -491.34, 1.21], [1553.04, -50.14, 1.15], [-870.3, 684.76, 0.77], [1030.79, -528.87, 0.82], [1642.44, -88.43, 0.77]] },
  },
  noClimate: {
    pine: { count: 3854, first: [[1728.86, -2092.65, 0.98], [957.6, -175.95, 0.91], [1275.59, 2109.99, 1.09], [217.27, 1652.87, 1.13], [1274.56, 2023.91, 1.32], [2022.22, 332.36, 0.84], [-50.14, 128.53, 1.14], [350.82, 2256.76, 1.25], [291.63, 1534.49, 0.73], [1443.98, 314.21, 1.17]] },
    broadleaf: { count: 1992, first: [[2138.03, -569.34, 0.99], [1307.65, 1924.34, 1.02], [127.95, -2010.98, 1.31], [2065.47, 1647.17, 1.12], [926.08, -1310.01, 1.18], [1732.94, 2027.82, 1.2], [132.56, -816.79, 0.8], [30.15, -1425.9, 0.93], [1484.99, -977.68, 0.84], [986.38, 1998.56, 0.98]] },
  },
};
const round = (v) => Math.round(v * 100) / 100;

test('where the look is not mapped, the trees are those of before the looks', () => {
  const noClimate = varied({ climate: null });
  noClimate.meta = { ...noClimate.meta, hasClimate: false };
  for (const [name, data] of [['climate', varied()], ['noClimate', noClimate]]) {
    for (const look of [undefined, oneCellLook(0), { data: new Uint8Array(256 * 256), n: 256 }]) {
      const { trees: got } = buildWorldProps({ ...data, look }, 1).userData;
      const record = Object.fromEntries(Object.entries(got).map(([kind, list]) => [kind, { count: list.length, first: list.slice(0, 10).map((p) => [p.wx, p.wz, p.scale].map(round)) }]));
      assert.deepEqual(record, BEFORE[name]);
    }
  }
});

test('a cell that is not mapped has the trees of before beside one that is', () => {
  const look = { data: Uint8Array.from({ length: 64 * 64 }, (_, i) => (i % 64 < 32 ? 0 : LOOK.JUNGLE)), n: 64 };
  const { trees: got } = buildWorldProps({ ...varied(), look }, 1).userData;
  const west = Object.entries(got).flatMap(([kind, list]) => list.filter((p) => p.wx < -80).map(() => kind));
  assert.ok(west.length > 1000);
  assert.deepEqual([...new Set(west)].sort(), ['broadleaf', 'pine']);
});

const TRIES = 13000; // of a tile 4800 across
const grown = (code, change = {}, opts) => buildWorldProps({ ...tile(), look: oneCellLook(code), ...change }, 1, opts);

test('a look decides how many trees there are, and of what kinds', () => {
  const ratio = (code) => treeCount(grown(code)) / TRIES;
  assert.ok(ratio(LOOK.JUNGLE) > 1.8 && ratio(LOOK.JUNGLE) <= 2, `jungle ${ratio(LOOK.JUNGLE)}`);
  assert.ok(ratio(LOOK.SAVANNA) > 0.08 && ratio(LOOK.SAVANNA) < 0.12, `savanna ${ratio(LOOK.SAVANNA)}`);
  assert.equal(ratio(LOOK.TUNDRA), 0);
  LOOKS.forEach((look, code) => {
    if (!look) return;
    const { trees: got } = grown(code).userData;
    const total = Object.values(got).flat().length;
    for (const [kind, share] of look.trees) assert.ok(Math.abs((got[kind]?.length ?? 0) / total - share) < 0.06, `${look.name}, ${kind}`);
    assert.ok(Object.keys(got).every((kind) => look.trees.some(([k]) => k === kind)), look.name);
  });
  const far = treeCount(grown(LOOK.JUNGLE, {}, { density: 0.3 })) / TRIES;
  assert.ok(far > 0.54 && far <= 0.6, `far ${far}`);
});

test('the trees of a wetland and mangroves stand at the water, those of every other look 5.5 m up', () => {
  LOOKS.forEach((look, code) => {
    if (!look?.trees.length) return;
    const trees = (m) => treeCount(grown(code, tile({ landH: m * 0.03, earth: { gi: 41, gj: 33, vScale: 0.03 } })));
    const shore = [LOOK.WETLAND, LOOK.MANGROVE].includes(code) ? 0.5 : 5.5;
    assert.equal(trees(shore - 0.05), 0, look.name);
    assert.ok(trees(shore + 0.05) > 0, look.name);
    assert.equal(trees(shore + 0.05), trees(400), look.name);
  });
});

test('a tree of a low shore is not left standing below it; the others stand where they did', () => {
  // The drawn ground falls below the sea to the east, where the tile's own cells do not
  const surfaceAt = (x) => (x < 300 ? 0.6 : 0.3) * 0.03;
  const low = tile({ landH: 0.6 * 0.03, earth: { gi: 41, gj: 33, vScale: 0.03 } });
  for (const code of [LOOK.WETLAND, LOOK.MANGROVE]) {
    const all = Object.values(trees(grown(code, low))).flat();
    const kept = Object.values(trees(grown(code, low, { surfaceAt }))).flat();
    assert.ok(kept.length > 0 && kept.length < all.length);
    assert.deepEqual(kept, all.filter(([x]) => x < 300));
  }
  const high = tile({ landH: 0.2, earth: { gi: 41, gj: 33, vScale: 0.03 } });
  for (const code of [LOOK.JUNGLE, LOOK.SAVANNA]) assert.deepEqual(trees(grown(code, high, { surfaceAt })), trees(grown(code, high)));
  // Dry ground below the sea, marked in the lake mask, is no shore
  for (let i = 1; i < low.masks.length; i += 4) low.masks[i] = 30;
  assert.deepEqual(trees(grown(LOOK.MANGROVE, low, { surfaceAt: () => -1 })), trees(grown(LOOK.MANGROVE, low)));
});

test('on a mangrove coast the stilts stand at the water and in it, the tall kind on land; both views agree on land', () => {
  // 1024 cells of 4.7 units: land to the west, water 0.4 deep to the east
  const n = 1024;
  const heights = new Float32Array(n * n);
  const masks = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) heights[i] = i % n < 512 ? 0.15 : -0.4;
  const t = tile({ earth: { gi: 59, gj: 35, vScale: 0.03 } });
  const build = (h, opts) => buildWorldProps({ ...t, meta: { ...t.meta, size: n, climateSize: 64 }, heights: h, masks, look: oneCellLook(LOOK.MANGROVE) }, 1, opts).userData.trees;
  const got = build(heights);
  const edge = 0; // about the middle of the tile
  assert.ok(got.mangrove.length > 5 && got.mangrove.every((p) => Math.abs(p.wx - edge) < 15));
  assert.ok(got.mangrove.some((p) => p.baseElev < 0));
  assert.ok(got.mangroveTall.length > 5000 && got.mangroveTall.every((p) => p.baseElev > 0));
  // Too deep
  assert.ok(!build(heights.map((h) => (h < 0 ? -2 : h))).mangrove?.some((p) => p.baseElev < 0));
  assert.ok(!build(heights, { surfaceAt: (x) => (x < 0 ? 0.15 : -2) }).mangrove?.some((p) => p.baseElev < 0));
});

test('a tree refused for the ground drawn under it changes no other tree\'s colour', () => {
  const n = 256;
  const at = (x) => 0.03 * (x > 600 && x < 900 ? 0.3 : 6);
  const low = tile({ landH: 0.2, earth: { gi: 41, gj: 33, vScale: 0.03 } });
  // West | east. Of the last, every tree of one kind is refused
  for (const [west, east, sunk] of [[LOOK.SAVANNA, LOOK.WETLAND, at], [LOOK.BROADLEAF, LOOK.WETLAND, at], [LOOK.CONIFER, LOOK.MANGROVE, (x) => (x > -100 ? 0 : 0.2)]]) {
    const look = { data: Uint8Array.from({ length: n * n }, (_, i) => (i % n < n / 2 ? west : east)), n };
    const build = (surfaceAt) => {
      const group = buildWorldProps({ ...low, look }, 1, { surfaceAt });
      const total = treeCount(group);
      const colours = new Map();
      for (const mesh of meshesOf(group)) {
        assert.equal(mesh.count, mesh.userData.items.length);
        mesh.userData.items.forEach((p, i) => colours.set(`${mesh.userData.kind} ${p.wx} ${p.wz}`, [...mesh.instanceColor.array.slice(i * 3, i * 3 + 3)]));
      }
      assert.equal(colours.size, total);
      return { colours, rocks: places(group.userData.rocks), kinds: Object.keys(group.userData.trees), meshes: Object.keys(group.userData.treeMeshes) };
    };
    const [all, fewer] = [build(() => 0.2), build(sunk)];
    assert.ok(fewer.colours.size > 0 && fewer.colours.size < all.colours.size);
    for (const [tree, colour] of fewer.colours) assert.deepEqual(colour, all.colours.get(tree), tree);
    assert.deepEqual(fewer.rocks, all.rocks);
    assert.deepEqual(fewer.kinds, fewer.meshes);
    if (east === LOOK.MANGROVE) assert.ok(all.kinds.includes('mangroveTall') && !fewer.kinds.includes('mangroveTall'));
  }
});

test('cactus grows on a desert tile of the Americas', () => {
  const at = (gi) => {
    const t = tile();
    return Object.keys(grown(LOOK.DESERT, { meta: { ...t.meta, earth: { gi, gj: 33, vScale: 0.03 } } }).userData.trees).sort();
  };
  assert.deepEqual(at(15), ['cactus', 'scrub']);
  assert.deepEqual(at(41), ['scrub']);
});

test('two looks on one tile keep to their own sides of the border, as the ground draws it', () => {
  const n = 256;
  const look = { data: Uint8Array.from({ length: n * n }, (_, i) => (i % n < n / 2 ? LOOK.CONIFER : LOOK.SAVANNA)), n };
  const { trees: got } = grown(0, { look }).userData;
  const own = { spruce: -1, birch: -1, acacia: 1, scrub: 1 };
  let mixed = 0;
  for (const [kind, list] of Object.entries(got)) {
    assert.ok(own[kind], kind);
    for (const p of list) {
      assert.equal(Math.sign(p.wx + lookShift(p.wx, p.wz, 4800)[0]) || 1, own[kind], `${kind} at ${p.wx}`);
      if (Math.sign(p.wx) !== own[kind]) {
        mixed++;
        assert.ok(Math.abs(p.wx) < 60);
      }
    }
  }
  assert.ok(mixed > 0, 'the border is ragged');
});

test('the same seed grows the same trees, and ice takes only those on it', () => {
  const all = trees(grown(LOOK.BROADLEAF));
  assert.deepEqual(trees(grown(LOOK.BROADLEAF)), all);
  assert.notDeepEqual(trees(grown(LOOK.BROADLEAF, {}, { seed: 7 })), all);
  const iced = trees(grown(LOOK.BROADLEAF, { ice: halfIce(255) }));
  for (const kind of ['pine', 'broadleaf']) {
    assert.ok(iced[kind].length > 1000);
    assert.deepEqual(iced[kind], all[kind].filter(([wx]) => Math.round((wx / 4800 + 0.5) * 63) >= 32), kind);
  }
});

test('the isometric view shows a dense look as clumps, larger, and walking has the single trees back', () => {
  const group = grown(LOOK.CONIFER);
  const count = treeCount(group);
  const before = meshesOf(group).map((m) => Array.from(m.instanceMatrix.array));
  updatePropsTransform(group, 1, true);
  assert.equal(treeCount(group), count);
  for (const [kind, meshes] of Object.entries(group.userData.treeMeshes)) for (const m of meshes) assert.equal(m.geometry, clumpGeometry(kind));
  assert.ok(Math.abs(meshesOf(group)[0].instanceMatrix.array[5] / before[0][5] - 1.3) < 1e-5);
  updatePropsTransform(group, 1, false);
  assert.equal(treeCount(group), count);
  meshesOf(group).forEach((m, i) => assert.deepEqual(Array.from(m.instanceMatrix.array), before[i]));
  for (const [kind, meshes] of Object.entries(group.userData.treeMeshes)) for (const m of meshes) assert.equal(m.geometry, kindGeometry(kind));
  // The same kind where it grows thin, or by the rules of before, stays single
  for (const thin of [grown(LOOK.PRAIRIE), buildWorldProps(tile(), 1)]) {
    updatePropsTransform(thin, 1, true);
    for (const m of thin.userData.treeMeshes.broadleaf) assert.equal(m.geometry, kindGeometry('broadleaf'));
  }
});

test('each block of trees casts the shadow of what is left of a sunk tree', () => {
  const g = grown(LOOK.JUNGLE);
  const meshes = meshesOf(g);
  assert.ok(meshes.length > 0);
  for (const mesh of meshes) assert.equal(mesh.customDepthMaterial, treeDepthMaterial());
  assert.equal(g.userData.rockMesh.customDepthMaterial, undefined);
});

test('trees stand at the height drawn, and the sphere that a block is culled by holds all of it', () => {
  const group = grown(LOOK.JUNGLE, {}, { originX: 4800, originZ: -9600 });
  for (const isDiorama of [true, false]) {
    updatePropsTransform(group, 2, isDiorama);
    for (const m of meshesOf(group)) {
      const near = { distanceTo: (p) => m.boundingSphere.center.distanceTo(p) - m.boundingSphere.radius };
      const matrix = m.matrix.clone();
      for (let i = 0; i < m.count; i += 97) {
        m.getMatrixAt(i, matrix);
        assert.ok(Math.abs(matrix.elements[13] - (20 * 2 - 0.3)) < 1e-4);
        const p = m.geometry.attributes.position;
        for (let k = 0; k < p.count; k++) assert.ok(near.distanceTo(m.position.clone().fromBufferAttribute(p, k).applyMatrix4(matrix)) < 1e-2);
      }
    }
  }
  assert.ok(meshesOf(group).every((m) => m.boundingSphere.radius < 1000));
});

test('the sphere that the rocks are culled by holds them all, at any vertical scale', () => {
  const data = tile({ landH: 60 });
  for (let i = 0; i < data.heights.length; i++) data.heights[i] += 30 * Math.sin(i % 64);
  const group = buildWorldProps(data, 1);
  const { rockMesh } = group.userData;
  assert.ok(rockMesh.count > 100);
  rockMesh.computeBoundingSphere(); // as the first draw does where there is none
  const matrix = rockMesh.matrix.clone();
  const corner = rockMesh.position.clone();
  for (const vScale of [1, 6, 0.5]) {
    updatePropsTransform(group, vScale, false);
    const { center, radius } = rockMesh.boundingSphere;
    assert.ok(radius < 4000);
    const p = rockMesh.geometry.attributes.position;
    for (let i = 0; i < rockMesh.count; i += 7) {
      rockMesh.getMatrixAt(i, matrix);
      for (let k = 0; k < p.count; k++) assert.ok(center.distanceTo(corner.fromBufferAttribute(p, k).applyMatrix4(matrix)) <= radius + 1e-2, `scale ${vScale}`);
    }
  }
  const none = buildWorldProps(tile({ landH: -5 }), 1).userData.rockMesh;
  assert.equal(none.count, 0);
  assert.ok(Number.isFinite(none.boundingSphere.radius));
});

test('the trunks near a place are those of the trees as drawn, up to their tops', () => {
  const group = buildWorldProps(tile(), 2, { originX: 4800 });
  const near = (y) => {
    const out = [];
    trunksNear(group, 4900, 100, 150, y, 2, out);
    return out;
  };
  const got = near(40);
  const want = meshesOf(group).flatMap((mesh) => Array.from({ length: mesh.count }, (_, i) => {
    const m = mesh.instanceMatrix.array.slice(i * 16, i * 16 + 16);
    return { x: m[12], z: m[14], r: KINDS[mesh.userData.kind].trunk * m[5] };
  })).filter((t) => Math.abs(t.x - 4900) < 149.9 && Math.abs(t.z - 100) < 149.9);
  assert.ok(want.length > 10);
  for (const t of want) assert.ok(got.some((g) => Math.abs(g.x - t.x) < 1e-2 && Math.abs(g.z - t.z) < 1e-2 && Math.abs(g.r - t.r) < 1e-3));
  assert.equal(near(80).length, 0);
});
