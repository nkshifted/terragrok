import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { frameOf } from '../src/earthFrame.js';
import { closeupLatLon, EARTH_WORLD_SPAN } from '../src/earthGrid.js';
import { LOOK_N, tileLook } from '../src/landLooks.js';
import { closeupWander, createRegions, inTime, REGIONS_WAIT_MS } from '../src/regionFiles.js';

const N = LOOK_N;
const BIOMES = [0, 11, 1, 2, 3, 4, 5, 6];
const bytes = (data) => Uint8Array.from(data).buffer;
const text = (s) => bytes(new TextEncoder().encode(s));
const HTML = text('<!doctype html><title>TerraGrok</title>');

/** A tile's file, as experiments/tile_pack.py packs it: `at(row, column)` is a cell's place in the list. */
function regionFile(at) {
  const raw = new Uint8Array(N * N);
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) raw[r * N + c] = at(r, c) - (c ? at(r, c - 1) : 0);
  return bytes(gzipSync(raw));
}
const planeOf = (at) => Uint16Array.from({ length: N * N }, (_, i) => at(Math.floor(i / N), i % N));

/** Regions served from `files`, by path under regions/. `asked` lists the requests. */
function served(tiles, files = {}, index = { version: 1, n: N, biomes: BIOMES, tiles }) {
  const asked = [];
  const all = { 'index.json': index instanceof ArrayBuffer ? index : text(JSON.stringify(index)), ...files };
  const get = async (url) => {
    assert.ok(url.startsWith('https://tiles.test/regions/'), url);
    const name = url.slice('https://tiles.test/regions/'.length);
    asked.push(name);
    if (!all[name]) throw new Error(`${url}: HTTP 404`);
    return all[name];
  };
  return { asked, ...createRegions({ get, base: 'https://tiles.test' }) };
}

const merc = (gi, gj) => ({ size: 8, earth: { gi, gj, grid: 80 } });
const polar = (pole, pi, pj) => ({ size: 8, earth: { polar: pole, pi, pj, grid: 35 } });
const closeup = (latDeg, lonDeg, km) => ({ size: 8, closeup: { latDeg, lonDeg, km } });
const warnings = (t) => t.mock.method(console, 'warn', () => {}).mock;

test('a tile gets its regions: one a cell from its file, one number without a file, or none', async () => {
  const at = (r, c) => (r < 3 ? 0 : c > 200 ? 2 : 1);
  const regions = served({ earth_x42_y10: [0, 3, 700], earth_x43_y10: [5] }, { 'earth_x42_y10.u8z': regionFile(at) });
  const mixed = await regions.forTile(merc(42, 10), 'earth_x42_y10');
  assert.deepEqual(mixed, { codes: planeOf((r, c) => [0, 3, 700][at(r, c)]), biomes: BIOMES });
  assert.deepEqual(await regions.forTile(merc(43, 10), 'earth_x43_y10'), { codes: 5, biomes: BIOMES });
  assert.equal(await regions.forTile(merc(1, 1), 'earth_x01_y01'), null, 'open sea');
  assert.deepEqual(regions.asked, ['index.json', 'earth_x42_y10.u8z'], 'one index, and only the file there is');
});

test('tiles asked for at once share one index request', async () => {
  const regions = served({ earth_x01_y01: [2], earth_n_x17_y18: [3] });
  const all = await Promise.all([
    regions.forTile(merc(1, 1), 'earth_x01_y01'),
    regions.forTile(polar('n', 17, 18), 'earth_n_x17_y18'),
    regions.forCloseup(closeup(47, 8, 30)),
  ]);
  assert.deepEqual(all.map((r) => r?.codes), [2, 3, undefined]);
  assert.deepEqual(regions.asked, ['index.json']);
});

test('without a good index every tile takes the climate, after one request', async (t) => {
  const good = { version: 1, n: N, biomes: BIOMES, tiles: { earth_x01_y01: [2] } };
  const bad = {
    missing: undefined,
    'HTML in its place': HTML,
    'another version': { ...good, version: 2 },
    'another size': { ...good, n: 128 },
    'no tiles': { ...good, tiles: undefined },
    'no biomes': { ...good, biomes: undefined },
    null: text('null'),
  };
  const warn = warnings(t);
  for (const [why, index] of Object.entries(bad)) {
    warn.resetCalls();
    const regions = served({}, index ? {} : { 'index.json': undefined }, index);
    assert.equal(await regions.forTile(merc(1, 1), 'earth_x01_y01'), null, why);
    assert.equal(await regions.forTile(merc(1, 1), 'earth_x01_y01'), null, why);
    assert.equal(await regions.forCloseup(closeup(47, 8, 30)), null, why);
    assert.deepEqual(regions.asked, ['index.json'], why);
    assert.equal(warn.callCount(), 1, why);
  }
});

