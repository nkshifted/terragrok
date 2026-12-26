/**
 * Sea ice: where the polar seas are ice and where they are water.
 *
 * Pure JS (no three.js, no DOM). Two things answer together: a square of floes that repeats
 * (createFloePattern), and for the sea on screen a coarse grid that says where in that square a
 * place is and how much of the sea there is ice (createIceGrid). iceAt makes ice or water of
 * them for the feet and the boats, and SEA_ICE_GLSL does the same sums for the drawing. Whatever
 * is changed in one must be changed in the other.
 *
 * In the north the pattern lies on the polar map, and Mercator tiles read it by place, so that
 * the floes are the same on both. In the south all the sea is on Mercator tiles, and it lies on
 * those: 80 squares go round the Earth, so it joins up at 180 degrees.
 *
 * @typedef {{n: number, north: Uint8Array, south: Uint8Array}} Cover  255 = all ice
 * @typedef {{n: number, edge: Uint8Array, floe: Uint8Array}} FloePattern
 * @typedef {{n: number, x0: number, z0: number, step: number, data: Float32Array, squareX: number, squareZ: number}} IceGrid
 *        node (r, c) is at x0 + c * step, z0 + r * step in world units; squareX and squareZ are the
 *        whole squares of the pattern that its places are less by
 */
import { frameOf, polarLonLatToXZ } from './earthFrame.js';
import { EARTH_GRID, EARTH_WORLD_SPAN, lonLatToMerc } from './earthGrid.js';
import { hash } from './iceWallShape.js';
import { decodePlanes, gunzip } from './tilePack.js';
import { WORLDS_BASE, worldsUrl } from './worldsUrl.js';

/** The ice's top, over the water. */
export const ICE_TOP = 1.2;
/** Units across the square of floes: a tile's width, so that it repeats with the tiles. */
export const FLOE_SPAN = 4800;
export const FLOE_N = 1024; // texels across it
/** Sea with less ice than this is drawn open. */
export const LEAST_COVER = 0.15;
/** With more than this the cracks close, */
export const CLOSING = 0.85;
const CLOSED_OVER = 0.1; // and are all closed when it is this much more
const WIDEST_HALF = 60; // half a crack's width at LEAST_COVER,
const LEAST_HALF = 12.5; // and from CLOSING on
// The share of the floes that are there grows fast from none, then evenly to all of them
const FEW_COVER = 0.24;
const FEW_KEPT = 0.85;
const ALL_COVER = 0.72;
// What a floe's number goes up by from one square of the pattern to the next, so that not the same
// ones are missing in each. 80 squares round the Earth come to a whole number of 256s, and so join up
const NUMBER_X = 112;
const NUMBER_Z = 57;

const TEXEL = FLOE_SPAN / FLOE_N;
const EDGE_STEP = 0.5; // units
const WAY_STEP = 4; // units
// A floe's middle is on a multiple of this, so that each of its texels gives the very same one
const MIDDLE_STEP = 16;

// The file (experiments/earth_sea_ice.py)
const FILE_N = 448;
const FILE_CELL = 1200;
const FILE_NAME = 'earth_sea_ice.u8z';

const FRONT_CLEAR = 500; // units from an ice front, which are the icebergs'
const FLOE_REACH = 340; // no floe comes further than this from its middle
const FRONT_FADE = 300; // units over which the cover comes back
const FRONT_POINT = 16; // units between the points of a front that are looked at
// The grid goes on this far past what it is asked for, for the middles of the floes at its sides
const GRID_MARGIN = 480;

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (t) => t * t * (3 - 2 * t);
const wrapSpan = (d) => (d > FLOE_SPAN / 2 ? d - FLOE_SPAN : d < -FLOE_SPAN / 2 ? d + FLOE_SPAN : d);

// --- The pattern

const SITES = 20; // pieces to a side, some of which are then joined in twos
const JITTER = 1; // of a cell
const UNEVEN = 0.5; // how much further some pieces reach than others, in squares of a cell
const JOINED = 0.4; // of the pieces look for another to join,
const MOST_AREA = 110_000; // unless the two are larger than this, some 370 units across,
const MOST_APART = 280; // or lie further apart, so that no floe is very long
// How far the lines are bent, as [waves to a side, units]: less than a wave is long, or bits come off
const BENDS = [[13, 60], [48, 17], [130, 6]];
const WIDER = 10; // units that some cracks are wider by, to each side
const WIDER_WAVES = [[14, 1], [37, 0.8]];
const ROUNDED = 8; // texels over which the corners of the floes are rounded
const FREEZE_WAVES = [[5, 0.6], [16, 0.4]];

/** Adds value noise, -1..1 times `size`, to an n x n field; it repeats at the sides. */
function addNoise(field, n, waves, size, salt) {
  const knots = new Float32Array(waves * waves);
  for (let i = 0; i < knots.length; i++) knots[i] = (hash(i % waves, Math.floor(i / waves), salt) * 2 - 1) * size;
  const knot = new Uint16Array(n);
  const share = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const at = ((i + 0.5) / n) * waves;
    knot[i] = Math.floor(at);
    share[i] = smooth(at - knot[i]);
  }
  const row = new Float32Array(waves + 1);
  for (let r = 0, i = 0; r < n; r++) {
    const above = knot[r] * waves;
    const below = ((knot[r] + 1) % waves) * waves;
    for (let k = 0; k <= waves; k++) row[k] = knots[above + (k % waves)] * (1 - share[r]) + knots[below + (k % waves)] * share[r];
    for (let c = 0; c < n; c++, i++) field[i] += row[knot[c]] + (row[knot[c] + 1] - row[knot[c]]) * share[c];
  }
  return field;
}

