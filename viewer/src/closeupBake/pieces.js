// Reads the data pieces experiments/closeup_pieces.py cuts per Earth tile (lakes, rivers, CHELSA
// climate) and merges them into the same arrays the Python bake gets from earth_hydro and
// earth_closeup.read_climate. The byte layouts are documented in that script's docstring. No
// three.js or DOM here: this runs under node for the tests.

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

/** The Earth tile ids a close-up at (lat, lon) of `km` across needs: the tiles its padded window
 * touches, plus a ring of neighbours around those (rivers arrive from outside the window). */
export function piecesFor(lat, lon, km) {
  const clamped = Math.max(-MAX_LAT_DEG, Math.min(MAX_LAT_DEG, lat));
  const cu = (((lon + 180) / 360) % 1 + 1) % 1;
  const cv = 0.5 - Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360)) / (2 * Math.PI);
  // Mercator stretches the ground by 1 / cos(latitude); `km` is real ground
  const half = ((0.5 * km * 1000) / (EARTH_CIRCUMFERENCE_M * Math.cos((clamped * Math.PI) / 180)))
    * ((TILE_PX - 1 + 2 * MARGIN_PX) / (TILE_PX - 1));
  const iLo = Math.floor((cu - half) * GRID) - 1;
  const iHi = Math.floor((cu + half) * GRID) + 1;
  const jLo = Math.max(0, Math.floor((cv - half) * GRID) - 1);
  const jHi = Math.min(GRID - 1, Math.floor((cv + half) * GRID) + 1);
  const ids = [];
  for (let gj = jLo; gj <= jHi; gj++) for (let gi = iLo; gi <= iHi; gi++) ids.push(tileId(gi, gj));
  return [...new Set(ids)]; // the map wraps at 180 degrees, so a wide window can meet itself
}

function typed(Type, buf, pos, n) {
  if (pos + n * Type.BYTES_PER_ELEMENT > buf.byteLength) throw new Error('closeup piece is truncated');
  return [new Type(buf, pos, n), pos + n * Type.BYTES_PER_ELEMENT];
}

function parseLakes(buf) {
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
    band.values = Float32Array.from(raw, (v) => v * scale + offset);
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

/**
 * Fetches and merges the pieces of the given Earth tiles. `get(path)` resolves a path under the
 * closeup_pieces folder (like `earth_x41_y30.lakes.bin`) to an ArrayBuffer, or null when there is
 * no such piece. Lakes, rivers and reaches that straddle tiles appear once.
 */
export async function loadPieces(tileIds, get) {
  const fetched = await Promise.all(tileIds.map(async (id) => {
    const [lakes, rivers, climate] = await Promise.all(['lakes', 'rivers', 'climate'].map((kind) => get(`${id}.${kind}.bin`)));
    return {
      lakes: lakes && parseLakes(lakes),
      rivers: rivers && parseRivers(rivers),
      climate: climate && parseClimate(climate),
    };
  }));
  return {
    lakes: mergeLakes(fetched.map((f) => f.lakes).filter(Boolean)),
    rivers: mergeRivers(fetched.map((f) => f.rivers).filter(Boolean)),
    climate: fetched.map((f) => f.climate).filter(Boolean),
  };
}
