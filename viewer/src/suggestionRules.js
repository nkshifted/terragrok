// The suggestion box's rules, shared by the browser form (suggestionBox.js), the Cloudflare
// Pages Function (functions/api/suggestions.js) and the dev server's stand-in
// (build/devSuggestions.js). Pure: no DOM, no node, no Cloudflare. A store keeps the notes:
//   store.counts(day, sender) -> { total, today, mine }
//   store.add({ createdAt, day, sender, text, place, ua })

export const SUGGESTIONS_PATH = '/api/suggestions';

export const LIMITS = {
  maxText: 2000, // characters in a note
  maxBodyBytes: 8 * 1024, // the whole request body
  perSenderPerDay: 5,
  perDay: 300, // all senders together
  maxTotal: 5000, // notes kept; the box is full beyond this
  maxPlace: 120,
  maxUa: 200,
  minOpenMs: 1200, // nobody writes a note faster than this
};

/** What the form shows for each answer. */
export const MESSAGES = {
  ok: 'Thank you! Your note is on its way.',
  empty: 'Write something first.',
  too_long: `That is longer than the page: ${LIMITS.maxText} characters at most.`,
  rate: 'That is a lot of notes for one day. Please try again tomorrow.',
  busy: 'The box has had a lot of mail today. Please try again tomorrow.',
  full: 'The suggestion box is full for now. Thank you for trying.',
  unavailable: 'The suggestion box is not available here.',
  failed: 'That did not go through. Please try again in a moment.',
};

/** The note as it will be kept: line ends unified, control characters out, ends trimmed. */
export function cleanText(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

/** The form's own check, before sending: null when the note can go, else a MESSAGES key. */
export function checkText(raw) {
  const text = cleanText(raw);
  if (!text) return 'empty';
  if (text.length > LIMITS.maxText) return 'too_long';
  return null;
}

/** What the form posts. `website` is the trap field: people never see it. */
export function buildPayload({ text, place = '', openMs = 0, website = '' }) {
  return { text: cleanText(text), place: String(place).slice(0, LIMITS.maxPlace), openMs: Math.round(openMs), website };
}

/** Which message to show for the server's answer (`body` may be null if it was not JSON). */
export function messageFor(status, body) {
  if (status === 200 && body?.ok) return 'ok';
  if (status === 429) return body?.error === 'busy' ? 'busy' : 'rate';
  if (status === 507) return 'full';
  if (status === 400 && body?.error === 'too_long') return 'too_long';
  if (status === 400 && body?.error === 'empty') return 'empty';
  if (status === 404 || status === 405 || status === 501) return 'unavailable';
  return 'failed';
}

/** The UTC day of a time, "2026-12-13". */
export function dayOf(nowMs) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** What a sender is counted by: the address, or for IPv6 its /64 (one home gets a whole /64). */
export function senderKey(ip) {
  const s = String(ip || 'unknown').trim().toLowerCase();
  if (!s.includes(':') || s.includes('.')) return s; // IPv4, or IPv4 written inside IPv6
  const [head, tail = ''] = s.split('::');
  const first = head ? head.split(':') : [];
  const last = tail ? tail.split(':') : [];
  const groups = s.includes('::') ? [...first, ...Array(Math.max(0, 8 - first.length - last.length)).fill('0'), ...last] : first;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** The sender as stored: 16 hex digits of SHA-256(day | sender). Not the address, and no use the day after. */
export async function hashSender(day, ip) {
  const bytes = new TextEncoder().encode(`${day}|${senderKey(ip)}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

const answer = (status, body) => ({ status, body });

/**
 * Decide one request. `req` is { method, url, origin, contentType, bodyText, tooBig, ip, ua };
 * `bodyText` is the body already read with the LIMITS.maxBodyBytes cut-off, and `tooBig` says
 * the cut-off was hit. Returns { status, body } to send back as JSON.
 */
export async function handleSuggestion(req, store, nowMs = Date.now()) {
  if (req.method !== 'POST') return answer(405, { ok: false, error: 'method' });
  let siteOrigin = null;
  try {
    siteOrigin = new URL(req.url).origin;
  } catch {
    // no usable URL: nothing can match it
  }
  if (!req.origin || req.origin !== siteOrigin) return answer(403, { ok: false, error: 'origin' });
  if (!/^application\/json\b/i.test(req.contentType || '')) return answer(415, { ok: false, error: 'type' });
  if (req.tooBig) return answer(413, { ok: false, error: 'too_big' });

  let data;
  try {
    data = JSON.parse(req.bodyText);
  } catch {
    return answer(400, { ok: false, error: 'json' });
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.text !== 'string') {
    return answer(400, { ok: false, error: 'json' });
  }
  const text = cleanText(data.text);
  if (!text) return answer(400, { ok: false, error: 'empty' });
  if (text.length > LIMITS.maxText) return answer(400, { ok: false, error: 'too_long' });

  // A filled trap field or an impossibly quick send is a bot: thank it and keep nothing
  const quick = typeof data.openMs !== 'number' || !(data.openMs >= LIMITS.minOpenMs);
  if ((typeof data.website === 'string' && data.website !== '') || quick) return answer(200, { ok: true });

  const day = dayOf(nowMs);
  const sender = await hashSender(day, req.ip);
  const n = await store.counts(day, sender);
  if (n.total >= LIMITS.maxTotal) return answer(507, { ok: false, error: 'full' });
  if (n.mine >= LIMITS.perSenderPerDay) return answer(429, { ok: false, error: 'rate' });
  if (n.today >= LIMITS.perDay) return answer(429, { ok: false, error: 'busy' });

  await store.add({
    createdAt: new Date(nowMs).toISOString(),
    day,
    sender,
    text,
    place: typeof data.place === 'string' ? cleanText(data.place).replace(/\n/g, ' ').slice(0, LIMITS.maxPlace) : '',
    ua: cleanText(String(req.ua || '')).replace(/\n/g, ' ').slice(0, LIMITS.maxUa),
  });
  return answer(200, { ok: true });
}

/** Counter keys for a note, shared by the stores: all notes, the day's, the sender's that day. */
export function counterKeys(day, sender) {
  return { total: 'total', today: `day:${day}`, mine: `sender:${day}:${sender}` };
}