/** The middles the pieces grow from, one to a cell, unevenly placed; `lead` favours some. */
function floeSites() {
  const cell = FLOE_SPAN / SITES;
  const count = SITES * SITES;
  const x = new Float32Array(count);
  const z = new Float32Array(count);
  const lead = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const [c, r] = [i % SITES, Math.floor(i / SITES)];
    x[i] = (c + 0.5 + (hash(c, r, 1) - 0.5) * JITTER) * cell;
    z[i] = (r + 0.5 + (hash(c, r, 2) - 0.5) * JITTER) * cell;
    lead[i] = hash(c, r, 3) * UNEVEN * cell * cell;
  }
  return { x, z, lead, count, cell };
}

/** Which piece each texel is of, and `score`, which is least for that piece. */
function growPieces(sites, bentX, bentZ) {
  const n = FLOE_N;
  const { x, z, lead, cell } = sites;
  const owner = new Uint16Array(n * n);
  const score = (i, s) => {
    const dx = wrapSpan(((i % n) + 0.5) * TEXEL + bentX[i] - x[s]);
    const dz = wrapSpan((Math.floor(i / n) + 0.5) * TEXEL + bentZ[i] - z[s]);
    return dx * dx + dz * dz - lead[s];
  };
  // The 25 sites round each cell, moved to its side of the square
  const nearX = new Float32Array(25);
  const nearZ = new Float32Array(25);
  const nearLead = new Float32Array(25);
  const nearSite = new Uint16Array(25);
  const texelsOf = Array.from({ length: SITES * SITES }, () => []);
  for (let r = 0, i = 0; r < n; r++) {
    for (let c = 0; c < n; c++, i++) {
      const cx = (Math.floor(((c + 0.5) * TEXEL + bentX[i]) / cell) + SITES) % SITES;
      const cz = (Math.floor(((r + 0.5) * TEXEL + bentZ[i]) / cell) + SITES) % SITES;
      texelsOf[cz * SITES + cx].push(i);
    }
  }
  for (let q = 0; q < texelsOf.length; q++) {
    const [qc, qr] = [q % SITES, Math.floor(q / SITES)];
    const [ox, oz] = [(qc + 0.5) * cell, (qr + 0.5) * cell];
    for (let k = 0; k < 25; k++) {
      const s = ((qr + Math.floor(k / 5) - 2 + SITES) % SITES) * SITES + ((qc + (k % 5) - 2 + SITES) % SITES);
      nearSite[k] = s;
      nearX[k] = wrapSpan(x[s] - ox);
      nearZ[k] = wrapSpan(z[s] - oz);
      nearLead[k] = lead[s];
    }
    for (const i of texelsOf[q]) {
      const px = wrapSpan(((i % n) + 0.5) * TEXEL + bentX[i] - ox);
      const pz = wrapSpan((Math.floor(i / n) + 0.5) * TEXEL + bentZ[i] - oz);
      let least = Infinity;
      for (let k = 0; k < 25; k++) {
        const dx = px - nearX[k];
        const dz = pz - nearZ[k];
        const d = dx * dx + dz * dz - nearLead[k];
        if (d < least) {
          least = d;
          owner[i] = nearSite[k];
        }
      }
    }
  }
  return { owner, score };
}

/** Which floe each piece is of: some join the one they share most of their line with, so that floes
 *  are of many sizes and not all of one kind of shape. */
function joinPieces(owner, { x, z, count }) {
  const n = FLOE_N;
  const area = new Float64Array(count);
  const shared = Array.from({ length: count }, () => new Map());
  const meet = (a, b) => {
    if (a === b) return;
    shared[a].set(b, (shared[a].get(b) ?? 0) + 1);
    shared[b].set(a, (shared[b].get(a) ?? 0) + 1);
  };
  for (let r = 0, i = 0; r < n; r++) {
    for (let c = 0; c < n; c++, i++) {
      area[owner[i]] += TEXEL * TEXEL;
      meet(owner[i], owner[c === n - 1 ? i - c : i + 1]);
      meet(owner[i], owner[r === n - 1 ? c : i + n]);
    }
  }
  const floeOf = Uint16Array.from({ length: count }, (_, s) => s);
  const alone = new Uint8Array(count).fill(1);
  for (let s = 0; s < count; s++) {
    if (!alone[s] || hash(s, 3, 5) > JOINED) continue;
    const fits = ([o]) => alone[o] && area[o] + area[s] < MOST_AREA && Math.hypot(wrapSpan(x[o] - x[s]), wrapSpan(z[o] - z[s])) < MOST_APART;
    const [other] = [...shared[s]].filter(fits).sort((a, b) => b[1] - a[1])[0] ?? [];
    if (other === undefined) continue;
    alone[s] = alone[other] = 0;
    floeOf[other] = s;
  }
  return floeOf;
}

