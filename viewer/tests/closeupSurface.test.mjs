import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as C from '../src/closeupBake/constants.js';
import {
  curvatureAo, dryLandlockedBasins, findLandmarks, packClimate, packHeights, packPlanes,
} from '../src/closeupBake/finish.js';
import { zoom1 } from '../src/closeupBake/ndimage.js';
import { biomeHydrologyProfile, meanFloat32, biomeSurfaceRefinement, relaxAngleOfRepose } from '../src/closeupBake/surface.js';
import { decodeHeights, decodePlanes, gunzip } from '../src/tilePack.js';
import { loadFixture } from './closeupFixtures.mjs';

// Written by experiments/closeup_fixtures.py (sections surface and constants)
const fx = loadFixture('surface');
const consts = loadFixture('constants');

const grid = (a) => ({ data: a, ny: a.shape[0], nx: a.shape[1] });
const maxAbsDiff = (a, b) => {
  const x = a.data ?? a, y = b.data ?? b;
  assert.equal(x.length, y.length, 'length');
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - y[i]));
  return m;
};
const same = (a, b) => assert.deepEqual(Array.from(a.data ?? a), Array.from(b.data ?? b));

test('constants.js is what closeup_fixtures.py wrote to constants.json', () => {
  for (const [k, v] of Object.entries(consts)) assert.deepEqual(C[k], v, k);
  assert.equal(Object.keys(C).length, Object.keys(consts).length);
});

test('relaxAngleOfRepose matches _relax_angle_of_repose, and leaves a gentle field alone', () => {
  const r = fx.relax;
  const out = relaxAngleOfRepose(grid(r.in), r.cellSizeM, C.MAX_SLOPE_DEG, r.iterations);
  assert.ok(maxAbsDiff(out, r.out) <= 1e-3);
  assert.ok(maxAbsDiff(r.in, r.out) > 1, 'the fixture really relaxes');
  const gentle = relaxAngleOfRepose(grid(r.gentleIn), r.cellSizeM, C.MAX_SLOPE_DEG, r.iterations);
  same(gentle, r.gentleOut);
});

test('biomeSurfaceRefinement matches _apply_biome_surface_refinement for nx > 1024', () => {
  const r = fx.refine;
  const grow = (seed) => zoom1(grid(seed), r.size / 64, 'nearest');
  const elev = grow(r.seedElev);
  const out = biomeSurfaceRefinement(elev, grow(r.seedTemp), grow(r.seedPrecip), r.worldSpanM, r.seed);
  assert.equal(out.nx, r.size);
  const s = r.stride, sampled = new Float32Array(r.strided.length);
  const m = r.strided.shape[0];
  for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) sampled[i * m + j] = out.data[i * s * r.size + j * s];
  assert.ok(maxAbsDiff(sampled, r.strided) <= 1e-3, `strided ${maxAbsDiff(sampled, r.strided)}`);
  const crop = new Float32Array(64 * 64);
  for (let i = 0; i < 64; i++) for (let j = 0; j < 64; j++) crop[i * 64 + j] = out.data[(r.cropAt + i) * r.size + 800 + j];
  assert.ok(maxAbsDiff(crop, r.crop) <= 1e-3, `crop ${maxAbsDiff(crop, r.crop)}`);
  assert.ok(r.maxChange > 1, 'the fixture really refines');
});

test('biomeSurfaceRefinement refuses nx <= 1024 unless allowSmall, which skips the micro detail', () => {
  const e = { data: new Float32Array(64 * 64).fill(50), ny: 64, nx: 64 };
  const t = { data: new Float32Array(64 * 64).fill(8), ny: 64, nx: 64 };
  const p = { data: new Float32Array(64 * 64).fill(900), ny: 64, nx: 64 };
  assert.throws(() => biomeSurfaceRefinement(e, t, p, 300, 2026), /1024/);
  const out = biomeSurfaceRefinement(e, t, p, 300, 2026, { allowSmall: true });
  same(out, e); // temperate and wet: no dunes, no ice
});

