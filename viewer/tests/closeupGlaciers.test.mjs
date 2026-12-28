// Mapped glaciers in the browser's close-up bake: glaciers.js and the river rules in arriving.js against
// closeup_glaciers.py and earth_closeup.py (fixtures/closeup/glaciers.json, closeup_fixtures.py write_glaciers).
import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import { enteringRivers, realStarts } from '../src/closeupBake/arriving.js';
import { clearIce, glacierShare, iceCodes, loadGlaciers, onIceOf } from '../src/closeupBake/glaciers.js';
import { loadFixture } from './closeupFixtures.mjs';

const fx = loadFixture('glaciers');
const CELLS = 1200;
const INDEX = { path: 'ice/glaciers', cells: CELLS, blocks: [136 * 360 + 187] };

/** write_glaciers' block. */
function glacierBlock() {
  const out = new Uint8Array(CELLS * CELLS);
  for (let r = 0; r < CELLS; r++) {
    for (let c = 0; c < CELLS; c++) {
      if ((Math.floor(r / 50) + Math.floor(c / 70)) % 2 === 0) out[r * CELLS + c] = 100 + ((r * r + 3 * c) % 156);
    }
  }
  return out;
}
const zipped = gzipSync(glacierBlock());
const asked = [];
const get = async (path) => {
  asked.push(path);
  return zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength);
};

const { n, margin } = fx;
const pad = n + 2 * margin;
const cut = (data) => {
  const out = new data.constructor(n * n);
  for (let y = 0; y < n; y++) out.set(data.subarray((y + margin) * pad + margin, (y + margin) * pad + margin + n), y * n);
  return out;
};
const grid = (data) => ({ data, ny: n, nx: n });
const plain = (a) => Array.from(a);
const network = (net) => ({ ...net, indexOfReach: (id) => (id < net.q.length ? id : -1) });

for (const w of fx.windows) {
  test(`glaciers in a window ${w.km} km across, as the Python bake`, async () => {
    const shares = await loadGlaciers(w.u, w.v, INDEX, get);
    const cover = { data: w.cover, ny: pad, nx: pad };
    const share = glacierShare(w.u, w.v, w.land, w.lake, { cover }, shares);
    assert.deepEqual(plain(share.data), plain(w.share));
    const inner = grid(cut(share.data));
    const codes = iceCodes(inner, cut(w.cover), cut(w.frac));
    assert.deepEqual([codes.n, plain(codes.data)], [w.codes.shape[0], plain(w.codes)]);

    const [u, v] = [w.u.subarray(margin, margin + n), w.v.subarray(margin, margin + n)];
    const [elev, rivers, streams] = [grid(w.elev), network(w.rivers), network(w.streams)];
    for (const [told, onIce] of [[w.iced, onIceOf(share, margin)], [w.plain, null]]) {
      assert.deepEqual(enteringRivers(elev, u, v, 10.0, rivers, 8.0, true, onIce), told.entering);
      assert.deepEqual(realStarts(elev, u, v, 600.0, 0.5, rivers, streams, onIce), told.starts);
    }
    assert.notDeepEqual(w.iced.starts, w.plain.starts);

    const carved = grid(w.elev.map((e) => e - 0.5)), river = grid(new Uint8Array(n * n).fill(200));
    const lines = clearIce(elev, carved, river, grid(w.clear.lake), w.clear.lines, inner, 100.0);
    assert.deepEqual(plain(carved.data), plain(w.clear.carved));
    assert.deepEqual(plain(river.data), plain(w.clear.river));
    assert.deepEqual(lines, w.clear.out);
    assert.ok(lines.length > 1);
  });
}

test('only blocks the index lists are asked for, and one that cannot be had is an error', async () => {
  assert.deepEqual([...new Set(asked)], ['ice/glaciers/136_187.icez']);
  const [{ u, v }] = fx.windows;
  assert.equal(await loadGlaciers(u, v, { ...INDEX, blocks: [5] }, get), null);
  await assert.rejects(loadGlaciers(u, v, INDEX, async () => null), /glacier data could not be fetched/);
});

test('no glacier: no share and no codes', () => {
  assert.equal(glacierShare([0.5, 0.6], [0.3, 0.4], [1, 1, 1, 1], [0, 0, 0, 0], null, null), null);
  assert.equal(iceCodes({ data: new Float32Array(16), ny: 4, nx: 4 }, null, null), null);
});
