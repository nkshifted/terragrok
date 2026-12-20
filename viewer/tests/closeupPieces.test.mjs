import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { gzipSync } from 'node:zlib';

import { limitConcurrency, loadPieces, piecesFor } from '../src/closeupBake/pieces.js';

// Written by tests/test_closeup_pieces.py: two adjacent tiles, a lake (with an island) and a river across their edge
const DIR = new URL('./fixtures/closeup/pieces/', import.meta.url);
const A = 'earth_x40_y30';
const B = 'earth_x41_y30';
const both = { climate: [A, B], hydro: [A, B] };
const onlyA = { climate: [A], hydro: [A] };
const get = async (path) => {
  try {
    const b = readFileSync(new URL(path, DIR));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
  } catch {
    return null;
  }
};

test('lakes across a tile edge come once, with the island after its shore', async () => {
  const { lakes } = await loadPieces(both, get);
  assert.deepEqual([...lakes.ringId], [0, 1, 2, 3]);
  assert.deepEqual([...lakes.lakeId], [0, 1, 2]);
  assert.deepEqual([...lakes.ringLake], [0, 1, 1, 2]);
  assert.ok(lakes.ringLake[1] === lakes.ringLake[2] && lakes.ringLake[2] !== lakes.ringLake[3]);
  assert.deepEqual([...lakes.lakeElev], [100, 250.5, 90]);
  assert.deepEqual([...lakes.lakeDepth], [3, 12.25, 1]);
  assert.ok(lakes.xy instanceof Float64Array && lakes.bbox instanceof Float64Array);
  assert.equal(lakes.off.length, 5);
  assert.equal(lakes.off[4] * 2, lakes.xy.length);
  assert.equal(lakes.bbox.length, 16);
  // Each ring's points lie inside its bbox
  for (let r = 0; r < 4; r++) {
    for (let p = lakes.off[r]; p < lakes.off[r + 1]; p++) {
      assert.ok(lakes.xy[2 * p] >= lakes.bbox[4 * r] - 1e-6 && lakes.xy[2 * p] <= lakes.bbox[4 * r + 2] + 1e-6);
      assert.ok(lakes.xy[2 * p + 1] >= lakes.bbox[4 * r + 1] - 1e-6 && lakes.xy[2 * p + 1] <= lakes.bbox[4 * r + 3] + 1e-6);
    }
  }
});

test('one tile alone holds only what touches it; the order of tiles does not matter', async () => {
  const a = (await loadPieces(onlyA, get)).lakes;
  assert.deepEqual([...a.ringId], [0, 1, 2]);
  const ab = await loadPieces(both, get);
  const ba = await loadPieces({ climate: [B, A], hydro: [B, A] }, get);
  assert.deepEqual([...ab.lakes.ringId], [...ba.lakes.ringId]);
  assert.deepEqual([...ab.lakes.xy], [...ba.lakes.xy]);
  assert.deepEqual([...ab.rivers.down], [...ba.rivers.down]);
});

test('down resolves across tiles through indexOfReach', async () => {
  const { rivers } = await loadPieces(both, get);
  assert.deepEqual([...rivers.reachId].slice(0, 3), [0, 1, 2]);
  for (const [id, want] of [[0, 1], [1, 2]]) {
    const k = rivers.indexOfReach(id);
    assert.equal(rivers.reachId[k], id);
    assert.equal(rivers.indexOfReach(rivers.down[k]), rivers.indexOfReach(want));
    assert.ok(rivers.indexOfReach(rivers.down[k]) >= 0);
  }
  assert.equal(rivers.down[rivers.indexOfReach(2)], -1); // the sea
  assert.equal(rivers.indexOfReach(12345), -1);
  assert.equal(rivers.q[rivers.indexOfReach(1)], 4);
  assert.equal(rivers.off[rivers.indexOfReach(1) + 1] - rivers.off[rivers.indexOfReach(1)], 2);
  // Only tile A loaded: reach 1's `down` (2) names a reach that is not here
  return loadPieces(onlyA, get).then(({ rivers: r }) => assert.equal(r.indexOfReach(r.down[r.indexOfReach(1)]), -1));
});

