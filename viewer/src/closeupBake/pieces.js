// Reads the data pieces experiments/closeup_pieces.py cuts per Earth tile (lakes, rivers, streams,
// CHELSA climate) and merges them into the same arrays the Python bake gets from earth_hydro and
// earth_closeup.read_climate. The byte layouts are documented in that script's docstring; each
// piece is stored gzipped as <tileId>.<kind>.binz. No three.js or DOM here: this runs under node for
// the tests.
import { gunzip } from '../tilePack.js';

const GRID = 80;
const TILE_PX = 2048;
const MARGIN_PX = 64; // earth_closeup.MARGIN_PX: the bake's window reaches this far past its edges
const EARTH_CIRCUMFERENCE_M = 40_075_017.0;
const MAX_LAT_DEG = 85.0511287798066;

const LAKES_MAGIC = 0x4b4c4754;
const RIVERS_MAGIC = 0x56524754;
const CLIMATE_MAGIC = 0x4c434754;
const BAND_KEYS = ['temp', 'precip', 'season']; // bio1, bio12, bio4

const tileId = (gi, gj) => `earth_x${String(((gi % GRID) + GRID) % GRID).padStart(2, '0')}_y${String(gj).padStart(2, '0')}`;

const CLIMATE_MARGIN_DEG = 0.1; // earth_closeup.read_climate reads its window plus this much

/**
 * The Earth tile ids a close-up at (lat, lon) of `km` across needs, as {climate, hydro}:
 * - climate: the tiles the padded window touches, plus read_climate's 0.1 degree margin. The
 *   climate and the lakes are read from these: real_lakes draws only the rings whose bbox meets
 *   the window, and a ring is in every tile its bbox touches;
 * - hydro (rivers): those tiles and a ring of neighbours around them, because rivers arrive from
 *   outside the window.
 */
export function piecesFor(lat, lon, km) {
  const clamped = Math.max(-MAX_LAT_DEG, Math.min(MAX_LAT_DEG, lat));
  const cu = (((lon + 180) / 360) % 1 + 1) % 1;
  const cv = 0.5 - Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360)) / (2 * Math.PI);
  // Mercator stretches the ground by 1 / cos(latitude); `km` is real ground
  const half = ((0.5 * km * 1000) / (EARTH_CIRCUMFERENCE_M * Math.cos((clamped * Math.PI) / 180)))
    * ((TILE_PX - 1 + 2 * MARGIN_PX) / (TILE_PX - 1));
  // 0.1 degree in u, and in v at the window's poleward edge, where a degree of latitude is longest
  const edgeLat = Math.min(MAX_LAT_DEG - 1e-6, Math.abs(clamped) + (half * 360) / 2);
  const du = CLIMATE_MARGIN_DEG / 360;
  const dv = CLIMATE_MARGIN_DEG / (360 * Math.cos((edgeLat * Math.PI) / 180));
  const iLo = Math.floor((cu - half - du) * GRID);
  const iHi = Math.floor((cu + half + du) * GRID);
  const jLo = Math.max(0, Math.floor((cv - half - dv) * GRID));
  const jHi = Math.min(GRID - 1, Math.floor((cv + half + dv) * GRID));
  const ids = (i0, i1, j0, j1) => {
    const out = new Set();
    for (let gj = Math.max(0, j0); gj <= Math.min(GRID - 1, j1); gj++) {
      for (let gi = i0; gi <= i1; gi++) out.add(tileId(gi, gj)); // the map wraps at 180 degrees
    }
    return [...out];
  };
  return { climate: ids(iLo, iHi, jLo, jHi), hydro: ids(iLo - 1, iHi + 1, jLo - 1, jHi + 1) };
}

function typed(Type, buf, pos, n) {
  if (pos + n * Type.BYTES_PER_ELEMENT > buf.byteLength) throw new Error('closeup piece is truncated');
  return [new Type(buf, pos, n), pos + n * Type.BYTES_PER_ELEMENT];
}

function parseLakes(buf) {
  if (buf.byteLength < 16) throw new Error('closeup piece is truncated');
  const h = new Uint32Array(buf, 0, 4);
  if (h[0] !== LAKES_MAGIC) throw new Error('not a lakes piece');
  const [nRings, nLakes, nPts] = [h[1], h[2], h[3]];
  let pos = 16;
  const p = {};
  [p.ringId, pos] = typed(Int32Array, buf, pos, nRings);
  [p.ringLake, pos] = typed(Int32Array, buf, pos, nRings);
  [p.off, pos] = typed(Int32Array, buf, pos, nRings + 1);
  [p.bbox, pos] = typed(Float32Array, buf, pos, nRings * 4);
  [p.xy, pos] = typed(Float32Array, buf, pos, nPts * 2);
  [p.lakeId, pos] = typed(Int32Array, buf, pos, nLakes);
  [p.elev, pos] = typed(Float32Array, buf, pos, nLakes);
  [p.depth, pos] = typed(Float32Array, buf, pos, nLakes);
  return p;
}

