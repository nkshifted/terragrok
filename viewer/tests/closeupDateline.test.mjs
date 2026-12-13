import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  BLEND_DEG, STRIP_DEG, blendDateline, copernicusSource, datelineWeight, touchesStrip,
} from '../src/closeupBake/dateline.js';
import { readClimate } from '../src/closeupBake/climate.js';
import { loadPieces, piecesFor } from '../src/closeupBake/pieces.js';
import { bakeCloseup, checkRequest, copernicusFetchBytes } from '../src/closeupBake/bake.js';
import { loadFixture } from './closeupFixtures.mjs';

// Written by experiments/closeup_fixtures.py (section dateline): earth_dateline.blend_dateline and
// earth_closeup.read_climate on 96 x 96 windows either side of 180 degrees at Taveuni, from two
// synthetic Copernicus tiles (cut by closeup_pieces.cut_dateline into set "30"), synthetic zoom-6 sea tiles and a
// synthetic CHELSA raster
const fx = loadFixture('dateline');
const bytes = (a) => a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength);
const subIndex = JSON.parse(new TextDecoder().decode(fx.files['index.json']));

const fetched = [];
const getCopernicus = async (path) => {
  fetched.push(path);
  const f = fx.files[path];
  return f ? bytes(f) : null;
};
const seaTile = async (z, x, y) => {
  const t = fx.seaTiles[`${z}/${x}/${y}`];
  assert.ok(t, `sea tile ${z}/${x}/${y} is not in the fixture`);
  return Float32Array.from(t, (e) => e / 8);
};

const sameBits = (got, want, what) => {
  assert.equal(got.length, want.length, `${what}: length`);
  let differ = 0, worst = 0;
  for (let i = 0; i < want.length; i++) {
    if (!Object.is(got[i], want[i])) differ++;
    worst = Math.max(worst, Math.abs(got[i] - want[i]));
  }
  assert.ok(worst <= 0.05, `${what}: off by up to ${worst}`);
  assert.equal(differ, 0, `${what}: ${differ} values differ (by up to ${worst})`);
};

test('datelineWeight is earth_dateline.dateline_weight, exact at the strip and the blend edges', () => {
  sameBits(datelineWeight(fx.probe.lon), fx.probe.weight, 'probe weights');
  const w = datelineWeight(Float64Array.of(180.0, -180.0, 180 - STRIP_DEG, -180 + STRIP_DEG, 180 - STRIP_DEG - BLEND_DEG));
  assert.deepEqual([...w], [1, 1, 1, 1, 0]);
  for (const key of ['east', 'west']) sameBits(datelineWeight(fx.windows[key].lons), fx.windows[key].weight, 'window weights');
});

test('touchesStrip is earth_dateline.touches_strip', () => {
  for (const [a, b, want] of fx.touches) assert.equal(touchesStrip(a, b), want, `${a}..${b}`);
  // The brief expected (178, 179) to miss; the strip and its blend start at 178.49375, so it touches
  assert.equal(touchesStrip(178, 179), true);
  assert.equal(touchesStrip(178, 178.4), false);
  assert.equal(touchesStrip(178.5, 179.5), true);
});

test('the Copernicus pieces: a tile not listed is open ocean, an omitted chunk is zeros, tiles not asked are refused', async () => {
  const src = copernicusSource(subIndex, getCopernicus);
  assert.deepEqual(subIndex.asked, [[-86, 85, 178, -179]]);
  assert.equal(subIndex.tiles.Copernicus_DSM_COG_10_S17_00_E179_00_DEM.dtype, 'f32');
  assert.equal(src.tile(-18, 179), null);
  assert.throws(() => src.tile(-17, 177), /no Copernicus data was cut/);
  const t = src.tile(-17, 179);
  assert.equal(t.name, 'Copernicus_DSM_COG_10_S17_00_E179_00_DEM');
  assert.deepEqual([t.h, t.w], [300, 300]);
  fetched.length = 0;
  const corner = await src.read(t, 0, 10, 0, 10); // chunk 0_0: all zeros, not cut
  assert.ok(corner.every((x) => x === 0) && corner.length === 100);
  assert.deepEqual(fetched, []);
  const some = await src.read(t, 120, 140, 120, 140); // across four chunks
  assert.deepEqual(fetched.sort(), ['Copernicus_DSM_COG_10_S17_00_E179_00_DEM/1_1.binz']);
  assert.equal(some.length, 400);
});

for (const key of ['east', 'west']) {
  test(`blendDateline matches earth_dateline.blend_dateline to the bit (${key} of 180)`, async () => {
    const win = fx.windows[key];
    const n = win.lons.length;
    const elev = { data: Float32Array.from(win.terrarium), ny: n, nx: n };
    const src = copernicusSource(subIndex, getCopernicus);
    const out = await blendDateline(elev, win.lons, win.lats, fx.footprint, { copernicus: src, getTile: seaTile });
    sameBits(out.data, win.blended, 'blended');
    assert.ok(Array.from(win.terrarium).some((x, i) => x !== out.data[i]));
  });

}

