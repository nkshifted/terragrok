import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { oneCellIce } from '../src/iceLayer.js';
import { createTileStreamController } from '../src/tileStream.js';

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
