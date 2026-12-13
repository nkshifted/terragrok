import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { enteringRivers, RIVER_MIN_CMS } from '../src/closeupBake/arriving.js';
import { readClimate } from '../src/closeupBake/climate.js';
import { fillPolygon, realLakes } from '../src/closeupBake/lakes.js';
import { mercToLonLat, pyMod1 } from '../src/closeupBake/geo.js';
import { loadPieces } from '../src/closeupBake/pieces.js';
import { loadFixture } from './closeupFixtures.mjs';

// Written by experiments/closeup_fixtures.py (section sources): a 128 x 128 window over synthetic
// lakes, rivers and climate, cut into pieces, and what earth_closeup makes of them
const fx = loadFixture('sources');
const n = fx.n;
const elevIn = { data: fx.elevIn, ny: n, nx: n };

// Served gzipped, as closeup_pieces.py stores them; lakes with the climate (the window's tiles), rivers on the ring
const served = {
  'c0.lakes.binz': fx.pieces.lakes, 'h.rivers.binz': fx.pieces.rivers,
  'c0.climate.binz': fx.pieces.climate0, 'c1.climate.binz': fx.pieces.climate1,
};
const get = async (path) => {
  const a = served[path];
  if (!a) return null;
  const z = gzipSync(a);
  return z.buffer.slice(z.byteOffset, z.byteOffset + z.length);
};
const sources = await loadPieces({ climate: ['c0', 'c1'], hydro: ['h'] }, get);

// To the bit: read_climate scales CHELSA in float32 (numpy 2 takes the Python floats as float32);
// scaling in doubles left most values an ulp off and moved a real close-up's runoff
test('readClimate matches earth_closeup.read_climate to the bit, across two pieces', () => {
  assert.equal(sources.climate.length, 2);
  const out = readClimate(fx.u, fx.v, sources.climate);
  for (const key of ['temp', 'precip', 'season']) {
    const g = out[key];
    assert.ok(g.data instanceof Float32Array);
    assert.deepEqual([g.ny, g.nx], [n, n]);
    let differ = 0;
    for (let i = 0; i < g.data.length; i++) if (g.data[i] !== fx.climate[key][i]) differ++;
    assert.equal(differ, 0, `${key}: ${differ} values differ`);
    const lo = Math.min(...fx.climate[key]), hi = Math.max(...fx.climate[key]);
    assert.ok(hi - lo > 1, `${key} should vary across the window`);
  }
});

test('readClimate: either piece alone gives the same values where it covers the window', () => {
  const [west, east] = sources.climate; // 7.5-8.0 (+0.1) and 8.0-8.5 (-0.1): the window spans 7.87-8.13
  const both = readClimate(fx.u, fx.v, [west, east]);
  const swapped = readClimate(fx.u, fx.v, [east, west]);
  for (let i = 0; i < n * n; i++) assert.ok(Math.abs(both.temp.data[i] - swapped.temp.data[i]) <= 1e-4);
});

test('readClimate fills cells no piece covers from the nearest ones, and refuses with no piece', () => {
  const [west] = sources.climate;
  const out = readClimate(fx.u, fx.v, [west]); // the east edge of the window is outside this piece
  assert.ok(out.temp.data.every(Number.isFinite));
  assert.throws(() => readClimate(fx.u, fx.v, []), /no climate pieces/);
});

test('fillPolygon covers exactly the pixels ImageDraw.polygon does, dense and half-pixel snapped ones included', () => {
  assert.ok(fx.polygons.some(({ pts }) => pts.length / 2 >= 300), 'the fixture has dense polygons');
  for (const { pts, mask } of fx.polygons) {
    const xs = Float64Array.from({ length: pts.length / 2 }, (_, i) => pts[2 * i]);
    const ys = Float64Array.from({ length: pts.length / 2 }, (_, i) => pts[2 * i + 1]);
    const got = new Uint8Array(96 * 96);
    fillPolygon(xs, ys, 96, (y, x0, x1) => {
      for (let x = Math.max(x0, 0); x <= Math.min(x1, 95); x++) got[y * 96 + x] = 1;
    });
    assert.deepEqual(Array.from(got), Array.from(mask));
  }
});

