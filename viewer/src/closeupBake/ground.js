// The prepared ground and sea depth for the browser's close-up bake: a port of earth_source.py's
// reader (GroundSet, DepthSet, sample with det=True) and of earth_dateline.box_mean, operation for
// operation and in the same float64 arithmetic, so it agrees with Python to the bit.
// The chunk formats are ground_pieces.py's and depth_pieces.py's (see their docstrings). The browser
// never fetches a ground set's index.json: it fetches one tile's <folder>.entries/<tile name>.json.
// No three.js or DOM here: this runs under node for the tests.
import { gunzip } from '../tilePack.js';
import { LAND_FRAC, ZERO_NOISE_M } from './constants.js';
import { RAD, cos as detCos } from './detMath.js';

export const M_PER_DEG = 111_320.0; // earth_dateline.M_PER_DEG
const TILE_SLACK_DEG = 0.002; // earth_dateline.TILE_SLACK_DEG: GLO-30 tiles are offset from whole degrees by half a pixel
export const LAND_MIN_M = 0.01; // earth_source.LAND_MIN_M: land that averages below this (and not below 0) is lifted to it
export const SEA_CEILING_M = -1.0; // earth_source.SEA_CEILING_M: the sea is never shallower than this
/** A ground set's row spacing in degrees by the set's cog (earth_source.PX_DEG): 10 is GLO-30, 30 GLO-90. */
const PX_DEG = { 10: 1.0 / 3600.0, 30: 3.0 / 3600.0 };
const NO_GROUND = 'the ground data for this place could not be fetched';
const NO_DEPTH = 'the depth data for this place could not be fetched';

/** Python's (and numpy's) float a % b: the result takes the sign of b. */
function pyMod(a, b) {
  const m = a % b;
  return m !== 0 && (m < 0) !== (b < 0) ? m + b : m === 0 ? 0 : m;
}

/** earth_dateline._wrap */
const wrap = (lon) => pyMod(lon + 180.0, 360.0) - 180.0;

/** earth_dateline._unwrap: longitudes made continuous around the array's middle element. */
export function unwrap(lon) {
  const ref = lon[lon.length >> 1];
  return Float64Array.from(lon, (x) => ref + pyMod(x - ref + 180.0, 360.0) - 180.0);
}

/**
 * closeup_pieces._tile_name: the bucket's tile name, ...COG_<cog>... (index7.json's ground[which].cog:
 * 10 for GLO-30, 30 for GLO-90).
 */
export function tileName(latFloor, lonFloor, cog) {
  const ns = `${latFloor >= 0 ? 'N' : 'S'}${String(Math.abs(latFloor)).padStart(2, '0')}`;
  const ew = `${lonFloor >= 0 ? 'E' : 'W'}${String(Math.abs(lonFloor)).padStart(3, '0')}`;
  return `Copernicus_DSM_COG_${cog}_${ns}_00_${ew}_00_DEM`;
}

const decodeJson = (buf) => JSON.parse(new TextDecoder().decode(buf));

/** The int16 at i of a chunk stored as two byte planes (n low bytes, then n high bytes). */
const planeInt16 = (raw, n, i) => ((raw[n + i] << 24) | (raw[i] << 16)) >> 16;

/**
 * One ground set as ground_pieces.cut_ground wrote it (earth_source.GroundSet, read a tile's entry and
 * chunks at a time). `set` is index7.json's ground[which]: {folder, cog, chunk, quant, offsetQ, sea};
 * tile names are built from `cog` (never from the folder's name, which a later cut may change);
 * `getPiece(path)` resolves a path under the site's pieces to its bytes (an ArrayBuffer), or null.
 * - entry(la, lo): the tile's entry, fetched once: null for a floor with no ground ({"missing": true}),
 *   else {name, shape: [h, w], transform: [a, b, c, d, e, f], chunks: Set, bytes: Map(chunk -> size)}.
 *   An entry that cannot be fetched throws: ground never cut is not open sea.
 * - read(la, lo, r0, r1, c0, c1): {heights, sea} (Float32Array, row-major) for rows r0..r1-1 and
 *   columns c0..c1-1 of the tile, as GroundSet.tile builds them: a chunk the entry does not list is all
 *   sea; a stored `sea` value is sea at height 0; else the height is (value + offsetQ) * quant.
 * - bytes(entry, r0, r1, c0, c1): the size of the chunk files read() fetches for that rectangle.
 * @param {{folder: string, cog: number, chunk: number, quant: number, offsetQ: number, sea: number}} set
 * @param {(path: string) => Promise<ArrayBuffer | null>} getPiece
 */
