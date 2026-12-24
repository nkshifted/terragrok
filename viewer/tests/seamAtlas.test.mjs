import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ATLAS_TILES,
  buildSeamAtlas,
  prepareTileSlot,
  sampleAtlasClimate,
  sampleAtlasHeight,
  sampleAtlasIce,
  sampleAtlasIceCode,
  sampleAtlasLook,
  seamOffsetAt,
  tileAt,
  tileKey,
} from '../src/seamAtlas.js';
import { oneCellIce } from '../src/iceLayer.js';
import { LOOK_N, oneCellLook } from '../src/landLooks.js';

const N = 64; // atlas texels per tile in tests
const SPAN = 4800;
const OPTS = { tileN: N, climN: 16, worldSpan: SPAN };

/** Tile whose native raster is f(worldX, worldZ) sampled node-registered at `size`². */
function makeTile(qi, qj, f, { size = 33, ghost = false } = {}) {
  const heights = new Float32Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const x = (qi + c / (size - 1) - 0.5) * SPAN;
      const z = (qj + r / (size - 1) - 0.5) * SPAN;
      heights[r * size + c] = f(x, z);
    }
  }
  return { qi, qj, ghost, slot: prepareTileSlot({ heights, size }, N, 16) };
}

function tileMap(...tiles) {
  return new Map(tiles.map((t) => [tileKey(t.qi, t.qj), t]));
}

/** Largest height step between horizontally / vertically adjacent texels inside data slots. */
function maxStep(atlas, tiles) {
  const W = atlas.meta.size;
  const has = (K, R) => {
    const qi = atlas.meta.centerQi + Math.floor(K / N) - 1;
    const qj = atlas.meta.centerQj + Math.floor(R / N) - 1;
    return tiles.has(tileKey(qi, qj));
  };
  let m = 0;
  for (let r = 0; r < W; r++) {
    for (let c = 0; c < W; c++) {
      if (!has(c, r)) continue;
      const h = atlas.heights[r * W + c];
      if (c + 1 < W && has(c + 1, r)) m = Math.max(m, Math.abs(atlas.heights[r * W + c + 1] - h));
      if (r + 1 < W && has(c, r + 1)) m = Math.max(m, Math.abs(atlas.heights[(r + 1) * W + c] - h));
    }
  }
  return m;
}

test('a lone tile is pasted unchanged and the rest is open sea', () => {
  const f = (x, z) => 50 + x * 0.01 - z * 0.02;
  const tiles = tileMap(makeTile(0, 0, f));
  const atlas = buildSeamAtlas({ ...OPTS, tiles });
  assert.equal(atlas.meta.size, ATLAS_TILES * N);
  for (const [x, z] of [[0, 0], [-2300, 2300], [1000, -1700], [2300, 2300]]) {
    assert.ok(Math.abs(sampleAtlasHeight(atlas, x, z) - f(x, z)) < 0.05, `at ${x},${z}`);
    assert.ok(Math.abs(seamOffsetAt(atlas, x, z)) < 1e-9);
  }
  assert.ok(sampleAtlasHeight(atlas, 4800, 0) < 0, 'missing neighbour reads as sea');
  assert.equal(sampleAtlasHeight(atlas, 99999, 0), null);
});

test('tiles that already agree are left alone', () => {
  const f = (x, z) => 80 + 30 * Math.sin(x / 900) + 20 * Math.cos(z / 700);
  const tiles = tileMap(makeTile(0, 0, f, { size: 129 }), makeTile(1, 0, f, { size: 129 }), makeTile(0, 1, f, { size: 129 }));
  const atlas = buildSeamAtlas({ ...OPTS, tiles });
  for (const [x, z] of [[2390, 100], [2410, 100], [100, 2395], [100, 2405], [2000, 2000]]) {
    assert.ok(Math.abs(sampleAtlasHeight(atlas, x, z) - f(x, z)) < 0.6, `at ${x},${z}`);
  }
});

