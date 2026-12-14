# Suggestion box (terragrok-xkk)

## What it is

An envelope button in the explorer's bottom-right mini-help panel. Clicking it opens an envelope
and a sheet of notebook paper rises out of it; the visitor writes a suggestion or comment and
sends it. The owner downloads everything with `just suggestions`.

## Choices

**Server: a Pages Function with a D1 database.** The site is a Cloudflare Pages project uploaded
by `wrangler pages deploy` from `viewer/`. Wrangler picks up `viewer/functions/` in the same
upload, so `viewer/functions/api/suggestions.js` becomes `POST /api/suggestions` on the site's own
host: no second deployment, no CORS, no new hostname. Only that route runs code; every other
request stays a static file.

D1 over KV: the limits below need counts that change together with the insert, and D1 does that
in one batch. KV has no counters and no transactions. D1's free allowance (5 GB, 100,000 rows
written a day) is far above the caps here.

**Storage.** Table `suggestions` (id, created_at, day, ip_hash, text, place, ua) and table
`counters` (key, n). The Function creates both the first time it finds them missing, so there is
no migration step. No raw IP address is stored: only the first 16 hex digits of
SHA-256(day | address), which is enough to count one sender's notes within a day and useless
after it. `place` is the world and the latitude and longitude the visitor was at, which is often
what the note is about.

**Limits** (`viewer/src/suggestionRules.js`, one place):

| Limit | Value | Answer when hit |
|---|---|---|
| Note length | 2,000 characters | 400 |
| Request body | 8 KB, cut off while reading | 413 |
| Per sender per day (IPv6 counted by /64) | 5 | 429 |
| All senders per day | 300 | 429 |
| Stored in total | 5,000 notes (about 12 MB at worst) | 507 |

Also refused: anything but POST, a body that is not `application/json`, and a request whose
`Origin` is not the site's own (a page on another site cannot post here; a script without a
browser can fake it, which is what the counts are for). A hidden "website" field that people never
see and bots fill in, and a form sent less than 1.2 s after it opened, get a normal "thanks" and
are dropped.

A refused request reads at most three counter rows, so a flood costs almost nothing in D1. What a
flood can still use up is the Functions request allowance (100,000 a day on the free plan); past
it Cloudflare fails the Function, and the rest of the site, which is static, keeps working.
A Cloudflare rate-limiting rule in front would stop that earlier. Left out for now: it needs
another token permission and its own testing against the live zone.

**Reading them.** `just suggestions` runs `scripts/fetch_suggestions.sh`: `wrangler d1 execute
--remote` with the deploy token, written to `out/suggestions.json` and, as plain text,
`out/suggestions.txt`.

**Local dev.** A Vite plugin (`viewer/build/devSuggestions.js`) answers `POST /api/suggestions`
itself, ahead of the `/api` proxy, with the same rules, and appends to `out/suggestions.jsonl`.
So the form works under `just dev` and `just viewer` with no Cloudflare account. One difference: notes sent from
the computer itself (the owner trying it out) are not held to the per-sender daily limit.

**Putting the note down.** Cancel throws the note away. Esc and a click outside close the box but
keep what was written, so a slip loses nothing; it is there when the box is opened again. A note
that was sent is cleared.

**The paper.** CSS only: ruled lines and a margin line from gradients, punched holes, a slight
tilt, a handwriting font from the system (no web font to download). The textarea's line height
equals the ruling, so the writing sits on the lines. With "reduce motion" set, it simply appears.

## Not done

- Nothing is deployed. `infra/cloudflare` gains the D1 database, its binding on the Pages project
  and D1 on the deploy token; applying it is the owner's step (see the infra README).
- No reply address field: someone who wants an answer can write one in the note.
- No button on the Earth landing page, which has no mini-help panel.
