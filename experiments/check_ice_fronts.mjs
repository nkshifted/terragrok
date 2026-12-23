// Checks viewer/src/iceFront.js on real Earth tiles: ice shore with no wall, wall with no ice
// behind it, ground marked "a wall is near" with no wall there, rock raised with the ice, and the
// time it takes. Each place is a tile and its eight neighbours, stitched as the explorer stitches
// them, with the glaciers mapped on them if there are any. Reads tiles only. Exits 1 if a threshold
// is missed.
//   node experiments/check_ice_fronts.mjs <worlds dir>
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { addIceFronts } from '../viewer/src/iceFront.js';
import { iceShareAt, oneCellIce, tileIce } from '../viewer/src/iceLayer.js';
import { buildSeamAtlas, prepareTileSlot, tileKey } from '../viewer/src/seamAtlas.js';
import { loadTileRasters } from '../viewer/src/tilePack.js';
import { underSea } from '../viewer/src/vehiclePhysics.js';

const GRID = 80; // Earth's tiles round the equator
const SPAN = 4800;
const PLACES = [
  { name: 'Ross', x: 79, y: 68, needsShore: true },
  { name: 'Ronne', x: 26, y: 66, needsShore: true },
  { name: 'Helheim', x: 31, y: 20 },
  { name: 'Jakobshavn', x: 28, y: 18 },
];
const MIN_SHORE_WALLED = 0.95; // share of icy shore within NEAR_LINE of a line, on the shelves
const MAX_BARE_POINTS = 0.02; // share of line points with no ice within NEAR_ICE, everywhere
const MAX_ROCK_LIFT = 0.01; // units, everywhere
const MAX_MS = 1500; // for addIceFronts, everywhere
const NEAR_LINE = 10; // units
const NEAR_MARK = 30; // units: no land further from a line than this may be marked
const NEAR_ICE = 15; // units
const SHORE_REACH = 2; // cells from a shore cell to the ice that makes it icy shore

const worlds = process.argv[2];
if (!worlds) {
  console.error('usage: node experiments/check_ice_fronts.mjs <worlds dir>');
  process.exit(2);
}

const toArrayBuffer = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const pad = (v) => String(v).padStart(2, '0');

/** A tile of the window, or the open sea tileStream.js makes where there is none. */
async function loadTile(qi, qj) {
  const base = path.join(worlds, `earth_x${pad(((qi % GRID) + GRID) % GRID)}_y${pad(qj)}`);
  let meta;
  try {
    meta = JSON.parse(await readFile(`${base}.json`, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const size = 64;
    const slot = prepareTileSlot({ heights: new Float32Array(size * size).fill(-55), size, ice: oneCellIce(1) });
    return { qi, qj, ghost: false, meta: { ocean: true }, slot };
  }
  const rasters = await loadTileRasters(base, meta, async (file) => toArrayBuffer(await readFile(file)));
  const slot = prepareTileSlot({ ...rasters, size: meta.size, climateSize: meta.climateSize, ice: tileIce(meta, rasters.ice) });
  return { qi, qj, ghost: false, meta, slot };
}

/** The atlas's sea, shore, ice and rock, worked out here afresh so as not to take iceFront.js's word. */
function survey({ heights, masks, climate, ice, meta }) {
  const { size: W, climateSize: CW, tileN, known } = meta;
  const ground = { height: (i) => heights[i], lake: (i) => masks[i * 4 + 1] / 255 };
  const loaded = (c, r) => known[Math.floor(r / tileN) * 3 + Math.floor(c / tileN)] === 1;
  const inside = (c, r) => c >= 0 && r >= 0 && c < W && r < W && loaded(c, r);
  const sea = (c, r) => inside(c, r) && underSea(ground, r * W + c, 0);
  const land = (c, r) => inside(c, r) && !underSea(ground, r * W + c, 0);
  /** Share of ice of a height cell, the ice sheets' or else the mapped glaciers'; null where neither is known. */
  const cover = (c, r) =>
    iceShareAt(ice ? ice[r * W + c] : 0, climate[(Math.floor((r * CW) / W) * CW + Math.floor((c * CW) / W)) * 4 + 3]);
  const shore = (c, r) => land(c, r) && (sea(c - 1, r) || sea(c + 1, r) || sea(c, r - 1) || sea(c, r + 1));
  const near = (c, r, is) => {
    for (let y = r - SHORE_REACH; y <= r + SHORE_REACH; y++) {
      for (let x = c - SHORE_REACH; x <= c + SHORE_REACH; x++) if (is(x, y)) return true;
    }
    return false;
  };
  const iceNear = (c, r) => near(c, r, (x, y) => land(x, y) && cover(x, y) >= 0.5);
  /** Land less than half ice, or not covered. By the water a fraction is blended with the sea's,
   *  so there a cell with some ice, and more within reach, is not rock. */
  const rock = (c, r) => {
    if (!land(c, r) || cover(c, r) >= 0.5) return false;
    return !(cover(c, r) > 0 && near(c, r, sea) && iceNear(c, r));
  };
  return { land, cover, shore, iceNear, rock };
}

/** Covered shore cells with land at least half ice within SHORE_REACH cells: [c, r]. */
function icyShore({ cover, shore, iceNear }, W) {
  const out = [];
  for (let r = 0; r < W; r++) {
    for (let c = 0; c < W; c++) {
      if (shore(c, r) && cover(c, r) !== null && iceNear(c, r)) out.push([c, r]);
    }
  }
  return out;
}

/** A function telling whether a cell [c, r] is within `reach` units of a line. */
function nearLines(lines, meta, reach) {
  const { size: W, atlasSpan, centerX, centerZ } = meta;
  const bucket = (x, z) => `${Math.floor(x / reach)},${Math.floor(z / reach)}`;
  const segments = new Map(); // by the buckets round each segment's start
  for (const { x, z, closed } of lines) {
    for (let i = 0; i < x.length - (closed ? 0 : 1); i++) {
      const j = (i + 1) % x.length;
      const s = [x[i], z[i], x[j], z[j]];
      // A segment is at most 6 long, so these cover everything within reach (10 or more) of it
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const key = bucket(x[i] + dx * reach, z[i] + dz * reach);
          if (!segments.has(key)) segments.set(key, []);
          segments.get(key).push(s);
        }
      }
    }
  }
  return ([c, r]) => {
    const px = centerX + ((c + 0.5) / W - 0.5) * atlasSpan;
    const pz = centerZ + ((r + 0.5) / W - 0.5) * atlasSpan;
    return (segments.get(bucket(px, pz)) || []).some(([ax, az, bx, bz]) => {
      const dx = bx - ax;
      const dz = bz - az;
      const t = Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
      return Math.hypot(px - ax - dx * t, pz - az - dz * t) <= reach;
    });
  };
}