test('biomeHydrologyProfile matches compute_biome_hydrology_profile for every biome', () => {
  const elev = grid(fx.hydrology.elev);
  const seen = new Set();
  for (const c of fx.hydrology.cases) {
    const got = biomeHydrologyProfile(elev, grid(c.temp), grid(c.precip), c.resScale);
    const want = c.scalars;
    seen.add(want.biome);
    assert.equal(got.biome, want.biome);
    for (const k of ['max_lakes', 'max_spring_rivers', 'min_lake_cells']) assert.equal(got[k], want[k], k);
    for (const k of ['mean_t', 'mean_p', 'wetness', 'min_lake_runoff']) assert.ok(Math.abs(got[k] - want[k]) <= 1e-3, k);
    assert.deepEqual(Object.keys(got).sort(), [...Object.keys(want), 'runoff_map', 'abs_moist'].sort());
    assert.ok(maxAbsDiff(got.runoff_map, c.runoff) <= 1e-3);
    assert.ok(maxAbsDiff(got.abs_moist, c.absMoist) <= 1e-3);
  }
  assert.ok(seen.size >= 6, [...seen].join());
});

test('dryLandlockedBasins matches dry_landlocked_basins', () => {
  for (const c of fx.basins) {
    const got = dryLandlockedBasins(grid(c.elev), c.lake ? grid(c.lake) : null);
    assert.ok(maxAbsDiff(got.elev, c.outElev) <= 1e-3);
    same(got.salt, c.salt);
  }
  assert.ok(fx.basins[0].salt.some((v) => v), 'the fixture has salt');
});

test('curvatureAo matches compute_curvature_ao', () => {
  const out = curvatureAo(grid(fx.curvature.elev));
  assert.ok(out.data instanceof Uint8Array);
  same(out, fx.curvature.out);
});

test('packClimate matches chart.pack_climate exactly, zoomed or not, with ice or without', () => {
  const c = fx.packClimate;
  assert.deepEqual([C.CLIMATE_TEMP_RANGE, C.CLIMATE_PRECIP_RANGE, C.CLIMATE_SEASON_MAX], c.ranges);
  const [t, p, s, ice, cover] = [c.temp, c.precip, c.season, c.ice, c.cover].map(grid);
  same(packClimate(t, p, s, 64, ice, cover), c.zoomed);
  same(packClimate(t, p, s, 64), c.zoomedBare);
  const crop = (g) => {
    const d = new Float32Array(64 * 64);
    for (let y = 0; y < 64; y++) d.set(g.data.subarray(y * g.nx, y * g.nx + 64), y * 64);
    return { data: d, ny: 64, nx: 64 };
  };
  same(packClimate(crop(t), crop(p), crop(s), 64, crop(ice), crop(cover)), c.same);
});

test('findLandmarks matches find_landmarks at its own four decimals', () => {
  for (const c of fx.landmarks) {
    const got = findLandmarks(grid(c.elev), grid(c.rivers), grid(c.lakeMask), c.lakes, c.riverData, c.worldSpanM);
    assert.deepEqual(Object.keys(got), Object.keys(c.marks));
    for (const k of Object.keys(c.marks)) {
      for (let j = 0; j < 2; j++) assert.ok(Math.abs(got[k][j] - c.marks[k][j]) < 1e-9, `${k}[${j}]: ${got[k][j]} vs ${c.marks[k][j]}`);
    }
  }
});

test('packHeights is byte-for-byte what tile_pack.pack_heights wrote, and decodeHeights reads it back', async () => {
  const h = grid(fx.packing.heights);
  for (const p of fx.packing.packs) {
    const packed = await packHeights(h, p.offset, p.step);
    const raw = await gunzip(packed);
    same(raw, p.raw);
    const back = decodeHeights(raw, 64, p.offset, p.step);
    for (let i = 0; i < back.length; i++) assert.equal(back[i], Math.fround(p.quantised[i] * p.step + p.offset), `sample ${i}`);
  }
});

test('packPlanes is byte-for-byte what tile_pack.pack_planes wrote, and decodePlanes reads it back', async () => {
  const a = fx.packing.planes;
  const raw = await gunzip(await packPlanes(a, 64, 4));
  same(raw, fx.packing.planesRaw);
  same(decodePlanes(raw, 64, 4), a);
});

test('meanFloat32 is np.mean of a float32 array (pairwise float32 sums), not a double sum', () => {
  const m = fx.mean32;
  let differs = 0;
  m.lengths.forEach((k, i) => {
    const part = m.values.subarray(0, k);
    assert.equal(meanFloat32(part), m.means[i], `length ${k}`);
    let naive = 0;
    for (const v of part) naive += v;
    if (Math.fround(naive / k) !== m.means[i]) differs++;
  });
  assert.ok(differs > 0, 'the fixture tells the two sums apart');
});
