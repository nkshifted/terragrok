/**
 * The shape of a slab that breaks off an ice front (iceCalving.js): a few blocks side by side, that
 * can fall each a little in its own way. Their front is the drawn face of the wall just where they
 * stand (iceWallShape.js), so that nothing changes on the screen until they move; their sides and
 * back are rough, and run a little way into the ice.
 *
 * Pure JS (no three.js, no DOM).
 */
import { FACE_ROWS, FOOT, faceOut, hash, normals } from './iceWallShape.js';

const BLOCK_WIDTH = 11; // units along the front, about
const JAG = 0.9; // units that a block's side wanders off straight, each way
const ROOT = -7; // height of the underside: hidden, also when a block tips
const BACK = [1, 3.2]; // units from the line in to the back of a block
const FULL_BLOCK_TOP = 12; // under a lower top than this the blocks are thinner
const BACK_DROP = 0.4; // the back edge of the top lies this far under the ground, not in it
const LEVEL_SHARE = 0.4; // the shader's crest raises only what is higher up the wall than this

/** The points of the front that a slab stands on, in order: `s` is how far along from its middle. */
function stand(lines, slab) {
  let line = null;
  let middle = 0;
  let least = Infinity;
  for (const l of lines) {
    for (let i = 0; i < l.x.length; i++) {
      const d = Math.hypot(l.x[i] - slab.x, l.z[i] - slab.z);
      if (d < least) [line, middle, least] = [l, i, d];
    }
  }
  if (!line || least > slab.width / 2) return [];
  const n = line.x.length;
  const at = (i, s) => ({ s, x: line.x[i], z: line.z[i], nx: line.nx[i], nz: line.nz[i], top: line.top[i] });
  const points = [at(middle, 0)];
  // Out to both sides, as far as the notch goes (calvingScenery.js), and one more to cut it off at
  for (const way of [-1, 1]) {
    let last = points[way < 0 ? 0 : points.length - 1];
    for (let k = 1; k < n; k++) {
      const i = line.closed ? (((middle + way * k) % n) + n) % n : middle + way * k;
      if (i < 0 || i >= n) break;
      const next = at(i, last.s + way * Math.hypot(line.x[i] - last.x, line.z[i] - last.z));
      if (way < 0) points.unshift(next);
      else points.push(next);
      last = next;
      if (Math.hypot(next.x - slab.x, next.z - slab.z) > slab.width / 2) break;
    }
  }
  return points;
}

/**
 * @param {object} opts
 * @param {import('./iceFront.js').FrontLine[]} opts.lines  each with `top`
 * @param {import('./iceCalving.js').Slab} opts.slab
 * @param {number} opts.span  a tile's width, as buildWall was given
 * @returns {null | {position: Float32Array, normal: Float32Array, share: Float32Array, along: Float32Array, block: Float32Array, fresh: Float32Array, index: Uint16Array}}
 *        `share`, height over the water as a share of the wall; `along`, x and z of the front point
 *        it belongs to; `block`, x and z of the middle of the vertex's block on the front line, and
 *        two numbers 0..1 of the block's own; `fresh`, 1 on ice that the break lays bare. Null
 *        where there is no such front.
 */
