// Checks viewer/src/iceFront.js on real Earth tiles, for its two errors: ice shore with no wall,
// and wall with no ice behind it. Each place is a tile and its eight neighbours, stitched as the
// explorer stitches them. Reads tiles only. Exits 1 if a threshold is missed.
//   node experiments/check_ice_fronts.mjs <worlds dir>
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { findFronts, ICE_REACH } from '../viewer/src/iceFront.js';
import { iceCoverFromAlpha } from '../viewer/src/iceShading.js';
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
const NEAR_LINE = 10; // units
const NEAR_ICE = 15; // units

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
    const slot = prepareTileSlot({ heights: new Float32Array(size * size).fill(-55), size });
    return { qi, qj, ghost: false, meta: { ocean: true }, slot };
  }
  const rasters = await loadTileRasters(base, meta, async (file) => toArrayBuffer(await readFile(file)));
  const slot = prepareTileSlot({ ...rasters, size: meta.size, climateSize: meta.climateSize });
  return { qi, qj, ghost: false, meta, slot };
}

/** The atlas's sea, shore and ice, worked out here afresh so as not to take iceFront.js's word. */
function survey({ heights, masks, climate, meta }) {
  const { size: W, climateSize: CW, tileN, known } = meta;
  const ground = { height: (i) => heights[i], lake: (i) => masks[i * 4 + 1] / 255 };
  const loaded = (c, r) => known[Math.floor(r / tileN) * 3 + Math.floor(c / tileN)] === 1;
  const inside = (c, r) => c >= 0 && r >= 0 && c < W && r < W && loaded(c, r);
  const sea = (c, r) => inside(c, r) && underSea(ground, r * W + c, 0);
  const land = (c, r) => inside(c, r) && !underSea(ground, r * W + c, 0);
  /** Ice fraction of a height cell, null where not covered. */
  const cover = (c, r) =>
    iceCoverFromAlpha(climate[(Math.floor((r * CW) / W) * CW + Math.floor((c * CW) / W)) * 4 + 3]);
  const shore = (c, r) => land(c, r) && (sea(c - 1, r) || sea(c + 1, r) || sea(c, r - 1) || sea(c, r + 1));
  return { land, cover, shore };
}

/** Covered shore cells with land at least half ice within ICE_REACH cells: [c, r]. */
function icyShore({ land, cover, shore }, W) {
  const out = [];
  for (let r = 0; r < W; r++) {
    for (let c = 0; c < W; c++) {
      if (!shore(c, r) || cover(c, r) === null) continue;
      let ice = false;
      for (let y = r - ICE_REACH; y <= r + ICE_REACH && !ice; y++) {
        for (let x = c - ICE_REACH; x <= c + ICE_REACH && !ice; x++) ice = land(x, y) && cover(x, y) >= 0.5;
      }
      if (ice) out.push([c, r]);
    }
  }
  return out;
}

/** Share of the icy shore cells within NEAR_LINE of a line. */
function shareWalled(cells, lines, meta) {
  const { size: W, atlasSpan, centerX, centerZ } = meta;
  const bucket = (x, z) => `${Math.floor(x / NEAR_LINE)},${Math.floor(z / NEAR_LINE)}`;
  const segments = new Map(); // by the buckets round each segment's start
  for (const { x, z, closed } of lines) {
    for (let i = 0; i < x.length - (closed ? 0 : 1); i++) {
      const j = (i + 1) % x.length;
      const s = [x[i], z[i], x[j], z[j]];
      // A segment is at most 6 long, so these cover everything within NEAR_LINE of it
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          const key = bucket(x[i] + dx * NEAR_LINE, z[i] + dz * NEAR_LINE);
          if (!segments.has(key)) segments.set(key, []);
          segments.get(key).push(s);
        }
      }
    }
  }
  const near = ([c, r]) => {
    const px = centerX + ((c + 0.5) / W - 0.5) * atlasSpan;
    const pz = centerZ + ((r + 0.5) / W - 0.5) * atlasSpan;
    return (segments.get(bucket(px, pz)) || []).some(([ax, az, bx, bz]) => {
      const dx = bx - ax;
      const dz = bz - az;
      const t = Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1)));
      return Math.hypot(px - ax - dx * t, pz - az - dz * t) <= NEAR_LINE;
    });
  };
  return cells.length ? cells.filter(near).length / cells.length : 0;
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
  const t0 = performance.now();
  const lines = findFronts(atlas)?.lines ?? [];
  const ms = performance.now() - t0;

  const ground = survey(atlas);
  const cells = icyShore(ground, atlas.meta.size);
  const walled = shareWalled(cells, lines, atlas.meta);
  const bare = shareBare(ground, lines, atlas.meta);
  let length = 0;
  for (const l of lines) {
    for (let i = 0; i < l.x.length - (l.closed ? 0 : 1); i++) {
      const j = (i + 1) % l.x.length;
      length += Math.hypot(l.x[j] - l.x[i], l.z[j] - l.z[i]);
    }
  }
  const bad = (needsShore && walled < MIN_SHORE_WALLED) || bare > MAX_BARE_POINTS;
  failed ||= bad;
  console.log(
    `${name.padEnd(10)} x${pad(x)} y${pad(y)}  lines ${lines.length}  length ${Math.round(length)}  ` +
      `icy shore walled ${percent(walled)} of ${cells.length}  points without ice ${percent(bare)}  ` +
      `${Math.round(ms)} ms${bad ? '  FAIL' : ''}`,
  );
}
process.exit(failed ? 1 : 0);