function parseRivers(buf) {
  if (buf.byteLength < 12) throw new Error('closeup piece is truncated');
  const h = new Uint32Array(buf, 0, 3);
  if (h[0] !== RIVERS_MAGIC) throw new Error('not a rivers piece');
  const [n, nPts] = [h[1], h[2]];
  let pos = 12;
  const p = {};
  [p.reachId, pos] = typed(Int32Array, buf, pos, n);
  [p.down, pos] = typed(Int32Array, buf, pos, n);
  [p.off, pos] = typed(Int32Array, buf, pos, n + 1);
  [p.bbox, pos] = typed(Float32Array, buf, pos, n * 4);
  [p.q, pos] = typed(Float32Array, buf, pos, n);
  [p.xy, pos] = typed(Float32Array, buf, pos, nPts * 2);
  return p;
}

function parseClimate(buf) {
  if (buf.byteLength < 8 + 56 * BAND_KEYS.length) throw new Error('closeup piece is truncated');
  const head = new Uint32Array(buf, 0, 2);
  if (head[0] !== CLIMATE_MAGIC || head[1] !== BAND_KEYS.length) throw new Error('not a climate piece');
  const dv = new DataView(buf);
  const bands = [];
  let pos = 8 + 56 * BAND_KEYS.length;
  for (let b = 0; b < BAND_KEYS.length; b++) {
    const r = 8 + 56 * b;
    const band = {
      west: dv.getFloat64(r, true), north: dv.getFloat64(r + 8, true),
      dLon: dv.getFloat64(r + 16, true), dLat: dv.getFloat64(r + 24, true),
      w: dv.getUint32(r + 32, true), h: dv.getUint32(r + 36, true),
    };
    const scale = dv.getFloat64(r + 40, true);
    const offset = dv.getFloat64(r + 48, true);
    let raw;
    [raw, pos] = typed(Int16Array, buf, pos, band.w * band.h);
    // earth_closeup.read_climate scales CHELSA's uint16 in float32: raw.astype(float32) * scale +
    // offset, the two Python floats taken as float32 (numpy 2). Undo closeup_pieces' shift into
    // int16 and do the same, so the values agree to the bit (in doubles they are an ulp off).
    const scale32 = Math.fround(scale), offset32 = Math.fround(offset - 32768 * scale);
    band.values = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) band.values[i] = Math.fround(Math.fround((raw[i] + 32768) * scale32) + offset32);
    bands.push(band);
  }
  const [first] = bands;
  for (const b of bands) {
    if (b.w !== first.w || b.h !== first.h || b.west !== first.west || b.north !== first.north) {
      throw new Error('climate bands of one piece do not share a grid');
    }
  }
  const out = { west: first.west, north: first.north, dLon: first.dLon, dLat: first.dLat, w: first.w, h: first.h };
  BAND_KEYS.forEach((k, i) => { out[k] = bands[i].values; });
  return out;
}

/** Items of several pieces joined by global id, ascending, each id once: [{piece, i}]. */
function mergeById(pieces, idKey) {
  const seen = new Map();
  for (const piece of pieces) {
    for (let i = 0; i < piece[idKey].length; i++) if (!seen.has(piece[idKey][i])) seen.set(piece[idKey][i], { piece, i });
  }
  return [...seen.keys()].sort((a, b) => a - b).map((id) => seen.get(id));
}

/** Points of the chosen items as one ragged array: {off: Int32Array, xy: Float64Array, bbox: Float64Array}. */
function joinShapes(items) {
  const off = new Int32Array(items.length + 1);
  items.forEach(({ piece, i }, k) => { off[k + 1] = off[k] + piece.off[i + 1] - piece.off[i]; });
  const xy = new Float64Array(off[items.length] * 2);
  const bbox = new Float64Array(items.length * 4);
  items.forEach(({ piece, i }, k) => {
    xy.set(piece.xy.subarray(piece.off[i] * 2, piece.off[i + 1] * 2), off[k] * 2);
    bbox.set(piece.bbox.subarray(i * 4, i * 4 + 4), k * 4);
  });
  return { off, xy, bbox };
}

