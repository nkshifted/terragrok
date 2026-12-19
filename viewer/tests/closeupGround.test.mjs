import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boxFloors, boxMeans, depthSource, groundSource, sample, sampleBytes } from '../src/closeupBake/ground.js';
import { loadFixture } from './closeupFixtures.mjs';

// Written by experiments/closeup_fixtures.py (section ground): earth_source.sample (det=True) on a
// "30" ground set and a depth set cut by ground_pieces.cut_ground and depth_pieces.cut_depth from
// synthetic sources, with every file the browser can fetch
const fx = loadFixture('ground');
fx.set = { cog: 10, ...fx.set }; // a fixture written before closeup_fixtures.py wrote `cog`
const bytes = (a) => a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength);
const serve = async (path) => (fx.files[path] ? bytes(fx.files[path]) : null);
const win = (name) => fx.windows.find((w) => w.name === name);
// The fixture's arrays carry a .shape; compare their values as plain typed arrays
const plain = (a) => Float32Array.from(a);
const depthOf = (get) => depthSource(fx.depthIndex, 'depth/', get);

const sameBits = (got, want, what) => {
  assert.equal(got.length, want.length, `${what}: length`);
  let differ = 0, worst = 0;
  for (let i = 0; i < want.length; i++) {
    if (!Object.is(got[i], want[i])) differ++;
    worst = Math.max(worst, Math.abs(got[i] - want[i]));
  }
  assert.equal(differ, 0, `${what}: ${differ} values differ (by up to ${worst})`);
};

test('sample matches Python to the bit on each fixture window', async () => {
  for (const w of fx.windows) {
    const got = await sample(w.lons, w.lats, w.footprint, groundSource(fx.set, serve), depthOf(serve));
    assert.ok(got.elev instanceof Float32Array);
    sameBits(got.elev, w.elev, `${w.name} elev`);
    assert.deepEqual(got.elev, plain(w.elev));
    assert.deepEqual(Array.from(got.land), Array.from(w.land), `${w.name} land`);
  }
  // The windows exercise what they are for: land and sea, ground at 0 m lifted, land below sea level
  const edge = win('edge');
  assert.ok(edge.land.some((x) => x === 1) && edge.land.some((x) => x === 0));
  assert.ok(edge.elev.some((e, i) => edge.land[i] && e === Math.fround(0.01)));
  assert.ok(edge.elev.some((e, i) => edge.land[i] && e < 0));
});

test('the three box means are earth_dateline.box_mean\'s float64 numbers, to the bit', async () => {
  for (const w of fx.windows) {
    const got = await boxMeans(w.lons, w.lats, w.footprint, groundSource(fx.set, serve));
    for (const k of ['cover', 'height', 'sea']) sameBits(got[k], w.means[k], `${w.name} ${k}`);
  }
});

test('a tile is read at its own size (a 1,200-wide tile under a 30 m name)', async () => {
  const ground = groundSource(fx.set, serve);
  const entry = await ground.entry(10, 23);
  assert.deepEqual(entry.shape, [1200, 1200]);
  assert.deepEqual((await ground.entry(10, 20)).shape, [3600, 3600]);
  const w = win('gap');
  const got = await sample(w.lons, w.lats, w.footprint, ground, depthOf(serve));
  assert.deepEqual(got.elev, plain(w.elev));
  assert.deepEqual(Array.from(got.land), Array.from(w.land));
  assert.ok(w.land.some((x) => x === 1));
});

test('a floor recorded as missing is sea, and takes the depth', async () => {
  const ground = groundSource(fx.set, serve);
  assert.equal(await ground.entry(10, 22), null);
  const w = win('missing');
  const depth = await depthOf(serve).at(w.lons, w.lats);
  const got = await sample(w.lons, w.lats, w.footprint, ground, depthOf(serve));
  assert.deepEqual(Array.from(got.land), new Array(w.land.length).fill(0));
  assert.deepEqual(got.elev, plain(w.elev));
  assert.deepEqual(got.elev, Float32Array.from(depth, (d) => Math.min(d, -1.0)));
});

test('a chunk not listed is all sea; a listed one decodes heights and sea', async () => {
  const ground = groundSource(fx.set, serve);
  const entry = await ground.entry(10, 20);
  assert.ok(!entry.chunks.has(0));
  const none = await ground.read(10, 20, 0, 3, 0, 4);
  assert.deepEqual(Array.from(none.sea), new Array(12).fill(1));
  assert.deepEqual(Array.from(none.heights), new Array(12).fill(0));
  // The land patch (rows 1730..1870, columns 3480..3600): some land, heights in quarter metres
  const patch = await ground.read(10, 20, 1730, 1870, 3480, 3600);
  let land = 0;
  for (let i = 0; i < patch.sea.length; i++) {
    if (patch.sea[i] === 0) land++;
    else assert.equal(patch.heights[i], 0);
    assert.equal(patch.heights[i] * 4, Math.round(patch.heights[i] * 4));
  }
  assert.ok(land > 0 && land < patch.sea.length);
});