/** Points on the lines between floes, and for each texel the nearest of them. */
function floeBorders({ owner, score }, floeOf) {
  const n = FLOE_N;
  const px = [];
  const pz = [];
  const nearest = new Int32Array(n * n).fill(-1);
  const least = new Float32Array(n * n).fill(Infinity);
  const offer = (i, x, z, p) => {
    const dx = wrapSpan(x - px[p]);
    const dz = wrapSpan(z - pz[p]);
    const d = dx * dx + dz * dz;
    if (d < least[i]) {
      least[i] = d;
      nearest[i] = p;
    }
  };
  const middle = (at) => (at + 0.5) * TEXEL;
  const between = (i, j, c, r, across) => {
    const [a, b] = [owner[i], owner[j]];
    if (floeOf[a] === floeOf[b]) return;
    const here = score(i, b) - score(i, a);
    const there = score(j, a) - score(j, b);
    const t = here + there > 0 ? here / (here + there) : 0.5;
    px.push(middle(across ? c + t : c));
    pz.push(middle(across ? r : r + t));
    offer(i, middle(c), middle(r), px.length - 1);
    offer(j, middle(across ? c + 1 : c), middle(across ? r : r + 1), px.length - 1);
  };
  for (let r = 0, i = 0; r < n; r++) {
    for (let c = 0; c < n; c++, i++) {
      between(i, c === n - 1 ? i - c : i + 1, c, r, true);
      between(i, r === n - 1 ? c : i + n, c, r, false);
    }
  }
  // Handed on from texel to texel, down and up; the second round takes it over the joins
  const hand = (i, x, z, from) => {
    if (nearest[from] >= 0 && nearest[from] !== nearest[i]) offer(i, x, z, nearest[from]);
  };
  for (const way of [1, -1, 1, -1]) {
    for (let k = 0; k < n; k++) {
      const r = way > 0 ? k : n - 1 - k;
      const before = ((r - way + n) % n) * n;
      const z = middle(r);
      for (let m = 0; m < n; m++) {
        const c = way > 0 ? m : n - 1 - m;
        const [x, i] = [middle(c), r * n + c];
        const left = c === 0 ? n - 1 : c - 1;
        const right = c === n - 1 ? 0 : c + 1;
        hand(i, x, z, before + c);
        hand(i, x, z, before + left);
        hand(i, x, z, before + right);
        hand(i, x, z, r * n + (way > 0 ? left : right));
      }
      for (let m = n - 1; m >= 0; m--) {
        const c = way > 0 ? m : n - 1 - m;
        hand(r * n + c, middle(c), z, r * n + (way > 0 ? (c + 1) % n : (c + n - 1) % n));
      }
    }
  }
  return { px, pz, nearest, least };
}

/** The middle of each floe's area, on a multiple of MIDDLE_STEP. */
function floeMiddles(owner, floeOf, sites) {
  const n = FLOE_N;
  const sum = new Float64Array(sites.count * 3);
  for (let i = 0; i < owner.length; i++) {
    const s = floeOf[owner[i]];
    sum[s * 3] += wrapSpan(((i % n) + 0.5) * TEXEL - sites.x[s]);
    sum[s * 3 + 1] += wrapSpan((Math.floor(i / n) + 0.5) * TEXEL - sites.z[s]);
    sum[s * 3 + 2]++;
  }
  const middle = (from, k) => from.map((v, s) => Math.round((v + sum[s * 3 + k] / (sum[s * 3 + 2] || 1)) / MIDDLE_STEP) * MIDDLE_STEP);
  return { x: middle(sites.x, 0), z: middle(sites.z, 1) };
}

/** The floes' random numbers, 0..255: evenly spread, so that a share of the numbers is that share of floes. */
function floeNumbers(floeOf) {
  const floes = [...new Set(floeOf)].sort((a, b) => hash(a, 7, 4) - hash(b, 7, 4));
  const out = new Uint8Array(floeOf.length);
  floes.forEach((s, rank) => {
    out[s] = Math.floor((rank * 256) / floes.length);
  });
  return out;
}

/** An n x n field that repeats, averaged over `reach` texels each way. */
function blurred(field, n, reach) {
  const across = new Float32Array(n * n);
  const out = new Float32Array(n * n);
  const width = 2 * reach + 1;
  for (let r = 0; r < n; r++) {
    const o = r * n;
    let sum = 0;
    for (let k = -reach; k <= reach; k++) sum += field[o + ((k + n) % n)];
    for (let c = 0; c < n; c++) {
      across[o + c] = sum / width;
      sum += field[o + ((c + reach + 1) % n)] - field[o + ((c - reach + n) % n)];
    }
  }
  const sums = new Float64Array(n);
  for (let k = -reach; k <= reach; k++) for (let c = 0; c < n; c++) sums[c] += across[((k + n) % n) * n + c];
  for (let r = 0; r < n; r++) {
    const [next, gone] = [((r + reach + 1) % n) * n, ((r - reach + n) % n) * n];
    for (let c = 0; c < n; c++) {
      out[r * n + c] = sums[c] / width;
      sums[c] += across[next + c] - across[gone + c];
    }
  }
  return out;
}

/**
 * The square of floes, FLOE_SPAN units and FLOE_N texels across, which repeats. To be made once.
 *  - edge: how far a texel's middle is from the nearest line between two floes, in half units; less
 *    where the crack is one of the wide ones, and in the corners of a floe, which are round.
 *  - floe: four bytes a texel: the way to its floe's middle (x and z, 4 units a step round 128),
 *    the floe's random number, and when a crack here closes: the low ones first. That last is the
 *    same from one side of a crack to the other, so that none is closed along half its width.
 * @returns {FloePattern}
 */
