import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { oneCellIce } from '../src/iceLayer.js';
import { LOOK_N, oneCellLook, tileLook } from '../src/landLooks.js';
import { createTileStreamController, farTilesNow } from '../src/tileStream.js';

const SIZE = 8;
const ICE_N = 512;

/** Bytes of a packed plane that is `value` all over: each row is differences, so the rest are 0. */
function packedPlane(n, value, channels = 1) {
  const raw = new Uint8Array(n * n * channels);
  for (let i = 0; i < raw.length; i += n) raw[i] = value;
  return gzipSync(raw);
}

function tileMeta(id, earth, more = {}) {
  return { id, size: SIZE, worldSpan: 4800, hasClimate: false, packed: { heightOffset: 0, heightStep: 1 }, earth, ...more };
}

test("prepare() gives every tile's ice, near and far", async (t) => {
  // A polar map of 4 x 4 has nothing past its edges, so there are few tiles to make
  const baked = {
    earth_n_x01_y01: tileMeta('earth_n_x01_y01', { polar: 'n', pi: 1, pj: 1, grid: 4, bake: 18 }, { iceSize: ICE_N }), // home
    earth_n_x02_y01: tileMeta('earth_n_x02_y01', { bake: 18 }, { iceSize: ICE_N }),
    earth_n_x01_y02: tileMeta('earth_n_x01_y02', { bake: 18 }), // no glacier on it
    earth_n_x02_y02: tileMeta('earth_n_x02_y02', { bake: 17 }), // before glaciers were mapped
    earth_n_x03_y01: tileMeta('earth_n_x03_y01', { bake: 18 }, { iceSize: ICE_N }), // outside the window
  };
  const files = { 'earth_manifest.json': JSON.stringify({ polar: { n: { tiles: [[1, 1], [2, 1], [1, 2], [2, 2], [3, 1]] } } }) };
  for (const [id, meta] of Object.entries(baked)) {
    files[`${id}.json`] = JSON.stringify(meta);
    files[`${id}.height.u16z`] = gzipSync(new Uint8Array(SIZE * SIZE * 2));
    files[`${id}.masks.u8z`] = packedPlane(SIZE, 0, 4);
    if (meta.iceSize) files[`${id}.ice.u8z`] = packedPlane(ICE_N, 200);
  }
  t.mock.method(globalThis, 'fetch', async (url) => {
    const file = files[url.split('/').pop()];
    return file ? new Response(file) : new Response(null, { status: 404 });
  });
  const warn = t.mock.method(console, 'warn', () => {}).mock;

  const homeMeta = baked.earth_n_x01_y01;
  const homeIce = { data: new Uint8Array(ICE_N * ICE_N).fill(90), n: ICE_N };
  const home = { heights: new Float32Array(SIZE * SIZE), masks: new Uint8Array(SIZE * SIZE * 4), climate: null, rock: null, ice: homeIce, rivers: [], lakes: [] };
  const stream = createTileStreamController({ onChange() {}, getPlayerPos: () => ({ x: 0, z: 0 }) });
  const staged = await stream.prepare(homeMeta, home, { x: 0, z: 0 });
  assert.equal(warn.callCount(), 0);

  const near = Object.fromEntries(staged.window.map((e) => [e.tileId, e.slot.ice]));
  const far = Object.fromEntries(staged.far.map((e) => [e.tileId, e.ice]));
  /** A layer that is one code all over, as [n, code]. */
  const evenly = ({ data, n }) => {
    assert.equal(data.length, n * n);
    assert.ok(data.every((v) => v === data[0]));
    return [n, data[0]];
  };

  assert.equal(staged.home.slot.ice, homeIce);
  assert.deepEqual(evenly(staged.homeFar.ice), [256, 90]);
  assert.deepEqual(evenly(near.earth_n_x02_y01), [ICE_N, 200]);
  assert.deepEqual(evenly(far.earth_n_x02_y01), [256, 200]);
  for (const layers of [near, far]) {
    assert.deepEqual(layers.earth_n_x01_y02, oneCellIce(1), 'bake 18 without a file: mapped, no ice');
    assert.deepEqual(layers.earth_n_x02_y02, oneCellIce(0), 'an older bake: not mapped');
    assert.deepEqual(layers.earth_sea_n_0_0, oneCellIce(1), 'open sea: no ice');
  }
  assert.equal(near.earth_n_x03_y01, undefined);
  assert.deepEqual(evenly(far.earth_n_x03_y01), [256, 200]);
  assert.deepEqual(far.earth_sea_n_3_3, oneCellIce(1));
});

