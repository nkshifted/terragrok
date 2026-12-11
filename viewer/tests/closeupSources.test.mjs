import assert from 'node:assert/strict';
import { test } from 'node:test';

import { enteringRivers, RIVER_MIN_CMS } from '../src/closeupBake/arriving.js';
import { readClimate } from '../src/closeupBake/climate.js';
import { fillPolygon, realLakes } from '../src/closeupBake/lakes.js';
import { loadPieces } from '../src/closeupBake/pieces.js';
import { loadFixture } from './closeupFixtures.mjs';

// Written by experiments/closeup_fixtures.py (section sources): a 128 x 128 window over synthetic
// lakes, rivers and climate, cut into pieces, and what earth_closeup makes of them
const fx = loadFixture('sources');
const n = fx.n;
const elevIn = { data: fx.elevIn, ny: n, nx: n };

const served = {
  'h.lakes.bin': fx.pieces.lakes, 'h.rivers.bin': fx.pieces.rivers,
  'c0.climate.bin': fx.pieces.climate0, 'c1.climate.bin': fx.pieces.climate1,
};
const get = async (path) => {
  const a = served[path];
  return a ? a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength) : null;
};
const sources = await loadPieces({ climate: ['c0', 'c1'], hydro: ['h'] }, get);

test('readClimate matches earth_closeup.read_climate within 1e-3, across two pieces', () => {
  assert.equal(sources.climate.length, 2);
  const out = readClimate(fx.u, fx.v, sources.climate);
  for (const key of ['temp', 'precip', 'season']) {
    const g = out[key];
    assert.ok(g.data instanceof Float32Array);
    assert.deepEqual([g.ny, g.nx], [n, n]);
    let worst = 0;
    for (let i = 0; i < g.data.length; i++) worst = Math.max(worst, Math.abs(g.data[i] - fx.climate[key][i]));
    assert.ok(worst <= 1e-3, `${key} differs by ${worst}`);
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

test('fillPolygon covers the pixels ImageDraw.polygon does', () => {
  for (const { pts, mask } of fx.polygons) {
    const xs = Float64Array.from({ length: pts.length / 2 }, (_, i) => pts[2 * i]);
    const ys = Float64Array.from({ length: pts.length / 2 }, (_, i) => pts[2 * i + 1]);
    const got = new Uint8Array(64 * 64);
    fillPolygon(xs, ys, 64, (y, x0, x1) => {
      for (let x = Math.max(x0, 0); x <= Math.min(x1, 63); x++) got[y * 64 + x] = 1;
    });
    assert.deepEqual(Array.from(got), Array.from(mask));
  }
});

test('realLakes matches earth_closeup.real_lakes: masks within 0.5 %, levels and ground where they agree', () => {
  const before = Float32Array.from(elevIn.data);
  const out = realLakes(elevIn, fx.u, fx.v, fx.unitsPerM, sources.lakes);
  assert.deepEqual(Array.from(elevIn.data), Array.from(before), 'input left alone');
  assert.ok(out.elev.data instanceof Float32Array && out.mask.data instanceof Uint8Array && out.level.data instanceof Float32Array);
  assert.deepEqual([out.elev.ny, out.elev.nx, out.mask.ny, out.level.nx], [n, n, n, n]);

  const wrong = new Uint8Array(n * n);
  let lake = 0, differ = 0;
  for (let i = 0; i < wrong.length; i++) {
    lake += fx.lakeMask[i];
    if (out.mask.data[i] !== fx.lakeMask[i]) { wrong[i] = 1; differ++; }
  }
  assert.ok(lake > 1000, `only ${lake} lake pixels: the fixture should have lakes`);
  assert.ok(differ <= 0.005 * n * n, `${differ} mask pixels differ`);

  // Distances to the shore shift near a differing pixel: compare ground and level away from them
  const near = (i) => {
    const y = Math.floor(i / n), x = i % n;
    for (let dy = -8; dy <= 8; dy++) for (let dx = -8; dx <= 8; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < n && xx >= 0 && xx < n && wrong[yy * n + xx]) return true;
    }
    return false;
  };
  let compared = 0;
  for (let i = 0; i < wrong.length; i++) {
    if (near(i)) continue;
    compared++;
    assert.equal(out.level.data[i], fx.lakeLevel[i], `level ${i}`);
    assert.ok(Math.abs(out.elev.data[i] - fx.lakeElev[i]) <= 1e-3, `elev ${i}: ${out.elev.data[i]} vs ${fx.lakeElev[i]}`);
  }
  assert.ok(compared > n * n * 0.9);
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