export function createFloePattern() {
  const n = FLOE_N;
  const noise = (waves, salt) => waves.reduce((field, [count, size], k) => addNoise(field, n, count, size, salt + k), new Float32Array(n * n));
  const sites = floeSites();
  const pieces = growPieces(sites, noise(BENDS, 10), noise(BENDS, 20));
  const floeOf = joinPieces(pieces.owner, sites);
  const { px, pz, nearest, least } = floeBorders(pieces, floeOf);
  const middles = floeMiddles(pieces.owner, floeOf, sites);
  const numbers = floeNumbers(floeOf);
  const freeze = noise(FREEZE_WAVES, 30);
  const wider = noise(WIDER_WAVES, 40);

  const off = new Float32Array(n * n);
  const floe = new Uint8Array(n * n * 4);
  const texelAt = (v) => Math.floor(v / TEXEL) % n;
  const way = (d) => 128 + Math.round(wrapSpan(d) / WAY_STEP);
  for (let i = 0; i < n * n; i++) {
    const s = floeOf[pieces.owner[i]];
    const line = texelAt(pz[nearest[i]]) * n + texelAt(px[nearest[i]]);
    off[i] = Math.max(0, Math.sqrt(least[i]) - WIDER * Math.max(0, wider[line]));
    floe[i * 4] = way(middles.x[s] - ((i % n) + 0.5) * TEXEL);
    floe[i * 4 + 1] = way(middles.z[s] - (Math.floor(i / n) + 0.5) * TEXEL);
    floe[i * 4 + 2] = numbers[s];
    floe[i * 4 + 3] = Math.round(255 * clamp01(0.5 + 0.6 * freeze[line]));
  }
  // The average is less than the middle on the ridges that run to a floe's corners, and more in the cracks
  const round = blurred(off, n, ROUNDED);
  const edge = Uint8Array.from(off, (d, i) => Math.min(255, Math.round(Math.min(d, round[i]) / EDGE_STEP)));
  return { n, edge, floe };
}

// --- The map of the ice

// A request that hangs has failed after this long
const GIVE_UP_MS = 10_000;

// no-cache: the browser keeps the file, and asks each time whether it is still the same
async function fetchBuffer(url) {
  const r = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(GIVE_UP_MS) });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.arrayBuffer();
}

/**
 * The page's one reader of the ice file. load() asks for it once a page, and never rejects: a file
 * that is missing or bad gives null, and the sea is open.
 * @param {{get?: (url: string) => Promise<ArrayBuffer>, base?: string}} [from]  `get` rejects when the
 *        file is missing; `base` is the worlds folder
 * @returns {{load: () => Promise<Cover | null>}}
 */
export function createSeaIceMap({ get = fetchBuffer, base = WORLDS_BASE } = {}) {
  let cover = null;

  async function read() {
    const raw = await gunzip(await get(worldsUrl(FILE_NAME, base)));
    const count = FILE_N * FILE_N;
    if (raw.length !== count * 2) throw new Error(`expected ${count * 2} bytes, got ${raw.length}`);
    return {
      n: FILE_N,
      north: decodePlanes(raw.subarray(0, count), FILE_N, 1),
      south: decodePlanes(raw.subarray(count), FILE_N, 1),
    };
  }

  return {
    load: () =>
      (cover ??= read().catch((err) => {
        console.warn('[sea-ice] none, so the sea is open:', err.message);
        return null;
      })),
  };
}

/** Cover 0..1 at a place of the file, in cells: a cubic B-spline, with no ice off the file. */
function splineAt(plane, n, col, row) {
  const c = Math.floor(col);
  const r = Math.floor(row);
  if (c < -2 || r < -2 || c > n || r > n) return 0;
  const [u, v] = [col - c, row - r];
  const [u2, u3, v2, v3] = [u * u, u * u * u, v * v, v * v * v];
  const wa = 1 - 3 * u + 3 * u2 - u3;
  const wb = 4 - 6 * u2 + 3 * u3;
  const wc = 1 + 3 * u + 3 * u2 - 3 * u3;
  let sum = 0;
  for (let j = 0; j < 4; j++) {
    const at = r - 1 + j;
    if (at < 0 || at >= n) continue;
    const w = j === 0 ? 1 - 3 * v + 3 * v2 - v3 : j === 1 ? 4 - 6 * v2 + 3 * v3 : j === 2 ? 1 + 3 * v + 3 * v2 - 3 * v3 : v3;
    const o = at * n;
    if (c >= 1 && c < n - 2) sum += w * (wa * plane[o + c - 1] + wb * plane[o + c] + wc * plane[o + c + 1] + u3 * plane[o + c + 2]);
    else {
      const cell = (k) => (k >= 0 && k < n ? plane[o + k] : 0);
      sum += w * (wa * cell(c - 1) + wb * cell(c) + wc * cell(c + 1) + u3 * cell(c + 2));
    }
  }
  return sum / (36 * 255);
}

/** Cover at (x, z) units from the pole on that pole's polar map. */
const coverAtXZ = (plane, n, x, z) => splineAt(plane, n, x / FILE_CELL + n / 2, z / FILE_CELL + n / 2);

/** The share of the sea that is ice at a place, 0..1, smooth, so that the file's cells do not show. */
export function coverAt(cover, lat, lon) {
  const { x, z } = polarLonLatToXZ(lat >= 0 ? 'n' : 's', lon, lat);
  return coverAtXZ(lat >= 0 ? cover.north : cover.south, cover.n, x, z);
}