test('climate: one grid per tile, scaled to degrees C and mm', async () => {
  const { climate } = await loadPieces(both, get);
  assert.equal(climate.length, 2);
  const c = climate[0];
  assert.ok(c.temp instanceof Float32Array && c.precip instanceof Float32Array && c.season instanceof Float32Array);
  assert.equal(c.temp.length, c.w * c.h);
  assert.ok(Math.abs(c.dLon - 0.05) < 1e-12 && Math.abs(c.dLat - 0.05) < 1e-12);
  // The synthetic rasters (tests/test_closeup_pieces.py): bio1 raw = 2830 + 3 col + row, bio12 raw = 40 col + 7 row,
  // bio4 raw = 60000 + col + 2 row, all x0.1 (bio1 less 273.15): a step east or south is a fixed change
  assert.ok(Math.abs(c.temp[1] - c.temp[0] - 0.3) < 1e-4);
  assert.ok(Math.abs(c.temp[c.w] - c.temp[0] - 0.1) < 1e-4);
  assert.ok(Math.abs(c.precip[1] - c.precip[0] - 4.0) < 1e-3);
  assert.ok(Math.abs(c.season[c.w] - c.season[0] - 0.2) < 1e-3);
  // bio4 starts past int16's top (raw 60000+): stored shifted, read back whole
  assert.ok(c.season[0] > 6000 && c.season[0] < 6600);
});

test('a missing piece (null) is skipped', async () => {
  const s = await loadPieces({ climate: ['earth_x00_y00'], hydro: ['earth_x00_y00'] }, get);
  assert.equal(s.lakes.ringId.length, 0);
  assert.equal(s.rivers.reachId.length, 0);
  assert.equal(s.climate.length, 0);
  assert.equal(s.rivers.indexOfReach(0), -1);
});

const grid = (xs, ys) => new Set(xs.flatMap((x) => ys.map((y) => `earth_x${x}_y${y}`)));

test('piecesFor: a 45 km close-up reads climate from its tile and hydro from the tile and 8 neighbours', () => {
  // Matterhorn is in tile x41 y28, well inside it
  const got = piecesFor(45.98, 7.66, 45);
  assert.deepEqual(new Set(got.climate), grid([41], [28]));
  assert.deepEqual(new Set(got.hydro), grid([40, 41, 42], [27, 28, 29]));
});

test('piecesFor: climate takes a neighbour only when the window or its 0.1 degree margin reaches it', () => {
  // The x41/x42 edge is at 9 degrees east (x42 starts at 9.0): 8.9 is inside the margin of a tiny window
  assert.deepEqual(new Set(piecesFor(45.98, 8.95, 4).climate), grid([41, 42], [28]));
  assert.deepEqual(new Set(piecesFor(45.98, 8.5, 4).climate), grid([41], [28]));
});

test('piecesFor: a 400 km close-up reaches further, wraps at 180 degrees, and clamps at the poles', () => {
  const big = piecesFor(0, 0, 400);
  assert.ok(big.climate.length > 1 && big.hydro.length > big.climate.length);
  const wrap = piecesFor(10, 179.9, 45);
  assert.ok(wrap.climate.includes('earth_x79_y37') && wrap.climate.includes('earth_x00_y37'), wrap.climate.join());
  assert.ok(wrap.hydro.includes('earth_x78_y36'));
  for (const id of piecesFor(85, 10, 400).hydro) assert.ok(!/_y-/.test(id));
});

test('a truncated or empty piece is a clear error', async () => {
  for (const kind of ['lakes', 'rivers', 'climate']) {
    for (const len of [0, 4]) {
      const z = gzipSync(new Uint8Array(len));
      const bad = async (path) => (path.endsWith(`${kind}.binz`) ? z.buffer.slice(z.byteOffset, z.byteOffset + z.length) : null);
      await assert.rejects(loadPieces({ climate: [A], hydro: [A] }, bad), /truncated/);
    }
  }
});

test('a piece that is not gzip is a clear error', async () => {
  const raw = async (path) => (path.endsWith('lakes.binz') ? new Uint8Array([1, 2, 3, 4]).buffer : null);
  await assert.rejects(loadPieces(onlyA, raw), /earth_x40_y30\.lakes\.binz is not gzip/);
});

test('lakes and climate come from the window\'s tiles, rivers from the ring too', async () => {
  const asked = [];
  const spy = async (path) => { asked.push(path); return get(path); };
  const { lakes, rivers } = await loadPieces({ climate: [A], hydro: [A, B] }, spy);
  assert.deepEqual(asked.filter((p) => p.includes('lakes')), [`${A}.lakes.binz`]);
  assert.deepEqual(asked.filter((p) => p.includes('rivers')).sort(), [`${A}.rivers.binz`, `${B}.rivers.binz`]);
  assert.ok(lakes.ringId.length > 0 && rivers.reachId.length > 0);
});

