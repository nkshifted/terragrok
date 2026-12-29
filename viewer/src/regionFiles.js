// The natural regions of a tile or a close-up, for tileLook (landLooks.js). experiments/earth_regions.py
// makes the files: regions/index.json, once a page, says which regions each tile has, and a tile of two or
// more has a file. Whatever goes wrong, there are no regions and the climate chooses the looks.
import { earthTileFor, frameOf } from './earthFrame.js';
import { closeupLatLon, EARTH_WORLD_SPAN } from './earthGrid.js';
import { LOOK_N, vnoise } from './landLooks.js';
import { decodePlanes, gunzip } from './tilePack.js';
import { WORLDS_BASE, worldsUrl } from './worldsUrl.js';

const N = LOOK_N;

/** How long a tile whose other files are here waits for its regions. */
export const REGIONS_WAIT_MS = 1500;

/** What `promise` gives, or null if that takes longer than `ms` from now. */
export function inTime(promise, ms = REGIONS_WAIT_MS) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(resolve, ms, null);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// A request that hangs has failed after this long, or every tile would wait for a stalled index
export const GIVE_UP_MS = 10_000;

// no-cache: the browser keeps the file, and asks each time whether it is still the same
export async function fetchBuffer(url) {
  const r = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(GIVE_UP_MS) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.arrayBuffer();
}

/** `promise`, or null and a warning if it fails. */
const orNull = (promise, what) =>
  promise.catch((err) => {
    console.warn(`[regions] ${what}:`, err.message);
    return null;
  });

const MAP_CELL_KM = 40075 / 80 / N; // a map tile's cell, at the equator
const WANDER = 2; // map cells, at most

/**
 * Where to read the region of (x, z) of a close-up: up to two map cells off. One map cell covers many of a
 * close-up's, and without this the borders between regions would be stairs.
 */
export function closeupWander({ lat, km }) {
  const cell = (MAP_CELL_KM * Math.cos((lat * Math.PI) / 180) * EARTH_WORLD_SPAN) / km;
  return (x, z) => {
    const noise = (o) => 2 * (0.65 * vnoise(x / cell / 2.5 + o, z / cell / 2.5 + o) + 0.35 * vnoise((x / cell) * 1.1 + o, (z / cell) * 1.1 + o)) - 1;
    return [x + WANDER * cell * noise(200.3), z + WANDER * cell * noise(271.9)];
  };
}

/** Which tile each cell of a close-up is on, and which of the tile's cells: {ids, tileOf, cellOf}. */
function closeupCells({ latDeg, lonDeg, km }) {
  const place = { lat: latDeg, lon: lonDeg, km };
  const middle = (i) => ((i + 0.5) / N - 0.5) * EARTH_WORLD_SPAN;
  const wander = closeupWander(place);
  const cell = (w) => Math.max(0, Math.min(N - 1, Math.floor((w / EARTH_WORLD_SPAN + 0.5) * N)));
  const tiles = new Map(); // by id: {at: its place in ids, frame}
  const tileOf = new Uint8Array(N * N);
  const cellOf = new Uint16Array(N * N);
  for (let i = 0; i < N * N; i++) {
    const { lat, lon } = closeupLatLon(place, ...wander(middle(i % N), middle(Math.floor(i / N))));
    const t = earthTileFor(lat, lon);
    let tile = tiles.get(t.id);
    if (!tile) {
      const earth = t.kind === 'merc' ? { gi: t.i, gj: t.j } : { polar: t.kind, pi: t.i, pj: t.j };
      tile = { at: tiles.size, frame: frameOf({ earth }) };
      tiles.set(t.id, tile);
    }
    const { x, z } = tile.frame.toXZ(lat, lon);
    tileOf[i] = tile.at;
    cellOf[i] = cell(z) * N + cell(x);
  }
  return { ids: [...tiles.keys()], tileOf, cellOf };
}

/**
 * The page's one reader of regions. forTile(meta, tileId) and forCloseup(meta) each give what tileLook
 * takes, {codes, biomes}, or null; they never reject. A world that is not of the Earth asks for nothing.
 * @param {{get?: (url: string) => Promise<ArrayBuffer>, base?: string, file?: (name: string) => Promise<ArrayBuffer>}} [from]
 *        `get` rejects when a file is missing; `base` is the worlds folder; `file` takes the place of both
 */
export function createRegions({ get = fetchBuffer, base = WORLDS_BASE, file = (name) => get(worldsUrl(name, base)) } = {}) {
  let index = null;

  async function readIndex() {
    const read = JSON.parse(new TextDecoder().decode(await file('regions/index.json')));
    if (read?.version !== 1 || read.n !== N || !read.tiles || !Array.isArray(read.biomes)) throw new Error('not an index this page can read');
    return read;
  }

  /** The index, asked for once a page, or null. */
  const loadIndex = () => (index ??= orNull(readIndex(), 'none, so looks are by climate'));

  async function readCodes(tileId, list) {
    const places = decodePlanes(await gunzip(await file(`regions/${tileId}.u8z`)), N, 1);
    return Uint16Array.from(places, (at) => {
      if (at >= list.length) throw new Error(`place ${at} in a list of ${list.length}`);
      return list[at];
    });
  }

  /** A tile's codes, or its one code; null if it has none or its file is bad. */
  async function codesOf(tiles, tileId) {
    const list = tiles[tileId];
    if (!list) return null;
    return list.length === 1 ? list[0] : orNull(readCodes(tileId, list), tileId);
  }

  async function readTile(tileId) {
    const found = await loadIndex();
    const codes = found && (await codesOf(found.tiles, tileId));
    return codes === null ? null : { codes, biomes: found.biomes };
  }

  async function readCloseup(closeup) {
    const found = await loadIndex();
    if (!found) return null;
    const { ids, tileOf, cellOf } = closeupCells(closeup);
    const tiles = await Promise.all(ids.map((id) => codesOf(found.tiles, id)));
    if (tiles.every((codes) => codes === null)) return null;
    const codes = Uint16Array.from(tileOf, (t, i) => {
      const from = tiles[t];
      return typeof from === 'number' ? from : (from?.[cellOf[i]] ?? 0);
    });
    return { codes, biomes: found.biomes };
  }

  return {
    forTile: async (meta, tileId) => (meta?.earth ? orNull(readTile(tileId), tileId) : null),
    forCloseup: async (meta) => (meta?.closeup ? orNull(readCloseup(meta.closeup), 'close-up') : null),
  };
}