test('a height step between two tiles becomes a wide ramp, not a cliff', () => {
  const tiles = tileMap(makeTile(0, 0, () => 0), makeTile(1, 0, () => 100));
  const atlas = buildSeamAtlas({ ...OPTS, tiles });
  // 100 m spread over ~2 x 1300 m: far gentler than the raw 100 m step
  assert.ok(maxStep(atlas, tiles) < 8, `max step ${maxStep(atlas, tiles)}`);
  assert.ok(Math.abs(sampleAtlasHeight(atlas, 2400, 0) - 50) < 3, 'meets in the middle at the seam');
  assert.ok(Math.abs(sampleAtlasHeight(atlas, 0, 0)) < 1e-6, 'interior of the left tile untouched');
  assert.ok(Math.abs(sampleAtlasHeight(atlas, 4800, 0) - 100) < 1e-6, 'interior of the right tile untouched');
});

test('four tiles meeting at a corner stay continuous', () => {
  const tiles = tileMap(
    makeTile(0, 0, () => 0),
    makeTile(1, 0, () => 60),
    makeTile(0, 1, () => 120),
    makeTile(1, 1, () => -20)
  );
  const atlas = buildSeamAtlas({ ...OPTS, tiles });
  assert.ok(maxStep(atlas, tiles) < 12, `max step ${maxStep(atlas, tiles)}`);
  const corner = [0.25, -0.25].flatMap((dx) => [0.25, -0.25].map((dz) => sampleAtlasHeight(atlas, 2400 + dx, 2400 + dz)));
  assert.ok(Math.max(...corner) - Math.min(...corner) < 3, `corner spread ${corner}`);
});

test('an L-shaped set (missing diagonal) is still continuous on its two seams', () => {
  const tiles = tileMap(makeTile(0, 0, () => 0), makeTile(1, 0, () => 90), makeTile(0, 1, () => -40));
  const atlas = buildSeamAtlas({ ...OPTS, tiles });
  assert.ok(maxStep(atlas, tiles) < 12, `max step ${maxStep(atlas, tiles)}`);
});

test('a ghost bends to meet real terrain; real terrain does not move', () => {
  const tiles = tileMap(makeTile(0, 0, () => 10), makeTile(1, 0, () => 200, { ghost: true }));
  const atlas = buildSeamAtlas({ ...OPTS, tiles });
  for (const x of [-2000, 0, 2000, 2390]) {
    assert.ok(Math.abs(sampleAtlasHeight(atlas, x, 0) - 10) < 0.5, `real tile moved at x=${x}`);
  }
  assert.ok(Math.abs(sampleAtlasHeight(atlas, 2440, 0) - 10) < 8, 'ghost edge meets the real tile');
  assert.ok(Math.abs(sampleAtlasHeight(atlas, 4800, 0) - 200) < 1e-6, 'ghost interior untouched');
});

test('a made-up open-sea tile bends to meet a real coast; the coast does not sink', () => {
  // An Earth grid position that was not baked is filled with a flat sea floor (tileStream.js
  // oceanTile, meta.ocean). It is a placeholder, not data: a real tile's land near that edge
  // must keep its height, or it is drawn under the sea while its trees still stand on it.
  const coast = makeTile(0, 0, (x, z) => (z < -1500 ? -5 : 12));
  const sea = { ...makeTile(0, -1, () => -55), meta: { ocean: true } };
  const atlas = buildSeamAtlas({ ...OPTS, tiles: tileMap(coast, sea) });
  for (const z of [-1400, -800, 0]) {
    assert.ok(Math.abs(sampleAtlasHeight(atlas, 0, z) - 12) < 0.5, `coast moved at z=${z}`);
  }
  assert.ok(Math.abs(sampleAtlasHeight(atlas, 0, -2390) + 5) < 0.5, 'the real sea bed at the edge stays put');
  assert.ok(Math.abs(sampleAtlasHeight(atlas, 0, -4800) + 55) < 1e-6, 'open-sea interior untouched');
});

