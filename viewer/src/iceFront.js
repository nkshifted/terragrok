/**
 * Ice fronts: where the ice of Greenland and Antarctica meets the sea, found in the stitched
 * ground of the seam atlas, so that a wall can stand there.
 *
 * Pure JS (no three.js, no DOM) so it is unit-testable under node and can run in a worker. It
 * sees the whole 3x3 atlas, so it keeps to typed arrays and makes nothing per cell.
 *
 * Words used here
 *  - shore cell: land touching sea (4 neighbours).
 *  - front cell: a shore cell with ice behind it, which gets a wall.
 *  - side: the land indicator, blurred near front cells. Its 0.5 contour is the front line, so
 *    the drawn wall and the ground behind it follow one curve, not the stairs of the cells.
 *  - unknown cell: in a slot with no tile, or only a ghost. It counts as land, so that nothing
 *    is taken for sea that may not be (its side is land), and it is never a shore or front cell.
 */
import { iceCoverFromAlpha } from './iceShading.js';
import { ATLAS_TILES } from './seamAtlas.js';
import { underSea } from './vehiclePhysics.js';

/** A shore cell is a front when there is ice this many cells around it (a square). The cell at
 *  the water cannot decide alone: its fraction is blended with the sea beside it. Any wider and
 *  walls stand on the strips of rock between water and ice on a broken coast (at 3, 12 % of
 *  the line at Helheim had no ice by it). */
export const ICE_REACH = 2;
/** Shorter fronts (world units) are left alone, so that a speck does not become a tower. */
export const MIN_FRONT = 60;
/** The same for a front that closes on itself: an island of ice. */
export const MIN_ISLAND = 150;

const BLUR_REACH = 4; // cells round a front cell where the side is blurred
const WALL_LAND = 3; // cells of land round a front cell marked "wall is near"
const WALL_SEA = 150; // units of sea off a front marked the same
const POINT_STEP = 4.5; // units between the points of a line

// What a cell is
const SEA = 0;
const LAND = 1;
const UNKNOWN = 2;
// What a shore cell is
const SHORE = 1;
const FRONT = 2;

/** Sea, land or unknown, for every cell. */
function cellKinds(heights, masks, meta) {
  const { size: W, tileN, known } = meta;
  const kind = new Uint8Array(W * W);
  // The one rule for "is this sea?", asked by cell number in place of world x, z
  const ground = { height: (i) => heights[i], lake: (i) => masks[i * 4 + 1] / 255 };
  for (let r = 0, i = 0; r < W; r++) {
    const row = Math.floor(r / tileN) * ATLAS_TILES;
    for (let c = 0; c < W; c++, i++) {
      if (!known[row + Math.floor(c / tileN)]) kind[i] = UNKNOWN;
      else kind[i] = underSea(ground, i, 0) ? SEA : LAND;
    }
  }
  return kind;
}

/** The climate alpha (the ice class) over height cell (c, r). */
function alphaAt(climate, meta, c, r) {
  const { size: W, climateSize: CW } = meta;
  return climate[(Math.floor((r * CW) / W) * CW + Math.floor((c * CW) / W)) * 4 + 3];
}

/** Is there land at least half ice within ICE_REACH cells of (c, r)? */
function iceBehind(kind, climate, meta, c, r) {
  const W = meta.size;
  for (let y = Math.max(0, r - ICE_REACH); y <= Math.min(W - 1, r + ICE_REACH); y++) {
    for (let x = Math.max(0, c - ICE_REACH); x <= Math.min(W - 1, c + ICE_REACH); x++) {
      if (kind[y * W + x] === LAND && iceCoverFromAlpha(alphaAt(climate, meta, x, y)) >= 0.5) return true;
    }
  }
  return false;
}

/** Mark the shore cells, and among them the front cells; `fronts` lists those. */
function findShores(kind, climate, meta) {
  const W = meta.size;
  const shore = new Uint8Array(W * W);
  const fronts = [];
  for (let r = 0, i = 0; r < W; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (kind[i] !== LAND) continue;
      const touches =
        (c > 0 && kind[i - 1] === SEA) ||
        (c < W - 1 && kind[i + 1] === SEA) ||
        (r > 0 && kind[i - W] === SEA) ||
        (r < W - 1 && kind[i + W] === SEA);
      if (!touches) continue;
      shore[i] = SHORE;
      if (iceCoverFromAlpha(alphaAt(climate, meta, c, r)) === null) continue; // not covered
      if (!iceBehind(kind, climate, meta, c, r)) continue;
      shore[i] = FRONT;
      fronts.push(i);
    }
  }
  return { shore, fronts };
}

