import { WORLDS_BASE, worldsUrl } from '../worldsUrl.js';

/**
 * The one way the Earth gets a file. fetchFile(name, how) gives its bytes, or with `json` what it says.
 * `name` is the path under the worlds folder, "<world id>.<suffix>" for a world's own files.
 * @param {object} [from]
 * @param {string} [from.tiles]  the address of the worlds folder
 * @param {{isLocal?: (worldId: string) => boolean, localFile?: (worldId: string, suffix: string) => Promise<ArrayBuffer | null>}} [from.sources]
 *        the worlds that are read from the caller instead, and never from `tiles`
 * @param {typeof fetch} [from.fetch]
 */
export function makeFetchFile({ tiles = WORLDS_BASE, sources = {}, fetch = globalThis.fetch } = {}) {
  /** The file's bytes, or null if it is `optional` and not there. */
  async function readBytes(name, { optional, cache, giveUpMs }) {
    const dot = name.indexOf('.');
    const worldId = name.slice(0, dot);
    if (sources.isLocal?.(worldId)) {
      const buffer = await sources.localFile(worldId, name.slice(dot + 1));
      if (!buffer && !optional) throw new Error('not on this computer');
      return buffer || null;
    }
    const resp = await fetch(worldsUrl(name, tiles), { cache, ...(giveUpMs && { signal: AbortSignal.timeout(giveUpMs) }) });
    if (!resp.ok && !optional) throw new Error(`HTTP ${resp.status}`);
    return resp.ok ? resp.arrayBuffer() : null;
  }

  /**
   * Rejects, with the file's name in the message, if the file is missing, cannot be had or is not JSON.
   * @param {string} name
   * @param {{json?: boolean, optional?: boolean, cache?: RequestCache, giveUpMs?: number}} [how]
   *        optional: a missing file is null. cache: by default the browser keeps the file and asks each time
   *        whether it is still the same, as a tile may be baked again. giveUpMs: how long a request may take
   * @returns {Promise<ArrayBuffer | any | null>}
   */
  return async function fetchFile(name, { json = false, optional = false, cache = 'no-cache', giveUpMs } = {}) {
    try {
      const buffer = await readBytes(name, { optional, cache, giveUpMs });
      return json && buffer ? JSON.parse(new TextDecoder().decode(buffer)) : buffer;
    } catch (err) {
      throw new Error(`${name}: ${err.message}`, { cause: err });
    }
  };
}