test('a bad tile file costs that tile its regions and no other', async (t) => {
  warnings(t);
  const bad = {
    missing: undefined,
    'HTML in its place': HTML,
    'cut short': regionFile(() => 1).slice(0, 40),
    'the wrong length': bytes(gzipSync(new Uint8Array(100))),
    'a place past the end of the list': regionFile((r, c) => (r === 9 && c === 9 ? 2 : 0)),
  };
  for (const [why, file] of Object.entries(bad)) {
    const regions = served({ earth_x01_y01: [2, 3], earth_x02_y01: [4, 5] }, { 'earth_x01_y01.u8z': file, 'earth_x02_y01.u8z': regionFile(() => 1) });
    const [broken, whole] = await Promise.all([regions.forTile(merc(1, 1), 'earth_x01_y01'), regions.forTile(merc(2, 1), 'earth_x02_y01')]);
    assert.equal(broken, null, why);
    assert.deepEqual(whole.codes, new Uint16Array(N * N).fill(5), why);
  }
});

test('a world that is not of the Earth asks for nothing', async () => {
  const regions = served({ planet_1: [2] });
  assert.equal(await regions.forTile({ size: 8, planetOrigin: {} }, 'planet_1'), null);
  assert.equal(await regions.forCloseup({ size: 8 }), null);
  assert.equal(await regions.forTile(undefined, 'planet_1'), null);
  assert.deepEqual(regions.asked, []);
});

/** Where each of a close-up's cells is read, as {i, lat, lon}. */
function cellsOf({ closeup: { latDeg, lonDeg, km } }) {
  const middle = (i) => ((i + 0.5) / N - 0.5) * EARTH_WORLD_SPAN;
  const place = { lat: latDeg, lon: lonDeg, km };
  const wander = closeupWander(place);
  return Array.from({ length: N * N }, (_, i) => ({ i, ...closeupLatLon(place, ...wander(middle(i % N), middle(Math.floor(i / N)))) }));
}
/** Where a place is in a tile, as [row, column] in cells, by the tile's frame. */
function cellIn(meta, { lat, lon }) {
  const { x, z } = frameOf(meta).toXZ(lat, lon);
  return [z, x].map((v) => Math.floor((v / EARTH_WORLD_SPAN + 0.5) * N));
}

test("a close-up's cells each read the tile they are on, across four tiles", async () => {
  // Tiles 40 and 41 meet at 4.5 E, and rows 28 and 29 at 44.29 N
  const near = closeup(44.29, 4.5, 100);
  const stripes = (r, c) => (r + c) % 3;
  const tiles = { earth_x40_y28: [1, 2, 3], earth_x41_y28: [4], earth_x40_y29: [5, 6, 7] }; // earth_x41_y29: none
  const regions = served(tiles, { 'earth_x40_y28.u8z': regionFile(stripes), 'earth_x40_y29.u8z': regionFile(stripes) });
  const { codes, biomes } = await regions.forCloseup(near);
  assert.deepEqual(biomes, BIOMES);
  assert.equal(codes.length, N * N);
  const seen = new Set();
  for (const cell of cellsOf(near)) {
    const east = cell.lon >= 4.5;
    const north = cellIn(merc(40, 28), cell)[0] < N;
    const id = `earth_x${east ? 41 : 40}_y${north ? 28 : 29}`;
    seen.add(id);
    const list = tiles[id];
    const want = !list ? 0 : list.length === 1 ? list[0] : list[stripes(...cellIn(merc(40, north ? 28 : 29), cell))];
    if (codes[cell.i] !== want) assert.fail(`cell ${cell.i} on ${id}: ${codes[cell.i]}, not ${want}`);
  }
  assert.equal(seen.size, 4);
  assert.deepEqual(regions.asked.toSorted(), ['earth_x40_y28.u8z', 'earth_x40_y29.u8z', 'index.json']);
});