export function groundSource(set, getPiece) {
  const { folder, chunk, quant, offsetQ, cog } = set;
  const seaValue = set.sea;
  if (cog !== 10 && cog !== 30) throw new Error(`the ground set ${folder} names no tile cog (10 or 30): ${cog}`);
  const entries = new Map();

  async function fetchEntry(la, lo) {
    const name = tileName(la, lo, cog);
    const buf = await getPiece(`${folder}.entries/${name}.json`);
    if (!buf) throw new Error(NO_GROUND);
    const raw = decodeJson(buf);
    if (raw.missing) return null;
    return {
      name, shape: raw.shape, transform: raw.transform,
      chunks: new Set(raw.chunks), bytes: new Map(raw.chunks.map((k, i) => [k, raw.bytes[i]])),
    };
  }

  /** The listed chunks under rows r0..r1-1, columns c0..c1-1 of a tile. */
  function chunkRange(entry, r0, r1, c0, c1) {
    const out = [];
    const perRow = Math.ceil(entry.shape[1] / chunk);
    for (let cr = Math.floor(r0 / chunk); cr <= Math.floor((r1 - 1) / chunk); cr++) {
      for (let cc = Math.floor(c0 / chunk); cc <= Math.floor((c1 - 1) / chunk); cc++) {
        const k = cr * perRow + cc;
        if (entry.chunks.has(k)) out.push({ cr, cc, k });
      }
    }
    return out;
  }

  const source = {
    pxDeg: PX_DEG[cog],
    entry(la, lo) {
      const key = `${la},${lo}`;
      if (!entries.has(key)) {
        const got = fetchEntry(la, lo);
        got.catch(() => entries.delete(key)); // a failed fetch may be tried again by a later bake
        entries.set(key, got);
      }
      return entries.get(key);
    },
    bytes(entry, r0, r1, c0, c1) {
      return chunkRange(entry, r0, r1, c0, c1).reduce((s, { k }) => s + entry.bytes.get(k), 0);
    },
    async read(la, lo, r0, r1, c0, c1) {
      const entry = await source.entry(la, lo);
      if (!entry) throw new Error(`no ground tile at ${la}, ${lo}`);
      const [h, w] = entry.shape;
      const rw = c1 - c0;
      const heights = new Float32Array((r1 - r0) * rw);
      const sea = new Float32Array((r1 - r0) * rw).fill(1); // a chunk that was not written is all sea
      await Promise.all(chunkRange(entry, r0, r1, c0, c1).map(async ({ cr, cc }) => {
        const buf = await getPiece(`${folder}${entry.name}/${cr}_${cc}.binz`);
        if (!buf) throw new Error(NO_GROUND);
        const raw = await gunzip(buf);
        const ch = Math.min(chunk, h - cr * chunk), cw = Math.min(chunk, w - cc * chunk);
        const n = ch * cw;
        if (raw.length !== 2 * n) throw new Error(`ground chunk ${entry.name}/${cr}_${cc} is the wrong size`);
        const y0 = cr * chunk, x0 = cc * chunk;
        for (let y = Math.max(r0, y0); y < Math.min(r1, y0 + ch); y++) {
          for (let x = Math.max(c0, x0); x < Math.min(c1, x0 + cw); x++) {
            // ground_pieces.unpack_ground_chunk
            const v = planeInt16(raw, n, (y - y0) * cw + (x - x0));
            const at = (y - r0) * rw + (x - c0);
            if (v === seaValue) {
              heights[at] = 0.0;
            } else {
              heights[at] = (v + offsetQ) * quant;
              sea[at] = 0;
            }
          }
        }
      }));
      return { heights, sea };
    },
  };
  return source;
}

