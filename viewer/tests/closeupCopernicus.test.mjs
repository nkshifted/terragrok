import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  areaSea, areaWeight, blendCopernicus, quantise, quantisedSource, roundHalfEven, touchesArea,
} from '../src/closeupBake/copernicus.js';
import { FAKE_BLOCK_PX, FAKE_LAND_MAX_M, FAKE_RIM_PX, SEA_REACH_PX } from '../src/closeupBake/constants.js';
import { MAX_COPERNICUS_BYTES, SEA_Z, blendDateline, copernicusSource } from '../src/closeupBake/dateline.js';
import { readElevation } from '../src/closeupBake/elevation.js';
import { bakeCloseup, checkRequest, copernicusFetchBytes } from '../src/closeupBake/bake.js';
import { piecesFor } from '../src/closeupBake/pieces.js';
import { loadFixture } from './closeupFixtures.mjs';

// The cases of tests/test_earth_copernicus.py, with the same numbers, then the pieces and the bake.
const PX = 1.0 / 3600.0;
const lonLatToMerc = (lon, lat) => [(lon + 180) / 360, 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)];
const bytes = (a) => a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength);
const close = (got, want, atol, what = '') => {
  assert.equal(got.length, want.length, `${what} length`);
  for (let i = 0; i < want.length; i++) assert.ok(Math.abs(got[i] - want[i]) <= atol, `${what}[${i}]: ${got[i]} vs ${want[i]}`);
};
const flat = (value) => async () => new Float32Array(256 * 256).fill(value);

/**
 * A Copernicus source of 3600 x 3600 tiles (GLO-30's transform) whose pixels are `height(row, col)`,
 * or null tiles (open ocean) when `height` is null. `seen` collects the tiles asked for.
 */
function fakeSource(height, seen = []) {
  return {
    tile(la, lo) {
      seen.push([la, lo]);
      if (!height) return null;
      return { name: `t${la}_${lo}`, h: 3600, w: 3600, a: PX, c: lo - PX / 2, e: -PX, f: la + 1 + PX / 2, entry: { dtype: 'f32' } };
    },
    bytes: () => 0,
    async read(t, r0, r1, c0, c1) {
      const out = new Float32Array((r1 - r0) * (c1 - c0));
      for (let y = r0; y < r1; y++) for (let x = c0; x < c1; x++) out[(y - r0) * (c1 - c0) + (x - c0)] = height(y, x);
      return out;
    },
  };
}
const grid = (rows) => ({ data: Float32Array.from(rows.flat()), ny: rows.length, nx: rows[0].length });

test('north weight ramps from 59.5 to 60', () => {
  close(areaWeight(new Float64Array(4), Float64Array.of(59.4, 59.75, 60.0, 80.0), []), [0.0, 0.5, 1.0, 1.0], 1e-12);
});

test('box weight is one inside and ramps outside', () => {
  const box = [[10.0, 20.0, 11.0, 21.0]];
  const lon = Float64Array.of(10.5, 11.025, 11.025, 11.06);
  const lat = Float64Array.of(20.5, 20.5, 21.025, 20.5);
  close(areaWeight(lon, lat, box), [1.0, 0.5, 0.5, 0.0], 1e-9);
});

test('touchesArea', () => {
  const box = [[10.0, 20.0, 11.0, 21.0]];
  assert.equal(touchesArea(0, 1, 40, 41, []), false);
  assert.equal(touchesArea(0, 1, 59.6, 61, []), true);
  assert.equal(touchesArea(11.04, 12, 20.5, 20.6, box), true);
  assert.equal(touchesArea(11.06, 12, 20.5, 20.6, box), false);
  assert.equal(touchesArea(179, -179, 20.5, 20.6, [[-180, 20, 180, 21]]), false, 'a wrapping rectangle touches only through the north');
});

test('quantised rounds to quarter metres', () => {
  const got = quantise(Float32Array.of(1.12, -0.13, 8191.7, 0.0), 'tile');
  assert.ok(got instanceof Float32Array);
  assert.deepEqual([...got], [1.0, -0.25, 8191.75, 0.0]);
});

test('quantised refuses out of range', () => {
  assert.throws(() => quantise(Float32Array.of(8192.2), 'tile'), /beyond/);
  assert.throws(() => quantise(Float32Array.of(-8192.0), 'tile'), /beyond/);
});

test('quantised rounds ties to even (np.round, not Math.round)', () => {
  const got = quantise(Float32Array.of(0.125, 0.375, -0.125, 0.625), 'tile');
  assert.ok(Object.is(got[0], 0) && got[1] === 0.5 && Object.is(got[2], -0) && got[3] === 0.5, [...got].join());
  assert.deepEqual([0.5, 1.5, 2.5, -0.5, -1.5, -2.5, 2.4999, 2.5001, -2.5001].map(roundHalfEven), [0, 2, 2, -0, -2, -2, 2, 3, -3]);
});