/** Land marked "a wall is near" further than NEAR_MARK from any line, in cells. */
function strayMarks({ land }, { edge, lines }, meta) {
  const W = meta.size;
  const near = nearLines(lines, meta, NEAR_MARK);
  let stray = 0;
  for (let r = 0; r < W; r++) {
    for (let c = 0; c < W; c++) {
      if (edge[(r * W + c) * 2 + 1] && land(c, r) && !near([c, r])) stray++;
    }
  }
  return stray;
}

/** The most that any rock cell was raised. */
function rockLift({ rock }, { lift }, W) {
  let most = 0;
  for (let r = 0; r < W; r++) {
    for (let c = 0; c < W; c++) {
      const v = lift[r * W + c];
      if (v > most && rock(c, r)) most = v;
    }
  }
  return most;
}

/** Share of line points with no ground at least half ice within NEAR_ICE. */
function shareBare({ land, cover }, lines, meta) {
  const { size: W, atlasSpan, centerX, centerZ } = meta;
  const reach = NEAR_ICE / (atlasSpan / W); // cells
  let points = 0;
  let bare = 0;
  for (const { x, z } of lines) {
    for (let i = 0; i < x.length; i++, points++) {
      const c = ((x[i] - centerX) / atlasSpan + 0.5) * W - 0.5;
      const r = ((z[i] - centerZ) / atlasSpan + 0.5) * W - 0.5;
      let ice = false;
      for (let y = Math.ceil(r - reach); y <= r + reach && !ice; y++) {
        for (let k = Math.ceil(c - reach); k <= c + reach && !ice; k++) {
          ice = Math.hypot(k - c, y - r) <= reach && land(k, y) && cover(k, y) >= 0.5;
        }
      }
      if (!ice) bare++;
    }
  }
  return points ? bare / points : 0;
}

const percent = (v) => `${(v * 100).toFixed(1)}%`;
let failed = false;
for (const { name, x, y, needsShore } of PLACES) {
  const tiles = new Map();
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) tiles.set(tileKey(x + di, y + dj), await loadTile(x + di, y + dj));
  }
  const atlas = buildSeamAtlas({ centerQi: x, centerQj: y, tiles, worldSpan: SPAN, keepClimateAlpha: true });
  const ground = survey({ ...atlas, heights: atlas.heights.slice() }); // as it was before the lift
  const t0 = performance.now();
  const front = addIceFronts(atlas).front ?? { edge: [], lift: [], lines: [] };
  const ms = performance.now() - t0;

  const { lines } = front;
  const cells = icyShore(ground, atlas.meta.size);
  const walled = cells.length ? cells.filter(nearLines(lines, atlas.meta, NEAR_LINE)).length / cells.length : 0;
  const bare = shareBare(ground, lines, atlas.meta);
  const stray = strayMarks(ground, front, atlas.meta);
  const rock = rockLift(ground, front, atlas.meta.size);
  const tops = Float32Array.from(lines.flatMap((l) => [...l.top])).sort();
  const heights = [0.1, 0.5, 0.9].map((q) => tops[Math.floor(q * (tops.length - 1))]?.toFixed(1)).join('/');
  let length = 0;
  for (const l of lines) {
    for (let i = 0; i < l.x.length - (l.closed ? 0 : 1); i++) {
      const j = (i + 1) % l.x.length;
      length += Math.hypot(l.x[j] - l.x[i], l.z[j] - l.z[i]);
    }
  }
  const bad =
    (needsShore && walled < MIN_SHORE_WALLED) ||
    bare > MAX_BARE_POINTS ||
    stray > 0 ||
    rock > MAX_ROCK_LIFT ||
    ms > MAX_MS;
  failed ||= bad;
  console.log(
    `${name.padEnd(10)} x${pad(x)} y${pad(y)}  lines ${lines.length}  length ${Math.round(length)}  ` +
      `icy shore walled ${percent(walled)} of ${cells.length}  points without ice ${percent(bare)}  ` +
      `stray marks ${stray}  wall height p10/50/90 ${heights}  rock raised ${rock.toFixed(3)}  ` +
      `${Math.round(ms)} ms${bad ? '  FAIL' : ''}`,
  );
}
process.exit(failed ? 1 : 0);