test('seamOffsetAt reports exactly what the atlas added', () => {
  const fa = (x, z) => 40 + 0.01 * x + 15 * Math.sin(z / 300);
  const fb = (x, z) => 95 - 0.02 * z + 10 * Math.cos(x / 250);
  const tiles = tileMap(makeTile(0, 0, fa, { size: 257 }), makeTile(1, 0, fb, { size: 257 }), makeTile(0, -1, fb, { size: 257 }));
  const atlas = buildSeamAtlas({ ...OPTS, tiles });
  const W = atlas.meta.size;
  // Compare at texel centres, where the atlas value is raw + correction with no interpolation
  for (const [K, R] of [[N + 3, N + 10], [2 * N - 1, N + 30], [2 * N, N + 30], [N + 20, N], [N + 40, N - 1]]) {
    const x = ((K + 0.5) / W - 0.5) * atlas.meta.atlasSpan;
    const z = ((R + 0.5) / W - 0.5) * atlas.meta.atlasSpan;
    const { qi, qj } = tileAt(SPAN, x, z);
    const t = tiles.get(tileKey(qi, qj));
    const raw = t.slot.grid[(R - (qj + 1) * N) * N + (K - (qi + 1) * N)];
    assert.ok(Math.abs(atlas.heights[R * W + K] - raw - seamOffsetAt(atlas, x, z)) < 1e-3, `texel ${K},${R}`);
  }
});

test('the window follows its centre tile', () => {
  const tiles = tileMap(makeTile(2, -1, () => 77), makeTile(3, -1, () => 77));
  const atlas = buildSeamAtlas({ ...OPTS, tiles, centerQi: 2, centerQj: -1 });
  assert.equal(atlas.meta.centerX, 2 * SPAN);
  assert.ok(Math.abs(sampleAtlasHeight(atlas, 2 * SPAN, -SPAN) - 77) < 1e-6);
  assert.ok(Math.abs(sampleAtlasHeight(atlas, 3 * SPAN, -SPAN) - 77) < 1e-6);
  assert.equal(sampleAtlasHeight(atlas, SPAN, -SPAN), -30, 'no tile west of centre yet, so open sea');
  assert.equal(sampleAtlasHeight(atlas, 0, 0), null, 'home is outside this window');
});

/** Tile carrying a climate raster whose every texel is (100, 110, 120, alpha). */
function climateTile(qi, qj, alpha, { ghost = false } = {}) {
  const size = 33;
  const climate = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) climate.set([100, 110, 120, alpha], i * 4);
  const heights = new Float32Array(size * size).fill(20);
  return { qi, qj, ghost, slot: prepareTileSlot({ heights, size, climate, climateSize: size }, N, 16) };
}

test('keepClimateAlpha carries a tile ice class through; ghosts and empty slots read as uncovered', () => {
  const tiles = tileMap(climateTile(0, 0, 127), climateTile(1, 0, 40, { ghost: true }));
  const atlas = buildSeamAtlas({ ...OPTS, tiles, keepClimateAlpha: true });
  assert.deepEqual(sampleAtlasClimate(atlas, 0, 0), [100, 110, 120, 127], 'real tile keeps its alpha');
  assert.equal(sampleAtlasClimate(atlas, 4800, 0)[3], 255, 'ghost reads as not covered');
  assert.equal(sampleAtlasClimate(atlas, 0, 4800)[3], 255, 'empty slot reads as not covered');
});

test('by default the climate alpha is the ghost flag, whatever the tile carries', () => {
  const tiles = tileMap(climateTile(0, 0, 127), climateTile(1, 0, 40, { ghost: true }));
  const atlas = buildSeamAtlas({ ...OPTS, tiles });
  assert.deepEqual(sampleAtlasClimate(atlas, 0, 0), [100, 110, 120, 255], 'real tile');
  assert.equal(sampleAtlasClimate(atlas, 4800, 0)[3], 0, 'ghost');
  assert.equal(sampleAtlasClimate(atlas, 0, 4800)[3], 0, 'empty slot');
});