test('i16 chunk decodes to the quantised heights', async () => {
  const k = Int16Array.of(4, -1, 32767, 0, 49, -32767); // 2 x 3 pixels, one chunk
  const raw = new Uint8Array(12);
  const le = new Uint8Array(k.buffer);
  for (let i = 0; i < 6; i++) { raw[i] = le[2 * i]; raw[6 + i] = le[2 * i + 1]; }
  const name = 'Copernicus_DSM_COG_30_N61_00_E010_00_DEM';
  const sub = {
    chunk: 4, asked: [[59, 85, -180, 179]],
    tiles: { [name]: { shape: [2, 3], transform: [1 / 3, 0, 10, 0, -0.5, 62], dtype: 'i16', chunks: [0], bytes: [99] } },
  };
  const src = copernicusSource(sub, async (path) => (path === `${name}/0_0.binz` ? bytes(gzipSync(raw)) : null), '90');
  const t = src.tile(61, 10);
  assert.equal(t.name, name);
  assert.equal(src.tile(61, 11), null, 'asked and not listed: open ocean');
  assert.throws(() => src.tile(40, 10), /no Copernicus data was cut/);
  assert.equal(src.bytes(t, 0, 2, 0, 3), 99);
  const got = await src.read(t, 0, 2, 0, 3);
  assert.deepEqual([...got], [1.0, -0.25, 8191.75, 0.0, 12.25, -8191.75]);
  assert.deepEqual([...await quantisedSource(src).read(t, 0, 2, 0, 3)], [...got], 'quantising again changes nothing');
});

test('a wrapping asked rectangle covers 179 and -180', () => {
  const src = copernicusSource({ chunk: 4, asked: [[66, 66, 179, -180]], tiles: {} }, async () => null, '30');
  assert.equal(src.tile(66, 179), null);
  assert.equal(src.tile(66, -180), null);
  assert.throws(() => src.tile(66, -179), /no Copernicus data was cut/);
  assert.throws(() => src.tile(66, 178), /no Copernicus data was cut/);
});

// Zoom-6 pixel (px, py)'s centre
function pixelPosition(px, py) {
  const world = 256 * 2 ** SEA_Z;
  const lon = ((px + 0.5) / world) * 360.0 - 180.0;
  const lat = (2 * Math.atan(Math.exp(Math.PI * (1 - (2 * (py + 0.5)) / world))) - Math.PI / 2) * (180 / Math.PI);
  return [Float64Array.of(lon), Float64Array.of(lat)];
}

test('area_sea keeps own depth and replaces fake land', async () => {
  const getTile = async () => {
    const t = new Float32Array(256 * 256).fill(-40.0);
    for (let r = 100; r < 103; r++) for (let c = 100; c < 103; c++) t[r * 256 + c] = 3.0;
    return t;
  };
  const world = 256 * 2 ** SEA_Z;
  const px = 32 * 256 + 101.5, py = 20 * 256 + 101.5;
  const lon = (px / world) * 360.0 - 180.0;
  const lat = (2 * Math.atan(Math.exp(Math.PI * (1 - (2 * py) / world))) - Math.PI / 2) * (180 / Math.PI);
  // Copernicus open sea: but a 3 x 3 block leaves no rim
  const out = await areaSea(Float64Array.of(lon, lon), Float64Array.of(lat, lat), Float64Array.of(-5.0, 3.0), getTile, fakeSource(null));
  close(out, [-5.0, -40.0], 1e-7);
});

// --- the rim round fake land (the Kanin outline): the cases of tests/test_earth_copernicus.py

// Zoom-6 real sea at -40 m with a size x size block of `height` at columns/rows 100.. of tile (32, 20)
const blockWorld = (height = 3.0, size = 7, tile = [32, 20]) => async (z, x, y) => {
  const t = new Float32Array(256 * 256).fill(-40.0);
  if (x === tile[0] && y === tile[1]) for (let r = 100; r < 100 + size; r++) for (let c = 100; c < 100 + size; c++) t[r * 256 + c] = height;
  return t;
};
const rowPositions = (cols, row = 103) => [
  Float64Array.from(cols, (c) => pixelPosition(32 * 256 + c, 0)[0][0]),
  new Float64Array(cols.length).fill(pixelPosition(0, 20 * 256 + row)[1][0]),
];
const fill1 = async (lon, lat, i, getTile) => (await areaSea(lon.subarray(i, i + 1), lat.subarray(i, i + 1), Float64Array.of(3.0), getTile, fakeSource(null)))[0];

test('fake rim constants', () => {
  assert.deepEqual([FAKE_LAND_MAX_M, FAKE_BLOCK_PX, FAKE_RIM_PX], [10.0, 5, 1]);
});

test('area_sea rim beside fake land takes the fill', async () => {
  const getTile = blockWorld();
  const [lon, lat] = rowPositions([97, 98, 99, 103, 107, 108]);
  const out = await areaSea(lon, lat, new Float64Array(6).fill(-20.0), getTile, fakeSource(null));
  const fill = await fill1(lon, lat, 2, getTile);
  assert.ok(fill < -30.0);
  assert.deepEqual([...out], [-20.0, -20.0, fill, await fill1(lon, lat, 3, getTile), await fill1(lon, lat, 4, getTile), -20.0]);
});