// --- The grid for the sea on screen

const DEG = 180 / Math.PI;

/**
 * For each column and row of a grid, what makes its places on the pole's polar map and in the
 * pattern: node (r, c) is at (dirX[c] * out[r], dirZ[c] * out[r]) on the polar map of a Mercator
 * tile. The latitude is not kept to the map's (85.05): a window by its end goes on towards the
 * pole, so that its floes do too.
 */
function mercatorPlaces({ gi, gj }, pole, n, x0, z0, step) {
  const dirX = new Float64Array(n);
  const dirZ = new Float64Array(n);
  const out = new Float64Array(n);
  const equator = polarLonLatToXZ(pole, 90, 0).x;
  for (let i = 0; i < n; i++) {
    const u = (gi + 0.5 + (x0 + i * step) / EARTH_WORLD_SPAN) / EARTH_GRID;
    const v = (gj + 0.5 + (z0 + i * step) / EARTH_WORLD_SPAN) / EARTH_GRID;
    const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * DEG;
    const way = polarLonLatToXZ(pole, u * 360 - 180, 0);
    dirX[i] = way.x / equator;
    dirZ[i] = way.z / equator;
    out[i] = (pole === 'n') === lat >= 0 ? polarLonLatToXZ(pole, 90, lat).x : Infinity; // no ice across the equator
  }
  return { dirX, dirZ, out };
}

/** Lowers the cover by the ice fronts, so that no floe is within FRONT_CLEAR units of one. The cover
 *  is that of a floe's middle, so it is 0 as far off as a floe may reach. */
function clearFronts({ n, x0, z0, step, data }, fronts) {
  const none = FRONT_CLEAR + FLOE_REACH;
  const all = none + FRONT_FADE;
  const least = new Float32Array(n * n).fill(all * all);
  const nodes = (from, at) => [Math.max(0, Math.ceil((at - all - from) / step)), Math.min(n - 1, Math.floor((at + all - from) / step))];
  for (const { x, z } of fronts) {
    let last = -1;
    for (let k = 0; k < x.length; k++) {
      if (last >= 0 && k < x.length - 1 && Math.hypot(x[k] - x[last], z[k] - z[last]) < FRONT_POINT) continue;
      last = k;
      const [c0, c1] = nodes(x0, x[k]);
      const [r0, r1] = nodes(z0, z[k]);
      for (let r = r0; r <= r1; r++) {
        const dz = z0 + r * step - z[k];
        for (let c = c0; c <= c1; c++) {
          const dx = x0 + c * step - x[k];
          const d = dx * dx + dz * dz;
          if (d < least[r * n + c]) least[r * n + c] = d;
        }
      }
    }
  }
  for (let i = 0; i < n * n; i++) {
    if (least[i] < all * all) data[i * 4 + 2] *= clamp01((Math.sqrt(least[i]) - none) / FRONT_FADE);
  }
}

/** What the floes' numbers go up by in a square of the pattern, 0..255. */
const numberIn = (squareX, squareZ) => (((squareX * NUMBER_X + squareZ * NUMBER_Z) % 256) + 256) % 256;

/**
 * How much ice there is on the sea on screen, and where in the pattern it lies.
 *
 * Its nodes are on the same places whichever window of tiles asks, and it reaches a little past
 * the window, so that a floe is the same from one window to the next.
 * @param {object} opts
 * @param {Cover | null} opts.cover
 * @param {object} opts.meta  the home tile's
 * @param {number} opts.centerX  the window's middle, in the home tile's units
 * @param {number} opts.centerZ
 * @param {number} opts.span  and its width
 * @param {number} opts.n  nodes to a side
 * @param {import('./iceFront.js').FrontLine[]} [opts.fronts]  no floe comes within 500 units of these
 * @returns {IceGrid | null}  four numbers a node: the place in the pattern (x, z), less a whole number of
 *          its squares, the same for all nodes; the cover; and what the floes' numbers go up by in the
 *          pattern's square (0, 0), the same for all. Null where there is no ice, and on any map
 *          but the Earth's.
 */
export function createIceGrid({ cover, meta, centerX, centerZ, span, n, fronts = [] }) {
  const frame = frameOf(meta);
  // The south polar map holds no sea: the ice shelves end short of 79S
  if (!cover || !frame || meta.closeup || frame.kind === 's') return null;
  const { earth } = meta;
  const step = FLOE_SPAN / Math.floor((FLOE_SPAN * (n - 2)) / (span + 2 * GRID_MARGIN));
  const first = (middle) => Math.floor((middle - span / 2 - GRID_MARGIN) / step) * step;
  const [x0, z0] = [first(centerX), first(centerZ)];
  const grid = { n, x0, z0, step, data: new Float32Array(n * n * 4), squareX: 0, squareZ: 0 };
  const { data } = grid;

  const polar = frame.kind === 'n';
  const pole = polar || earth.gj < EARTH_GRID / 2 ? 'n' : 's';
  const plane = pole === 'n' ? cover.north : cover.south;
  const merc = polar ? null : mercatorPlaces(earth, pole, n, x0, z0, step);
  const home = polar ? frame.toXZ(90, 0) : null; // the pole, from the home tile
  let most = 0;
  const middle = Math.floor(n / 2);
  const squares = (v) => Math.floor(v / FLOE_SPAN) * FLOE_SPAN;
  const northX = (r, c) => (polar ? x0 + c * step - home.x : merc.dirX[c] * merc.out[r]);
  const northZ = (r, c) => (polar ? z0 + r * step - home.z : merc.dirZ[c] * merc.out[r]);
  const lessX = pole === 'n' ? squares(northX(middle, middle)) : 0;
  const lessZ = pole === 'n' ? squares(northZ(middle, middle)) : 0;
  grid.squareX = pole === 'n' ? lessX / FLOE_SPAN : earth.gi;
  grid.squareZ = pole === 'n' ? lessZ / FLOE_SPAN : earth.gj;
  const number = numberIn(grid.squareX, grid.squareZ);
  for (let r = 0, o = 0; r < n; r++) {
    for (let c = 0; c < n; c++, o += 4) {
      const x = northX(r, c);
      const z = northZ(r, c);
      const share = coverAtXZ(plane, cover.n, x, z);
      data[o] = pole === 'n' ? x - lessX : x0 + c * step + FLOE_SPAN / 2;
      data[o + 1] = pole === 'n' ? z - lessZ : z0 + r * step + FLOE_SPAN / 2;
      data[o + 2] = share;
      data[o + 3] = number;
      if (share > most) most = share;
    }
  }
  if (most < LEAST_COVER) return null;
  if (fronts.length) clearFronts(grid, fronts);
  return grid;
}

