// POST /api/suggestions on the hosted site: a Cloudflare Pages Function (wrangler uploads
// viewer/functions with the site). The rules are suggestionRules.js; this file is only the D1
// store behind them. The database is bound as SUGGESTIONS by infra/cloudflare.
import { LIMITS, counterKeys, handleSuggestion } from '../../src/suggestionRules.js';

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS suggestions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     created_at TEXT NOT NULL,
     day TEXT NOT NULL,
     ip_hash TEXT NOT NULL,
     text TEXT NOT NULL,
     place TEXT NOT NULL DEFAULT '',
     ua TEXT NOT NULL DEFAULT ''
   )`,
  'CREATE TABLE IF NOT EXISTS counters (key TEXT PRIMARY KEY, n INTEGER NOT NULL)',
];

const BUMP = 'INSERT INTO counters (key, n) VALUES (?1, 1) ON CONFLICT(key) DO UPDATE SET n = n + 1';

/** The store suggestionRules.js asks for, on a D1 database. Makes its tables when they are missing. */
export function d1Store(db) {
  const withTables = async (run) => {
    try {
      return await run();
    } catch (err) {
      if (!/no such table/i.test(String(err?.message || err))) throw err;
      await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
      return run();
    }
  };
  return {
    counts(day, sender) {
      const k = counterKeys(day, sender);
      return withTables(async () => {
        const { results } = await db
          .prepare('SELECT key, n FROM counters WHERE key IN (?1, ?2, ?3)')
          .bind(k.total, k.today, k.mine)
          .all();
        const n = Object.fromEntries(results.map((r) => [r.key, r.n]));
        return { total: n[k.total] || 0, today: n[k.today] || 0, mine: n[k.mine] || 0 };
      });
    },
    add(note) {
      const k = counterKeys(note.day, note.sender);
      return withTables(() =>
        db.batch([
          db
            .prepare('INSERT INTO suggestions (created_at, day, ip_hash, text, place, ua) VALUES (?1, ?2, ?3, ?4, ?5, ?6)')
            .bind(note.createdAt, note.day, note.sender, note.text, note.place, note.ua),
          db.prepare(BUMP).bind(k.total),
          db.prepare(BUMP).bind(k.today),
          db.prepare(BUMP).bind(k.mine),
          // Earlier days' counters are no use any more ("day:2026-12-12" sorts before today's)
          db.prepare("DELETE FROM counters WHERE (key LIKE 'day:%' AND key < ?1) OR (key LIKE 'sender:%' AND key < ?2)").bind(
            `day:${note.day}`,
            `sender:${note.day}:`
          ),
        ])
      );
    },
  };
}

/** The body as text, reading no more than `max` bytes of it. */
export async function readCapped(request, max) {
  const declared = Number(request.headers.get('content-length'));
  if (declared > max) return { text: '', tooBig: true };
  if (!request.body) return { text: '', tooBig: false };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return { text: '', tooBig: true };
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return { text: new TextDecoder().decode(all), tooBig: false };
}

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export async function onRequest({ request, env }) {
  if (!env.SUGGESTIONS) return json(501, { ok: false, error: 'unavailable' });
  try {
    const posting = request.method === 'POST';
    const { text, tooBig } = posting ? await readCapped(request, LIMITS.maxBodyBytes) : { text: '', tooBig: false };
    const out = await handleSuggestion(
      {
        method: request.method,
        url: request.url,
        origin: request.headers.get('origin'),
        contentType: request.headers.get('content-type'),
        bodyText: text,
        tooBig,
        ip: request.headers.get('cf-connecting-ip'),
        ua: request.headers.get('user-agent'),
      },
      d1Store(env.SUGGESTIONS)
    );
    return json(out.status, out.body);
  } catch (err) {
    console.error('suggestions:', err);
    return json(500, { ok: false, error: 'failed' });
  }
}