test('an entry that cannot be fetched stops the read; it is never sea', async () => {
  const broken = async (path) => (path.includes('.entries/') ? null : serve(path));
  for (const w of fx.windows) {
    await assert.rejects(sample(w.lons, w.lats, w.footprint, groundSource(fx.set, broken), depthOf(serve)),
      /ground data for this place could not be fetched/);
  }
  const noChunk = async (path) => (path.endsWith('.binz') && path.startsWith('ground30/') ? null : serve(path));
  const w = win('edge');
  await assert.rejects(sample(w.lons, w.lats, w.footprint, groundSource(fx.set, noChunk), depthOf(serve)),
    /ground data for this place could not be fetched/);
});

test('sampleBytes is the size of what sample fetches, and fetches no chunk', async () => {
  for (const w of fx.windows) {
    const asked = [];
    const counting = async (path) => { asked.push(path); return serve(path); };
    assert.equal(await sampleBytes(w.lons, w.lats, w.footprint, groundSource(fx.set, counting), depthOf(counting)), w.bytes, w.name);
    assert.ok(asked.every((p) => p.includes('.entries/')), w.name);
  }
  // On a window with land and sea, what sample fetches is exactly that
  const w = win('edge');
  const fetched = new Set();
  const counting = async (path) => { fetched.add(path); return serve(path); };
  await sample(w.lons, w.lats, w.footprint, groundSource(fx.set, counting), depthOf(counting));
  const size = [...fetched].filter((p) => p.endsWith('.binz')).reduce((s, p) => s + fx.files[p].length, 0);
  assert.equal(size, w.bytes);
});

test('each entry is fetched once per source', async () => {
  const asked = [];
  const counting = async (path) => { asked.push(path); return serve(path); };
  const w = win('edge');
  const ground = groundSource(fx.set, counting);
  await sampleBytes(w.lons, w.lats, w.footprint, ground, depthOf(counting));
  await sample(w.lons, w.lats, w.footprint, ground, depthOf(counting));
  const entries = asked.filter((p) => p.includes('.entries/'));
  assert.equal(entries.length, new Set(entries).size);
  assert.ok(entries.includes('ground30/.entries/Copernicus_DSM_COG_10_N10_00_E020_00_DEM.json'));
});

// The floor ranges box_mean (earth_dateline.box_floors) asks for, as literals: the same cases and
// values as tests/test_earth_closeup_source.py's test_box_floors_literal, so neither side is checked
// only against itself.
const FLOOR_CASES = [
  ['the slack past a box', [10.999], [50.999], 30.0, [50, 51, 10, 11]],
  ['each box as wide as its own latitude makes it', [10.5, 10.95], [80.0, 1.0], 3000.0, [0, 80, 10, 10]],
  ['across 180 degrees, continuous around the middle position', [179.9995, -179.9995], [-16.5, -16.4], 70.0, [-17, -17, -181, -180]],
  ['near the pole, longitudes all round it: the full circle', [-180.0, -90.0, 0.0, 90.0, 179.9], [89.9, 89.9, 89.9, 89.9, 89.9], 22.0, [89, 89, -181, 179]],
];
for (const [what, lons, lats, footprint, want] of FLOOR_CASES) {
  test(`boxFloors: ${what}`, () => {
    const { laLo, laHi, loLo, loHi } = boxFloors(Float64Array.from(lons), Float64Array.from(lats), footprint);
    assert.deepEqual([laLo, laHi, loLo, loHi], want);
  });
}

test('tile names come from the set\'s cog, not from its folder', async () => {
  for (const [folder, cog] of [['ground90v2/', 10], ['ground30/', 30], ['renamed/', 30]]) {
    const asked = [];
    const ground = groundSource({ ...fx.set, folder, cog }, async (p) => { asked.push(p); return new TextEncoder().encode('{"missing":true}').buffer; });
    assert.equal(await ground.entry(61, -7), null);
    assert.deepEqual(asked, [`${folder}.entries/Copernicus_DSM_COG_${cog}_N61_00_W007_00_DEM.json`]);
  }
  assert.throws(() => groundSource({ ...fx.set, cog: undefined }, serve), /cog/);
});
