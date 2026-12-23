/**
 * Ice fronts: where the ice sheets of Greenland and Antarctica, and the mountain glaciers mapped
 * elsewhere (iceLayer.js), meet the sea, found in the stitched ground of the seam atlas, so that a
 * wall can stand there; and the ice behind them raised to the wall's top, as a real 50 m ice cliff
 * is 1.5 units high on this map.
 *
 * Pure JS (no three.js, no DOM) so it is unit-testable under node and can run in a worker. It
 * sees the whole 3x3 atlas, so it keeps to typed arrays and makes nothing per cell.
 *
 * Words used here
 *  - shore cell: land touching sea (4 neighbours).
 *  - front cell: a shore cell with ice behind it, which gets a wall.
 *  - side: the land indicator, blurred near front cells. Its 0.5 contour is the front line, so
 *    the drawn wall and the ground behind it follow one curve, not the stairs of the cells.
 *  - walled cell: a front cell by a line that was kept (the shortest are dropped).
 *  - unknown cell: in a slot with no tile, or only a ghost. It counts as land, so that nothing
 *    is taken for sea that may not be (its side is land), and it is never a shore or front cell.
 */
import { iceShareAt, isMountainIce } from './iceLayer.js';
import { iceCoverFromAlpha } from './iceShading.js';
import { ATLAS_TILES, sampleAtlasHeight, sampleAtlasWallTop, wallSideAt } from './seamAtlas.js';
import { CARRY_BRAKE, CARRY_DRAG, GRAVITY, NOT_SEA_MASK, WALK_SPEED, underSea } from './vehiclePhysics.js';

/** A shore cell is a front when there is ice this many cells around it (a square). The cell at
 *  the water cannot decide alone: its fraction is blended with the sea beside it. Any wider and
 *  walls stand on the strips of rock between water and ice on a broken coast (at 3, 12 % of
 *  the line at Helheim had no ice by it). */
const ICE_REACH = 2;
/** Shorter fronts (world units) are left alone, so that a speck does not become a tower. */
const MIN_FRONT = 60;
/** The same for a mountain glacier's, of the length that has ice behind it: many fjords are narrow. */
const MIN_FRONT_MOUNTAIN = 25;
/** The same for a front that closes on itself, of either: an island of ice. */
const MIN_ISLAND = 150;

const BLUR_REACH = 4; // cells round a front cell where the side is blurred
const WALL_LAND = 3; // cells of land round a front cell marked "wall is near"
const WALL_SEA = 150; // units of sea off a front marked the same
const PAST_END = 6; // cells past a line's end where no mark is left
const OWN_END = 4; // points at a line's end that keep no mark from being cleared there
const POINT_STEP = 4.5; // units between the points of a line
const LINE_REACH = 1.5; // cells from a line to the front cells that belong to it
const ICE_STRIP = [1, 4]; // cells inland of a line where its ice is measured: not at the water, where it is blended

const LIFT_REACH = 1500; // units inland over which the least height sinks to nothing
const FULL_FRONT = 60; // a mountain glacier's front this long has a wall as high as any
const LOW_REACH = 300; // units from a shorter one over which higher fronts' heights are held down
const LOW_CLEAR = 3; // cells short of a higher front, or of an ice sheet, where that is over
const ICE_MEAN = 6; // cells round a front cell whose ice gives the wall its height
const ROCK_TAPER = 40; // units of ice over which the lift grows from nothing at rock,
const ROCK_TAPER_MOUNTAIN = 15; // and the same on a mountain glacier
const EDGE_FADE = 600; // units over which it goes before the atlas's outer edge
const SEA_BED = -0.6; // height of a land cell on the sea side of a line

// Moving about at a wall
const FACE_REACH = 4; // units out to sea of the line that the face is drawn, about (iceWallShape.js)
const STOP_RISE = 2.5; // a higher step than this out of the water cannot be taken
const FALL_DROP = 1.5; // a longer drop than this off the ice is a fall
const BOAT_STRIP = 8; // units off the line that a boat may not enter
const FALL_CLEAR = 5.5; // units off the line that a fall off the top is carried to, past the face
const MOST_PUSH = 60; // units a second outwards, at most, to get someone clear as they come down
const NEAR_BUCKET = BOAT_STRIP + 2 * POINT_STEP; // no segment within BOAT_STRIP starts further off
const SIGHT_STEP = 3; // units between the points looked at along the camera's line of sight