/**
 * The depth set as depth_pieces.cut_depth wrote it (earth_source.DepthSet). `index` is
 * depth/index.json; `folder` the path its chunks are under ('depth/').
 * - at(lons, lats): GEBCO depth at each position, bilinear between the four nearest cell centres
 *   (columns wrap, rows clip); a chunk the index does not list is `index.missing` throughout.
 * - bytes(lons, lats): the size of the chunk files at() fetches for these positions.
 * @param {object} index
 * @param {string} folder
 * @param {(path: string) => Promise<ArrayBuffer | null>} getPiece
 */
export function depthSource(index, folder, getPiece) {
  const { step, rows, cols, chunk, missing, bandRows } = index;
  const bands = new Set(index.bands);
  const listed = new Map(index.chunks.map((k, i) => [k, index.bytes[i]]));
  const perRow = Math.ceil(cols / chunk);
  const chunks = new Map();

  /** The four cells DepthSet.at reads at each position, and the weights between them. */
  function cells(lons, lats) {
    const n = lats.length;
    const ra = new Int32Array(n), rb = new Int32Array(n), ca = new Int32Array(n), cb = new Int32Array(n);
    const fx = new Float64Array(n), fy = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const x = (lons[i] + 180.0) / step - 0.5;
      const y = (90.0 - lats[i]) / step - 0.5;
      const x0 = Math.floor(x), y0 = Math.floor(y);
      fx[i] = x - x0;
      fy[i] = y - y0;
      ca[i] = pyMod(x0, cols);
      cb[i] = pyMod(x0 + 1, cols);
      ra[i] = Math.min(Math.max(y0, 0), rows - 1);
      rb[i] = Math.min(Math.max(y0 + 1, 0), rows - 1);
    }
    return { ra, rb, ca, cb, fx, fy };
  }

  const keyOf = (r, c) => Math.floor(r / chunk) * perRow + Math.floor(c / chunk);

  function loadChunk(k) {
    if (!chunks.has(k)) {
      const cr = Math.floor(k / perRow), cc = k % perRow;
      const got = (async () => {
        const buf = await getPiece(`${folder}${cr}_${cc}.binz`);
        if (!buf) throw new Error(NO_DEPTH);
        const raw = await gunzip(buf);
        const h = Math.min(chunk, rows - cr * chunk), w = Math.min(chunk, cols - cc * chunk);
        const n = h * w;
        if (raw.length !== 2 * n) throw new Error(`depth chunk ${cr}_${cc} is the wrong size`);
        const out = new Int16Array(n);
        for (let i = 0; i < n; i++) out[i] = planeInt16(raw, n, i); // depth_pieces.unpack_depth_chunk
        return { w, data: out };
      })();
      got.catch(() => chunks.delete(k));
      chunks.set(k, got);
    }
    return chunks.get(k);
  }

  return {
    async at(lons, lats) {
      const n = lats.length;
      const { ra, rb, ca, cb, fx, fy } = cells(lons, lats);
      // DepthSet._cells: every row must be in a band that was cut
      for (const rs of [ra, rb]) {
        for (const r of rs) if (!bands.has(Math.floor(r / bandRows))) throw new Error(`depth band ${Math.floor(r / bandRows)} was never cut`);
      }
      const want = new Set();
      for (let i = 0; i < n; i++) {
        for (const r of [ra[i], rb[i]]) for (const c of [ca[i], cb[i]]) want.add(keyOf(r, c));
      }
      const got = new Map();
      await Promise.all([...want].filter((k) => listed.has(k)).map(async (k) => { got.set(k, await loadChunk(k)); }));
      const cell = (r, c) => {
        const ch = got.get(keyOf(r, c));
        if (!ch) return missing;
        return ch.data[(r % chunk) * ch.w + (c % chunk)];
      };
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const v00 = cell(ra[i], ca[i]), v01 = cell(ra[i], cb[i]), v10 = cell(rb[i], ca[i]), v11 = cell(rb[i], cb[i]);
        out[i] = (v00 * (1 - fx[i]) + v01 * fx[i]) * (1 - fy[i]) + (v10 * (1 - fx[i]) + v11 * fx[i]) * fy[i];
      }
      return out;
    },
    bytes(lons, lats) {
      const { ra, rb, ca, cb } = cells(lons, lats);
      const want = new Set();
      for (let i = 0; i < lats.length; i++) {
        for (const r of [ra[i], rb[i]]) for (const c of [ca[i], cb[i]]) want.add(keyOf(r, c));
      }
      let total = 0;
      for (const k of want) total += listed.get(k) ?? 0;
      return total;
    },
  };
}

