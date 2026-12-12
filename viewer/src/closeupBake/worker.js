// The close-up bake in a Web Worker: {type:'bake', req} in; {type:'progress', step, fraction}, then
// {type:'done', id, meta, files} (buffers transferred) or {type:'error', message} out;
// {type:'cancel'} stops the bake in hand. An error message's `cancelled` field is true when the bake
// stopped because it was cancelled (an AbortError), false when it failed.
import { worldsUrl } from '../worldsUrl.js';
import { bakeCloseup } from './bake.js';
import { fetchTerrariumTile } from './elevation.js';

/** A piece under closeup_pieces/, or null when there is none (a 404, or a dev server's html fallback). */
export async function fetchPiece(path) {
  const res = await fetch(worldsUrl(`closeup_pieces/${path}`));
  if (res.status === 404 || (res.headers.get('content-type') ?? '').includes('text/html')) return null;
  if (!res.ok) throw new Error(`close-up data ${path} could not be fetched (HTTP ${res.status})`);
  return res.arrayBuffer();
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