// What a cell is
const SEA = 0;
const LAND = 1;
const UNKNOWN = 2;
// What a shore cell is
const SHORE = 1;
const FRONT = 2; // of an ice sheet
const MOUNTAIN_FRONT = 3; // of a mountain glacier
// What the ground is to the lift
const SHEET_ICE = 0;
const MOUNTAIN_ICE = 1;
const FIXED = 2; // never raised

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

/**
 * What the ice within ICE_REACH cells of (c, r) makes of a shore cell there: FRONT, MOUNTAIN_FRONT,
 * or SHORE where no land by it is at least half ice. An ice sheet goes before a mountain glacier,
 * but counts for nothing where BedMachine does not cover (c, r): its front ends with the cover.
 */
function iceBehind(kind, { climate, ice, meta }, c, r) {
  const W = meta.size;
  const covered = iceCoverFromAlpha(alphaAt(climate, meta, c, r)) !== null;
  let found = SHORE;
  for (let y = Math.max(0, r - ICE_REACH); y <= Math.min(W - 1, r + ICE_REACH); y++) {
    for (let x = Math.max(0, c - ICE_REACH); x <= Math.min(W - 1, c + ICE_REACH); x++) {
      const i = y * W + x;
      if (kind[i] !== LAND) continue;
      const alpha = alphaAt(climate, meta, x, y);
      const code = ice ? ice[i] : 0;
      if (isMountainIce(code, alpha)) found = MOUNTAIN_FRONT;
      else if (covered && iceShareAt(code, alpha) >= 0.5) return FRONT;
    }
  }
  return found;
}

/** Mark the shore cells, and among them the front cells; `fronts` lists those. */
function findShores(kind, atlas) {
  const W = atlas.meta.size;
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
      shore[i] = iceBehind(kind, atlas, c, r);
      if (shore[i] >= FRONT) fronts.push(i);
    }
  }
  return { shore, fronts };
}

/**
 * The nearest cell marked `least` or more of every cell (-1 where there is none), by a two-pass
 * chamfer transform (3 a step, 4 a diagonal) that carries the cell's number along with the distance.
 * `scratch`, an earlier result, is overwritten: these are the biggest arrays here.
 */
