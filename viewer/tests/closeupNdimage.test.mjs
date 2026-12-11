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

test('gaussianFilter matches scipy (nearest, truncate 4)', () => {
  for (const [sigma, want] of [[1.0, fx.gaussian1], [3.5, fx.gaussian35]]) {
    const g = gaussianFilter(field, sigma);
    assert.ok(g.data instanceof Float32Array);
    assert.deepEqual([g.ny, g.nx], [NY, NX]);
    assert.ok(maxAbsDiff(g.data, want) <= 1e-4, `sigma ${sigma}`);
  }
});

test('mapCoordinates1 matches scipy (order 1, nearest), points inside and outside', () => {
  const g = mapCoordinates1(field, Float64Array.from(fx.mapRows), Float64Array.from(fx.mapCols), 1, fx.mapRows.length);
  assert.deepEqual([g.ny, g.nx], [1, fx.mapRows.length]);
  assert.ok(maxAbsDiff(g.data, fx.mapped) <= 1e-4);
});

test('zoom1 matches scipy output size and sampling', () => {
  for (const [factor, want] of [[0.5, fx.zoomHalf], [2.3, fx.zoom23]]) {
    const g = zoom1(field, factor);
    assert.deepEqual([g.ny, g.nx], want.shape, `size at ${factor}`);
    assert.ok(maxAbsDiff(g.data, want) <= 1e-4, `factor ${factor}`);
  }
});

test('distanceTransformEdt matches scipy distances and unique nearest indices', () => {
  const { dist, nearestRow, nearestCol } = distanceTransformEdt(mask, { indices: true });
  assert.ok(maxAbsDiff(dist.data, fx.edt) <= 1e-4);
  // Where several background pixels tie, either index is right: check the distance they give
  let checked = 0;
  for (let i = 0; i < NY * NX; i++) {
    if (!fx.mask[i]) continue;
    const r = Math.floor(i / NX), c = i % NX;
    assert.ok(Math.abs(Math.hypot(r - nearestRow[i], c - nearestCol[i]) - fx.edt[i]) <= 1e-4, `index ${i}`);
    assert.equal(fx.mask[nearestRow[i] * NX + nearestCol[i]], 0, 'nearest is background');
    // scipy's index is unique when no other background pixel is as close: compare then
    if (nearestRow[i] === fx.edtRow[i] && nearestCol[i] === fx.edtCol[i]) checked++;
  }
  assert.ok(checked > 0.8 * fx.mask.reduce((s, v) => s + v, 0), 'most indices equal scipy');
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