test("prepare() gives every tile's look, near and far", async (t) => {
  const mapped = { hasClimate: true };
  const baked = {
    earth_n_x01_y01: tileMeta('earth_n_x01_y01', { polar: 'n', pi: 1, pj: 1, grid: 4 }, mapped), // home
    earth_n_x02_y01: tileMeta('earth_n_x02_y01', {}, mapped),
    earth_n_x01_y02: tileMeta('earth_n_x01_y02', {}), // no climate
    earth_n_x03_y01: tileMeta('earth_n_x03_y01', {}, mapped), // outside the window
  };
  const files = { 'earth_manifest.json': JSON.stringify({ polar: { n: { tiles: [[1, 1], [2, 1], [1, 2], [3, 1]] } } }) };
  for (const [id, meta] of Object.entries(baked)) {
    files[`${id}.json`] = JSON.stringify(meta);
    files[`${id}.height.u16z`] = gzipSync(new Uint8Array(SIZE * SIZE * 2));
    files[`${id}.masks.u8z`] = packedPlane(SIZE, 0, 4);
    if (meta.hasClimate) files[`${id}.climate.u8z`] = packedPlane(SIZE, 200, 4);
  }
  t.mock.method(globalThis, 'fetch', async (url) => {
    const file = files[url.split('/').pop()];
    return file ? new Response(file) : new Response(null, { status: 404 });
  });

  const homeMeta = baked.earth_n_x01_y01;
  const homeLook = oneCellLook(8);
  const home = { heights: new Float32Array(SIZE * SIZE), masks: new Uint8Array(SIZE * SIZE * 4), climate: null, rock: null, look: homeLook, rivers: [], lakes: [] };
  const stream = createTileStreamController({ onChange() {}, getPlayerPos: () => ({ x: 0, z: 0 }) });
  const staged = await stream.prepare(homeMeta, home, { x: 0, z: 0 });

  const near = Object.fromEntries(staged.window.map((e) => [e.tileId, e.slot.look]));
  const far = Object.fromEntries(staged.far.map((e) => [e.tileId, e.look]));
  const climate = new Uint8Array(SIZE * SIZE * 4).fill(200);
  const lookOf = (id) => tileLook(baked[id], climate);

  assert.equal(staged.home.slot.look, homeLook);
  assert.equal(staged.homeFar.look, homeLook);
  assert.equal(near.earth_n_x02_y01.n, LOOK_N);
  assert.deepEqual(near.earth_n_x02_y01, lookOf('earth_n_x02_y01'));
  assert.equal(far.earth_n_x02_y01, near.earth_n_x02_y01, "a far copy's layer is the slot's own");
  assert.deepEqual(far.earth_n_x03_y01, lookOf('earth_n_x03_y01'));
  for (const layers of [near, far]) {
    assert.deepEqual(layers.earth_n_x01_y02, oneCellLook(0), 'no climate');
    assert.deepEqual(layers.earth_sea_n_0_0, oneCellLook(0), 'open sea');
  }
});