function nearestCells(marked, least, W, scratch) {
  const { nearest, dist } = scratch ?? { nearest: new Int32Array(W * W), dist: new Uint16Array(W * W) };
  nearest.fill(-1);
  dist.fill(65535);
  for (let i = 0; i < W * W; i++) {
    if (marked[i] < least) continue;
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
  return { nearest, dist };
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
 * @returns {Map<number, number>} the grid line a piece ends on, by the one it starts on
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
        if (near >= 0 && shore[near] >= FRONT) pieces.set(lines[k], lines[end]);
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

/** Join pieces head to tail: [{points, closed, start, end}], open chains first. */
function chainPieces(pieces, edge, W) {
  const ends = new Set(pieces.values());
  const starts = [...pieces.keys()].filter((from) => !ends.has(from)).concat([...pieces.keys()]);
  const chains = [];
  for (const start of starts) {
    if (!pieces.has(start)) continue; // already in a chain
    const points = [crossing(edge, start, W)];
    let at = start;
    while (pieces.has(at)) {
      const to = pieces.get(at);
      pieces.delete(at);
      points.push(crossing(edge, to, W));
      at = to;
    }
    chains.push({ points, closed: at === start, start, end: at });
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
function toLine({ points, closed, mountain, length }, meta) {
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
  // A mountain glacier's is that of its ice (icyLength), an ice sheet's from point to point
  let own = mountain ? length : 0;
  for (let n = 1; n < count && !mountain; n++) own += Math.hypot(x[n] - x[n - 1], z[n] - z[n - 1]);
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
  return { x, z, nx, nz, closed, mountain, length: own };
}

/** The front cells within LINE_REACH of a chain. */
function frontCells({ points }, shore, W) {
  const cells = new Set();
  for (const [c, r] of points) {
    around(Math.round(r) * W + Math.round(c), Math.ceil(LINE_REACH + 0.5), W, (i) => {
      if (shore[i] < FRONT) return;
      const dc = (i % W) - c;
      const dr = Math.floor(i / W) - r;
      if (dc * dc + dr * dr <= LINE_REACH * LINE_REACH) cells.add(i);
    });
  }
  return cells;
}

/** Are more than half of these front cells a mountain glacier's? */
function mostlyMountain(cells, shore) {
  let mountain = 0;
  for (const i of cells) if (shore[i] === MOUNTAIN_FRONT) mountain++;
  return mountain * 2 > cells.size;
}

/**
 * Length, in cells, of the ice that a chain has right behind it: how much ice there is in a strip
 * ICE_STRIP deep along it, by that depth. The chain's own length will not do. On an open coast it
 * goes on along the bare shore beside the ice, and in a fjord the sides stand in some of the water.
 */
function icyLength({ points }, kind, { climate, ice, meta }) {
  const W = meta.size;
  const [from, to] = ICE_STRIP;
  const near = new Map(); // the square of the distance to the chain, for the ice cells by it
  for (const [c, r] of points) {
    around(Math.round(r) * W + Math.round(c), Math.ceil(to + 0.5), W, (i) => {
      const dc = (i % W) - c;
      const dr = Math.floor(i / W) - r;
      const square = dc * dc + dr * dr;
      if (square >= (to + 0.5) ** 2 || kind[i] !== LAND || square >= near.get(i)) return;
      if (!near.has(i)) {
        const alpha = alphaAt(climate, meta, i % W, Math.floor(i / W));
        if (!(iceShareAt(ice ? ice[i] : 0, alpha) >= 0.5)) return;
      }
      near.set(i, square);
    });
  }
  let cells = 0;
  // A cell on the strip's edge counts in part, or how many rows of cells fall in it would depend on
  // how the line lies to the grid
  for (const square of near.values()) {
    const distance = Math.sqrt(square);
    cells += Math.min(1, Math.max(0, distance - from + 0.5), to + 0.5 - distance);
  }
  return cells / (to - from);
}

/** The walled cells, which are the front cells of the kept lines and no others, each with the length
 *  of front that wallTop goes by there: the longest of its lines, and no limit on an ice sheet's. */
function walledCells(kept) {
  const walled = new Map();
  for (const { cells, length, mountain } of kept) {
    const by = mountain ? length : Infinity;
    for (const i of cells) walled.set(i, Math.max(by, walled.get(i) ?? 0));
  }
  return walled;
}

/** "A wall is near" (255) into byte 1 of `edge`: land by a walled cell, the sea off it, and
 *  everything the line itself runs between, but nothing just past a line's end. */
function writeWallNear(edge, kind, walled, kept, nearest, meta) {
  const W = meta.size;
  for (const f of walled.keys()) {
    around(f, WALL_LAND, W, (i) => {
      if (kind[i] === LAND) edge[i * 2 + 1] = 255;
    });
  }
  for (const { points } of kept) {
    for (const [c, r] of points) {
      around(Math.round(r) * W + Math.round(c), 1, W, (i) => {
        if (kind[i] !== UNKNOWN) edge[i * 2 + 1] = 255;
      });
    }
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
  clearPastEnds(edge, kept, W);
}

/** Take the marks away just past the ends of the lines, where ice gives way to rock: the ground
 *  is cut at the front line wherever it is marked, and there no wall would fill the gap. */
function clearPastEnds(edge, kept, W) {
  // How many points of the lines each cell lies beside
  const beside = new Uint16Array(W * W);
  const count = (points, by) => {
    for (const [c, r] of points) around(Math.round(r) * W + Math.round(c), 1, W, (i) => (beside[i] += by));
  };
  for (const { points } of kept) count(points, 1);
  for (const { points, closed } of kept) {
    if (closed) continue;
    for (const last of [points.slice(0, OWN_END), points.slice(-OWN_END).reverse()]) {
      const [c, r] = last[0];
      const [bc, br] = last.at(-1);
      const length = Math.hypot(c - bc, r - br) || 1;
      const dc = (c - bc) / length;
      const dr = (r - br) / length;
      // Marks beside any other point stay, on this line or another
      count(last, -1);
      around(Math.round(r) * W + Math.round(c), PAST_END, W, (i) => {
        const x = i % W;
        // From one cell before the end: the shader reads between the cells
        const past = (x - c) * dc + ((i - x) / W - r) * dr > -1;
        if (past && beside[i] === 0) edge[i * 2 + 1] = 0;
      });
      count(last, 1);
    }
  }
}

/** Everything findFronts finds, with what it worked out on the way; null where there is no front. */
function traceFronts(atlas) {
  const { heights, masks, meta } = atlas;
  if (!meta.hasIce) return null;
  const W = meta.size;
  const kind = cellKinds(heights, masks, meta);
  const { shore, fronts } = findShores(kind, atlas);
  if (!fronts.length) return null;

  const edge = new Uint8Array(W * W * 2);
  const blurred = writeSide(edge, kind, fronts, W);
  const shores = nearestCells(shore, SHORE, W);
  const chains = chainPieces(contourPieces(edge, kind, blurred, shore, shores.nearest, W), edge, W);

  const cellSize = meta.atlasSpan / W;
  const kept = chains.filter((chain) => {
    const { points, closed, start, end } = chain;
    chain.length = lengths(points).at(-1) * cellSize;
    // A short line that runs off the known ground may go on a long way out there
    const goesOn = !closed && (onKnownEdge(start, kind, W) || onKnownEdge(end, kind, W));
    if (!goesOn && chain.length < (closed ? MIN_ISLAND : MIN_FRONT_MOUNTAIN)) return false;
    chain.cells = frontCells(chain, shore, W);
    chain.mountain = mostlyMountain(chain.cells, shore);
    if (!chain.mountain) return goesOn || closed || chain.length >= MIN_FRONT;
    chain.length = icyLength(chain, kind, atlas) * cellSize;
    return goesOn || closed || chain.length >= MIN_FRONT_MOUNTAIN;
  });
  if (!kept.length) return null;

  const walled = walledCells(kept);
  writeWallNear(edge, kind, walled, kept, shores.nearest, meta);
  return { edge, lines: kept.map((chain) => toLine(chain, meta)), kind, shore, shores, fronts, kept, walled };
}

/**
 * Find the ice fronts of an Earth atlas.
 *
 * @param {{heights: Float32Array, masks: Uint8Array, climate: Uint8Array, ice: Uint8Array | null, meta: object}} atlas
 *        from buildSeamAtlas with keepClimateAlpha.
 * @returns {null | {edge: Uint8Array, lines: FrontLine[]}} null where there is no front.
 *        `edge` has two bytes a height cell: the side (0 sea .. 255 land, 128 or more inland),
 *        then 255 where a wall is near, else 0.
 *
 * @typedef {{x: Float32Array, z: Float32Array, nx: Float32Array, nz: Float32Array, closed: boolean, mountain: boolean, length: number}} FrontLine
 *        world XZ, unit normals pointing out to sea, points about 4.5 units apart (closer at a
 *        sharp bend). `mountain`: more than half its front cells are a mountain glacier's, and not
 *        an ice sheet's. `length` in units: from its first point to its last, or on a mountain
 *        glacier's that of the ice right behind it.
 */
export function findFronts(atlas) {
  const found = traceFronts(atlas);
  return found && { edge: found.edge, lines: found.lines };
}

/** Height of a wall's top, from the real height of the ice behind it: 8 for the lowest shelf
 *  edge, 30 from a real height of 15, and never less than the ice.
 *  A mountain glacier's front of `length` units is at most 8 at 25, and as high as any from 60. */
export function wallTop(realHeight, length = Infinity) {
  const top = 8 + 22 * Math.min(1, Math.max(0, (realHeight - 1) / 14));
  const most = 8 + 22 * smooth01((length - MIN_FRONT_MOUNTAIN) / (FULL_FRONT - MIN_FRONT_MOUNTAIN));
  return Math.max(realHeight, Math.min(top, most));
}

/** Mean height of the ice within ICE_MEAN cells of a front cell. */
function iceHeightBy(front, { heights, climate, ice, meta }, kind) {
  const W = meta.size;
  const fc = front % W;
  const fr = (front - fc) / W;
  let sum = 0;
  let count = 0;
  around(front, ICE_MEAN, W, (i) => {
    if (kind[i] !== LAND) return;
    const c = i % W;
    const r = (i - c) / W;
    if ((c - fc) ** 2 + (r - fr) ** 2 > ICE_MEAN * ICE_MEAN) return;
    if (!(iceShareAt(ice ? ice[i] : 0, alphaAt(climate, meta, c, r)) >= 0.5)) return;
    sum += heights[i];
    count++;
  });
  return sum / count; // a front cell has ice within ICE_REACH, so there is some
}

/**
 * The least height of the ice on a grid of half the atlas's resolution: the largest, over the
 * walled cells, of the wall's top there less its share of the distance over LIFT_REACH.
 * Two passes hand each cell's best front on to its neighbours, as nearestCells does with the
 * nearest one.
 */
function leastHeights(atlas, { kind, kept, walled }) {
  const { size: W, atlasSpan } = atlas.meta;
  const H = Math.ceil(W / 2);
  const perCell = atlasSpan / W / LIFT_REACH;
  const cells = Uint32Array.from(walled.keys());
  const tops = Float32Array.from(cells, (i) => wallTop(iceHeightBy(i, atlas, kind), walled.get(i)));
  const least = new Float32Array(H * H);
  const best = new Int32Array(H * H).fill(-1); // the front each cell has its height from
  const offer = (i, c, r, front) => {
    if (front < 0 || front === best[i]) return;
    const fc = cells[front] % W;
    const dc = 2 * c + 0.5 - fc; // a half-resolution cell's centre lies between four cells
    const dr = 2 * r + 0.5 - (cells[front] - fc) / W;
    const height = tops[front] * (1 - Math.sqrt(dc * dc + dr * dr) * perCell);
    if (height > least[i]) {
      least[i] = height;
      best[i] = front;
    }
  };
  cells.forEach((cell, front) => {
    const c = (cell % W) >> 1;
    const r = Math.floor(cell / W) >> 1;
    offer(r * H + c, c, r, front);
  });
  for (let r = 0, i = 0; r < H; r++) {
    for (let c = 0; c < H; c++, i++) {
      if (c > 0) offer(i, c, r, best[i - 1]);
      if (r === 0) continue;
      offer(i, c, r, best[i - H]);
      if (c > 0) offer(i, c, r, best[i - H - 1]);
      if (c < H - 1) offer(i, c, r, best[i - H + 1]);
    }
  }
  for (let r = H - 1, i = H * H - 1; r >= 0; r--) {
    for (let c = H - 1; c >= 0; c--, i--) {
      if (c < H - 1) offer(i, c, r, best[i + 1]);
      if (r === H - 1) continue;
      offer(i, c, r, best[i + H]);
      if (c < H - 1) offer(i, c, r, best[i + H + 1]);
      if (c > 0) offer(i, c, r, best[i + H - 1]);
    }
  }
  holdLow({ least, H }, atlas, { kind, kept, walled }, cells, tops);
  return { least, H };
}

/**
 * Hold the least height down near the low walls of mountain glaciers' short fronts, where a higher
 * front some way off would lift the ice to its own: there it is at most the short front's highest
 * top, and more by a steady slope with the distance from it. The slope comes to the highest top of
 * all LOW_CLEAR cells before the nearest front that is higher, or not a short one, and before the
 * nearest ice of an ice sheet, so that none of those is lowered. A short front within LOW_CLEAR cells
 * of one of those has no room for a slope, and is not held down.
 */
function holdLow({ least, H }, atlas, { kind, kept, walled }, cells, tops) {
  const isShort = (i) => walled.get(i) < FULL_FRONT;
  const short = kept.filter(({ mountain, length }) => mountain && length < FULL_FRONT);
  if (!short.length) return;
  const { climate, meta } = atlas;
  const { size: W, atlasSpan } = meta;
  const topOf = new Map();
  let highest = 0;
  cells.forEach((cell, n) => {
    topOf.set(cell, tops[n]);
    highest = Math.max(highest, tops[n]);
  });
  for (const { cells: own } of short) {
    const columns = Array.from(own, (i) => i % W);
    const rows = Array.from(own, (i) => Math.floor(i / W));
    const [c0, c1] = [Math.min(...columns), Math.max(...columns)];
    const [r0, r1] = [Math.min(...rows), Math.max(...rows)];
    let top = 0;
    for (const i of own) top = Math.max(top, topOf.get(i));
    if (top >= highest) continue;

    /** Cells from (c, r) to the front, or `most` if it is no nearer than that. */
    const distance = (c, r, most) => {
      const dc = Math.max(c0 - c, 0, c - c1);
      const dr = Math.max(r0 - r, 0, r - r1);
      if (dc * dc + dr * dr >= most * most) return most;
      let square = most * most;
      for (let k = 0; k < columns.length; k++) {
        square = Math.min(square, (c - columns[k]) ** 2 + (r - rows[k]) ** 2);
      }
      return Math.sqrt(square);
    };

    let free = LOW_REACH / (atlasSpan / W);
    for (const i of cells) {
      if (own.has(i) || (isShort(i) && topOf.get(i) <= top)) continue;
      free = distance(i % W, Math.floor(i / W), free);
    }
    const reach = Math.ceil(free);
    for (let r = Math.max(0, r0 - reach); r <= Math.min(W - 1, r1 + reach); r++) {
      for (let c = Math.max(0, c0 - reach); c <= Math.min(W - 1, c1 + reach); c++) {
        if (kind[r * W + c] !== LAND || !(iceCoverFromAlpha(alphaAt(climate, meta, c, r)) >= 0.5)) continue;
        free = distance(c, r, free);
      }
    }
    free -= LOW_CLEAR;
    if (free <= 0) continue;

    const slope = (highest - top) / free;
    for (let r = Math.max(0, Math.floor((r0 - free) / 2)); r <= Math.min(H - 1, (r1 + free) / 2); r++) {
      for (let c = Math.max(0, Math.floor((c0 - free) / 2)); c <= Math.min(H - 1, (c1 + free) / 2); c++) {
        // A half-resolution cell's centre lies between four cells
        const most = top + slope * distance(2 * c + 0.5, 2 * r + 0.5, free);
        if (least[r * H + c] > most) least[r * H + c] = most;
      }
    }
  }
}

/** Is there sea within ICE_REACH cells of (c, r)? */
function seaNear(kind, W, c, r) {
  for (let y = Math.max(0, r - ICE_REACH); y <= Math.min(W - 1, r + ICE_REACH); y++) {
    for (let x = Math.max(0, c - ICE_REACH); x <= Math.min(W - 1, c + ICE_REACH); x++) {
      if (kind[y * W + x] === SEA) return true;
    }
  }
  return false;
}

/**
 * What each cell is to the lift. FIXED is what the lift tapers to: rock, unknown ground and ground
 * that neither BedMachine nor the ice layer knows, lakes, and front cells whose line was dropped
 * (raised, they would be a wall's height of slope with no wall).
 */
function groundForLift(atlas, { kind, fronts, walled }) {
  const { masks, climate, ice, meta } = atlas;
  const W = meta.size;
  const ground = new Uint8Array(W * W);
  for (let r = 0, i = 0; r < W; r++) {
    for (let c = 0; c < W; c++, i++) {
      if (kind[i] === SEA) continue;
      if (kind[i] === UNKNOWN || masks[i * 4 + 1] / 255 > NOT_SEA_MASK) {
        ground[i] = FIXED;
        continue;
      }
      const alpha = alphaAt(climate, meta, c, r);
      const code = ice ? ice[i] : 0;
      const share = iceShareAt(code, alpha);
      if (share >= 0.5) {
        if (isMountainIce(code, alpha)) ground[i] = MOUNTAIN_ICE;
        continue;
      }
      // At the water a fraction is blended with the sea: some ice there, with more behind it, is ice
      const behind = share > 0 && seaNear(kind, W, c, r) ? iceBehind(kind, atlas, c, r) : SHORE;
      if (behind === SHORE) ground[i] = FIXED;
      else if (behind === MOUNTAIN_FRONT) ground[i] = MOUNTAIN_ICE;
    }
  }
  for (const f of fronts) if (!walled.has(f)) ground[f] = FIXED;
  return ground;
}

/**
 * By a wall, make every cell what its side says, so that the ground's edge is the line and not
 * the stairs of the cells: sea inland of it becomes land as high as the nearest land, and land
 * off it becomes sea bed. Changes `heights`, `kind` and `ground`.
 */
function followSide(heights, ground, { edge, kind, shores }) {
  const cells = [];
  const values = [];
  for (let i = 0; i < kind.length; i++) {
    if (!edge[i * 2 + 1] || kind[i] === UNKNOWN) continue;
    const inland = edge[i * 2] >= 128;
    if (inland === (kind[i] === LAND)) continue;
    cells.push(i);
    values.push(inland ? heights[shores.nearest[i]] : SEA_BED);
  }
  cells.forEach((i, k) => {
    const wasSea = kind[i] === SEA;
    heights[i] = values[k];
    kind[i] = wasSea ? LAND : SEA;
    if (wasSea) ground[i] = ground[shores.nearest[i]];
  });
}

function smooth01(t) {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
}

/** Raise the ice to its least height, in `heights`; returns by how much, for every cell. */
function raiseIce(heights, kind, { least, H }, ground, { nearest }, meta) {
  const W = meta.size;
  const cellSize = meta.atlasSpan / W;
  const lift = new Float32Array(W * W);
  for (let r = 0, i = 0; r < W; r++) {
    const v = Math.min(H - 1, Math.max(0, r / 2 - 0.25)); // in half-resolution cells
    const r0 = Math.floor(v);
    const row0 = r0 * H;
    const row1 = Math.min(H - 1, r0 + 1) * H;
    const tr = v - r0;
    for (let c = 0; c < W; c++, i++) {
      if (kind[i] !== LAND || ground[i] === FIXED) continue;
      const u = Math.min(H - 1, Math.max(0, c / 2 - 0.25));
      const c0 = Math.floor(u);
      const c1 = Math.min(H - 1, c0 + 1);
      const tc = u - c0;
      const a = least[row0 + c0] * (1 - tc) + least[row0 + c1] * tc;
      const b = least[row1 + c0] * (1 - tc) + least[row1 + c1] * tc;
      const short = a * (1 - tr) + b * tr - heights[i];
      // Ground more than LIFT_REACH from every front has no least height, however low it lies
      if (short <= 0 || (a === 0 && b === 0)) continue;
      let taper = 1;
      if (nearest[i] >= 0) {
        const nc = nearest[i] % W;
        const nr = (nearest[i] - nc) / W;
        const over = ground[i] === MOUNTAIN_ICE ? ROCK_TAPER_MOUNTAIN : ROCK_TAPER;
        taper = smooth01((Math.hypot(c - nc, r - nr) * cellSize) / over);
      }
      const out = Math.min(c, r, W - 1 - c, W - 1 - r) * cellSize;
      lift[i] = short * taper * smooth01(out / EDGE_FADE);
      heights[i] += lift[i];
    }
  }
  return lift;
}

/**
 * Find an Earth atlas's ice fronts and raise the ice behind them, in place.
 *
 * @param {object} atlas  from buildSeamAtlas with keepClimateAlpha
 * @returns the same atlas, its `heights` raised and with `front`: null where there is none, or
 *        {edge, lift, lines}: `edge` as from findFronts, `lift` how much each cell was raised, and
 *        each line with `top`, the raised ground's height at its points.
 */
export function addIceFronts(atlas) {
  atlas.front = null;
  const found = traceFronts(atlas);
  if (!found) return atlas;
  const { heights, meta } = atlas;
  const least = leastHeights(atlas, found);
  const ground = groundForLift(atlas, found);
  followSide(heights, ground, found);
  const nearestFixed = nearestCells(ground, FIXED, meta.size, found.shores);
  const lift = raiseIce(heights, found.kind, least, ground, nearestFixed, meta);
  atlas.front = { edge: found.edge, lift, lines: found.lines };
  for (const line of found.lines) {
    line.top = Float32Array.from(line.x, (x, n) => sampleAtlasWallTop(atlas, x, line.z[n]));
  }
  return atlas;
}

const segmentIndexes = new WeakMap();
const bucketKey = (cx, cz) => (cx + 0x8000) * 0x10000 + (cz + 0x8000);

/** The segments of the front lines, [line, from, to], by the square that their end `from` is in.
 *  Built once for a front: there are thousands, and the camera asks many times a frame. */
function segmentsOf(front) {
  let index = segmentIndexes.get(front);
  if (index) return index;
  index = new Map();
  for (const line of front.lines) {
    const count = line.x.length;
    for (let i = 0, j = line.closed ? count - 1 : 0; i < count; j = i++) {
      const key = bucketKey(Math.floor(line.x[i] / NEAR_BUCKET), Math.floor(line.z[i] / NEAR_BUCKET));
      if (!index.has(key)) index.set(key, []);
      index.get(key).push([line, i, j]);
    }
  }
  segmentIndexes.set(front, index);
  return index;
}

/**
 * The nearest point of a front line to world XZ, if nearer than BOAT_STRIP: how far off it is,
 * the wall's top there and the way out to sea. Else {distance: BOAT_STRIP, top: 0, nx: 0, nz: 0}.
 */
function nearestWall(atlas, x, z) {
  const index = segmentsOf(atlas.front);
  const cx = Math.floor(x / NEAR_BUCKET);
  const cz = Math.floor(z / NEAR_BUCKET);
  let least = BOAT_STRIP * BOAT_STRIP;
  const found = { distance: BOAT_STRIP, top: 0, nx: 0, nz: 0 };
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (const [line, i, j] of index.get(bucketKey(cx + dx, cz + dz)) ?? []) {
        const ax = line.x[i] - x;
        const az = line.z[i] - z;
        const sx = line.x[j] - line.x[i];
        const sz = line.z[j] - line.z[i];
        const t = Math.min(1, Math.max(0, -(ax * sx + az * sz) / (sx * sx + sz * sz || 1)));
        const square = (ax + sx * t) ** 2 + (az + sz * t) ** 2;
        if (square >= least) continue;
        least = square;
        found.distance = Math.sqrt(square);
        found.top = line.top[i] + (line.top[j] - line.top[i]) * t;
        found.nx = line.nx[i];
        found.nz = line.nz[i];
      }
    }
  }
  return found;
}

/** The raw height of the ice standing at world XZ by a wall: the ground on the land side, and the
 *  wall's top as far out to sea as its face is drawn. -Infinity where there is none. */
export function wallHeight(atlas, x, z) {
  const side = wallSideAt(atlas, x, z);
  if (side === 'ice') return sampleAtlasHeight(atlas, x, z);
  if (side === null) return -Infinity;
  const { distance, top } = nearestWall(atlas, x, z);
  return distance < FACE_REACH ? top : -Infinity;
}

/**
 * Is a step on foot from (x, z) to (nx, nz) stopped at the foot of a wall? From the sea it is, if
 * it goes into ice standing more than STOP_RISE above the walker, or closer to the line under
 * such a face.
 *
 * @param {number} y  the walker's height as drawn, which is raw height x vScale
 * @param {boolean} [seaJump]  in a jump from the sea: measured from the surface until it lands, or
 *        a jump would take one up a wall, the higher the more the heights are squeezed
 */
export function stopsAtWall(atlas, x, z, nx, nz, y, vScale, seaJump = false) {
  if (wallSideAt(atlas, x, z) !== 'sea') return false;
  // A swimmer floats a little under the surface: measured from the surface all the same
  const from = seaJump ? 0 : Math.max(y, 0) / vScale;
  if (!(wallHeight(atlas, nx, nz) - from > STOP_RISE)) return false;
  // Under the face already, one may always go further out or along it
  return wallSideAt(atlas, nx, nz) === 'ice' || nearestWall(atlas, nx, nz).distance < nearestWall(atlas, x, z).distance;
}

/** Has a walker stepped off the top of a wall? Heights are raw. */
export function fallsOffIce({ fromSide, toSide, y, floorY }) {
  return fromSide === 'ice' && toSide === 'sea' && y - floorY > FALL_DROP;
}

/** Are the two points on different sides of a wall? */
export function wallBetween(atlas, ax, az, bx, bz) {
  const a = wallSideAt(atlas, ax, az);
  const b = wallSideAt(atlas, bx, bz);
  return a !== null && b !== null && a !== b;
}

/** How far a point on the sea is inside the strip along a wall's foot that boats stay out of; 0
 *  outside it. */
export function wallDepth(atlas, x, z) {
  if (wallSideAt(atlas, x, z) !== 'sea') return 0;
  return BOAT_STRIP - nearestWall(atlas, x, z).distance;
}

/**
 * How someone who has walked or jumped off the top at (x, z) is carried as they fall: on the way
 * they were going, with as much more out to sea as it takes to come down clear of the drawn face.
 *
 * @param {number} yaw  the way they were going, atan2(dx, dz)
 * @param {number} drop  how far there is to fall, as drawn
 * @param {number} [velY]  how fast they are going up already, in a jump
 * @param {number} [speed]  how fast they were going
 * @returns {{carry: number, heading: number}} for decayCarry
 */
export function fallCarry(atlas, x, z, yaw, drop, velY = 0, speed = WALK_SPEED) {
  const { distance, nx, nz } = nearestWall(atlas, x, z);
  const time = (velY + Math.sqrt(velY * velY + 2 * drop * GRAVITY)) / GRAVITY;
  // The outward speed that, dragged as decayCarry drags it, gets there in that time
  const brake = CARRY_BRAKE / CARRY_DRAG;
  const least = ((FALL_CLEAR - distance + brake * time) * CARRY_DRAG) / (1 - Math.exp(-CARRY_DRAG * time)) - brake;
  const vx = Math.sin(yaw) * speed;
  const vz = Math.cos(yaw) * speed;
  const short = Math.min(least, MOST_PUSH) - (vx * nx + vz * nz);
  if ((nx === 0 && nz === 0) || !(short > 0)) return { carry: speed, heading: yaw };
  return { carry: Math.hypot(vx + nx * short, vz + nz * short), heading: Math.atan2(vx + nx * short, vz + nz * short) };
}

/**
 * How far out the chase camera may go from (tx, ty, tz), for someone on the sea by a wall: it
 * comes in front of the ice rather than jump to the top of it. The whole line of sight is looked
 * along, as a camera far inland is past where the wall is known.
 *
 * @param {number} dist  where it would like to be
 * @param {number} floor  the nearest it may come
 * @returns {number} between the two; `dist` where nothing is in the way
 */
export function clearSight(atlas, tx, ty, tz, yaw, pitch, dist, floor, vScale) {
  if (!(dist > floor) || wallSideAt(atlas, tx, tz) !== 'sea') return dist;
  const points = Math.ceil(dist / SIGHT_STEP);
  for (let i = 1; i <= points; i++) {
    const d = (dist * i) / points;
    const x = tx + Math.sin(yaw) * Math.cos(pitch) * d;
    const z = tz + Math.cos(yaw) * Math.cos(pitch) * d;
    if (ty + Math.sin(pitch) * d < wallHeight(atlas, x, z) * vScale) return Math.max(floor, (dist * (i - 1)) / points);
  }
  return dist;
}