// --- The rule

/** The share of the floes that are there. */
function keptShare(cover) {
  if (cover < LEAST_COVER) return 0;
  if (cover < FEW_COVER) return (FEW_KEPT * (cover - LEAST_COVER)) / (FEW_COVER - LEAST_COVER);
  return Math.min(1, FEW_KEPT + ((1 - FEW_KEPT) * (cover - FEW_COVER)) / (ALL_COVER - FEW_COVER));
}

const halfCrack = (cover) => WIDEST_HALF - (WIDEST_HALF - LEAST_HALF) * clamp01((cover - LEAST_COVER) / (CLOSING - LEAST_COVER));

// What cellAt found, kept here so that nothing is made for each place
const cell = { x: 0, z: 0, ax: 0, az: 0, dx: 0, dz: 0, cover: 0, o: 0, c: 0, r: 0 };

/** The pattern at (gx, gz) in cells of the grid, how it runs along x (ax, az) and along z (dx, dz) in a
 *  cell, and the cover. Off the grid the pattern goes on, and the cover is its side's. */
function cellAt(grid, gx, gz) {
  const { n, data } = grid;
  const c = Math.min(n - 2, Math.max(0, Math.floor(gx)));
  const r = Math.min(n - 2, Math.max(0, Math.floor(gz)));
  const [fx, fz] = [gx - c, gz - r];
  const a = (r * n + c) * 4;
  const d = a + n * 4;
  const [topX, topZ] = [data[a + 4] - data[a], data[a + 5] - data[a + 1]];
  const [lowX, lowZ] = [data[d + 4] - data[d], data[d + 5] - data[d + 1]];
  cell.ax = topX + (lowX - topX) * fz;
  cell.az = topZ + (lowZ - topZ) * fz;
  cell.dx = data[d] - data[a] + (lowX - topX) * fx;
  cell.dz = data[d + 1] - data[a + 1] + (lowZ - topZ) * fx;
  cell.x = data[a] + (data[d] - data[a]) * fz + cell.ax * fx;
  cell.z = data[a + 1] + (data[d + 1] - data[a + 1]) * fz + cell.az * fx;
  cell.c = c;
  cell.r = r;
  cell.cover = coverIn(grid, c, r, fx, fz);
}

/** The cover in cell (c, r), `fx` and `fz` of the way over it. */
function coverIn({ n, data }, c, r, fx, fz) {
  const [u, v] = [clamp01(fx), clamp01(fz)];
  const a = (r * n + c) * 4 + 2;
  const d = a + n * 4;
  const top = data[a] + (data[a + 4] - data[a]) * u;
  return top + (data[d] + (data[d + 4] - data[d]) * u - top) * v;
}

/** The cover at a floe's middle, (mx, mz) in the pattern, seen from (gx, gz) in the grid, where cellAt
 *  has just been. On a Mercator tile the way there bends a little, so it is put right on arrival:
 *  every place of the floe must find the same middle, or a part of it might be missing. */
function coverAtMiddle(grid, gx, gz, mx, mz) {
  let x = gx;
  let z = gz;
  for (let k = 0; k < 2; k++) {
    if (k > 0) cellAt(grid, x, z);
    const { ax, az, dx, dz } = cell;
    const area = ax * dz - az * dx;
    const [wx, wz] = [mx - cell.x, mz - cell.z];
    x += (wx * dz - wz * dx) / area;
    z += (ax * wz - az * wx) / area;
  }
  return coverIn(grid, cell.c, cell.r, x - cell.c, z - cell.r);
}

let coverHere = 0; // at the last place iceAt was asked about

const wrapTexel = (i) => i & (FLOE_N - 1);

/** `bytes` between the four texels round a place, as a repeating linear texture gives it. */
function blend(bytes, stride, at, x, z) {
  const [tx, tz] = [x / TEXEL - 0.5, z / TEXEL - 0.5];
  const [c, r] = [Math.floor(tx), Math.floor(tz)];
  const [fx, fz] = [tx - c, tz - r];
  const c0 = wrapTexel(c) * stride + at;
  const c1 = wrapTexel(c + 1) * stride + at;
  const r0 = wrapTexel(r) * FLOE_N * stride;
  const r1 = wrapTexel(r + 1) * FLOE_N * stride;
  const top = bytes[r0 + c0] * (1 - fx) + bytes[r0 + c1] * fx;
  return top * (1 - fz) + (bytes[r1 + c0] * (1 - fx) + bytes[r1 + c1] * fx) * fz;
}