/** A stream over one row of a polar map, home and the tile to its east, whose regions are `forTile`'s. */
function streamWithRegions(t, forTile) {
  const home = tileMeta('earth_n_x00_y00', { polar: 'n', pi: 0, pj: 0, grid: 2 });
  const east = tileMeta('earth_n_x01_y00', { polar: 'n', pi: 1, pj: 0, grid: 2 }, { hasClimate: true });
  const files = {
    'earth_manifest.json': JSON.stringify({ polar: { n: { tiles: [[0, 0], [1, 0]] } } }),
    'earth_n_x01_y00.json': JSON.stringify(east),
    'earth_n_x01_y00.height.u16z': gzipSync(new Uint8Array(SIZE * SIZE * 2)),
    'earth_n_x01_y00.masks.u8z': packedPlane(SIZE, 0, 4),
    'earth_n_x01_y00.climate.u8z': packedPlane(SIZE, 200, 4),
  };
  const events = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const name = url.split('/').pop();
    await new Promise(setImmediate);
    events.push(`came ${name}`);
    return files[name] ? new Response(files[name]) : new Response(null, { status: 404 });
  });
  const regions = { forTile: (meta, id) => (events.push(`regions ${id}`), forTile(meta, id)) };
  const stream = createTileStreamController({ regions, onChange() {}, getPlayerPos: () => ({ x: 0, z: 0 }) });
  const rasters = { heights: new Float32Array(SIZE * SIZE), masks: new Uint8Array(SIZE * SIZE * 4), climate: null, rock: null, rivers: [], lakes: [] };
  const look = () => stream.prepare(home, rasters, { x: 0, z: 0 }).then((s) => s.window.find((e) => e.tileId === east.id).slot.look);
  return { east, events, look, climate: new Uint8Array(SIZE * SIZE * 4).fill(200) };
}
/** Do two look layers hold the same? deepEqual takes a minute to say how they differ. */
const sameLook = (a, b) => a.n === b.n && Buffer.compare(a.data, b.data) === 0;
// Tropical moist forest is rainforest, whatever the climate
const RAINFOREST = { codes: 2, biomes: [0, 11, 1] };

test("a streamed tile's look is by its regions, asked for beside its other files; open sea asks for none", async (t) => {
  const { east, events, look, climate } = streamWithRegions(t, async () => RAINFOREST);
  const got = await look();
  assert.ok(sameLook(got, tileLook(east, climate, RAINFOREST)));
  assert.ok(!sameLook(got, tileLook(east, climate)));
  assert.deepEqual(events.filter((e) => e.startsWith('regions')), ['regions earth_n_x01_y00']);
  assert.ok(events.indexOf('regions earth_n_x01_y00') < events.indexOf('came earth_n_x01_y00.height.u16z'), events.join());
});

test("a region file that does not come holds a tile up 1500 ms, then it has the climate's look for good", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let waiting = false; // on a busy machine the tile's files take a while to unpack, and the wait begins after
  const timeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (run, ms, ...rest) => {
    if (ms === 1500) waiting = true;
    return timeout(run, ms, ...rest);
  });
  let arrive;
  const { east, look, climate } = streamWithRegions(t, () => new Promise((r) => (arrive = r)));
  let got = null;
  look().then((l) => (got = l));
  const settle = async () => {
    for (let i = 0; i < 100; i++) await new Promise(setImmediate);
  };
  for (let i = 0; i < 100 && !waiting; i++) await settle();
  assert.ok(waiting);
  t.mock.timers.tick(1499);
  await settle();
  assert.equal(got, null);
  t.mock.timers.tick(1);
  for (let i = 0; i < 50 && !got; i++) await settle();
  const byClimate = tileLook(east, climate);
  assert.ok(sameLook(got, byClimate));
  arrive(RAINFOREST);
  await settle();
  assert.ok(sameLook(got, byClimate));
});