/** earth_dateline.px_width: how many times wider than tall, in degrees, a Copernicus pixel is. */
function pxWidth(lat) {
  const a = Math.abs(lat);
  return a < 50 ? 1.0 : a < 60 ? 1.5 : a < 70 ? 2.0 : a < 80 ? 3.0 : a < 85 ? 5.0 : 10.0;
}

/**
 * earth_dateline.box_floors (det=True): the inclusive floor ranges box_mean asks for, every box
 * `footprintM` across widened by TILE_SLACK_DEG, latitudes clipped to -90..89. The longitudes are
 * continuous around the middle position's (loLo may be under -180, loHi over 179 near 180 degrees); a
 * floor is pyMod(lo + 180, 360) - 180. Also each position's box half sizes and its south and north edges.
 * @param {ArrayLike<number>} lonIn
 * @param {ArrayLike<number>} lat
 * @param {number | ArrayLike<number>} footprintM one value, or one per position
 * @param {number} [pxDeg] the ground's row spacing, under which a box does not shrink
 *   (earth_dateline.box_half: a smaller box reads the pixels as steps, a hatch over the ground)
 */
export function boxFloors(lonIn, lat, footprintM, pxDeg = 0) {
  const n = lat.length;
  const fpAt = typeof footprintM === 'number' ? () => footprintM : (p) => footprintM[p];
  const halfLat = new Float64Array(n), halfLon = new Float64Array(n), lat0 = new Float64Array(n), lat1 = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    const fp = fpAt(p);
    if (!(fp > 0)) throw new Error('footprint_m must be positive');
    halfLat[p] = fp / 2.0 / M_PER_DEG;
    halfLon[p] = halfLat[p] / Math.max(detCos(lat[p] * RAD), 1e-6); // earth_dateline.half_lon_deg, det=True
    if (pxDeg > 0) {
      halfLat[p] = Math.max(halfLat[p], pxDeg / 2.0);
      halfLon[p] = Math.max(halfLon[p], (pxWidth(lat[p]) * pxDeg) / 2.0);
    }
    lat0[p] = lat[p] - halfLat[p];
    lat1[p] = lat[p] + halfLat[p];
  }
  const lon = unwrap(lonIn); // only to choose the tiles: positions within them come from lonIn
  let minLat0 = Infinity, maxLat1 = -Infinity, minW = Infinity, maxE = -Infinity;
  for (let p = 0; p < n; p++) {
    minLat0 = Math.min(minLat0, lat0[p]); maxLat1 = Math.max(maxLat1, lat1[p]);
    minW = Math.min(minW, lon[p] - halfLon[p]); maxE = Math.max(maxE, lon[p] + halfLon[p]);
  }
  const laLo = Math.max(Math.floor(minLat0 - TILE_SLACK_DEG), -90), laHi = Math.min(Math.floor(maxLat1 + TILE_SLACK_DEG), 89);
  const loLo = Math.floor(minW - TILE_SLACK_DEG), loHi = Math.floor(maxE + TILE_SLACK_DEG);
  return { laLo, laHi, loLo, loHi, halfLat, halfLon, lat0, lat1 };
}

/**
 * The tiles earth_dateline.box_mean reads for these positions (fetching their entries), and per tile
 * the boxes it sums: the clipped column and row bounds (x0, x1, y0, y1) of each position it hits, and
 * the rows r0:r1 and columns c0:c1 of the tile its summed-area table covers. No chunk is fetched.
 */