/**
 * Is a place ice or water? SEA_ICE_GLSL's seaIceAt is the same.
 *  - inside: world units from the floe's edge. In water it is negative, and no ice is nearer than
 *    that, but for cracks that have closed. In a closed crack too it is negative, least along its middle.
 *  - seam: 1 where the ice is a crack that has frozen shut, else 0.
 * @returns {{ice: boolean, inside: number, seam: number}}
 */
export function iceAt(pattern, grid, x, z) {
  const gx = (x - grid.x0) / grid.step;
  const gz = (z - grid.z0) / grid.step;
  cellAt(grid, gx, gz);
  const { x: px, z: pz, cover } = cell;
  coverHere = cover;
  const scale = Math.sqrt(Math.abs(cell.ax * cell.dz - cell.az * cell.dx)) / grid.step; // pattern units in a world unit
  const c = Math.floor(px / TEXEL);
  const r = Math.floor(pz / TEXEL);
  const t = (wrapTexel(r) * FLOE_N + wrapTexel(c)) * 4;
  const middle = (at, way) => Math.floor(((at + 0.5) * TEXEL + (way - 128) * WAY_STEP) / MIDDLE_STEP + 0.5) * MIDDLE_STEP;
  const { floe, edge } = pattern;
  const [mx, mz] = [middle(c, floe[t]), middle(r, floe[t + 1])];
  const number = floe[t + 2] + grid.data[3] + numberIn(Math.floor(mx / FLOE_SPAN), Math.floor(mz / FLOE_SPAN));
  const there = (number % 256) / 256 < keptShare(coverAtMiddle(grid, gx, gz, mx, mz));
  const off = blend(edge, 1, 0, px, pz) * EDGE_STEP;
  const half = halfCrack(cover);
  // With no floe here, the nearest ice may be across the line
  if (!there) return { ice: false, inside: -(off + half) / scale, seam: 0 };
  const inside = (off - half) / scale;
  if (inside > 0) return { ice: true, inside, seam: 0 };
  const shut = cover > CLOSING && (cover - CLOSING) / CLOSED_OVER > blend(floe, 4, 3, px, pz) / 256;
  return { ice: shut, inside, seam: shut ? 1 : 0 };
}

const PROBES = Array.from({ length: 12 }, (_, i) => [Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6)]);
const PROBE_STEPS = 4;

/**
 * How deep a boat's middle is within `room` units of ice: 0 when clear, `room` at the ice's edge, and
 * more further in, so that it can always back out the way it came.
 */
export function iceDepthFor(pattern, grid, x, z, room = 5) {
  const here = iceAt(pattern, grid, x, z);
  const depth = Math.max(0, room + here.inside);
  if (here.ice) return Math.max(room, depth);
  // `inside` does not know of closed cracks: look round for one
  if (coverHere <= CLOSING - 0.02) return depth;
  for (let k = 1; k <= PROBE_STEPS; k++) {
    const off = (room * k) / PROBE_STEPS;
    if (room - off + room / PROBE_STEPS <= depth) break;
    if (PROBES.some(([px, pz]) => iceAt(pattern, grid, x + px * off, z + pz * off).seam)) return room - off + room / PROBE_STEPS;
  }
  return depth;
}

const glslFloat = (v) => (Number.isInteger(v) ? `${v}.0` : `${v}`);

/**
 * iceAt for the shaders: `vec3 seaIceAt(vec2 xz)`, with xz in the grid's world units, gives (ice, inside,
 * seam). It takes
 *  - uFloeEdge: the pattern's edge, one 8 bit channel, linear, repeating, without mipmaps.
 *  - uFloe: the pattern's floe, 8 bit RGBA, nearest.
 *  - uIceGrid: the grid's data, 32 bit float RGBA, nearest.
 *  - uIceGridAt: the grid's (x0, z0, step, n).
 * The first row of each is row 0 (no flipY). It uses no derivatives, so a vertex shader can take it too.
 */
