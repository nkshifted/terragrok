import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { decodeHeights, decodePlanes, gunzip, loadTileRasters } from '../src/tilePack.js';

// Written by experiments/tile_pack.py (see tests/test_tile_pack.py): the reader must match it
const fx = JSON.parse(readFileSync(new URL('./fixtures/tilePack.json', import.meta.url), 'utf8'));
const bytes = (b64) => Uint8Array.from(Buffer.from(b64, 'base64')).buffer;

test('reads heights the Python packer wrote', async () => {
  const h = decodeHeights(await gunzip(bytes(fx.heights)), fx.n, -64, 1 / 128);
  assert.equal(h.length, fx.n * fx.n);
  for (let i = 0; i < h.length; i++) assert.ok(Math.abs(h[i] - fx.expectHeights[i]) < 1e-4, `sample ${i}`);
});

test('reads byte planes the Python packer wrote', async () => {
  const p = decodePlanes(await gunzip(bytes(fx.planes)), fx.n, 4);
  assert.deepEqual(Array.from(p), fx.expectPlanes);
});

test('rejects a file of the wrong length', () => {
  assert.throws(() => decodeHeights(new Uint8Array(10), 8, -64, 1 / 128));
  assert.throws(() => decodePlanes(new Uint8Array(10), 8, 4));
});

test('loads a packed tile and an unpacked one through the same call', async () => {
  const files = {
    'p.height.u16z': bytes(fx.heights),
    'p.masks.u8z': bytes(fx.planes),
    'p.climate.u8z': bytes(fx.planes),
    'r.height.f32': new Float32Array(64).fill(7).buffer,
    'r.masks.u8': new Uint8Array(256).fill(9).buffer,
  };
  const get = async (url) => files[url] ?? Promise.reject(new Error(`missing ${url}`));
  const packed = await loadTileRasters('p', { size: 8, climateSize: 8, hasClimate: true, packed: { heightOffset: -64, heightStep: 1 / 128 } }, get);
  assert.equal(packed.heights.length, 64);
  assert.deepEqual(Array.from(packed.climate), fx.expectPlanes);
  const raw = await loadTileRasters('r', { size: 8, hasClimate: false }, get);
  assert.equal(raw.heights[5], 7);
  assert.equal(raw.masks[5], 9);
  assert.equal(raw.climate, null);
});

/** A packed 8 x 8 tile that says it has 2 x 2 ice, and `ice` as its file (none if not given), whose
 *  first `failures` requests fail. */
function loadWithIce(ice, meta = { iceSize: 2 }, failures = 0) {
  const files = { 'p.height.u16z': bytes(fx.heights), 'p.masks.u8z': bytes(fx.planes), 'p.ice.u8z': ice };
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    if (url.includes('.ice.') && failures-- > 0) throw new Error('connection lost');
    return files[url] ?? Promise.reject(new Error(`missing ${url}`));
  };
  const packed = { heightOffset: -64, heightStep: 1 / 128 };
  return loadTileRasters('p', { size: 8, hasClimate: false, packed, ...meta }, get).then((rasters) => ({ ...rasters, asked }));
}
const zipped = (...raw) => Uint8Array.from(gzipSync(Uint8Array.from(raw))).buffer;

test("reads a tile's ice, and does not ask for it where there is none", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {}).mock;
  const { ice } = await loadWithIce(zipped(1, 254, 128, 0)); // each row as differences
  assert.deepEqual(ice, Uint8Array.of(1, 255, 128, 128));
  const without = await loadWithIce(undefined, {});
  assert.equal(without.ice, null);
  assert.ok(!without.asked.some((url) => url.includes('.ice.')));
  const raw = await loadTileRasters('r', { size: 1 }, async () => new ArrayBuffer(4));
  assert.equal(raw.ice, null);
  assert.equal(warn.callCount(), 0);
});

test('a request for the ice that fails once is made again, without a warning', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {}).mock;
  const { ice, asked } = await loadWithIce(zipped(1, 254, 128, 0), undefined, 1);
  assert.deepEqual(ice, Uint8Array.of(1, 255, 128, 128));
  assert.equal(asked.filter((url) => url.includes('.ice.')).length, 2);
  assert.equal(warn.callCount(), 0);
});

test('a tile whose ice is missing or broken loads without it, after two tries and with one warning', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {}).mock;
  const broken = [undefined, zipped(1, 2, 3), Uint8Array.of(1, 2, 3).buffer];
  for (const [i, file] of broken.entries()) {
    const { ice, heights, asked } = await loadWithIce(file);
    assert.equal(ice, null);
    assert.equal(asked.filter((url) => url.includes('.ice.')).length, 2);
    assert.equal(heights.length, 64);
    assert.equal(warn.callCount(), i + 1);
  }
});