/**
 * The nearest shore cell of every cell (-1 where there is no shore), by a two-pass chamfer
 * transform (3 a step, 4 a diagonal) that carries the cell's number along with the distance.
 */
function nearestShore(shore, W) {
  const nearest = new Int32Array(W * W).fill(-1);
  const dist = new Uint16Array(W * W).fill(65535);
  for (let i = 0; i < W * W; i++) {
    if (!shore[i]) continue;
    nearest[i] = i;
    dist[i] = 0;
  }
  const take = (i, from, step) => {
    const d = dist[from] + step;
    if (d < dist[i]) {
      dist[i] = d;
      nearest[i] = nearest[from];
    }
  };
  for (let r = 0, i = 0; r < W; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (c > 0) take(i, i - 1, 3);
      if (r === 0) continue;
      take(i, i - W, 3);
      if (c > 0) take(i, i - W - 1, 4);
      if (c < W - 1) take(i, i - W + 1, 4);
    }
  }
  for (let r = W - 1, i = W * W - 1; r >= 0; r--) {
    for (let c = W - 1; c >= 0; c--, i--) {
      if (c < W - 1) take(i, i + 1, 3);
      if (r === W - 1) continue;
      take(i, i + W, 3);
      if (c < W - 1) take(i, i + W + 1, 4);
      if (c > 0) take(i, i + W - 1, 4);
    }
  }
  return nearest;
}

/** Call f(i) for every cell within `reach` cells (a square) of cell `centre`. */
function around(centre, reach, W, f) {
  const c = centre % W;
  const r = (centre - c) / W;
  for (let y = Math.max(0, r - reach); y <= Math.min(W - 1, r + reach); y++) {
    for (let x = Math.max(0, c - reach); x <= Math.min(W - 1, c + reach); x++) f(y * W + x);
  }
}

/** The side of every cell (0 sea .. 255 land) into byte 0 of `edge`; returns where it is blurred. */
function writeSide(edge, kind, fronts, W) {
  for (let i = 0; i < W * W; i++) edge[i * 2] = kind[i] === SEA ? 0 : 255;
  const blurred = new Uint8Array(W * W);
  for (const f of fronts) around(f, BLUR_REACH, W, (i) => (blurred[i] = 1));
  const weights = [1, 4, 6, 4, 1]; // binomial, each way
  const clamp = (v) => (v < 0 ? 0 : v >= W ? W - 1 : v);
  for (let r = 0, i = 0; r < W; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (!blurred[i] || kind[i] === UNKNOWN) continue;
      let land = 0;
      let all = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const row = clamp(r + dy) * W;
        for (let dx = -2; dx <= 2; dx++) {
          // Unknown cells are left out of their neighbours' blur: counted in, they would
          // bend the line seaward where it runs into them
          const k = kind[row + clamp(c + dx)];
          if (k === UNKNOWN) continue;
          const w = weights[dy + 2] * weights[dx + 2];
          all += w;
          if (k === LAND) land += w;
        }
      }
      edge[i * 2] = Math.round((land * 255) / all);
    }
  }
  return blurred;
}

/**
 * Marching squares over the side field: the pieces of its 0.5 contour that are fronts, those
 * whose nearest shore cell is a front cell. A square's corners are four cell centres. A piece
 * runs between two cell-grid lines (2i: from cell i eastwards, 2i + 1: southwards) with land on
 * one hand and sea on the other, always the same way round, so that pieces chain head to tail.
 *
 * @returns {Map<number, {to: number, shore: number}>} by the grid line a piece starts on
 */
