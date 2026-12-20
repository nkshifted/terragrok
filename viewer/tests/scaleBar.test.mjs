import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDistance, groundMetresPerUnit, niceScale } from '../src/scaleBar.js';

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} != ${b}`);

test('an Earth close-up is its km across 4800 world units, at any latitude', () => {
  const meta = { worldSpan: 4800, closeup: { km: 45, latDeg: 60 } };
  near(groundMetresPerUnit(meta, 60), 9.375);
  near(groundMetresPerUnit(meta, 0), 9.375);
  near(groundMetresPerUnit({ worldSpan: 4800, closeup: { km: 140 } }, 46.5), 140000 / 4800);
});

test('an Earth map tile is a Mercator 80th of the equator, shrinking with latitude', () => {
  const meta = { worldSpan: 4800, earth: { gi: 40, gj: 30 } };
  near(groundMetresPerUnit(meta, 0), 40075017 / (80 * 4800));
  near(groundMetresPerUnit(meta, 60), (40075017 / (80 * 4800)) * 0.5, 1e-12);
});

test('a generated world is drawn in world metres', () => {
  assert.equal(groundMetresPerUnit({ worldSpan: 4800 }, 0), 1);
  assert.equal(groundMetresPerUnit({ worldSpan: 2600 }, null), 1);
  assert.equal(groundMetresPerUnit(null, 0), 1);
});

test('the bar is the longest 1, 2 or 5 step that fits', () => {
  assert.deepEqual(niceScale(10, 120), { metres: 1000, px: 100, label: '1 km' });
  assert.deepEqual(niceScale(1, 120), { metres: 100, px: 100, label: '100 m' });
  assert.deepEqual(niceScale(0.4, 120), { metres: 20, px: 50, label: '20 m' });
  const s = niceScale(37, 120); // 120 px is 4.44 km: 2 km fits, 5 km does not
  assert.equal(s.metres, 2000);
  near(s.px, 2000 / 37);
  assert.equal(niceScale(400, 120).label, '20 km');
});

test('the bar is at least a third of its room, so it never shrinks to a stub', () => {
  for (let mpp = 0.01; mpp < 5000; mpp *= 1.37) {
    const s = niceScale(mpp, 120);
    assert.ok(s.px <= 120 + 1e-9 && s.px >= 40, `${mpp} m/px gave ${s.px} px`);
  }
});

test('no bar for a scale that cannot be measured', () => {
  assert.equal(niceScale(0, 120), null);
  assert.equal(niceScale(Infinity, 120), null);
  assert.equal(niceScale(NaN, 120), null);
});

test('distances read in metres below a kilometre and kilometres above', () => {
  assert.equal(formatDistance(1), '1 m');
  assert.equal(formatDistance(500), '500 m');
  assert.equal(formatDistance(1000), '1 km');
  assert.equal(formatDistance(20000), '20 km');
  assert.equal(formatDistance(0.5), '0.5 m');
});