test('area_sea rim also above and below the block', async () => {
  const rows = [98, 99, 107, 108];
  const lon = Float64Array.from(rows, () => pixelPosition(32 * 256 + 103, 0)[0][0]);
  const lat = Float64Array.from(rows, (r) => pixelPosition(0, 20 * 256 + r)[1][0]);
  const out = await areaSea(lon, lat, new Float64Array(4).fill(-20.0), blockWorld(), fakeSource(null));
  assert.ok(out[0] === -20.0 && out[3] === -20.0);
  assert.ok(out[1] < -30.0 && out[2] < -30.0, [...out].join());
});

test('area_sea keeps own beside a block smaller than five', async () => {
  const [lon, lat] = rowPositions([99]);
  assert.deepEqual([...await areaSea(lon, lat, Float64Array.of(-20.0), blockWorld(3.0, 4), fakeSource(null))], [-20.0]);
});

test('area_sea keeps own beside fake land above ten metres', async () => {
  const [lon, lat] = rowPositions([99]);
  assert.deepEqual([...await areaSea(lon, lat, Float64Array.of(-20.0), blockWorld(10.25), fakeSource(null))], [-20.0]);
  assert.ok((await areaSea(lon, lat, Float64Array.of(-20.0), blockWorld(10.0), fakeSource(null)))[0] < -30.0);
});

test('area_sea keeps own where Copernicus has land under the block', async () => {
  const [lon, lat] = rowPositions([99]);
  assert.deepEqual([...await areaSea(lon, lat, Float64Array.of(-20.0), blockWorld(), fakeSource(() => 200.0))], [-20.0]);
});

test('area_sea rim is the same alone and in a bigger window', async () => {
  const getTile = blockWorld();
  const cols = [96, 97, 98, 99, 100, 106, 107, 108, 109];
  const [lon, lat] = rowPositions(cols);
  const own = Float64Array.of(-20.0, -3.0, -20.0, -20.0, 3.0, 3.0, -20.0, -20.0, -7.0);
  const [farLon, farLat] = rowPositions([60, 70], 100);
  const together = (await areaSea(Float64Array.of(...farLon, ...lon), Float64Array.of(...farLat, ...lat), Float64Array.of(-5.0, -6.0, ...own),
    getTile, fakeSource(null))).subarray(2);
  const alone = [];
  for (let i = 0; i < cols.length; i++) {
    alone.push((await areaSea(lon.subarray(i, i + 1), lat.subarray(i, i + 1), own.subarray(i, i + 1), getTile, fakeSource(null)))[0]);
  }
  assert.deepEqual([...together], alone);
  assert.ok(alone[0] === -20.0 && alone[3] < -30.0 && alone[8] === -7.0);
});

test('area_sea refuses a rim it has no GLO-90 for, and reads none without one', async () => {
  const [lon, lat] = rowPositions([99]);
  await assert.rejects(areaSea(lon, lat, Float64Array.of(-20.0), blockWorld(), null), /no Copernicus ground data/);
  // no fake-land candidate near (all real sea): nothing to read
  close(await areaSea(lon, lat, Float64Array.of(-20.0), flat(-40.0), null), [-20.0], 0);
});

test('a fine blend loads GLO-90 for the rim only where fake land is near', async () => {
  const [lonRim, lat] = pixelPosition(32 * 256 + 99, 8 * 256 + 103);
  let loads = 0;
  const cop90 = async () => { loads++; return fakeSource(null); };
  const deps = { boxes: [], cop30: fakeSource(null), cop90, getTile: flat(-40.0) };
  await blendCopernicus(grid([[-20.0]]), Float64Array.of(lonRim[0]), lat, 30.0, true, deps);
  assert.equal(loads, 0, 'no fake land near: GLO-90 not loaded');
  const out = await blendCopernicus(grid([[-20.0, -20.0]]), Float64Array.of(lonRim[0], lonRim[0] + 1e-4), lat, 30.0, true,
    { ...deps, getTile: blockWorld(3.0, 7, [32, 8]) });
  assert.equal(loads, 1, 'loaded once');
  assert.ok(out.data[0] < -30.0, `${out.data[0]}`);
});

test('blend gives the rim the fill', async () => {
  const [lonRim, lat] = pixelPosition(32 * 256 + 99, 8 * 256 + 103);
  const [lonOut] = pixelPosition(32 * 256 + 97, 8 * 256 + 103);
  assert.ok(lat[0] > 60.5);
  const out = await blendCopernicus(grid([[-20.0, -20.0]]), Float64Array.of(lonOut[0], lonRim[0]), lat, 500.0, false,
    { boxes: [], cop90: fakeSource(null), getTile: blockWorld(3.0, 7, [32, 8]) });
  assert.ok(out.data[0] === -20.0 && out.data[1] < -30.0, [...out.data].join());
});

