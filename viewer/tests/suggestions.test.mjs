import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  LIMITS,
  buildPayload,
  checkText,
  cleanText,
  dayOf,
  handleSuggestion,
  hashSender,
  messageFor,
  senderKey,
} from '../src/suggestionRules.js';
import { fileStore, isLoopback, readCappedNode, withoutSenderLimit } from '../build/devSuggestions.js';
import { d1Store, readCapped } from '../functions/api/suggestions.js';

const NOW = Date.UTC(2026, 11, 13, 10, 0, 0);
const SITE = 'https://site.example';

function memoryStore() {
  const notes = [];
  return {
    notes,
    async counts(day, sender) {
      const today = notes.filter((n) => n.day === day);
      return { total: notes.length, today: today.length, mine: today.filter((n) => n.sender === sender).length };
    },
    async add(note) {
      notes.push(note);
    },
  };
}

const request = (over = {}, body = { text: 'More boats please', openMs: 5000, website: '' }) => ({
  method: 'POST',
  url: `${SITE}/api/suggestions`,
  origin: SITE,
  contentType: 'application/json',
  bodyText: typeof body === 'string' ? body : JSON.stringify(body),
  tooBig: false,
  ip: '203.0.113.7',
  ua: 'test-agent',
  ...over,
});

test('a good note is kept, with its place and without the address', async () => {
  const store = memoryStore();
  const out = await handleSuggestion(request({}, { text: '  More boats\r\nplease  ', openMs: 4000, place: 'earth 32.3N 64.8W' }), store, NOW);
  assert.deepEqual(out, { status: 200, body: { ok: true } });
  assert.equal(store.notes.length, 1);
  const n = store.notes[0];
  assert.equal(n.text, 'More boats\nplease');
  assert.equal(n.place, 'earth 32.3N 64.8W');
  assert.equal(n.day, '2026-12-13');
  assert.match(n.sender, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(n).includes('203.0.113.7'));
});

test('only a same-origin JSON POST gets in', async () => {
  const store = memoryStore();
  assert.equal((await handleSuggestion(request({ method: 'GET' }), store, NOW)).status, 405);
  assert.equal((await handleSuggestion(request({ origin: 'https://evil.example' }), store, NOW)).status, 403);
  assert.equal((await handleSuggestion(request({ origin: null }), store, NOW)).status, 403);
  assert.equal((await handleSuggestion(request({ contentType: 'text/plain' }), store, NOW)).status, 415);
  assert.equal((await handleSuggestion(request({ contentType: 'application/x-www-form-urlencoded' }), store, NOW)).status, 415);
  assert.equal((await handleSuggestion(request({ tooBig: true }), store, NOW)).status, 413);
  assert.equal((await handleSuggestion(request({}, 'not json'), store, NOW)).status, 400);
  assert.equal((await handleSuggestion(request({}, '[1,2]'), store, NOW)).status, 400);
  assert.equal((await handleSuggestion(request({}, { text: 42, openMs: 5000 }), store, NOW)).status, 400);
  assert.equal(store.notes.length, 0);
});

test('empty and over-long notes are refused', async () => {
  const store = memoryStore();
  const empty = await handleSuggestion(request({}, { text: ' \n ', openMs: 5000 }), store, NOW);
  assert.deepEqual([empty.status, empty.body.error], [400, 'empty']);
  const long = await handleSuggestion(request({}, { text: 'x'.repeat(LIMITS.maxText + 1), openMs: 5000 }), store, NOW);
  assert.deepEqual([long.status, long.body.error], [400, 'too_long']);
  const fits = await handleSuggestion(request({}, { text: 'x'.repeat(LIMITS.maxText), openMs: 5000 }), store, NOW);
  assert.equal(fits.status, 200);
  assert.equal(store.notes.length, 1);
});

test('bots are thanked and dropped: the trap field, or a send too quick to be a person', async () => {
  const store = memoryStore();
  for (const body of [
    { text: 'buy pills', openMs: 5000, website: 'http://spam.example' },
    { text: 'buy pills', openMs: 30 },
    { text: 'buy pills' },
  ]) {
    assert.deepEqual(await handleSuggestion(request({}, body), store, NOW), { status: 200, body: { ok: true } });
  }
  assert.equal(store.notes.length, 0);
});

