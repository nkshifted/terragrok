// The Earth layer is handed where its files come from: a base address, and the explorer's own sources.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { makeFetchFile } from '../src/earth/fetchFile.js';

const text = (buffer) => new TextDecoder().decode(buffer);
const bytes = (string) => new TextEncoder().encode(string).buffer;
const isLocal = (id) => id.startsWith('earth_closeup_local_');

test('a local world is read from the source, the rest from the tiles address', async () => {
  const asked = [];
  const fetchFile = makeFetchFile({
    tiles: 'https://t.example/g',
    sources: { isLocal, localFile: async (id, s) => bytes(`${id}.${s}`) },
    fetch: async (url) => (asked.push(url), new Response('{}')),
  });
  assert.equal(text(await fetchFile('earth_closeup_local_1.json')), 'earth_closeup_local_1.json');
  assert.equal(text(await fetchFile('earth_closeup_local_1.height.u16z')), 'earth_closeup_local_1.height.u16z');
  await fetchFile('earth_x1_y2.json');
  await fetchFile('regions/index.json');
  assert.deepEqual(asked, ['https://t.example/g/earth_x1_y2.json', 'https://t.example/g/regions/index.json']);
});

test('a missing optional file is null; a missing needed file throws with its name', async () => {
  const fetchFile = makeFetchFile({ tiles: '/worlds', sources: {}, fetch: async () => new Response('', { status: 404 }) });
  assert.equal(await fetchFile('earth_x1_y2.rock.u8', { optional: true }), null);
  await assert.rejects(fetchFile('earth_x1_y2.json'), /earth_x1_y2\.json: HTTP 404/);
});

test('a file missing from a local world is not asked of the tiles address', async () => {
  const fetchFile = makeFetchFile({
    sources: { isLocal, localFile: async () => null },
    fetch: () => assert.fail('fetched'),
  });
  await assert.rejects(fetchFile('earth_closeup_local_1.json'), /earth_closeup_local_1\.json: not on this computer/);
  assert.equal(await fetchFile('earth_closeup_local_1.rock.u8', { optional: true }), null);
});

test('offline, or with a page in place of JSON, the error names the file, optional or not', async () => {
  const offline = makeFetchFile({ fetch: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(offline('earth_x1_y2.json', { optional: true }), /earth_x1_y2\.json: Failed to fetch/);
  const page = makeFetchFile({ fetch: async () => new Response('<!doctype html>') });
  await assert.rejects(page('earth_x1_y2.lakes.json', { json: true, optional: true }), /earth_x1_y2\.lakes\.json: /);
});

test('each request has its own cache mode, no-cache if none is named, and a time limit only if asked', async () => {
  const inits = [];
  const fetchFile = makeFetchFile({ fetch: async (url, init) => (inits.push(init), new Response('{"a":1}')) });
  assert.deepEqual(await fetchFile('a.json', { json: true }), { a: 1 });
  await fetchFile('earth_manifest.json', { json: true, cache: 'no-store' });
  await fetchFile('regions/index.json', { giveUpMs: 10_000 });
  assert.deepEqual(inits.map((i) => i.cache), ['no-cache', 'no-store', 'no-cache']);
  assert.deepEqual(inits.map((i) => i.signal instanceof AbortSignal), [false, false, true]);
});