for (const [dcol, drow, reached] of [[8, 0, true], [-8, 0, true], [0, 8, true], [0, -8, true], [8, 8, true],
  [9, 0, false], [-9, 0, false], [0, 9, false], [0, -9, false], [9, 9, false]]) {
  test(`area_sea reach is eight pixels (${dcol}, ${drow})`, async () => {
    assert.equal(SEA_REACH_PX, 8);
    const getTile = async (z, x, y) => {
      const t = new Float32Array(256 * 256).fill(-40.0);
      if (x === 32 && y === 20) t[(100 + drow) * 256 + 100 + dcol] = -90.0;
      return t;
    };
    const [lon, lat] = pixelPosition(32 * 256 + 100, 20 * 256 + 100);
    const out = await areaSea(lon, lat, Float64Array.of(3.0), getTile);
    if (reached) assert.ok(out[0] < -40.0 - 1e-6, `${out[0]}`);
    else close(out, [-40.0], 1e-9);
  });
}

// Zoom-6 tiles all fake land (3 m) but for the real-sea pixels `real` [[col, row, height]] of tile (32, 20)
const fakeLandWith = (real) => async (z, x, y) => {
  const t = new Float32Array(256 * 256).fill(3.0);
  if (x === 32 && y === 20) for (const [c, r, v] of real) t[r * 256 + c] = v;
  return t;
};

test('area_sea weights favour nearer pixels', async () => {
  const [lon, lat] = pixelPosition(32 * 256 + 100, 20 * 256 + 100);
  const out = await areaSea(lon, lat, Float64Array.of(3.0), fakeLandWith([[101, 100, -10.0], [104, 100, -100.0]]));
  const w1 = 1.0 / 2.0, w4 = 1.0 / 17.0;
  assert.equal(out[0], (0.0 + w1 * -10.0 + w4 * -100.0) / (0.0 + w1 + w4));
  assert.ok(out[0] < -10.0 && out[0] > -55.0);
});

test('area_sea without real sea in reach is the ceiling', async () => {
  const [lon, lat] = pixelPosition(32 * 256 + 100, 20 * 256 + 100);
  close(await areaSea(lon, lat, Float64Array.of(3.0), fakeLandWith([[109, 100, -50.0]])), [-1.0], 0);
});

test('area_sea wide fake land block takes the real sea round it', async () => {
  // A fake-land block 25 pixels wide (columns 88..112) in real sea deepening eastward
  const getTile = async (z, x, y) => {
    const t = new Float32Array(256 * 256);
    for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) t[r * 256 + c] = -20.0 - c / 8.0;
    if (x === 32 && y === 20) for (let r = 60; r < 160; r++) for (let c = 88; c < 113; c++) t[r * 256 + c] = 3.0;
    return t;
  };
  const cols = [89, 92, 96, 100, 104, 108, 111];
  const lon = Float64Array.from(cols, (c) => pixelPosition(32 * 256 + c, 0)[0][0]);
  const lat = new Float64Array(cols.length).fill(pixelPosition(0, 20 * 256 + 110)[1][0]);
  const out = await areaSea(lon, lat, new Float64Array(cols.length).fill(3.0), getTile);
  close(out.subarray(2, 5), [-1.0, -1.0, -1.0], 0);
  for (const k of [0, 1, 5, 6]) assert.ok(out[k] < -20.0, `${k}: ${out[k]}`);
  assert.ok(out[6] < out[0] && out[5] < out[1]);
  assert.ok(out[0] > -20.0 - 87 / 8.0 && out[0] < -20.0 - 81 / 8.0);
  assert.ok(out[1] > -20.0 - 87 / 8.0 && out[1] < -20.0 - 84 / 8.0);
});

test('area_sea across 180 matches each position alone', async () => {
  const getTile = async (z, x) => {
    const t = new Float32Array(256 * 256).fill(-40.0);
    if (x === 0) for (let r = 0; r < 256; r++) t[r * 256 + 2] = -70.0;
    return t;
  };
  const lon = Float64Array.of(179.99, -179.99, 179.9), lat = Float64Array.of(70.0, 70.0, 70.0);
  const own = Float64Array.of(3.0, 3.0, 3.0);
  const together = await areaSea(lon, lat, own, getTile);
  for (let i = 0; i < 3; i++) {
    const alone = await areaSea(lon.subarray(i, i + 1), lat.subarray(i, i + 1), own.subarray(i, i + 1), getTile);
    assert.equal(together[i], alone[0]);
  }
  assert.ok(together[0] < -40.0 - 1e-6 && together[1] < -40.0 - 1e-6);
});

