// The suggestion box under the dev server: answers POST /api/suggestions itself (ahead of the
// /api proxy to the terrain server) with the hosted site's own rules (src/suggestionRules.js),
// and keeps the notes in <repo>/out/suggestions.jsonl, one JSON object a line. One difference:
// notes sent from this computer itself are not held to the per-sender daily limit.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITS, SUGGESTIONS_PATH, handleSuggestion } from '../src/suggestionRules.js';

const DEFAULT_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../out/suggestions.jsonl');

/** The store suggestionRules.js asks for, on a JSON-lines file. */
export function fileStore(file) {
  const read = () => {
    if (!fs.existsSync(file)) return [];
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  };
  return {
    async counts(day, sender) {
      const notes = read();
      const today = notes.filter((n) => n.day === day);
      return { total: notes.length, today: today.length, mine: today.filter((n) => n.sender === sender).length };
    },
    async add(note) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(note)}\n`);
    },
  };
}

/** The request body as text, reading no more than `max` bytes of it. */
export async function readCappedNode(req, max) {
  if (Number(req.headers['content-length']) > max) return { text: '', tooBig: true };
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) return { text: '', tooBig: true };
    chunks.push(chunk);
  }
  return { text: Buffer.concat(chunks).toString('utf8'), tooBig: false };
}

/** This computer itself: the owner trying the form out. */
export function isLoopback(ip) {
  const s = String(ip || '');
  return s === '::1' || s.startsWith('127.') || s.startsWith('::ffff:127.');
}

/** `store`, but a sender's own count for the day always reads as none. */
export function withoutSenderLimit(store) {
  return {
    ...store,
    counts: async (day, sender) => ({ ...(await store.counts(day, sender)), mine: 0 }),
  };
}

export function suggestionsMiddleware(file = DEFAULT_FILE) {
  const store = fileStore(file);
  return async (req, res, next) => {
    if ((req.url || '').split('?')[0] !== SUGGESTIONS_PATH) return next();
    let out;
    try {
      const posting = req.method === 'POST';
      const { text, tooBig } = posting ? await readCappedNode(req, LIMITS.maxBodyBytes) : { text: '', tooBig: false };
      out = await handleSuggestion(
        {
          method: req.method,
          url: `http://${req.headers.host}${req.url}`,
          origin: req.headers.origin,
          contentType: req.headers['content-type'],
          bodyText: text,
          tooBig,
          ip: req.socket?.remoteAddress,
          ua: req.headers['user-agent'],
        },
        // The per-sender limit is for strangers on the hosted site. Here the sender is the owner
        // at this computer, trying the form as often as they like; the other limits still hold
        isLoopback(req.socket?.remoteAddress) ? withoutSenderLimit(store) : store
      );
    } catch (err) {
      console.error('[suggestions]', err);
      out = { status: 500, body: { ok: false, error: 'failed' } };
    }
    res.statusCode = out.status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify(out.body));
  };
}

export function devSuggestionsPlugin(file) {
  return {
    name: 'dev-suggestions',
    configureServer(server) {
      server.middlewares.use(suggestionsMiddleware(file));
    },
    configurePreviewServer(server) {
      server.middlewares.use(suggestionsMiddleware(file));
    },
  };
}
