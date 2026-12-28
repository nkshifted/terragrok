// Mapped glaciers in a close-up (terragrok-9g0): experiments/closeup_glaciers.py bit for bit, so change
// both. The shares are the 1 degree blocks closeup_pieces.cut_glaciers writes (its docstring has the
// format). No three.js or DOM here: this runs under node for the tests.
import { mercLat } from './detMath.js';
import { gunzip } from '../tilePack.js';

/** @typedef {import('./ndimage.js').Grid} Grid */

const ICE_PX = 1024; // the ice file's cells a side, as the map's tiles
const ICY = 0.5; // a pixel at least this much ice has no river (earth_hydro.RIVER_MAX_ICE)
const EDGE_STEPS = 16; // steps along a river's piece that leaves the ice, to find the edge

/** Python's x mod 360 for whole numbers. */
const mod360 = (x) => ((x % 360) + 360) % 360;

/** window_share's reads: the lattice columns and rows (fractional) of every pass, and the cells they span. */
function placeReads(u, v, cells) {
  const cols = 360 * cells;
  const du = u[1] - u[0], dv = v[1] - v[0];
  const thirds = du * cols > 1.0 ? [-1, 0, 1] : [0];
  const xs = thirds.map((d) => Float64Array.from(u, (a) => (a + d * (du / 3.0)) * cols - 0.5));
  const ys = thirds.map((d) => Float64Array.from(v, (b) => (mercLat(b + d * (dv / 3.0)) + 90.0) * cells - 0.5));
  const span = (lists) => {
    let lo = Infinity, hi = -Infinity;
    for (const list of lists) for (const a of list) { if (a < lo) lo = a; if (a > hi) hi = a; }
    return [Math.floor(lo), Math.floor(hi) + 1];
  };
  const [c0, c1] = span(xs), [r0, r1] = span(ys);
  return { xs, ys, r0, r1, c0, c1 };
}

/**
 * The blocks with ice that the window (Mercator columns u, rows v) reads, as window_share needs them, or
 * null when there is none. `get(path)` resolves a path under closeup_pieces/ to a gzipped ArrayBuffer.
 * @param {ArrayLike<number>} u
 * @param {ArrayLike<number>} v
 * @param {{path: string, cells: number, blocks: number[]}} glaciers index7.json's `glaciers`
 * @param {(path: string) => Promise<ArrayBuffer | null>} get
 */
export async function loadGlaciers(u, v, { path, cells, blocks }, get) {
  const { r0, r1, c0, c1 } = placeReads(u, v, cells);
  const have = new Set(blocks);
  const wanted = [];
  for (let bj = Math.floor(r0 / cells); bj <= Math.floor(r1 / cells); bj++) {
    for (let bi = Math.floor(c0 / cells); bi <= Math.floor(c1 / cells); bi++) {
      if (bj >= 0 && bj < 180 && have.has(bj * 360 + mod360(bi))) wanted.push([bj, bi]);
    }
  }
  if (!wanted.length) return null;
  const width = c1 - c0 + 1;
  const data = new Uint8Array((r1 - r0 + 1) * width);
  await Promise.all(wanted.map(async ([bj, bi]) => {
    const buf = await get(`${path}/${bj}_${mod360(bi)}.icez`);
    if (!buf) throw new Error('the glacier data could not be fetched');
    const block = await gunzip(buf);
    if (block.length !== cells * cells) throw new Error(`glacier block: expected ${cells * cells} bytes, got ${block.length}`);
    const top = bj * cells, left = bi * cells;
    const c = Math.max(c0, left), d = Math.min(c1 + 1, left + cells);
    for (let r = Math.max(r0, top); r < Math.min(r1 + 1, top + cells); r++) {
      const from = (r - top) * cells - left;
      data.set(block.subarray(from + c, from + d), (r - r0) * width + c - c0);
    }
  }));
  return { data, width, r0, c0, cells };
}

/**
 * closeup_glaciers.window_share: the glacier share 0..1 (float32) at Mercator columns u by rows v.
 * @param {ArrayLike<number>} u
 * @param {ArrayLike<number>} v
 * @param {NonNullable<Awaited<ReturnType<typeof loadGlaciers>>>} shares
 */
export function windowShare(u, v, { data, width, r0, c0, cells }) {
  const { xs, ys } = placeReads(u, v, cells);
  const nx = u.length, ny = v.length;
  const total = new Float64Array(ny * nx);
  for (const y of ys) {
    for (const x of xs) {
      for (let j = 0; j < ny; j++) {
        const r = Math.floor(y[j]), fy = y[j] - r;
        const row = (r - r0) * width - c0;
        for (let i = 0; i < nx; i++) {
          const c = Math.floor(x[i]), fx = x[i] - c;
          const a = row + c, b = a + width;
          const top = data[a] * (1.0 - fx) + data[a + 1] * fx;
          const foot = data[b] * (1.0 - fx) + data[b + 1] * fx;
          total[j * nx + i] += top * (1.0 - fy) + foot * fy;
        }
      }
    }
  }
  const by = 255.0 * xs.length * ys.length;
  return Float32Array.from(total, (t) => t / by);
}