test('a far copy is made anew only when its tile has changed', async (t) => {
  const SPAN = 4800;
  const pos = { x: 0, z: 0 };
  const tile = { qi: 2, qj: 0, tileId: 'p_2_0', rev: 1, quality: '2k', dist: 2 };
  let level = 0;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === '/api/tiles/stream') return Response.json({ ok: true, homeRev: 0, tiles: [tile], active: null });
    assert.equal(opts?.cache, 'no-cache', `${url}: kept by the browser, and checked`);
    const name = url.split('/').pop();
    if (name === 'p_2_0.json') return Response.json(tileMeta('p_2_0', undefined));
    if (name === 'p_2_0.height.u16z') return new Response(gzipSync(new Uint8Array(new Uint16Array(SIZE * SIZE).fill(level).buffer)));
    if (name === 'p_2_0.masks.u8z') return new Response(packedPlane(SIZE, 0, 4));
    return new Response(null, { status: 404 });
  });
  globalThis.window = { setInterval: () => 1, clearInterval() {} };
  const stream = createTileStreamController({ onChange() {}, getPlayerPos: () => pos });
  t.after(() => {
    stream.stop();
    delete globalThis.window;
  });
  const has = (key) => stream.getWindow().tiles.has(key);
  const farCopy = () => stream.getFarTiles({ tiles: new Map() }).find((e) => e.tileId === 'p_2_0');
  /** Heartbeats until `ready` holds. */
  const until = async (ready) => {
    for (let i = 0; i < 200 && !ready(); i++) {
      stream.poke();
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.ok(ready());
  };
  stream.start({ id: 'home', size: SIZE, planetOrigin: {} }, { heights: new Float32Array(SIZE * SIZE), masks: null, climate: null, rock: null, ice: oneCellIce(0), rivers: [], lakes: [] });
  await until(farCopy);
  const first = farCopy();

  pos.x = SPAN; // now it is in the window, and loaded in full
  await until(() => has('2,0'));
  assert.equal(farCopy(), first, 'the same tile keeps its copy');

  tile.rev = 2;
  await until(() => farCopy().rev === 2);
  const second = farCopy();
  assert.notEqual(second.version, first.version, 'a new rev gets a new copy');

  pos.x = -2 * SPAN; // far enough for the full tile to be dropped
  await until(() => !has('2,0') && stream.getWindow().centerQi === -2);
  await new Promise((r) => setTimeout(r, 20));
  level = 7; // baked again: an Earth tile's rev is always 1, so only the data tells
  pos.x = SPAN;
  await until(() => has('2,0'));
  assert.notEqual(farCopy().version, second.version, 'other data under the same rev gets a new copy');
  assert.notDeepEqual(farCopy().heights, second.heights);
});

/** A generated planet's stream, started, and every address it fetched. */
function planetStream(t, options) {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url) => (asked.push(url), new Response(null, { status: 404 })));
  globalThis.window = { setInterval: () => 1, clearInterval() {} };
  const stream = createTileStreamController({ onChange() {}, getPlayerPos: () => ({ x: 5, z: 7 }), ...options });
  t.after(() => {
    stream.stop();
    delete globalThis.window;
  });
  stream.start({ id: 'home', size: SIZE, planetOrigin: {} }, { heights: new Float32Array(SIZE * SIZE), masks: null, climate: null, rock: null, ice: oneCellIce(0), rivers: [], lakes: [] });
  return { stream, asked };
}
const beats = async (stream) => {
  for (let i = 0; i < 5; i++) {
    stream.poke();
    await new Promise((r) => setTimeout(r, 5));
  }
};

test('with no postStream, the tile stream never calls the server', async (t) => {
  const { stream, asked } = planetStream(t, { postStream: null });
  await beats(stream);
  assert.deepEqual(asked, []);
  assert.equal(stream.isLive(), false);
});

test('a postStream is handed where the player is, and is the only way to the server', async (t) => {
  const posted = [];
  const postStream = async (body) => (posted.push(body), Response.json({ ok: true, homeRev: 0, tiles: [], active: null }));
  const { stream, asked } = planetStream(t, { postStream });
  await beats(stream);
  assert.deepEqual(posted[0], { homeWorldId: 'home', x: 5, z: 7 });
  assert.equal(stream.isLive(), true);
  assert.deepEqual(asked, []);
});