function mergeLakes(pieces) {
  const rings = mergeById(pieces, 'ringId');
  const lakeSrc = mergeById(pieces, 'lakeId');
  const lakeIndex = new Map(lakeSrc.map(({ piece, i }, k) => [piece.lakeId[i], k]));
  return {
    ringId: Int32Array.from(rings, ({ piece, i }) => piece.ringId[i]),
    ...joinShapes(rings),
    // The merged lakes are ascending by global id, like rings, so a lake's rings stay adjacent
    ringLake: Int32Array.from(rings, ({ piece, i }) => lakeIndex.get(piece.lakeId[piece.ringLake[i]])),
    lakeId: Int32Array.from(lakeSrc, ({ piece, i }) => piece.lakeId[i]),
    lakeElev: Float32Array.from(lakeSrc, ({ piece, i }) => piece.elev[i]),
    lakeDepth: Float32Array.from(lakeSrc, ({ piece, i }) => piece.depth[i]),
  };
}

function mergeRivers(pieces) {
  const reaches = mergeById(pieces, 'reachId');
  const reachId = Int32Array.from(reaches, ({ piece, i }) => piece.reachId[i]);
  const local = new Map(Array.from(reachId, (id, k) => [id, k]));
  return {
    reachId,
    ...joinShapes(reaches),
    q: Float32Array.from(reaches, ({ piece, i }) => piece.q[i]),
    down: Int32Array.from(reaches, ({ piece, i }) => piece.down[i]),
    /** Local index of a global reach id, or -1 when no loaded piece holds it. */
    indexOfReach: (globalId) => local.get(globalId) ?? -1,
  };
}

export const PIECE_EXT = 'binz';
export const MAX_IN_FLIGHT = 16;

/**
 * `fn` (an async function) with at most `n` calls in flight; the rest wait their turn, in order.
 * @template {(...args: any[]) => Promise<any>} F
 * @param {F} fn
 * @param {number} [n]
 * @returns {F}
 */
export function limitConcurrency(fn, n = MAX_IN_FLIGHT) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || !queue.length) return;
    active++;
    const { args, resolve, reject } = queue.shift();
    Promise.resolve().then(() => fn(...args)).then(resolve, reject).finally(() => {
      active--;
      next();
    });
  };
  return (...args) => new Promise((resolve, reject) => {
    queue.push({ args, resolve, reject });
    next();
  });
}

/**
 * Fetches and merges the pieces of the tiles piecesFor names: `{climate, hydro}` tile ids. Climate
 * and lakes come from the climate tiles, rivers from the hydro tiles. `get(path)` resolves a path
 * under the closeup_pieces folder (like `earth_x41_y30.lakes.binz`) to an ArrayBuffer of the gzipped
 * piece, or null when there is no such piece. With `listed` (index7.json's `tiles`), only the pieces
 * it lists are asked for, and a listed piece that comes back null is an error. Lakes, rivers and
 * reaches that straddle tiles appear once.
 *
 * With `{ streams: true }` the streams (HydroRIVERS' reaches below the map's rivers, in the rivers'
 * byte format) are fetched too, from the climate tiles: a stream is fed in or starts only where it
 * meets the window, and a reach is in every tile its bbox touches. Their reach ids index the streams
 * network, not the rivers', so the two sets are never merged. Without it `streams` is an empty set.
 * @returns {Promise<{lakes: object, rivers: object, streams: object, climate: object[]}>}
 */
export async function loadPieces({ climate: climateTiles, hydro: hydroTiles }, get, listed = null, { streams = false } = {}) {
  const fetchKind = (tiles, kind, parse) => Promise.all(tiles.map(async (id) => {
    if (listed && !listed[id]?.pieces?.includes(kind)) return null;
    const path = `${id}.${kind}.${PIECE_EXT}`;
    const buf = await get(path);
    if (!buf) {
      if (listed) throw new Error(`the close-up data ${path} is listed in the index but could not be fetched`);
      return null;
    }
    let raw;
    try {
      raw = await gunzip(buf);
    } catch (err) {
      throw new Error(
        `closeup piece ${path} is not gzip (a server that adds its own Content-Encoding to the file is the likely cause)`,
        { cause: err },
      );
    }
    return parse(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  }));
  const [lakes, rivers, streamPieces, climate] = await Promise.all([
    fetchKind(climateTiles, 'lakes', parseLakes),
    fetchKind(hydroTiles, 'rivers', parseRivers),
    streams ? fetchKind(climateTiles, 'streams', parseRivers) : [],
    fetchKind(climateTiles, 'climate', parseClimate),
  ]);
  return {
    lakes: mergeLakes(lakes.filter(Boolean)),
    rivers: mergeRivers(rivers.filter(Boolean)),
    streams: mergeRivers(streamPieces.filter(Boolean)),
    climate: climate.filter(Boolean),
  };
}
