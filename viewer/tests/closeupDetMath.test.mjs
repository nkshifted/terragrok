import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { atan, ceilLog2, cos, exp, expm1, frexp, log, mercLat, mercV } from '../src/closeupBake/detMath.js';
import { seaV } from '../src/closeupBake/dateline.js';

// The bits experiments/det_math.py gives for the same inputs (tests/test_det_math.py pins them
// on the Python side): the close-up's window and row latitudes must not depend on the platform's
// transcendentals, so both ports have to agree exactly, not within a tolerance.
const pinned = JSON.parse(readFileSync(new URL('./fixtures/closeup/det_math.json', import.meta.url), 'utf8'));

/** Python's float.hex -> the double. */
function fromHex(h) {
  const m = /^(-?)0x([01])\.([0-9a-f]+)p([+-]\d+)$/.exec(h);
  if (!m) throw new Error(`not a float.hex: ${h}`);
  const mant = BigInt(`0x${m[2]}${m[3]}`);
  const x = Number(mant) * 2 ** (Number(m[4]) - 4 * m[3].length);
  return m[1] ? -x : x;
}

const fns = { cos, log, exp, expm1, atan, merc_lat: mercLat, merc_v: mercV };

test('detMath: every pinned input gives det_math.py\'s exact bits', () => {
  assert.deepEqual(Object.keys(pinned).sort(), Object.keys(fns).sort());
  for (const [name, rows] of Object.entries(pinned)) {
    for (const [x, y] of rows) assert.ok(Object.is(fns[name](fromHex(x)), fromHex(y)), `${name}(${x}) should be ${y}, got ${fns[name](fromHex(x))}`);
  }
});

test('detMath: within a few ulps of V8\'s own functions', () => {
  const ulp = (x) => Math.max(Math.abs(x) * 2 ** -52, Number.MIN_VALUE);
  for (let i = 0; i <= 1000; i++) {
    const x = -1.6 + (3.2 * i) / 1000, t = -1 + (2 * i) / 1000, y = Math.exp(-40 + (80 * i) / 1000);
    assert.ok(Math.abs(cos(x) - Math.cos(x)) <= 4 * ulp(Math.cos(x)), `cos ${x}`);
    assert.ok(Math.abs(atan(t) - Math.atan(t)) <= 4 * ulp(Math.atan(t)), `atan ${t}`);
    assert.ok(Math.abs(log(y) - Math.log(y)) <= 4 * ulp(Math.log(y)), `log ${y}`);
  }
});

test('detMath: ceilLog2 is exact at and between powers of two', () => {
  assert.deepEqual([1, 2, 2.0000000000000004, 3, 4, 0.5, 0.75, 1e-3, 2 ** 20].map(ceilLog2), [0, 1, 2, 2, 2, -1, 0, -9, 20]);
});

test('detMath: frexp gives [x, 0] for 0, NaN and infinities, and keeps the sign, as np.frexp', () => {
  assert.deepEqual(frexp(0), [0, 0]);
  assert.ok(Object.is(frexp(-0)[0], -0));
  assert.deepEqual(frexp(Infinity), [Infinity, 0]);
  assert.deepEqual(frexp(-Infinity), [-Infinity, 0]);
  assert.ok(Number.isNaN(frexp(NaN)[0]) && frexp(NaN)[1] === 0);
  assert.deepEqual(frexp(-3), [-0.75, 2]);
  assert.deepEqual(frexp(5e-324), [0.5, -1073]);
});

test('seaV: the zoom-6 sea rows are earth_dateline.sea_v(det=True), not the map tiles\' numpy rows', () => {
  // From Python: sea_v(lats, det=True). The tiles' sea_v(lats) differs at -89, -60.5, 66.57 and 78.2
  // (1.000000000006228, 0.7123993798677073, 0.24960407729854345, 0.13876104964650554).
  const lats = [-89.0, -60.5, 0.0, 1e-7, 59.85, 66.57, 78.2, 85.0511287798066];
  const det = [1.0000000000062277, 0.7123993798677072, 0.5, 0.49999999972222225, 0.2912310914582894, 0.24960407729854334, 0.13876104964650565, -1.1102230246251565e-16];
  assert.deepEqual(lats.map(seaV), det);
});