test("a region's border in a close-up is no staircase, and stays within two map cells of its place", async () => {
  // A slanting border: a step of one map cell is 20 of the close-up's
  const regions = served({ earth_x40_y28: [2, 3] }, { 'earth_x40_y28.u8z': regionFile((r, c) => (c > 128 + (r - 128) / 3 ? 1 : 0)) });
  const near = closeup(45.8, 2.25, 27);
  const { codes } = await regions.forCloseup(near);
  assert.equal(new Set(codes).size, 2);
  let longest = 0;
  for (let c = 1; c < N; c++) {
    for (let r = 0, run = 0; r < N; r++) {
      run = codes[r * N + c] !== codes[r * N + c - 1] ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
  }
  assert.ok(longest > 0 && longest < 20, `${longest} cells in a straight line`);
  const cell = ((40075 / 80 / N) * Math.cos((45.8 * Math.PI) / 180) * EARTH_WORLD_SPAN) / 27;
  const wander = closeupWander({ lat: 45.8, km: 27 });
  for (let i = 0; i < 2000; i++) {
    const [x, z] = [i * 2.4 - 2400, 2400 - i * 1.7];
    const [to, down] = wander(x, z);
    assert.ok(Math.abs(to - x) <= 2 * cell && Math.abs(down - z) <= 2 * cell);
  }
});

test('a close-up across 180 degrees reads the tiles on both sides', async () => {
  const regions = served({ earth_x79_y40: [2], earth_x00_y40: [3] });
  for (const lon of [179.9, -179.9, 180]) {
    const near = closeup(-2, lon, 60);
    const { codes } = await regions.forCloseup(near);
    for (const { i, lon: at } of cellsOf(near)) {
      const east = ((at + 540) % 360) - 180 < 0;
      if (codes[i] !== (east ? 3 : 2)) assert.fail(`at ${at}: ${codes[i]}`);
    }
    assert.equal(new Set(codes).size, 2);
  }
});

test('a close-up near a pole reads the polar map past 83 degrees, and Mercator before it', async () => {
  const at = (r, c) => (r * 7 + c) % 5;
  const list = [1, 2, 3, 4, 5];
  for (const [pole, sign, pj, y] of [['n', 1, 30, '04'], ['s', -1, '04', '75']]) {
    // On the zero meridian the pole's map runs down (north) or up (south) its middle column
    const place = closeup(sign * 83, 0.6, 20);
    const probe = cellsOf(place);
    const past = probe.filter((c) => Math.abs(c.lat) > 83);
    assert.ok(past.length > 0 && past.length < N * N);
    const id = `earth_${pole}_x17_y${pj}`;
    const regions = served({ [id]: list, [`earth_x40_y${y}`]: [7], [`earth_x39_y${y}`]: [7] }, { [`${id}.u8z`]: regionFile(at) });
    const { codes } = await regions.forCloseup(place);
    for (const cell of probe) {
      const [r, c] = cellIn(polar(pole, 17, Number(pj)), cell);
      const want = Math.abs(cell.lat) > 83 ? list[at(r, c)] : 7;
      if (codes[cell.i] !== want) assert.fail(`${pole} ${cell.lat}, ${cell.lon}: ${codes[cell.i]}, not ${want}`);
    }
  }
});

test('a close-up with one tile broken keeps the rest, and one with none has no regions', async (t) => {
  warnings(t);
  const regions = served({ earth_x40_y28: [2, 3], earth_x41_y28: [4] }, { 'earth_x40_y28.u8z': HTML });
  const near = closeup(46, 4.5, 60);
  const { codes } = await regions.forCloseup(near);
  for (const { i, lon } of cellsOf(near)) assert.equal(codes[i], lon < 4.5 ? 0 : 4);
  assert.equal(await regions.forCloseup(closeup(0, -150, 60)), null);
});

test('what does not come in time is done without, and what does is used', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(REGIONS_WAIT_MS, 1500);
  let arrive;
  let got;
  inTime(new Promise((r) => (arrive = r))).then((v) => (got = v));
  t.mock.timers.tick(1499);
  await new Promise(setImmediate);
  assert.equal(got, undefined);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(got, null);
  arrive('late');
  await new Promise(setImmediate);
  assert.equal(got, null);
  assert.equal(await inTime(Promise.resolve('here')), 'here');
});

test('an index that hangs is given up after 10 s, and later tiles do not wait for it', async (t) => {
  const warn = warnings(t);
  const stall = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => stall.signal).mock;
  const fetched = t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))).mock;
  const regions = createRegions();
  const first = regions.forTile(merc(1, 1), 'earth_x01_y01');
  assert.deepEqual(timeout.calls.map((c) => c.arguments), [[10_000]]);
  stall.abort(new DOMException('timed out', 'TimeoutError'));
  assert.equal(await first, null);
  // Without a tick of the timer: the answer is there at once
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(await inTime(regions.forTile(merc(2, 1), 'earth_x02_y01')), null);
  assert.equal(fetched.callCount(), 1);
  assert.equal(warn.callCount(), 1);
});

test('regions change the looks the climate gives', async () => {
  const regions = served({ earth_x42_y28: [2, 3] }, { 'earth_x42_y28.u8z': regionFile((r, c) => (c < 9 ? 0 : 1)) });
  const meta = { ...merc(42, 28), climateVersion: 2 };
  const climate = new Uint8Array(8 * 8 * 4).fill(150);
  const got = await regions.forTile(meta, 'earth_x42_y28');
  assert.notDeepEqual(tileLook(meta, climate, got), tileLook(meta, climate));
});

// createEarth.js needs a page and a GPU, so its source is read instead (as in mainIce.test.mjs)
test("a page's own tile and close-ups get regions from the instance the stream has", () => {
  const earth = readFileSync(new URL('../src/earth/createEarth.js', import.meta.url), 'utf8');
  assert.equal(earth.match(/createRegions\(/g).length, 1);
  const [load] = earth.match(/^( *)async function fetchWorldData\([\s\S]*?^\1}/m);
  const asked = load.indexOf('meta.closeup ? regions.forCloseup(meta) : regions.forTile(meta, worldId)');
  assert.ok(asked > 0 && asked < load.indexOf('await Promise.all(fetches)'), 'asked for beside the other files');
  assert.match(load, /tileLook\(meta, climate, await inTime\(\w+\)\)/);
  assert.match(earth, /createTileStreamController\(\{\s*regions,/);
});