export function buildSlab({ lines, slab, span }) {
  const points = stand(lines, slab);
  if (points.length < 2) return null;
  const from = Math.max(points[0].s, -slab.width / 2);
  const to = Math.min(points.at(-1).s, slab.width / 2);
  if (!(to - from > 1)) return null;
  let salt = 0;
  const random = () => hash(Math.floor(slab.seed * 1e6), salt++, 11);

  const position = [];
  const share = [];
  const along = [];
  const block = [];
  const fresh = [];
  const index = [];
  let own; // the block being made
  const vertex = (p, bare) => {
    position.push(p.x, p.y, p.z);
    share.push(p.share);
    along.push(p.ax, p.az);
    block.push(...own);
    fresh.push(bare);
    return share.length - 1;
  };
  /** A sheet through rows of points, with vertices of its own, so that its edges are sharp. */
  const sheet = (rows, bare) => {
    const ids = rows.map((row) => row.map((p) => vertex(p, bare)));
    for (let r = 0; r < ids.length - 1; r++) {
      for (let c = 0; c < ids[r].length - 1; c++) {
        const [a, b, up, over] = [ids[r][c], ids[r][c + 1], ids[r + 1][c], ids[r + 1][c + 1]];
        index.push(a, up, b, b, up, over);
      }
    }
  };

  // The rows of the face, and one far below them
  const ROWS = Array.from({ length: FACE_ROWS + 1 }, (_, r) => r - 1);
  const faceAt = (p, r) => {
    const foot = Math.min(FOOT, p.top - 1);
    const out = faceOut(p.x, p.z, Math.max(r, 0), p.top, span);
    const y = r < 0 ? ROOT : foot + ((p.top - foot) * r) / (FACE_ROWS - 1);
    const up = r === FACE_ROWS - 1 ? 1 : Math.min(1, Math.max(0, y / Math.max(p.top, 0.01)));
    return { x: p.x + p.nx * out, y, z: p.z + p.nz * out, share: up, ax: p.x, az: p.z, nx: p.nx, nz: p.nz };
  };
  /** The face `s` along, in row r: between two of its columns as the wall's mesh is, straight. */
  const cut = (s, r) => {
    const i = Math.max(1, Math.min(points.length - 1, points.findIndex((p) => p.s >= s)));
    const t = Math.min(1, Math.max(0, (s - points[i - 1].s) / (points[i].s - points[i - 1].s || 1)));
    const a = faceAt(points[i - 1], r);
    const b = faceAt(points[i], r);
    return Object.fromEntries(Object.keys(a).map((k) => [k, a[k] * (1 - t) + b[k] * t]));
  };

  const count = Math.max(1, Math.round((to - from) / BLOCK_WIDTH));
  const sides = Array.from({ length: count + 1 }, (_, k) => {
    let s = from + ((to - from) * k) / count;
    if (k > 0 && k < count) {
      // Midway between two columns of the face, so that it need not leave one out
      s += ((random() - 0.5) * 0.5 * (to - from)) / count;
      const i = Math.max(1, points.findIndex((p) => p.s >= s));
      s = (points[i - 1].s + points[i].s) / 2;
    }
    // An outer side only wanders inwards: there the wall is still whole
    const ways = k === 0 ? [0, 1] : k === count ? [-1, 0] : [-1, 1];
    return { s, off: ROWS.map(() => JAG * (ways[0] + (ways[1] - ways[0]) * random())) };
  });

  for (let k = 0; k < count; k++) {
    const [left, right] = [sides[k], sides[k + 1]];
    const inside = points.filter((p) => p.s > left.s + JAG && p.s < right.s - JAG);
    const middle = cut((left.s + right.s) / 2, 0);
    own = [middle.ax, middle.az, random(), random()];
    const front = ROWS.map((r, n) => [cut(left.s + left.off[n], r), ...inside.map((p) => faceAt(p, r)), cut(right.s + right.off[n], r)]);
    /** The same rows `deep` in from the line. The top lies level from there, `drop` under the ground. */
    const inwards = (deep, drop) =>
      front.map((row, n) =>
        row.map((p) => {
          const d = deep();
          const top = n === ROWS.length - 1;
          return { ...p, x: p.ax - p.nx * d, y: top ? p.y - drop : p.y, z: p.az - p.nz * d, share: top ? LEVEL_SHARE : p.share };
        })
      );
    const onLine = inwards(() => 0, 0);
    const back = inwards(() => (BACK[0] + (BACK[1] - BACK[0]) * random()) * Math.min(1, slab.top / FULL_BLOCK_TOP), BACK_DROP);
    const last = front[0].length - 1;
    sheet(front, 0);
    sheet(back.map((row) => [...row].reverse()), 1);
    sheet(front.map((row, n) => [back[n][0], onLine[n][0], row[0]]), 1);
    sheet(front.map((row, n) => [row[last], onLine[n][last], back[n][last]]), 1);
    sheet([front.at(-1), onLine.at(-1), back.at(-1)], 0);
  }
  return {
    position: Float32Array.from(position),
    normal: normals(position, index),
    share: Float32Array.from(share),
    along: Float32Array.from(along),
    block: Float32Array.from(block),
    fresh: Float32Array.from(fresh),
    index: Uint16Array.from(index),
  };
}