function contourPieces(edge, kind, blurred, shore, nearest, W) {
  const pieces = new Map();
  const value = [0, 0, 0, 0];
  const cell = [0, 0, 0, 0];
  for (let r = 0; r < W - 1; r++) {
    for (let c = 0; c < W - 1; c++) {
      const i = r * W + c;
      // Corners clockwise from the north-west one
      cell[0] = i;
      cell[1] = i + 1;
      cell[2] = i + W + 1;
      cell[3] = i + W;
      if (!(blurred[cell[0]] | blurred[cell[1]] | blurred[cell[2]] | blurred[cell[3]])) continue;
      let lands = 0;
      let sum = 0;
      let unknown = false;
      for (let k = 0; k < 4; k++) {
        value[k] = edge[cell[k] * 2];
        sum += value[k];
        if (value[k] >= 128) lands++;
        if (kind[cell[k]] === UNKNOWN) unknown = true;
      }
      // No line runs along ground that is not loaded
      if (unknown || lands === 0 || lands === 4) continue;

      const lines = [2 * i, 2 * (i + 1) + 1, 2 * (i + W), 2 * i + 1]; // north, east, south, west
      // A piece starts on the side that goes from land to sea (clockwise). With two such
      // (opposite corners alike), the middle says which pair of corners is joined.
      const turn = sum >= 4 * 127.5 ? 1 : 3;
      const saddle = lands === 2 && value[0] >= 128 === value[2] >= 128;
      for (let k = 0; k < 4; k++) {
        if (!(value[k] >= 128 && value[(k + 1) % 4] < 128)) continue;
        let end = (k + turn) % 4;
        if (!saddle) {
          end = 0;
          while (!(value[end] < 128 && value[(end + 1) % 4] >= 128)) end++;
        }
        const a = crossing(edge, lines[k], W);
        const b = crossing(edge, lines[end], W);
        const at = Math.round((a[1] + b[1]) / 2) * W + Math.round((a[0] + b[0]) / 2);
        const near = nearest[at];
        if (near >= 0 && shore[near] === FRONT) pieces.set(lines[k], { to: lines[end], shore: near });
      }
    }
  }
  return pieces;
}

/** Where the contour crosses a grid line, in cells: [column, row]. */
function crossing(edge, line, W) {
  const i = line >> 1;
  const south = line & 1;
  const a = edge[i * 2];
  const b = edge[(i + (south ? W : 1)) * 2];
  const t = (127.5 - a) / (b - a);
  const c = i % W;
  const r = (i - c) / W;
  return south ? [c, r + t] : [c + t, r];
}

/** Join pieces head to tail: [{points, shores, closed}], open chains first. */
function chainPieces(pieces, edge, W) {
  const ends = new Set();
  for (const { to } of pieces.values()) ends.add(to);
  const starts = [...pieces.keys()].filter((from) => !ends.has(from)).concat([...pieces.keys()]);
  const chains = [];
  for (const start of starts) {
    if (!pieces.has(start)) continue; // already in a chain
    const points = [crossing(edge, start, W)];
    const shores = [];
    let at = start;
    while (pieces.has(at)) {
      const { to, shore } = pieces.get(at);
      pieces.delete(at);
      points.push(crossing(edge, to, W));
      shores.push(shore);
      at = to;
    }
    chains.push({ points, shores, closed: at === start, start, end: at });
  }
  return chains;
}

/** Does this grid line lie on the edge of the known ground: of the atlas, or by an unknown slot? */
function onKnownEdge(line, kind, W) {
  const i = line >> 1;
  const south = line & 1;
  const c = i % W;
  const r = (i - c) / W;
  // The two squares the line divides, by their north-west corners
  return [[c, r], south ? [c - 1, r] : [c, r - 1]].some(([x, y]) => {
    if (x < 0 || y < 0 || x >= W - 1 || y >= W - 1) return true;
    const j = y * W + x;
    return [j, j + 1, j + W, j + W + 1].some((k) => kind[k] === UNKNOWN);
  });
}

/** Length along a chain's points, in cells, up to each one. */
function lengths(points) {
  const out = [0];
  for (let k = 1; k < points.length; k++) {
    out.push(out[k - 1] + Math.hypot(points[k][0] - points[k - 1][0], points[k][1] - points[k - 1][1]));
  }
  return out;
}