async function plan(lonIn, lat, footprintM, ground) {
  const n = lat.length;
  const { laLo, laHi, loLo, loHi, halfLat, halfLon, lat0, lat1 } = boxFloors(lonIn, lat, footprintM, ground.pxDeg);
  // box_mean's loop order: south to north, then west to east (the entries fetched side by side)
  const floors = [];
  for (let la = laLo; la <= laHi; la++) for (let lo = loLo; lo <= loHi; lo++) floors.push([la, pyMod(lo + 180, 360) - 180]);
  const tiles = await Promise.all(floors.map(([la, lo]) => ground.entry(la, lo)));
  const reads = [];
  floors.forEach(([la, lo], t) => {
    const entry = tiles[t];
    if (!entry) return; // no ground: adds nothing to the sums
    const [a, , c, , e, f] = entry.transform;
    const [h, w] = entry.shape;
    const hit = [];
    const bx0 = [], bx1 = [], by0 = [], by1 = [];
    let mx0 = Infinity, Mx1 = -Infinity, my0 = Infinity, My1 = -Infinity;
    for (let p = 0; p < n; p++) {
      // Columns and rows within the tile, from the caller's own longitudes
      const eastOfWest = wrap(lonIn[p] - c);
      const x0 = (eastOfWest - halfLon[p]) / a, x1 = (eastOfWest + halfLon[p]) / a;
      const y0 = (lat1[p] - f) / e, y1 = (lat0[p] - f) / e; // e < 0: the north edge is the lower row
      if (!(x1 > 0 && x0 < w && y1 > 0 && y0 < h)) continue;
      const cx0 = Math.min(Math.max(x0, 0), w), cx1 = Math.min(Math.max(x1, 0), w);
      const cy0 = Math.min(Math.max(y0, 0), h), cy1 = Math.min(Math.max(y1, 0), h);
      hit.push(p); bx0.push(cx0); bx1.push(cx1); by0.push(cy0); by1.push(cy1);
      mx0 = Math.min(mx0, cx0); Mx1 = Math.max(Mx1, cx1); my0 = Math.min(my0, cy0); My1 = Math.max(My1, cy1);
    }
    if (!hit.length) return;
    const c0 = Math.floor(mx0), r0 = Math.floor(my0);
    const c1 = Math.max(Math.min(Math.ceil(Mx1), w), c0 + 1), r1 = Math.max(Math.min(Math.ceil(My1), h), r0 + 1);
    reads.push({ la, lo, entry, pixelArea: Math.abs(a * e), hit, x0: bx0, x1: bx1, y0: by0, y1: by1, r0, r1, c0, c1 });
  });
  return { reads, halfLat, halfLon };
}

/** earth_dateline._sat_at: the summed-area table at a fractional corner position (bilinear, exact). */
function satAt(sat, h, w, y, x) {
  const iy = Math.min(Math.floor(y), h - 1), ix = Math.min(Math.floor(x), w - 1);
  const fy = y - iy, fx = x - ix;
  const W = w + 1;
  const top = sat[iy * W + ix] * (1 - fx) + sat[iy * W + ix + 1] * fx;
  const bot = sat[(iy + 1) * W + ix] * (1 - fx) + sat[(iy + 1) * W + ix + 1] * fx;
  return top * (1 - fy) + bot * fy;
}

/**
 * earth_dateline.box_mean's per-tile step for one plane: its summed-area table (numpy's cumsum down
 * the columns in float64, then along the rows), and each hit box's sum added to `total`.
 */
function addBoxSums(r, plane, sat, total) {
  const h = r.r1 - r.r0, w = r.c1 - r.c0, W = w + 1;
  const colAcc = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    let rowAcc = 0;
    for (let x = 0; x < w; x++) {
      colAcc[x] += plane === null ? 1.0 : plane[y * w + x];
      rowAcc += colAcc[x];
      sat[(y + 1) * W + x + 1] = rowAcc;
    }
  }
  for (let i = 0; i < r.hit.length; i++) {
    const x0 = r.x0[i] - r.c0, x1 = r.x1[i] - r.c0, y0 = r.y0[i] - r.r0, y1 = r.y1[i] - r.r0;
    const areaPx = satAt(sat, h, w, y1, x1) - satAt(sat, h, w, y0, x1) - satAt(sat, h, w, y1, x0) + satAt(sat, h, w, y0, x0);
    total[r.hit[i]] += areaPx * r.pixelArea;
  }
}

/** earth_source.lifted: ground at sea level (or a rounding error under it) lifted to LAND_MIN_M. */
const lifted = (height) => (height > -ZERO_NOISE_M && height < LAND_MIN_M ? LAND_MIN_M : height);