test('area_sea on a pixel edge ignores the other positions', async () => {
  // 67.5 W is the west edge of zoom-6 column 5120: beside a position to its west, _unwrap put it
  // an ulp low, in column 5119, whose 8-pixel reach takes in column 5111 (earth_x24_y06 / earth_x25_y06)
  const getTile = async (z, x) => {
    const t = new Float32Array(256 * 256).fill(-40.0);
    if (x === 19) for (let r = 0; r < 256; r++) t[r * 256 + 5111 - 19 * 256] = -90.0;
    return t;
  };
  const alone = await areaSea(Float64Array.of(-67.5), Float64Array.of(81.5), Float64Array.of(3.0), getTile);
  const beside = await areaSea(Float64Array.of(-67.5, -67.74621397166585), Float64Array.of(81.5, 81.5), Float64Array.of(3.0, 3.0), getTile);
  close(alone, [-40.0], 1e-9);
  close(beside.subarray(0, 1), alone, 0);
});

test('blend reads nothing away from the areas', async () => {
  const calls = [];
  const spy = { tile: (...a) => { calls.push(a); return null; } };
  const terr = grid([[10, 10, 10], [10, 10, 10], [10, 10, 10]]);
  const getTile = (...a) => { calls.push(a); return flat(0)(); };
  const out = await blendCopernicus(terr, Float64Array.of(5.0, 5.1, 5.2), Float64Array.of(40.0, 40.5, 41.0), 100.0, false,
    { boxes: [], cop30: spy, cop90: spy, getTile });
  assert.equal(out, terr);
  assert.deepEqual(calls, []);
});

test('blend takes Copernicus north of 60 and Terrarium south of 59.5', async () => {
  const terr = grid([[10, 10], [10, 10], [10, 10]]);
  const out = await blendCopernicus(terr, Float64Array.of(5.4, 5.5), Float64Array.of(59.0, 59.75, 60.5), 500.0, false,
    { boxes: [], cop90: fakeSource(() => 200.0), getTile: flat(-30.0) });
  assert.notEqual(out, terr);
  assert.deepEqual([...out.data.subarray(0, 2)], [10.0, 10.0]); // weight 0
  close(out.data.subarray(2, 4), [105.0, 105.0], 1e-3); // 0.5 * 200 + 0.5 * 10
  close(out.data.subarray(4, 6), [200.0, 200.0], 1e-3);
  assert.ok(terr.data.every((x) => x === 10.0));
});

test('blend sea keeps own depth under Copernicus sea', async () => {
  const out = await blendCopernicus(grid([[-7.0, 4.0]]), Float64Array.of(5.0, 5.2), Float64Array.of(61.0), 500.0, false,
    { boxes: [], cop90: fakeSource(null), getTile: flat(-30.0) });
  close(out.data, [-7.0, -30.0], 1e-6);
});

test('fine selects GLO-30, else GLO-90', async () => {
  const n30 = [], n90 = [];
  const deps = { boxes: [], cop30: fakeSource(null, n30), cop90: fakeSource(null, n90), getTile: flat(-30.0) };
  const args = [grid([[10.0]]), Float64Array.of(5.5), Float64Array.of(61.5), 30.0];
  await blendCopernicus(...args, true, deps);
  assert.ok(n30.length && !n90.length);
  n30.length = 0;
  await blendCopernicus(...args, false, deps);
  assert.ok(n90.length && !n30.length);
});

test('blend per-row footprints reach the ground reader', async () => {
  // Heights that grow as the square of the column: a footprint's mean depends on its width
  const src = fakeSource((r, c) => 0.25 * Math.round(((c % 900) ** 2) / 2000));
  const deps = { boxes: [], cop90: src, getTile: flat(-30.0) };
  const lons = Float64Array.of(5.0, 5.1, 5.2), lats = Float64Array.of(61.0, 62.0);
  const both = await blendCopernicus(grid([[0, 0, 0], [0, 0, 0]]), lons, lats, Float64Array.of(100.0, 2000.0), false, deps);
  const row0 = await blendCopernicus(grid([[0, 0, 0]]), lons, lats.subarray(0, 1), 100.0, false, deps);
  const row1 = await blendCopernicus(grid([[0, 0, 0]]), lons, lats.subarray(1, 2), 2000.0, false, deps);
  assert.deepEqual([...both.data], [...row0.data, ...row1.data]);
  const wrong = await blendCopernicus(grid([[0, 0, 0]]), lons, lats.subarray(1, 2), 100.0, false, deps);
  assert.notDeepEqual([...wrong.data], [...row1.data]);
});

test('blend uses boxes south of 60', async () => {
  const out = await blendCopernicus(grid([[10, 10, 10, 10]]), Float64Array.of(5.5, 6.025, 6.1, 4.0), Float64Array.of(40.5), 500.0, false,
    { boxes: [[5.0, 40.0, 6.0, 41.0]], cop90: fakeSource(() => 200.0), getTile: flat(-30.0) });
  close(out.data, [200.0, 105.0, 10.0, 10.0], 1e-3);
});

test('blend mixes own sea and fake land in one window', async () => {
  const out = await blendCopernicus(grid([[-7.0, 4.0, -0.5, -12.0]]), Float64Array.of(5.0, 5.2, 5.4, 5.6), Float64Array.of(61.0), 500.0, false,
    { boxes: [], cop90: fakeSource(null), getTile: flat(-30.0) });
  close(out.data, [-7.0, -30.0, -30.0, -12.0], 1e-6);
});