/** A chain as a line of evenly spaced world points with unit normals out to sea. */
function toLine({ points, closed }, meta) {
  const { size: W, atlasSpan, centerX, centerZ } = meta;
  const cellSize = atlasSpan / W;
  const along = lengths(points);
  const total = along[along.length - 1];
  const steps = Math.max(closed ? 3 : 1, Math.round((total * cellSize) / POINT_STEP));
  const count = closed ? steps : steps + 1;
  const x = new Float32Array(count);
  const z = new Float32Array(count);
  for (let n = 0, k = 1; n < count; n++) {
    const s = (total * n) / steps;
    while (k < along.length - 1 && along[k] < s) k++;
    const t = (s - along[k - 1]) / (along[k] - along[k - 1] || 1);
    const c = points[k - 1][0] + (points[k][0] - points[k - 1][0]) * t;
    const r = points[k - 1][1] + (points[k][1] - points[k - 1][1]) * t;
    x[n] = centerX + ((c + 0.5) / W - 0.5) * atlasSpan;
    z[n] = centerZ + ((r + 0.5) / W - 0.5) * atlasSpan;
  }
  const nx = new Float32Array(count);
  const nz = new Float32Array(count);
  for (let n = 0; n < count; n++) {
    const a = closed ? (n + count - 1) % count : Math.max(0, n - 1);
    const b = closed ? (n + 1) % count : Math.min(count - 1, n + 1);
    const dx = x[b] - x[a];
    const dz = z[b] - z[a];
    const len = Math.hypot(dx, dz) || 1;
    // The pieces run with the sea on this hand
    nx[n] = dz / len;
    nz[n] = -dx / len;
  }
  return { x, z, nx, nz, closed };
}

/**
 * The front cells that belong to a kept line: those joined (8 neighbours) to one of the line's
 * shore cells. The rest had their lines dropped, and are to leave no mark.
 */
function walledCells(kept, shore, W) {
  const walled = new Set();
  const queue = [];
  const add = (i) => {
    if (shore[i] !== FRONT || walled.has(i)) return;
    walled.add(i);
    queue.push(i);
  };
  for (const { shores } of kept) shores.forEach(add);
  while (queue.length) around(queue.pop(), 1, W, add);
  return walled;
}

/** "A wall is near" (255) into byte 1 of `edge`: land by a front cell, and the sea off it. */
function writeWallNear(edge, kind, walled, nearest, meta) {
  const W = meta.size;
  for (const f of walled) {
    around(f, WALL_LAND, W, (i) => {
      if (kind[i] === LAND) edge[i * 2 + 1] = 255;
    });
  }
  const reach = WALL_SEA / (meta.atlasSpan / W); // in cells
  for (let r = 0, i = 0; r < W; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (kind[i] !== SEA || !walled.has(nearest[i])) continue;
      const nc = nearest[i] % W;
      const nr = (nearest[i] - nc) / W;
      if ((c - nc) ** 2 + (r - nr) ** 2 <= reach * reach) edge[i * 2 + 1] = 255;
    }
  }
}

/**
 * Find the ice fronts of an Earth atlas.
 *
 * @param {{heights: Float32Array, masks: Uint8Array, climate: Uint8Array, meta: object}} atlas
 *        from buildSeamAtlas with keepClimateAlpha.
 * @returns {null | {edge: Uint8Array, lines: FrontLine[]}} null where there is no front.
 *        `edge` has two bytes a height cell: the side (0 sea .. 255 land, 128 or more inland),
 *        then 255 where a wall is near, else 0.
 *
 * @typedef {{x: Float32Array, z: Float32Array, nx: Float32Array, nz: Float32Array, closed: boolean}} FrontLine
 *        world XZ, unit normals pointing out to sea, points 3 to 6 units apart.
 */
export function findFronts({ heights, masks, climate, meta }) {
  if (!meta.hasIce) return null;
  const W = meta.size;
  const kind = cellKinds(heights, masks, meta);
  const { shore, fronts } = findShores(kind, climate, meta);
  if (!fronts.length) return null;

  const edge = new Uint8Array(W * W * 2);
  const blurred = writeSide(edge, kind, fronts, W);
  const nearest = nearestShore(shore, W);
  const chains = chainPieces(contourPieces(edge, kind, blurred, shore, nearest, W), edge, W);

  const cellSize = meta.atlasSpan / W;
  const kept = chains.filter(({ points, closed, start, end }) => {
    const length = lengths(points).at(-1) * cellSize;
    if (closed) return length >= MIN_ISLAND;
    // A short line that runs off the known ground may go on a long way out there
    return length >= MIN_FRONT || onKnownEdge(start, kind, W) || onKnownEdge(end, kind, W);
  });
  if (!kept.length) return null;

  writeWallNear(edge, kind, walledCells(kept, shore, W), nearest, meta);
  return { edge, lines: kept.map((chain) => toLine(chain, meta)) };
}