test('one sender gets a few notes a day, and a fresh allowance the next day', async () => {
  const store = memoryStore();
  for (let i = 0; i < LIMITS.perSenderPerDay; i++) assert.equal((await handleSuggestion(request(), store, NOW)).status, 200);
  const over = await handleSuggestion(request(), store, NOW);
  assert.deepEqual([over.status, over.body.error], [429, 'rate']);
  assert.equal((await handleSuggestion(request({ ip: '203.0.113.8' }), store, NOW)).status, 200);
  assert.equal((await handleSuggestion(request(), store, NOW + 86400e3)).status, 200);
});

test('the day and the box have their own limits', async () => {
  const store = memoryStore();
  const day = dayOf(NOW);
  for (let i = 0; i < LIMITS.perDay; i++) store.notes.push({ day, sender: `s${i}` });
  const busy = await handleSuggestion(request(), store, NOW);
  assert.deepEqual([busy.status, busy.body.error], [429, 'busy']);
  for (let i = store.notes.length; i < LIMITS.maxTotal; i++) store.notes.push({ day: '2026-01-01', sender: 'old' });
  const full = await handleSuggestion(request(), store, NOW + 86400e3);
  assert.deepEqual([full.status, full.body.error], [507, 'full']);
  assert.equal(store.notes.length, LIMITS.maxTotal);
});

test('senders: IPv4 whole, IPv6 by its /64, hashed with the day', async () => {
  assert.equal(senderKey('203.0.113.7'), '203.0.113.7');
  assert.equal(senderKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), senderKey('2001:0db8:0001:0002::1'));
  assert.notEqual(senderKey('2001:db8:1:2::1'), senderKey('2001:db8:1:3::1'));
  assert.equal(senderKey('::1'), '0:0:0:0::/64');
  assert.equal(senderKey(undefined), 'unknown');
  const a = await hashSender('2026-12-13', '203.0.113.7');
  assert.equal(a, await hashSender('2026-12-13', '203.0.113.7'));
  assert.notEqual(a, await hashSender('2026-12-14', '203.0.113.7'));
});

test('the form: cleaning, checking, payload and messages', () => {
  assert.equal(cleanText('a\u0000b\r\n\n\n\n\n\nc\t'), 'ab\n\n\nc');
  assert.equal(checkText('   '), 'empty');
  assert.equal(checkText('x'.repeat(LIMITS.maxText + 1)), 'too_long');
  assert.equal(checkText('hello'), null);
  assert.deepEqual(buildPayload({ text: ' hi ', place: 'p'.repeat(500), openMs: 1234.6 }), {
    text: 'hi',
    place: 'p'.repeat(LIMITS.maxPlace),
    openMs: 1235,
    website: '',
  });
  assert.equal(messageFor(200, { ok: true }), 'ok');
  assert.equal(messageFor(429, { error: 'rate' }), 'rate');
  assert.equal(messageFor(429, { error: 'busy' }), 'busy');
  assert.equal(messageFor(507, {}), 'full');
  assert.equal(messageFor(404, null), 'unavailable');
  assert.equal(messageFor(501, {}), 'unavailable');
  assert.equal(messageFor(500, null), 'failed');
  assert.equal(messageFor(502, null), 'failed');
});