test('blend refuses to read an area it has no Copernicus data for', async () => {
  await assert.rejects(
    blendCopernicus(grid([[1.0]]), Float64Array.of(5.0), Float64Array.of(61.0), 500.0, false, { boxes: [], getTile: flat(-30.0) }),
    /no Copernicus ground data/,
  );
});

// The fixture: earth_copernicus.blend_copernicus (and earth_dateline.blend_dateline after it, on the
// strip) from synthetic tiles cut by closeup_pieces.cut_copernicus (closeup_fixtures.py, section copernicus)
const fx = loadFixture('copernicus');
const setOf = (which) => {
  const files = fx.files[which];
  const sub = JSON.parse(new TextDecoder().decode(files['index.json']));
  return copernicusSource(sub, async (path) => (files[path] ? bytes(files[path]) : null), which);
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
  assert.equal(differ, 0, `${what}: ${differ} values differ (by up to ${worst})`);
};

for (const key of ['north', 'box', 'strip']) {
  test(`blendCopernicus matches earth_copernicus.blend_copernicus to the bit (${key})`, async () => {
    const win = fx.windows[key];
    const n = win.lons.length;
    const lon2 = new Float64Array(n * n), lat2 = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { lon2[i * n + j] = win.lons[j]; lat2[i * n + j] = win.lats[i]; }
    sameBits(areaWeight(lon2, lat2, fx.boxes), win.weight, 'weight');
    const elev = { data: Float32Array.from(win.terrarium), ny: n, nx: n };
    const deps = { boxes: fx.boxes, cop30: setOf('30'), cop90: setOf('90'), getTile: seaTile };
    const out = await blendCopernicus(elev, win.lons, win.lats, win.footprint, win.fine, deps);
    sameBits(out.data, win.blended, 'blended');
    if (key === 'north') assert.ok(win.rimCells > 0, 'the rim round the fake-land block changed some cells');
    assert.ok(out.data.some((x, i) => x !== win.terrarium[i]), 'the blend changed something');
    assert.ok(out.data.some((x, i) => x === win.terrarium[i]), 'and left something alone');
    if (win.final) {
      const final = await blendDateline(out, win.lons, win.lats, win.footprint, { copernicus: setOf('30'), getTile: seaTile });
      sameBits(final.data, win.final, 'then the strip');
    }
  });
}

test('readElevation reads GLO-30 for pixels under FINE_BELOW_M, GLO-90 otherwise, and the area before the strip', async () => {
  const ground = async () => new Float32Array(256 * 256).fill(100.0);
  const [uc, vc] = lonLatToMerc(7.66, 45.98);
  const box = [[7.0, 45.5, 8.3, 46.5]];
  for (const [m, fine] of [[22.0, true], [68.0, false]]) {
    const n30 = [], n90 = [];
    const span = (63 * m) / (40075017.0 * Math.cos((45.98 * Math.PI) / 180));
    const a = Float64Array.from({ length: 64 }, (_, i) => (-0.5 + i / 63) * span);
    await readElevation(a.map((x) => uc + x), a.map((x) => vc + x), m, ground,
      { boxes: box, cop30: fakeSource(null, n30), cop90: fakeSource(null, n90) });
    assert.equal(n30.length > 0, fine);
    assert.equal(n90.length > 0, !fine);
  }
  // Near 180 degrees in the north: the area (GLO-90 here) is read before the strip (GLO-30)
  const order = [];
  const tagged = (tag) => ({ ...fakeSource(null), tile: () => { order.push(tag); return null; } });
  const [u0, v0] = lonLatToMerc(179.9, 66.0);
  const span = (63 * 300) / (40075017.0 * Math.cos((66 * Math.PI) / 180));
  const a = Float64Array.from({ length: 64 }, (_, i) => (-0.5 + i / 63) * span);
  await readElevation(a.map((x) => u0 + x), a.map((x) => v0 + x), 300, ground, { boxes: [], cop30: tagged('30'), cop90: tagged('90') });
  assert.ok(order.includes('30') && order.includes('90'));
  assert.ok(order.lastIndexOf('90') < order.indexOf('30'), order.join());
});

// --- the bake: index version 6, the sub-indexes it loads, and the byte limit

// A climate piece (closeup_pieces.pack_climate's layout) over a box: CHELSA's uint16 raw values, constant
function climatePiece(west, north, w, h, d) {
  const head = 8 + 56 * 3;
  const buf = new ArrayBuffer(head + 3 * 2 * w * h);
  const dv = new DataView(buf);
  dv.setUint32(0, 0x4c434754, true);
  dv.setUint32(4, 3, true);
  [[2750, 0.1, -273.15], [5000, 0.1, 0.0], [50000, 0.01, 0.0]].forEach(([value, scale, offset], b) => {
    const r = 8 + 56 * b;
    dv.setFloat64(r, west, true); dv.setFloat64(r + 8, north, true); dv.setFloat64(r + 16, d, true); dv.setFloat64(r + 24, d, true);
    dv.setUint32(r + 32, w, true); dv.setUint32(r + 36, h, true); dv.setFloat64(r + 40, scale, true); dv.setFloat64(r + 48, offset, true);
    new Int16Array(buf, head + 2 * w * h * b, w * h).fill(value - 32768);
  });
  return bytes(gzipSync(new Uint8Array(buf)));
}

