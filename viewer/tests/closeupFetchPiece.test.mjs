import assert from 'node:assert/strict';
import { test } from 'node:test';

import { limitConcurrency } from '../src/closeupBake/pieces.js';
import { fetchPiece } from '../src/closeupBake/worker.js';

// fetchPiece with a scripted fetch and no waiting between attempts
async function withFetch(responses, run) {
  const realFetch = globalThis.fetch, realTimeout = globalThis.setTimeout;
  const urls = [];
  globalThis.setTimeout = (fn) => realTimeout(fn, 0);
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    const next = responses[Math.min(urls.length - 1, responses.length - 1)];
    if (next instanceof Error) throw next;
    return next();
  };
  try {
    return await run(urls);
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setTimeout = realTimeout;
  }
}
const ok = (bytes = [1, 2, 3], type = 'application/octet-stream') => () =>
  new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': type } });
const status = (code, type = 'text/plain') => () => new Response('x', { status: code, headers: { 'content-type': type } });

test('fetchPiece returns the bytes of a good response', async () => {
  await withFetch([ok()], async (urls) => {
    assert.deepEqual([...new Uint8Array(await fetchPiece('index7.json'))], [1, 2, 3]);
    assert.equal(urls.length, 1);
    assert.match(urls[0], /closeup_pieces\/index7\.json$/);
  });
});

test('fetchPiece retries a network error and a 5xx, then succeeds', async () => {
  await withFetch([new TypeError('Failed to fetch'), status(503), ok()], async (urls) => {
    assert.deepEqual([...new Uint8Array(await fetchPiece('a.lakes.binz'))], [1, 2, 3]);
    assert.equal(urls.length, 3);
  });
});

test('fetchPiece throws a clear message after three attempts: 404, html, non-OK, network', async () => {
  const cases = [
    [status(404), /not found \(HTTP 404\)/],
    [ok([60], 'text/html; charset=utf-8'), /web page instead of data/],
    [status(500), /HTTP 500/],
    [status(522, 'text/html'), /HTTP 522/],
    [new TypeError('Failed to fetch'), /Failed to fetch/],
  ];
  for (const [response, message] of cases) {
    await withFetch([response], async (urls) => {
      await assert.rejects(fetchPiece('earth_x40_y30.lakes.binz'), (err) => {
        assert.match(err.message, /The close-up data \(earth_x40_y30\.lakes\.binz\) could not be loaded/);
        assert.match(err.message, message);
        assert.match(err.message, /Check your connection and try again/);
        return true;
      });
      assert.equal(urls.length, 3, String(message));
    });
  }
});

test('retrying fetches keep the 16-in-flight limit and none stalls', async () => {
  let active = 0, peak = 0;
  const attempts = new Map();
  const flaky = async (i) => {
    const n = (attempts.get(i) ?? 0) + 1;
    attempts.set(i, n);
    active++;
    peak = Math.max(peak, active);
    try {
      await new Promise((r) => setTimeout(r, 1));
      if (n === 1 && i % 3 === 0) throw new Error('blip');
      return i;
    } finally {
      active--;
    }
  };
  // the retry lives inside the limited call, as in fetchPiece
  const withRetry = async (i) => {
    try { return await flaky(i); } catch { return flaky(i); }
  };
  const limited = limitConcurrency(withRetry, 16);
  const out = await Promise.all(Array.from({ length: 60 }, (_, i) => limited(i)));
  assert.deepEqual(out, Array.from({ length: 60 }, (_, i) => i));
  assert.ok(peak <= 16, `peak ${peak}`);
});