/**
 * The three earth_dateline.box_mean calls of earth_source.sample (det=True), over a box `footprintM`
 * across at each position: the mean cover (1 where there is a tile), height (0 on sea) and sea
 * (0 or 1), each a sum over the box divided by the whole box's area, in float64. A tile's entry that
 * cannot be fetched throws.
 * @param {Float64Array} lons
 * @param {Float64Array} lats
 * @param {number | ArrayLike<number>} footprintM one value, or one per position
 * @param {ReturnType<typeof groundSource>} ground
 * @returns {Promise<{cover: Float64Array, height: Float64Array, sea: Float64Array}>}
 */
export async function boxMeans(lons, lats, footprintM, ground) {
  const n = lats.length;
  const { reads, halfLat, halfLon } = await plan(lons, lats, footprintM, ground);
  const cover = new Float64Array(n), height = new Float64Array(n), seaf = new Float64Array(n);
  // One tile at a time, in box_mean's order: each sum takes its tiles in that order, as Python's three calls do
  for (const r of reads) {
    const { heights, sea } = await ground.read(r.la, r.lo, r.r0, r.r1, r.c0, r.c1);
    const sat = new Float64Array((r.r1 - r.r0 + 1) * (r.c1 - r.c0 + 1));
    addBoxSums(r, null, sat, cover);
    addBoxSums(r, heights, sat, height);
    addBoxSums(r, sea, sat, seaf);
  }
  for (let p = 0; p < n; p++) {
    const area = 4.0 * halfLat[p] * halfLon[p];
    cover[p] /= area;
    height[p] /= area;
    seaf[p] /= area;
  }
  return { cover, height, sea: seaf };
}

/**
 * earth_source.sample with det=True: at flat arrays of positions, an elevation and a land flag, from
 * boxMeans. A position is sea where its sea fraction plus the part with no ground is at least
 * LAND_FRAC, and takes the depth there, never shallower than SEA_CEILING_M; land takes the mean
 * height over the ground there, lifted. A tile's entry that cannot be fetched throws.
 * @param {Float64Array} lons
 * @param {Float64Array} lats
 * @param {number | ArrayLike<number>} footprintM one value, or one per position
 * @param {ReturnType<typeof groundSource>} ground
 * @param {ReturnType<typeof depthSource>} depth
 * @returns {Promise<{elev: Float32Array, land: Uint8Array}>}
 */
export async function sample(lons, lats, footprintM, ground, depth) {
  const n = lats.length;
  const { cover, height, sea } = await boxMeans(lons, lats, footprintM, ground);
  const elev = new Float64Array(n);
  const land = new Uint8Array(n);
  const seaAt = [];
  for (let p = 0; p < n; p++) {
    const c = cover[p];
    elev[p] = lifted(c > 1e-9 ? height[p] / c : 0.0);
    if (sea[p] + (1.0 - c) >= LAND_FRAC) seaAt.push(p);
    else land[p] = 1;
  }
  if (seaAt.length) {
    const d = await depth.at(Float64Array.from(seaAt, (p) => lons[p]), Float64Array.from(seaAt, (p) => lats[p]));
    seaAt.forEach((p, i) => { elev[p] = Math.min(d[i], SEA_CEILING_M); });
  }
  return { elev: Float32Array.from(elev), land };
}

/**
 * The bytes of the chunks sample fetches for these positions: the ground chunks under every tile's
 * summed-area table, and the depth chunks holding the four cells of every position (sample reads
 * depth only where the box is sea, which is not known before the ground is read). Only the tiles'
 * entries are fetched, never a chunk.
 * @param {Float64Array} lons
 * @param {Float64Array} lats
 * @param {number | ArrayLike<number>} footprintM
 * @param {ReturnType<typeof groundSource>} ground
 * @param {ReturnType<typeof depthSource>} depth
 * @returns {Promise<number>}
 */
export async function sampleBytes(lons, lats, footprintM, ground, depth) {
  const { reads } = await plan(lons, lats, footprintM, ground);
  const groundBytes = reads.reduce((s, r) => s + ground.bytes(r.entry, r.r0, r.r1, r.c0, r.c1), 0);
  return groundBytes + depth.bytes(lons, lats);
}