/**
 * closeup_glaciers.glacier_share: windowShare, 0 on the sea, on real lakes and where BedMachine covers the
 * ground; null when nothing is left.
 * @param {ArrayLike<number>} u
 * @param {ArrayLike<number>} v
 * @param {ArrayLike<number>} land
 * @param {ArrayLike<number>} lake
 * @param {{cover: Grid} | null} ice iceAt's
 * @param {Awaited<ReturnType<typeof loadGlaciers>>} shares
 * @returns {Grid | null}
 */
export function glacierShare(u, v, land, lake, ice, shares) {
  if (!shares) return null;
  const data = windowShare(u, v, shares);
  let any = false;
  for (let i = 0; i < data.length; i++) {
    if (!land[i] || lake[i] || (ice && ice.cover.data[i] >= 0.5)) data[i] = 0;
    else if (data[i] > 0) any = true;
  }
  return any ? { data, ny: v.length, nx: u.length } : null;
}

/** np.rint of a number that is not negative: halves go to the even neighbour. */
function rint(x) {
  const lo = Math.floor(x), d = x - lo;
  return d > 0.5 || (d === 0.5 && lo % 2 === 1) ? lo + 1 : lo;
}

/**
 * closeup_glaciers.ice_codes: the ice file's codes for a window without its margin, or null when it has no
 * glacier.
 * @param {Grid} share
 * @param {ArrayLike<number> | null} cover BedMachine's
 * @param {ArrayLike<number> | null} frac BedMachine's ice
 * @returns {{data: Uint8Array, n: number} | null}
 */
export function iceCodes(share, cover, frac) {
  if (!share.data.some((s) => s > 0)) return null;
  const side = share.nx;
  const k = Math.floor(side / Math.min(ICE_PX, Math.floor(side / 2)));
  const n = Math.floor(side / k);
  const data = new Uint8Array(n * n);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      let total = 0;
      for (let a = 0; a < k; a++) {
        for (let b = 0; b < k; b++) {
          const p = (r * k + a) * side + c * k + b;
          total += cover && cover[p] >= 0.5 ? frac[p] : share.data[p];
        }
      }
      data[r * n + c] = 1 + rint(Math.min(Math.max(total / (k * k), 0.0), 1.0) * 254.0);
    }
  }
  return { data, n };
}

/** @typedef {(x: number, y: number) => boolean} OnIce */

/**
 * closeup_glaciers.on_ice: whether a window pixel (x, y) lies on ice. `share` has `margin` more pixels on
 * every side than the window; beyond them nothing does.
 * @param {Grid} share
 * @param {number} margin
 * @returns {OnIce}
 */
export function onIceOf({ data, ny, nx }, margin) {
  return (x, y) => {
    const c = Math.floor(x + 0.5) + margin, r = Math.floor(y + 0.5) + margin;
    return c >= 0 && c < nx && r >= 0 && r < ny && data[r * nx + c] >= ICY;
  };
}

/**
 * closeup_glaciers.leaves_ice: where a reach whose first vertex is on ice comes off it for good, or null
 * when it ends on ice.
 * @param {{x: ArrayLike<number>, y: ArrayLike<number>}} p
 * @param {OnIce} onIce
 * @returns {[number, number] | null}
 */
export function leavesIce({ x, y }, onIce) {
  let k = x.length - 1;
  while (k > 0 && !onIce(x[k], y[k])) k--;
  if (k === x.length - 1) return null;
  for (let i = 1; i < EDGE_STEPS; i++) {
    const t = i / EDGE_STEPS;
    const qx = x[k] + (x[k + 1] - x[k]) * t, qy = y[k] + (y[k + 1] - y[k]) * t;
    if (!onIce(qx, qy)) return [qx, qy];
  }
  return [x[k + 1], y[k + 1]];
}

/**
 * closeup_glaciers.clear_ice: no riverbed, river water or river line on the ice; `carved` and `riverU8` are
 * changed in place. Lakes the solver keeps on the ice stay.
 * @param {Grid} elev what the solver was given
 * @param {Grid} carved
 * @param {Grid} riverU8
 * @param {Grid} lakeU8
 * @param {object[]} rivers
 * @param {Grid} share
 * @param {number} span
 * @returns {object[]} the river lines, those that cross the ice cut into the pieces beside it
 */
export function clearIce(elev, carved, riverU8, lakeU8, rivers, share, span) {
  const n = elev.ny;
  const dry = (i) => share.data[i] >= ICY && lakeU8.data[i] === 0;
  let any = false;
  for (let i = 0; i < n * n; i++) {
    if (!dry(i)) continue;
    any = true;
    carved.data[i] = elev.data[i];
    riverU8.data[i] = 0;
  }
  if (!any) return rivers;
  const cell = (q) => Math.min(Math.max(Math.floor((q / span + 0.5) * (n - 1) + 0.5), 0), n - 1);
  const out = [];
  for (const river of rivers) {
    let run = [];
    const runs = [run];
    for (const pt of river.points) {
      if (dry(cell(pt[1]) * n + cell(pt[0]))) {
        run = [];
        runs.push(run);
      } else run.push(pt);
    }
    for (const points of runs) if (points.length >= 2) out.push({ ...river, points });
  }
  return out;
}