/** A tile at one height with `ice`, its climate's alpha 255 (no ice sheet) unless given. */
function iceTile(qi, qj, ice, { height = 20, lake = 0, alpha = 255, ghost = false } = {}) {
  const size = 33;
  const climate = new Uint8Array(size * size * 4).fill(alpha);
  const masks = new Uint8Array(size * size * 4).fill(lake);
  const heights = new Float32Array(size * size).fill(height);
  return { qi, qj, ghost, slot: prepareTileSlot({ heights, size, masks, climate, climateSize: size, ice }, N, 16) };
}

/** The ice of a tile that is 1 but for one cell. */
function iceAt(row, column, code = 255) {
  const data = new Uint8Array(N * N).fill(1);
  data[row * N + column] = code;
  return { data, n: N };
}

const stitchIce = (...tiles) => buildSeamAtlas({ ...OPTS, tiles: tileMap(...tiles), keepClimateAlpha: true });

test('the atlas lays the ice of old and new tiles side by side', () => {
  const atlas = stitchIce(
    iceTile(0, 0, iceAt(3, 10)),
    iceTile(1, 0, oneCellIce(0)), // baked before there was a map
    iceTile(0, 1, oneCellIce(1)),
    iceTile(-1, 0, iceAt(3, 10), { ghost: true })
  );
  const W = atlas.meta.size;
  assert.equal(atlas.ice.length, W * W);
  assert.equal(atlas.ice[(N + 3) * W + N + 10], 255, 'row by row from the north, as the heights');
  const at = (column, row) => ((column + 0.5) / N - 0.5) * SPAN + row * SPAN;
  assert.equal(sampleAtlasIce(atlas, at(10, 0), at(3, 0)), 1);
  assert.equal(sampleAtlasIce(atlas, at(3, 0), at(10, 0)), 0);
  assert.equal(sampleAtlasIce(atlas, SPAN, 0), null, 'the old tile');
  assert.equal(sampleAtlasIce(atlas, 0, SPAN), 0, 'mapped, no ice');
  assert.equal(sampleAtlasIce(atlas, at(10, -1), at(3, 0)), null, 'a ghost');
  assert.equal(sampleAtlasIce(atlas, 0, -SPAN), null, 'no tile');
  assert.equal(sampleAtlasIce(atlas, 2 * SPAN, 0), null, 'outside');
  assert.equal(sampleAtlasIceCode(atlas, at(10, 0), at(3, 0)), 255);
  assert.equal(sampleAtlasIceCode(atlas, 0, SPAN), 1, 'mapped, no ice');
  assert.equal(sampleAtlasIceCode(atlas, 2 * SPAN, 0), 0, 'outside');
});

test('no ice layer is made where no tile is mapped', () => {
  const atlas = stitchIce(iceTile(0, 0, oneCellIce(0)), iceTile(1, 0, undefined), iceTile(0, 1, oneCellIce(1), { ghost: true }));
  assert.equal(atlas.ice, null);
  assert.equal(sampleAtlasIce(atlas, 0, 0), null);
  assert.equal(sampleAtlasIce(null, 0, 0), null);
  assert.equal(sampleAtlasIceCode(atlas, 0, 0), 0);
});

