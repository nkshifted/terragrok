import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  COARSE_Z, coarseOnMosaic, decodeTerrarium, readElevation, seaLevelWater,
} from '../src/closeupBake/elevation.js';
import { loadFixture } from './closeupFixtures.mjs';

// Written by experiments/closeup_fixtures.py (section elevation): synthetic Terrarium tiles and
// what earth_closeup.read_elevation and earth_bake's helpers make of them
const fx = loadFixture('elevation');

// Tiles are stored as int16 eighths of a metre; the fixture's getTile serves them as float32 metres.
const served = [];
const getTile = async (z, x, y) => {
  served.push([z, x, y]);
  const t = fx.tiles[`${z}/${x}/${y}`];
  assert.ok(t, `tile ${z}/${x}/${y} is not in the fixture`);
  return Float32Array.from(t, (e) => e / 8);
};

const maxAbsDiff = (a, b) => {
  assert.equal(a.length, b.length, 'length');
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};

async function mosaicOf(tx0, ty0, w, h) {
  const out = new Float32Array(w * 256 * h * 256);
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const t = await getTile(9, tx0 + c, ty0 + r);
      for (let y = 0; y < 256; y++) out.set(t.subarray(y * 256, y * 256 + 256), (r * 256 + y) * w * 256 + c * 256);
    }
  }
  return { data: out, ny: h * 256, nx: w * 256 };
}

test('decodeTerrarium: r*256 + g + b/256 - 32768', () => {
  assert.equal(decodeTerrarium(new Uint8ClampedArray([128, 0, 0, 255]))[0], 0);
  const out = decodeTerrarium(new Uint8ClampedArray([128, 1, 128, 255, 127, 255, 0, 255]));
  assert.ok(out instanceof Float32Array);
  assert.deepEqual([...out], [1.5, -1]);
});

test('coarseOnMosaic matches earth_bake.coarse_on_mosaic and wraps tile x', async () => {
  const { tx0, ty0, cropStart: s, cropSize: n } = fx;
  const g = await coarseOnMosaic(tx0, ty0, [768, 768], 9, getTile);
  assert.deepEqual([g.ny, g.nx], [768, 768]);
  const crop = new Float32Array(n * n);
  for (let y = 0; y < n; y++) crop.set(g.data.subarray((s + y) * 768 + s, (s + y) * 768 + s + n), y * n);
  assert.ok(maxAbsDiff(crop, fx.coarseCrop) <= 1e-3);

  // Tile x past the world's edge is asked for wrapped; y clamps to the last row
  const asked = [];
  await coarseOnMosaic(-1, 2 ** 9 - 1, [256, 256], 9, async (z, x, y) => {
    asked.push([z, x, y]);
    return new Float32Array(256 * 256);
  });
  assert.ok(asked.length > 0);
  for (const [z, x, y] of asked) {
    assert.equal(z, COARSE_Z);
    assert.ok(x >= 0 && x < 2 ** COARSE_Z && y >= 0 && y < 2 ** COARSE_Z, `${z}/${x}/${y}`);
  }
});

test('seaLevelWater matches earth_bake.sea_level_water: exactly in the sea, closely elsewhere', () => {
  const n = fx.cropSize;
  const mosaic = { data: fx.mosaicCrop, ny: n, nx: n };
  const coarse = { data: fx.coarseCrop, ny: n, nx: n };
  const before = Float32Array.from(mosaic.data);
  const out = seaLevelWater(mosaic, coarse);
  assert.ok(out.data instanceof Float32Array);
  assert.deepEqual([out.ny, out.nx], [n, n]);
  assert.deepEqual(Array.from(mosaic.data), Array.from(before), 'input left alone');
  let sea = 0, worst = 0;
  for (let i = 0; i < out.data.length; i++) {
    if (fx.waterCrop[i] !== fx.mosaicCrop[i]) {
      sea++;
      assert.equal(out.data[i], fx.waterCrop[i], `sea pixel ${i}`);
    } else worst = Math.max(worst, Math.abs(out.data[i] - fx.waterCrop[i]));
  }
  assert.ok(sea > 1000, `only ${sea} sea pixels: the fixture should exercise the water rules`);
  assert.ok(worst <= 1e-3, `land differs by ${worst}`);
});

test('seaLevelWater eases flat sea from the soundings beside it exactly as earth_bake does', () => {
  const [ny, nx] = [40, 80];
  const out = seaLevelWater({ data: fx.easeMosaic, ny, nx }, { data: fx.easeCoarse, ny, nx });
  let eased = 0;
  for (let i = 0; i < out.data.length; i++) {
    assert.equal(out.data[i], fx.easeWater[i], `pixel ${i}`);
    if (i % nx >= 25 && i % nx < 64 && fx.easeWater[i] > -19.9) eased++;
  }
  assert.ok(eased > 100, `only ${eased} eased pixels`);
});

test('readElevation matches earth_closeup.read_elevation within 0.05 m', async () => {
  served.length = 0;
  const g = await readElevation(fx.u, fx.v, fx.realMPerPx, getTile);
  assert.deepEqual([g.ny, g.nx], [96, 96]);
  assert.ok(g.data instanceof Float32Array);
  assert.ok(maxAbsDiff(g.data, fx.elevation) <= 0.05);
  assert.equal(served.filter(([z]) => z === 9).length, 9, 'the 3x3 source tiles at zoom 9');
  assert.ok(served.every(([z, x, y]) => Number.isInteger(x) && Number.isInteger(y) && x >= 0));
});
