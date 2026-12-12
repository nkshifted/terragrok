import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  binaryDilation, binaryOpening, distanceTransformEdt, gaussianFilter, label, laplace, mapCoordinates1, zoom1,
} from '../src/closeupBake/ndimage.js';
import { loadFixture } from './closeupFixtures.mjs';

// Written by experiments/closeup_fixtures.py (section ndimage): scipy.ndimage results
const fx = loadFixture('ndimage');
const [NY, NX] = fx.field.shape;
const field = { data: fx.field, ny: NY, nx: NX };
const mask = { data: fx.mask, ny: NY, nx: NX };

const maxAbsDiff = (a, b) => {
  assert.equal(a.length, b.length, 'length');
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};

// To the bit, not within a tolerance: an ulp here moved the Terrarium mosaic's blur, and with it
// every height and river of a real close-up (Task 8's comparison). scipy stores the first pass in
// float32 and sums each pair of taps, (before + after) * weight, outermost first.
test('gaussianFilter defaults to scipy\'s default mode, reflect, and agrees to the bit', () => {
  for (const sigma of [1.0, 3.5]) {
    const g = gaussianFilter(field, sigma);
    assert.equal(maxAbsDiff(g.data, fx[sigma === 1.0 ? 'gaussian1Reflect' : 'gaussian35Reflect']), 0, `sigma ${sigma}`);
  }
  const wide = gaussianFilter(field, 12, 'reflect'); // sigma wider than the grid: reflects more than once
  assert.equal(maxAbsDiff(wide.data, fx.gaussian12Reflect), 0, 'sigma 12');
});

test('gaussianFilter matches scipy (nearest, truncate 4)', () => {
  for (const [sigma, want] of [[1.0, fx.gaussian1], [3.5, fx.gaussian35]]) {
    const g = gaussianFilter(field, sigma, 'nearest');
    assert.ok(g.data instanceof Float32Array);
    assert.deepEqual([g.ny, g.nx], [NY, NX]);
    assert.equal(maxAbsDiff(g.data, want), 0, `sigma ${sigma}`);
  }
});

test('mapCoordinates1 matches scipy (order 1, nearest), points inside and outside', () => {
  const g = mapCoordinates1(field, Float64Array.from(fx.mapRows), Float64Array.from(fx.mapCols), 1, fx.mapRows.length);
  assert.deepEqual([g.ny, g.nx], [1, fx.mapRows.length]);
  assert.ok(maxAbsDiff(g.data, fx.mapped) <= 1e-4);
});

test('zoom1 matches scipy output size and sampling (nearest)', () => {
  for (const [factor, want] of [[0.5, fx.zoomHalf], [2.3, fx.zoom23]]) {
    const g = zoom1(field, factor, 'nearest');
    assert.deepEqual([g.ny, g.nx], want.shape, `size at ${factor}`);
    assert.ok(maxAbsDiff(g.data, want) <= 1e-4, `factor ${factor}`);
  }
});

test('zoom1 defaults to scipy constant mode, including the zeroed last row', () => {
  const half = zoom1(field, 0.5);
  assert.deepEqual([half.ny, half.nx], fx.zoomHalfDefault.shape);
  assert.ok(maxAbsDiff(half.data, fx.zoomHalfDefault) <= 1e-4);
  assert.ok(half.data.subarray(23 * half.nx).every((v) => v === 0), 'last row is zero, as scipy');
  const cases = [
    [fx.zoomBig, 32 / 68, fx.zoomBigDown],
    [fx.zoomSmall, 68 / 32, fx.zoomSmallUp],
  ];
  for (const [src, factor, want] of cases) {
    const g = zoom1({ data: src, ny: src.shape[0], nx: src.shape[1] }, factor);
    assert.deepEqual([g.ny, g.nx], want.shape, `size at ${factor}`);
    assert.ok(maxAbsDiff(g.data, want) <= 1e-4, `factor ${factor}`);
  }
});

test('distanceTransformEdt matches scipy distances and unique nearest indices', () => {
  const { dist, nearestRow, nearestCol } = distanceTransformEdt(mask, { indices: true });
  // float64 as scipy's: real_lakes subtracts 0.35 x this from a lake's level, and a float32
  // distance moved the rounding of 296 lake-bed pixels at Crater Lake
  assert.ok(dist.data instanceof Float64Array);
  assert.equal(maxAbsDiff(dist.data, fx.edt64), 0);
  // A nearest background pixel is unique when no other is as close: there the index must equal scipy's
  const zeros = [];
  for (let i = 0; i < NY * NX; i++) if (!fx.mask[i]) zeros.push([Math.floor(i / NX), i % NX]);
  let unique = 0;
  for (let i = 0; i < NY * NX; i++) {
    if (!fx.mask[i]) continue;
    const r = Math.floor(i / NX), c = i % NX;
    const d2 = fx.edt[i] * fx.edt[i];
    // The fixture distance is float32: count ties within its rounding
    const near = zeros.filter(([zr, zc]) => Math.abs((zr - r) ** 2 + (zc - c) ** 2 - d2) < 1e-3).length;
    assert.ok(Math.abs(Math.hypot(r - nearestRow[i], c - nearestCol[i]) - fx.edt[i]) <= 1e-4, `index ${i}`);
    assert.equal(fx.mask[nearestRow[i] * NX + nearestCol[i]], 0, 'nearest is background');
    if (near === 1) {
      unique++;
      assert.equal(nearestRow[i], fx.edtRow[i], `row at ${i}`);
      assert.equal(nearestCol[i], fx.edtCol[i], `col at ${i}`);
    }
  }
  assert.ok(unique > 100, 'enough unique pixels to be a real check');
  assert.equal(distanceTransformEdt(mask, {}).nearestRow, undefined);
});

test('label matches scipy as a partition (4-connectivity)', () => {
  const { labels, count } = label(mask);
  assert.equal(count, fx.labelCount);
  const forward = new Map(), back = new Map();
  for (let i = 0; i < labels.length; i++) {
    const a = labels[i], b = fx.label[i];
    if (!forward.has(a)) forward.set(a, b);
    if (!back.has(b)) back.set(b, a);
    assert.equal(forward.get(a), b, `pixel ${i}`);
    assert.equal(back.get(b), a, `pixel ${i}`);
  }
});

test('binaryDilation and binaryOpening match scipy for cross and full 3x3', () => {
  const same = (a, b) => assert.deepEqual(Array.from(a), Array.from(b));
  same(binaryDilation(mask, false).data, fx.dilateCross);
  same(binaryDilation(mask, true).data, fx.dilateFull);
  same(binaryOpening(mask, false).data, fx.openCross);
  same(binaryOpening(mask, true).data, fx.openFull);
});

test('laplace matches scipy (reflect)', () => {
  const g = laplace(field);
  assert.ok(g.data instanceof Float32Array);
  assert.ok(maxAbsDiff(g.data, fx.laplace) <= 1e-4);
});