test('mountain ice counts as ice only where the window has sea', () => {
  const hasIce = (...tiles) => stitchIce(...tiles).meta.hasIce;
  const glacier = iceTile(0, 0, iceAt(3, 10));
  const sea = { height: -5 };
  assert.equal(hasIce(glacier), false, 'what is not loaded is not sea');
  assert.equal(hasIce(glacier, iceTile(1, 0, oneCellIce(1))), false, 'inland');
  assert.equal(hasIce(glacier, iceTile(1, 0, oneCellIce(1), sea)), true, 'sea in the next tile');
  assert.equal(hasIce(glacier, iceTile(1, 0, oneCellIce(1), { height: -5, lake: 255 })), false, 'a lake bed');
  assert.equal(hasIce(glacier, iceTile(1, 0, oneCellIce(1), { height: -5, ghost: true })), false, 'a ghost');
  assert.equal(hasIce(iceTile(0, 0, iceAt(3, 10, 127)), iceTile(1, 0, oneCellIce(1), sea)), false, 'under half ice');
  assert.equal(hasIce(iceTile(0, 0, iceAt(3, 10), { alpha: 254 }), iceTile(1, 0, oneCellIce(1), sea)), false, 'bare by BedMachine');
  assert.equal(hasIce(iceTile(0, 0, iceAt(3, 10), { ghost: true }), iceTile(1, 0, oneCellIce(1), sea)), false, 'ice of a ghost');
  assert.equal(hasIce(iceTile(0, 0, oneCellIce(0), { alpha: 0 })), true, 'an ice sheet needs no sea, as ever');
});

/** A tile at one height with `look` (landLooks.js). */
function lookTile(qi, qj, look, { ghost = false } = {}) {
  const size = 33;
  const heights = new Float32Array(size * size).fill(20);
  return { qi, qj, ghost, slot: prepareTileSlot({ heights, size, look }, N, 16) };
}

test('a slot keeps its look layer as given', () => {
  const look = oneCellLook(3);
  assert.equal(lookTile(0, 0, look).slot.look, look);
  assert.deepEqual(lookTile(0, 0, undefined).slot.look, oneCellLook(0), 'not mapped if not given');
});

test('the atlas lays each tile\'s look in its own slot, on a grid of its own', () => {
  const fine = { data: new Uint8Array(LOOK_N * LOOK_N).fill(2), n: LOOK_N };
  fine.data[3 * LOOK_N + 10] = 7;
  const tiles = tileMap(lookTile(0, 0, fine), lookTile(1, 1, oneCellLook(5)), lookTile(-1, 0, oneCellLook(9), { ghost: true }));
  const atlas = buildSeamAtlas({ ...OPTS, tiles });
  const W = ATLAS_TILES * LOOK_N;
  assert.equal(atlas.look.n, W);
  const want = new Uint8Array(W * W);
  for (let r = 0; r < LOOK_N; r++) {
    want.set(fine.data.subarray(r * LOOK_N, (r + 1) * LOOK_N), (LOOK_N + r) * W + LOOK_N);
    want.fill(5, (2 * LOOK_N + r) * W + 2 * LOOK_N, (2 * LOOK_N + r) * W + W);
  }
  assert.deepEqual(atlas.look.data, want);

  // The middle of cell i of the home tile
  const at = (i) => ((i + 0.5) / LOOK_N - 0.5) * SPAN;
  assert.equal(sampleAtlasLook(atlas, at(10), at(3)), 7);
  assert.equal(sampleAtlasLook(atlas, at(3), at(10)), 2);
  assert.equal(sampleAtlasLook(atlas, SPAN, SPAN), 5);
  assert.equal(sampleAtlasLook(atlas, -SPAN, 0), 0, 'a ghost');
  assert.equal(sampleAtlasLook(atlas, 0, -SPAN), 0, 'no tile');
  for (const [x, z] of [[2 * SPAN, 0], [-2 * SPAN, 0], [0, 2 * SPAN], [0, -2 * SPAN]]) {
    assert.equal(sampleAtlasLook(atlas, x, z), 0, `outside at ${x},${z}`);
  }
});

test('no look layer is made where no tile has one', () => {
  const tiles = tileMap(lookTile(0, 0, oneCellLook(0)), lookTile(1, 0, undefined), lookTile(0, 1, oneCellLook(4), { ghost: true }));
  const atlas = buildSeamAtlas({ ...OPTS, tiles });
  assert.equal(atlas.look, null);
  assert.equal(sampleAtlasLook(atlas, 0, 0), 0);
  assert.equal(sampleAtlasLook(null, 0, 0), 0);
});