// A Copernicus set over `rects`: every tile in `present` listed (40 x 40 pixels, 2 x 2 chunks of
// 20 at `size` bytes each, all at `height` metres), the others asked and missing. As closeup_pieces
// cuts them, set "30" holds f32 tiles at the strip's longitude floors and i16 tiles elsewhere.
function copernicusSet(which, rects, present, { height = 400.0, size = 1000 } = {}) {
  const tiles = {}, files = {};
  const k = Math.round(height / 0.25);
  for (const [la, lo] of present) {
    const name = `Copernicus_DSM_COG_${which === '30' ? 10 : 30}_${la >= 0 ? 'N' : 'S'}${String(Math.abs(la)).padStart(2, '0')}_00_`
      + `${lo >= 0 ? 'E' : 'W'}${String(Math.abs(lo)).padStart(3, '0')}_00_DEM`;
    const f32 = which === '30' && [178, 179, -180, -179].includes(lo);
    tiles[name] = {
      shape: [40, 40], transform: [1 / 40, 0, lo, 0, -1 / 40, la + 1], dtype: f32 ? 'f32' : 'i16', chunks: [0, 1, 2, 3], bytes: [size, size, size, size],
    };
    const le = f32 ? new Uint8Array(Float32Array.of(height).buffer) : Uint8Array.of(k & 0xff, (k >> 8) & 0xff);
    const raw = new Uint8Array(400 * le.length);
    le.forEach((b, plane) => raw.fill(b, 400 * plane, 400 * (plane + 1)));
    const blob = bytes(gzipSync(raw));
    for (const c of ['0_0', '0_1', '1_0', '1_1']) files[`${name}/${c}.binz`] = blob;
  }
  return { sub: { chunk: 20, asked: rects, tiles }, files };
}

function bakeServer({ lat, lon, km, sets = {}, defects = [], version = 6 }) {
  const ids = piecesFor(lat, lon, km);
  const served = new Map();
  for (const id of ids.climate) served.set(`${id}.climate.binz`, climatePiece(Math.floor(lon) - 5, Math.min(Math.ceil(lat) + 3, 84), 100, 80, 0.1));
  const tiles = Object.fromEntries(ids.climate.map((id) => [id, { pieces: ['climate'], ice: false }]));
  served.set('dry.binz', bytes(gzipSync(new Uint8Array(4))));
  const copernicus = {};
  for (const [which, { sub, files }] of Object.entries(sets)) {
    const folder = which === '30' ? 'copernicus' : 'copernicus90';
    copernicus[which] = { index: `${folder}/index.json` };
    served.set(`${folder}/index.json`, bytes(new TextEncoder().encode(JSON.stringify(sub))));
    for (const [p, b] of Object.entries(files)) served.set(`${folder}/${p}`, b);
  }
  const index = {
    version, tiles, defects, copernicus, dry: { piece: 'dry.binz', size: 16384, version: 6 },
    climateGrid: { west: -180, north: 84, dLon: 0.1, dLat: 0.1, cols: 3600, rows: 1680 },
  };
  served.set('index.json', bytes(new TextEncoder().encode(JSON.stringify(index))));
  const asked = [];
  const getPiece = async (path) => { asked.push(path); return served.get(path) ?? null; };
  return { getPiece, asked };
}

const hills = async (z, x, y) => {
  const out = new Float32Array(256 * 256);
  for (let j = 0; j < 256; j++) {
    for (let i = 0; i < 256; i++) {
      const gx = (x * 256 + i) / 2 ** (z - 7), gy = (y * 256 + j) / 2 ** (z - 7);
      out[j * 256 + i] = 750 + 550 * Math.sin(gx / 9) * Math.cos(gy / 7);
    }
  }
  return out;
};

test('a sub-index without `asked` is refused as out of date, not a TypeError', () => {
  assert.throws(() => copernicusSource({ chunk: 4, lonFloors: [178], latFloors: [-86, 85], tiles: {} }, async () => null, '30'),
    { message: /out of date: reload the page/ });
});

test('refuses a v5 index', async () => {
  const { getPiece } = bakeServer({ lat: 46, lon: 8, km: 20, version: 5 });
  await assert.rejects(bakeCloseup({ name: 'Old', lat: 46, lon: 8, km: 20 }, { getTile: hills, getPiece }, { tilePx: 128 }),
    { message: 'the close-up data index is out of date: reload the page (if it persists, try again in a few minutes)' });
  // a version 6 index without the bad boxes cannot blend them
  const noBoxes = bakeServer({ lat: 46, lon: 8, km: 20, defects: null });
  await assert.rejects(bakeCloseup({ name: 'Old', lat: 46, lon: 8, km: 20 }, { getTile: hills, getPiece: noBoxes.getPiece }, { tilePx: 128 }),
    { message: 'the close-up data index is out of date: reload the page (if it persists, try again in a few minutes)' });
});