test('with the index, only the pieces it lists are asked for', async () => {
  const asked = [];
  const spy = async (path) => { asked.push(path); return get(path); };
  await loadPieces(both, spy, { [A]: { pieces: ['climate'] }, [B]: { pieces: ['lakes', 'rivers'] } });
  assert.deepEqual(asked.sort(), [`${A}.climate.binz`, `${B}.lakes.binz`, `${B}.rivers.binz`]);
});

test('limitConcurrency keeps at most n calls in flight and returns every result', async () => {
  let inFlight = 0, most = 0;
  const slow = async (i) => {
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 1 + (i % 3)));
    inFlight--;
    if (i === 7) throw new Error('seven');
    return i * 2;
  };
  const limited = limitConcurrency(slow, 16);
  const got = await Promise.allSettled(Array.from({ length: 100 }, (_, i) => limited(i)));
  assert.equal(most, 16);
  assert.deepEqual(got.map((g) => (g.status === 'fulfilled' ? g.value : g.reason.message)), Array.from({ length: 100 }, (_, i) => (i === 7 ? 'seven' : i * 2)));
});

test('with the index, a listed piece that is missing is an error, not a gap', async () => {
  const missing = async (path) => (path === `${A}.lakes.binz` ? null : get(path));
  await assert.rejects(
    loadPieces({ climate: [A], hydro: [A] }, missing, { [A]: { pieces: ['lakes', 'rivers', 'climate'] } }),
    /earth_x40_y30\.lakes\.binz is listed in the index but could not be fetched/,
  );
  // not listed: absent is fine
  const { lakes } = await loadPieces({ climate: [A], hydro: [A] }, missing, { [A]: { pieces: ['rivers', 'climate'] } });
  assert.equal(lakes.ringId.length, 0);
});

test('the not-gzip message names a server-added Content-Encoding', async () => {
  const raw = async (path) => (path.endsWith('lakes.binz') ? new Uint8Array([1, 2, 3, 4]).buffer : null);
  await assert.rejects(loadPieces(onlyA, raw), /Content-Encoding/);
});

test('streams are asked for only when told to, and then only from the window\'s tiles', async () => {
  const asked = [];
  const spy = async (path) => { asked.push(path); return get(path); };
  const none = await loadPieces({ climate: [A], hydro: [A, B] }, spy);
  assert.deepEqual(asked.filter((p) => p.includes('streams')), []);
  assert.equal(none.streams.reachId.length, 0); // an empty set, never the rivers
  assert.equal(none.streams.indexOfReach(0), -1);
  asked.length = 0;
  await loadPieces({ climate: [A], hydro: [A, B] }, spy, null, { streams: false });
  assert.deepEqual(asked.filter((p) => p.includes('streams')), []);
  asked.length = 0;
  await loadPieces({ climate: [A], hydro: [A, B] }, spy, null, { streams: true });
  assert.deepEqual(asked.filter((p) => p.includes('streams')), [`${A}.streams.binz`]);
});

test('with the index, a tile whose list lacks "streams" is not asked for its streams', async () => {
  const asked = [];
  const spy = async (path) => { asked.push(path); return path.endsWith('.streams.binz') ? null : get(path); };
  // B's streams are listed but missing: asked for, and an error; A's are not listed: not asked for
  await assert.rejects(
    loadPieces(both, spy, { [A]: { pieces: ['climate'] }, [B]: { pieces: ['climate', 'streams'] } }, { streams: true }),
    /earth_x41_y30\.streams\.binz is listed/,
  );
  assert.deepEqual(asked.filter((p) => p.includes('streams')), [`${B}.streams.binz`]);
  asked.length = 0;
  const { streams } = await loadPieces(both, spy, { [A]: { pieces: ['climate'] }, [B]: { pieces: ['climate'] } }, { streams: true });
  assert.deepEqual(asked.filter((p) => p.includes('streams')), []);
  assert.equal(streams.reachId.length, 0);
});

test('streams are their own set: the rivers\' reaches never join it', async () => {
  // A's rivers piece served as its streams: the streams come from A alone, the rivers from A and B
  const asStreams = async (path) => get(path.replace('.streams.', '.rivers.'));
  const { rivers, streams } = await loadPieces({ climate: [A], hydro: [A, B] }, asStreams, null, { streams: true });
  const onlyARivers = (await loadPieces(onlyA, get)).rivers;
  assert.deepEqual(Array.from(streams.reachId), Array.from(onlyARivers.reachId));
  assert.ok(rivers.reachId.length > streams.reachId.length);
});