export const SEA_ICE_GLSL = /* glsl */ `
uniform sampler2D uFloeEdge;
uniform sampler2D uFloe;
uniform highp sampler2D uIceGrid;
uniform vec4 uIceGridAt;
const float FLOE_N = ${glslFloat(FLOE_N)};
const float FLOE_SPAN = ${glslFloat(FLOE_SPAN)};
const float FLOE_TEXEL = ${glslFloat(TEXEL)};
const float EDGE_STEP = ${glslFloat(EDGE_STEP)};
const float WAY_STEP = ${glslFloat(WAY_STEP)};
const float MIDDLE_STEP = ${glslFloat(MIDDLE_STEP)};
const float LEAST_COVER = ${glslFloat(LEAST_COVER)};
const float CLOSING = ${glslFloat(CLOSING)};
const float CLOSED_OVER = ${glslFloat(CLOSED_OVER)};
const float WIDEST_HALF = ${glslFloat(WIDEST_HALF)};
const float LEAST_HALF = ${glslFloat(LEAST_HALF)};
const float FEW_COVER = ${glslFloat(FEW_COVER)};
const float FEW_KEPT = ${glslFloat(FEW_KEPT)};
const float ALL_COVER = ${glslFloat(ALL_COVER)};
const float NUMBER_X = ${glslFloat(NUMBER_X)};
const float NUMBER_Z = ${glslFloat(NUMBER_Z)};

vec4 iceGridNode(vec2 node) {
  return texelFetch(uIceGrid, ivec2(node), 0);
}

// The floe texture's bytes at a texel of the repeating pattern
vec4 floeTexel(vec2 texel) {
  vec2 inSquare = texel - FLOE_N * floor(texel / FLOE_N);
  return floor(texelFetch(uFloe, ivec2(inSquare), 0) * 255.0 + 0.5);
}

// Cover between four nodes; off the grid it is that of its side
float iceCoverIn(vec4 cover, vec2 part) {
  vec2 p = clamp(part, 0.0, 1.0);
  return mix(mix(cover.x, cover.y, p.x), mix(cover.z, cover.w, p.x), p.y);
}

// The step in the grid that makes a given step in the pattern
vec2 iceGridStep(vec2 along, vec2 down, vec2 way) {
  float area = along.x * down.y - along.y * down.x;
  return vec2(way.x * down.y - way.y * down.x, along.x * way.y - along.y * way.x) / area;
}

float floeShare(float cover) {
  if (cover < LEAST_COVER) return 0.0;
  if (cover < FEW_COVER) return FEW_KEPT * (cover - LEAST_COVER) / (FEW_COVER - LEAST_COVER);
  return min(1.0, FEW_KEPT + (1.0 - FEW_KEPT) * (cover - FEW_COVER) / (ALL_COVER - FEW_COVER));
}

// When a crack here closes, 0..1: between texels by hand, as uFloe is nearest
float floeFreeze(vec2 place) {
  vec2 at = place / FLOE_TEXEL - 0.5;
  vec2 texel = floor(at);
  vec2 part = at - texel;
  float a = floeTexel(texel).w;
  float b = floeTexel(texel + vec2(1.0, 0.0)).w;
  float c = floeTexel(texel + vec2(0.0, 1.0)).w;
  float d = floeTexel(texel + vec2(1.0, 1.0)).w;
  return mix(mix(a, b, part.x), mix(c, d, part.x), part.y) / 256.0;
}

vec3 seaIceAt(vec2 xz) {
  vec2 at = (xz - uIceGridAt.xy) / uIceGridAt.z;
  float last = uIceGridAt.w - 2.0;
  vec2 node = clamp(floor(at), 0.0, last);
  vec2 part = at - node;
  vec4 a = iceGridNode(node);
  vec4 b = iceGridNode(node + vec2(1.0, 0.0));
  vec4 c = iceGridNode(node + vec2(0.0, 1.0));
  vec4 d = iceGridNode(node + vec2(1.0, 1.0));
  vec2 along = mix(b.xy - a.xy, d.xy - c.xy, part.y);
  vec2 down = mix(c.xy - a.xy, d.xy - b.xy, part.x);
  vec2 place = a.xy + (c.xy - a.xy) * part.y + along * part.x;
  float cover = iceCoverIn(vec4(a.z, b.z, c.z, d.z), part);
  float scale = sqrt(abs(along.x * down.y - along.y * down.x)) / uIceGridAt.z;

  // The cover at the floe's middle; the way there bends a little, so it is put right on arrival
  vec2 texel = floor(place / FLOE_TEXEL);
  vec4 floe = floeTexel(texel);
  vec2 middle = floor(((texel + 0.5) * FLOE_TEXEL + (floe.xy - 128.0) * WAY_STEP) / MIDDLE_STEP + 0.5) * MIDDLE_STEP;
  at += iceGridStep(along, down, middle - place);
  node = clamp(floor(at), 0.0, last);
  part = at - node;
  a = iceGridNode(node);
  b = iceGridNode(node + vec2(1.0, 0.0));
  c = iceGridNode(node + vec2(0.0, 1.0));
  d = iceGridNode(node + vec2(1.0, 1.0));
  along = mix(b.xy - a.xy, d.xy - c.xy, part.y);
  down = mix(c.xy - a.xy, d.xy - b.xy, part.x);
  part += iceGridStep(along, down, middle - a.xy - (c.xy - a.xy) * part.y - along * part.x);
  float coverThere = iceCoverIn(vec4(a.z, b.z, c.z, d.z), part);

  float off = textureLod(uFloeEdge, place / FLOE_SPAN, 0.0).x * 255.0 * EDGE_STEP;
  float halfWide = mix(WIDEST_HALF, LEAST_HALF, clamp((cover - LEAST_COVER) / (CLOSING - LEAST_COVER), 0.0, 1.0));
  vec2 square = floor(middle / FLOE_SPAN);
  float number = floe.z + a.w + square.x * NUMBER_X + square.y * NUMBER_Z;
  number -= 256.0 * floor(number / 256.0);
  if (number / 256.0 >= floeShare(coverThere)) return vec3(0.0, -(off + halfWide) / scale, 0.0);
  float inside = (off - halfWide) / scale;
  if (inside > 0.0) return vec3(1.0, inside, 0.0);
  if (cover > CLOSING && (cover - CLOSING) / CLOSED_OVER > floeFreeze(place)) return vec3(1.0, inside, 1.0);
  return vec3(0.0, inside, 0.0);
}
`;
