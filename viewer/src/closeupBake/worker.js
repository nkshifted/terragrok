// The close-up bake in a Web Worker: {type:'bake', req} in; {type:'progress', step, fraction}, then
// {type:'done', id, meta, files} (buffers transferred) or {type:'error', message} out;
// {type:'cancel'} stops the bake in hand. An error message's `cancelled` field is true when the bake
// stopped because it was cancelled (an AbortError), false when it failed.
import { worldsUrl } from '../worldsUrl.js';
import { bakeCloseup } from './bake.js';
import { fetchTerrariumTile } from './elevation.js';

const PIECE_BACKOFF_MS = [250, 1000];

/**
 * A piece under closeup_pieces/ (index.json, a tile's lakes, an ice or Copernicus chunk). Three
 * attempts in all, as with Terrarium tiles; a 404, an html page (a dev server's fallback or a CDN
 * error page) or any other bad response counts as a failed attempt. After the last one it throws:
 * a caller asks only for what index.json lists, so a piece that cannot be had is an error, never
 * a gap. The retry holds the caller's slot in limitConcurrency, so the 16 in flight stay 16.
 * @returns {Promise<ArrayBuffer>}
 */
export async function fetchPiece(path) {
  let failure;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, PIECE_BACKOFF_MS[attempt - 1]));
    try {
      const res = await fetch(worldsUrl(`closeup_pieces/${path}`));
      if (!res.ok) throw new Error(res.status === 404 ? 'not found (HTTP 404)' : `HTTP ${res.status}`);
      if ((res.headers.get('content-type') ?? '').includes('text/html')) throw new Error('got a web page instead of data');
      return await res.arrayBuffer();
    } catch (err) {
      failure = err;
    }
  }
  throw new Error(
    `The close-up data (${path}) could not be loaded: ${failure?.message ?? failure}. Check your connection and try again.`,
    { cause: failure },
  );
}

/** The message handler, with its way of posting and its data sources open to replacement (tests). */
export function createHandler(post, { getTile = fetchTerrariumTile, getPiece = fetchPiece, opts } = {}) {
  let controller = null;
  return async (message) => {
    if (message?.type === 'cancel') {
      controller?.abort();
      return;
    }
    if (message?.type !== 'bake') return;
    controller?.abort();
    const mine = new AbortController();
    controller = mine;
    try {
      const { id, meta, files } = await bakeCloseup(message.req, {
        getTile,
        getPiece,
        signal: mine.signal,
        onProgress: (step, fraction) => post({ type: 'progress', step, fraction }),
      }, opts);
      post({ type: 'done', id, meta, files }, Object.values(files).map((a) => a.buffer));
    } catch (err) {
      post({ type: 'error', message: err?.message ?? String(err), cancelled: err?.name === 'AbortError' });
    } finally {
      if (controller === mine) controller = null;
    }
  };
}

if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof WorkerGlobalScope !== 'undefined') {
  const handle = createHandler((message, transfer) => self.postMessage(message, transfer));
  self.onmessage = (e) => handle(e.data);
}