test('a close-up away from every area fetches no Copernicus data', async () => {
  const sets = { 30: copernicusSet('30', [[59, 85, -180, 179]], []), 90: copernicusSet('90', [[59, 85, -180, 179]], []) };
  const { getPiece, asked } = bakeServer({ lat: 46, lon: 8, km: 20, sets, defects: [[100, 10, 101, 11]] });
  await bakeCloseup({ name: 'Alps', lat: 46, lon: 8, km: 20 }, { getTile: hills, getPiece }, { tilePx: 128 });
  assert.ok(!asked.some((p) => p.startsWith('copernicus')), asked.join());
});

test('a close-up touching a bad box loads its set (and an index without the set is refused)', async () => {
  const req = { name: 'Box', lat: 46, lon: 8, km: 20 };
  const sets = { 90: copernicusSet('90', [[45, 46, 7, 8]], [[46, 8]]) };
  const { getPiece, asked } = bakeServer({ ...req, sets, defects: [[7.9, 45.9, 8.1, 46.1]] });
  await bakeCloseup(req, { getTile: hills, getPiece }, { tilePx: 128 });
  assert.ok(asked.includes('copernicus90/index.json'));
  assert.ok(asked.some((p) => /^copernicus90\/Copernicus_DSM_COG_30_N46_00_E008_00_DEM\/\d_\d\.binz$/.test(p)), asked.join());
  const without = bakeServer({ ...req, defects: [[7.9, 45.9, 8.1, 46.1]] });
  await assert.rejects(bakeCloseup(req, { getTile: hills, getPiece: without.getPiece }, { tilePx: 128 }), /no Copernicus ground data/);
});

test('a 140 km close-up at 78.2N 15.6E fetches GLO-90 chunks only', async () => {
  const req = { name: 'Svalbard', lat: 78.2, lon: 15.6, km: 140 };
  const north = [[59, 85, -180, 179]];
  const present = [];
  for (let la = 77; la <= 79; la++) for (let lo = 11; lo <= 20; lo++) if ((la + lo) % 2) present.push([la, lo]);
  const sets = { 30: copernicusSet('30', north, present), 90: copernicusSet('90', north, present) };
  for (const tilePx of [128, 2048]) {
    const { getPiece, asked } = bakeServer({ ...req, sets });
    if (tilePx === 128) {
      const out = await bakeCloseup(req, { getTile: hills, getPiece }, { tilePx });
      assert.ok(out.meta.maxElev > 0);
    } else {
      // 68 m pixels at full size: GLO-90 too (checked, not baked)
      assert.ok((140000 / 2047) >= 50);
      checkRequest(req, tilePx, { boxes: [], subs: { 90: sets[90].sub } });
      continue;
    }
    assert.ok(asked.includes('copernicus90/index.json'));
    assert.ok(asked.some((p) => /^copernicus90\/Copernicus_DSM_COG_30_N7\d_00_E0\d\d_00_DEM\/\d_\d\.binz$/.test(p)), 'GLO-90 chunks');
    assert.ok(!asked.some((p) => p.startsWith('copernicus/')), 'no GLO-30');
  }
});

test('a close-up at 66N 179.9E counts both chunk sets against MAX_COPERNICUS_BYTES', () => {
  const req = { name: 'Chukotka', lat: 66.0, lon: 179.9, km: 140 }; // 68 m pixels: the area reads GLO-90, the strip GLO-30
  const floors = [];
  for (let la = 64; la <= 67; la++) for (const lo of [177, 178, 179, -180, -179, -178]) floors.push([la, lo]);
  const make = (size) => ({
    30: copernicusSet('30', [[59, 85, -180, 179]], floors, { size }).sub,
    90: copernicusSet('90', [[59, 85, -180, 179]], floors, { size }).sub,
  });
  const subs = make(1000);
  const s30 = copernicusFetchBytes(req, 2048, { boxes: [], subs: { 30: subs[30] } });
  const s90 = copernicusFetchBytes(req, 2048, { boxes: [], subs: { 90: subs[90] } });
  const both = copernicusFetchBytes(req, 2048, { boxes: [], subs });
  assert.ok(s30 > 0 && s90 > 0, `${s30} ${s90}`);
  assert.equal(both, s30 + s90);
  // Chunks big enough that each set alone is under the limit and the two together over it
  const size = Math.ceil((0.6 * MAX_COPERNICUS_BYTES * 1000) / Math.max(s30, s90));
  const heavy = make(size);
  assert.doesNotThrow(() => checkRequest(req, 2048, { boxes: [], subs: { 30: heavy[30] } }));
  assert.doesNotThrow(() => checkRequest(req, 2048, { boxes: [], subs: { 90: heavy[90] } }));
  assert.throws(() => checkRequest(req, 2048, { boxes: [], subs: heavy }), /too much ground data.*try a smaller one/);
});