test('an Earth stream asks only the fetchFile it is given, and what is not baked is open sea', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('fetched by itself'));
  const warn = t.mock.method(console, 'warn', () => {}).mock;
  const asked = [];
  const fetchFile = async (name, { json = false, optional = false, cache = 'no-cache' } = {}) => {
    asked.push([name, cache, optional]);
    if (name === 'earth_manifest.json') return { polar: { n: { tiles: [[0, 0], [1, 0], [0, 1]] } } };
    if (name === 'earth_n_x01_y00.json') return tileMeta('earth_n_x01_y00', { polar: 'n', pi: 1, pj: 0, grid: 2 });
    if (name === 'earth_n_x01_y00.height.u16z') return gzipSync(new Uint8Array(SIZE * SIZE * 2));
    if (name === 'earth_n_x01_y00.masks.u8z') return packedPlane(SIZE, 0, 4);
    if (optional) return null;
    throw new Error(`${name}: HTTP 404${json ? '' : ' (bytes)'}`);
  };
  const stream = createTileStreamController({ fetchFile, onChange() {}, getPlayerPos: () => ({ x: 0, z: 0 }) });
  const rasters = { heights: new Float32Array(SIZE * SIZE), masks: null, climate: null, rock: null, rivers: [], lakes: [] };
  const { window: win } = await stream.prepare(tileMeta('earth_n_x00_y00', { polar: 'n', pi: 0, pj: 0, grid: 2 }), rasters, { x: 0, z: 0 });
  assert.deepEqual(win.map((e) => e.tileId).sort(), ['earth_n_x01_y00', 'earth_sea_n_1_1'], 'a baked tile whose files are missing is left out');
  const east = win.find((e) => e.tileId === 'earth_n_x01_y00');
  assert.deepEqual([east.rivers, east.lakes], [[], []], 'without its files, no rivers and no lakes');
  assert.match(warn.calls[0].arguments.join(' '), /earth_n_x00_y01/);
  assert.deepEqual(asked[0], ['earth_manifest.json', 'no-store', false]);
  assert.ok(asked.slice(1).every(([, cache]) => cache === 'no-cache'));
  assert.deepEqual(asked.filter(([, , optional]) => optional).map(([name]) => name).sort(), ['earth_n_x01_y00.lakes.json', 'earth_n_x01_y00.rivers.json']);
});

test('a capped build of far tiles leaves no hole where ground was shown', () => {
  const at = (qi, qj) => ({ key: `${qi},${qj}`, qi, qj });
  const win = { centerQi: 0, centerQj: 0 };
  const keys = (list) => list.map((e) => e.key);
  const missing = [at(3, 0), at(-2, 0), at(0, 4), at(2, 0), at(-2, 1), at(-2, -1)];

  assert.deepEqual(keys(farTilesNow(missing, win, Infinity)), ['-2,0', '2,0', '-2,1', '-2,-1', '3,0', '0,4'], 'nearest first');
  assert.deepEqual(keys(farTilesNow(missing, win, 2)), ['-2,0', '2,0']);
  assert.deepEqual(keys(farTilesNow(missing, win, 0)), []);
  // The window's old edge and a changed copy have ground on screen: they come whatever the cap is
  const shown = new Set(['-2,0', '-2,1', '-2,-1', '0,4', '1,0']);
  assert.deepEqual(keys(farTilesNow(missing, win, 0, shown)), ['-2,0', '-2,1', '-2,-1', '0,4']);
  assert.deepEqual(keys(farTilesNow(missing, win, 2, shown)), ['-2,0', '-2,1', '-2,-1', '0,4']);
  assert.deepEqual(keys(farTilesNow(missing, win, 5, shown)), ['-2,0', '-2,1', '-2,-1', '0,4', '2,0']);
});