test('the dev store keeps notes in a JSON-lines file and counts from it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suggest-'));
  try {
    const file = path.join(dir, 'deep', 'suggestions.jsonl');
    const store = fileStore(file);
    assert.deepEqual(await store.counts('2026-12-13', 'a'), { total: 0, today: 0, mine: 0 });
    assert.equal((await handleSuggestion(request(), store, NOW)).status, 200);
    assert.equal((await handleSuggestion(request({ ip: '203.0.113.9' }), store, NOW)).status, 200);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].text, 'More boats please');
    assert.deepEqual(await store.counts('2026-12-13', lines[0].sender), { total: 2, today: 2, mine: 1 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the dev stand-in does not hold this computer to the per-sender limit, only to the others', async () => {
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopback(ip), true, ip);
  for (const ip of ['192.168.1.20', '203.0.113.7', '', undefined]) assert.equal(isLoopback(ip), false, String(ip));
  const store = memoryStore();
  const lenient = withoutSenderLimit(store);
  for (let i = 0; i < LIMITS.perSenderPerDay + 3; i++) assert.equal((await handleSuggestion(request(), lenient, NOW)).status, 200);
  assert.equal(store.notes.length, LIMITS.perSenderPerDay + 3);
  assert.equal((await handleSuggestion(request(), store, NOW)).status, 429); // the plain store still counts
  for (let i = store.notes.length; i < LIMITS.perDay; i++) store.notes.push({ day: dayOf(NOW), sender: `s${i}` });
  assert.equal((await handleSuggestion(request(), lenient, NOW)).body.error, 'busy');
});

test('bodies are cut off at the limit while reading', async () => {
  const stream = (parts, headers = {}) => ({
    headers,
    async *[Symbol.asyncIterator]() {
      for (const p of parts) yield Buffer.from(p);
    },
  });
  assert.deepEqual(await readCappedNode(stream(['ab', 'cd']), 10), { text: 'abcd', tooBig: false });
  assert.deepEqual(await readCappedNode(stream(['abcdef', 'ghijkl']), 10), { text: '', tooBig: true });
  assert.deepEqual(await readCappedNode(stream([], { 'content-length': '99' }), 10), { text: '', tooBig: true });

  const post = (body, headers = {}) => new Request(`${SITE}/api/suggestions`, { method: 'POST', body, headers });
  assert.deepEqual(await readCapped(post('héllo'), 10), { text: 'héllo', tooBig: false });
  assert.deepEqual(await readCapped(post('x'.repeat(11)), 10), { text: '', tooBig: true });
});

// The D1 store, against SQLite itself where this node has it (node:sqlite, node 22.5+)
const sqlite = await import('node:sqlite').catch(() => null);

/** The few D1 calls the store uses, on a node:sqlite database. The store's statements use each
 *  numbered parameter once and in order, so they are bound here as plain `?`. */
function fakeD1(db) {
  const prepared = (numbered, args = []) => {
    const sql = numbered.replace(/\?\d+/g, '?');
    return {
      bind: (...a) => prepared(numbered, a),
      run: async () => db.prepare(sql).run(...args),
      all: async () => ({ results: db.prepare(sql).all(...args) }),
    };
  };
  return {
    prepare: (sql) => prepared(sql),
    batch: async (stmts) => {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

test('the D1 store makes its tables, counts, and forgets earlier days', { skip: !sqlite }, async () => {
  const db = new sqlite.DatabaseSync(':memory:');
  const store = d1Store(fakeD1(db));
  assert.deepEqual(await store.counts('2026-12-13', 'aa'), { total: 0, today: 0, mine: 0 });
  for (let i = 0; i < LIMITS.perSenderPerDay; i++) assert.equal((await handleSuggestion(request(), store, NOW)).status, 200);
  assert.equal((await handleSuggestion(request(), store, NOW)).status, 429);
  assert.equal((await handleSuggestion(request({ ip: '203.0.113.8' }), store, NOW)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM suggestions').get().n, LIMITS.perSenderPerDay + 1);
  assert.equal(db.prepare("SELECT n FROM counters WHERE key = 'total'").get().n, LIMITS.perSenderPerDay + 1);

  assert.equal((await handleSuggestion(request(), store, NOW + 86400e3)).status, 200);
  const keys = db.prepare('SELECT key FROM counters ORDER BY key').all().map((r) => r.key);
  assert.equal(keys.length, 3, keys.join(' '));
  assert.ok(keys.includes('day:2026-12-14') && keys.includes('total'));
  const row = db.prepare('SELECT * FROM suggestions ORDER BY id DESC').get();
  assert.equal(row.text, 'More boats please');
  assert.equal(row.created_at, '2026-12-14T10:00:00.000Z');
});