test('realLakes matches earth_closeup.real_lakes: masks, levels and ground exactly', () => {
  const before = Float32Array.from(elevIn.data);
  const out = realLakes(elevIn, fx.u, fx.v, fx.unitsPerM, sources.lakes);
  assert.deepEqual(Array.from(elevIn.data), Array.from(before), 'input left alone');
  assert.ok(out.elev.data instanceof Float32Array && out.mask.data instanceof Uint8Array && out.level.data instanceof Float32Array);
  assert.deepEqual([out.elev.ny, out.elev.nx, out.mask.ny, out.level.nx], [n, n, n, n]);

  let lake = 0;
  for (let i = 0; i < out.mask.data.length; i++) {
    lake += fx.lakeMask[i];
    assert.equal(out.mask.data[i], fx.lakeMask[i], `mask ${i}`);
    assert.equal(out.level.data[i], fx.lakeLevel[i], `level ${i}`);
    assert.ok(Math.abs(out.elev.data[i] - fx.lakeElev[i]) <= 1e-3, `elev ${i}: ${out.elev.data[i]} vs ${fx.lakeElev[i]}`);
  }
  assert.ok(lake > 1000, `only ${lake} lake pixels: the fixture should have lakes`);
  // Islands are not lake: the ring inside the first shore is land
  assert.equal(out.mask.data[45 * n + 40], 0);
  assert.equal(out.mask.data[45 * n + 25], 1);
});

test('realLakes with no lake in the window returns the ground untouched', () => {
  const far = Float64Array.from(fx.u, (x) => x + 0.25);
  const out = realLakes(elevIn, far, fx.v, fx.unitsPerM, sources.lakes);
  assert.ok(out.mask.data.every((m) => m === 0));
  assert.deepEqual(Array.from(out.elev.data), Array.from(elevIn.data));
});

test('enteringRivers finds the one river that arrives, as earth_closeup.entering_rivers does', () => {
  assert.equal(RIVER_MIN_CMS, 8);
  const got = enteringRivers(elevIn, fx.u, fx.v, fx.realMPerUnit, sources.rivers);
  // Five reaches: R0 -> R1 arrive from the west (found once, on R1); R2 starts inside; R3 is
  // under 8 m3/s; R4 arrives from the north but runs out to the sea before it is 48 px in
  assert.equal(fx.arriving.length, 1);
  assert.equal(got.length, 1);
  const [a, b] = [got[0], fx.arriving[0]];
  assert.ok(Math.abs(a.r - b.r) <= 1 / 127 && Math.abs(a.c - b.c) <= 1 / 127, `${a.r},${a.c} vs ${b.r},${b.c}`);
  assert.ok(Math.abs(a.q - b.q) <= 1e-6 * b.q);
  assert.equal(a.cms, 25);
  assert.equal(b.cms, 25);
});

test('enteringRivers stops at a reach that is not loaded', () => {
  const lonely = { ...sources.rivers, indexOfReach: (id) => (id === 0 ? 0 : -1) };
  assert.deepEqual(enteringRivers(elevIn, fx.u, fx.v, fx.realMPerUnit, lonely), []);
});

test('geo: the window\'s Mercator and degree arithmetic is Python\'s, operation for operation', () => {
  // earth_grid.lonlat_to_merc's ((lon + 180) / 360) % 1.0, from Python: ((x % 1) + 1) % 1 rounds
  // Grand Canyon's u an ulp off, and Baikal's the other way
  assert.equal(pyMod1((-112.10 + 180) / 360), 0.18861111111111112);
  assert.equal(pyMod1((107.40 + 180) / 360), 0.7983333333333332);
  assert.equal(pyMod1(-0.25), 0.75);
  // earth_closeup._lonlat's latitude is det_math.merc_lat (values from Python), not the C library's
  // atan(sinh(...)): that gives 58.1503756695596 for the first, and V8's Math functions disagree with it
  for (const [v, lat] of [[0.3004, 58.15037566955961], [0.3008, 58.074306918179936], [0.3013, 57.978992529106904]]) {
    assert.equal(mercToLonLat(0.5, v)[1], lat, `v ${v}`);
  }
});