for (const key of ['east', 'west', 'north']) {
  test(`readClimate matches earth_closeup.read_climate past the raster's edge (${key}), whatever the order of the pieces`, async () => {
    const win = fx.windows[key];
    const get = async (path) => {
      const id = path.replace('.climate.binz', '');
      return win.climatePieces[id] ? bytes(win.climatePieces[id]) : null;
    };
    const ids = piecesFor(win.lat, win.lon, win.km).climate;
    for (const order of [ids, [...ids].reverse()]) {
      const { climate } = await loadPieces({ climate: order, hydro: [] }, get);
      const got = readClimate(win.u, win.v, climate, fx.climateGrids[win.grid]);
      for (const k of ['temp', 'precip', 'season']) sameBits(got[k].data, win.climate[k], `${key} ${k}`);
    }
  });
}

test('blendDateline leaves ground away from the strip alone and reads nothing', async () => {
  const lons = Float64Array.from({ length: 8 }, (_, i) => 170 + i * 0.1);
  const lats = Float64Array.from({ length: 8 }, (_, i) => -16 - i * 0.1);
  const elev = { data: new Float32Array(64).fill(5), ny: 8, nx: 8 };
  const deps = { copernicus: { tile: () => assert.fail('read a tile') }, getTile: () => assert.fail('read a sea tile') };
  assert.equal(await blendDateline(elev, lons, lats, 100, deps), elev);
});

test('checkRequest takes Taveuni, and refuses a close-up whose Copernicus ground is too much to fetch', () => {
  const taveuni = { name: 'Taveuni', lat: -16.85, lon: 179.95, km: 45 };
  assert.doesNotThrow(() => checkRequest(taveuni));
  assert.doesNotThrow(() => checkRequest(taveuni, 2048, { boxes: [], subs: { 30: subIndex } }));
  // The same tiles, each chunk now 2 MB
  const heavy = structuredClone(subIndex);
  for (const t of Object.values(heavy.tiles)) t.bytes = t.bytes.map(() => 2e6);
  assert.ok(copernicusFetchBytes(taveuni, 2048, { boxes: [], subs: { 30: heavy } }) > 8e6);
  heavy.tiles.Copernicus_DSM_COG_10_S17_00_E179_00_DEM.bytes[0] = 30e6;
  assert.throws(() => checkRequest(taveuni, 2048, { boxes: [], subs: { 30: heavy } }), /too much ground data near 180°.*smaller/);
});

test('a small bake at Taveuni fetches the Copernicus chunks it reads and bakes', async () => {
  const win = fx.windows.east;
  const req = { name: 'Taveuni', lat: win.lat, lon: win.lon, km: win.km };
  const ids = piecesFor(req.lat, req.lon, req.km);
  const tiles = Object.fromEntries(ids.climate.filter((id) => win.climatePieces[id]).map((id) => [id, { pieces: ['climate'], ice: false }]));
  const dry = { piece: 'dry.binz', size: 16384, version: 6 }; // with no cells: nothing there is a dry basin
  const index = { version: 6, tiles, climateGrid: fx.climateGrids.south, defects: [], copernicus: { 30: { index: 'copernicus/index.json' } }, dry };
  const asked = [];
  const getPiece = async (path) => {
    asked.push(path);
    if (path === 'index.json') return bytes(new TextEncoder().encode(JSON.stringify(index)));
    if (path.startsWith('copernicus/')) return getCopernicus(path.slice('copernicus/'.length));
    if (path === 'dry.binz') return bytes(gzipSync(new Uint8Array(4)));
    const id = path.replace('.climate.binz', '');
    return win.climatePieces[id] ? bytes(win.climatePieces[id]) : null;
  };
  const getTile = async (z, x, y) => (z === 6 ? seaTile(z, x, y) : new Float32Array(256 * 256).fill(-300));
  const out = await bakeCloseup(req, { getTile, getPiece }, { tilePx: 128 });
  assert.ok(asked.includes('copernicus/index.json'));
  assert.ok(asked.some((p) => /^copernicus\/Copernicus_DSM_COG_10_S17_00_(E179|W180)_00_DEM\/\d+_\d+\.binz$/.test(p)));
  assert.ok(out.meta.maxElev > 0, 'the islands are land');
  assert.ok(!asked.some((p) => p.startsWith('copernicus90/')), 'GLO-90 is not read away from the areas');
  // an index without the "30" set refuses a pin on the strip
  const plain = async (path) => (path === 'index.json' ? bytes(new TextEncoder().encode(JSON.stringify({ ...index, copernicus: {} }))) : getPiece(path));
  await assert.rejects(bakeCloseup(req, { getTile, getPiece: plain }, { tilePx: 128 }), /no ground data near 180°/);
});
