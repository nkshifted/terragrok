// viewer/tests/frameMeter.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFrameMeter } from '../src/frameMeter.js';

test('reports the median and the 95th percentile once, after the time is up', () => {
  let t = 0;
  const meter = createFrameMeter({ seconds: 1, now: () => t });
  // The slow frames come first: the report is made at 1000 ms, before the last of the 1150
  const gaps = [...Array(5).fill(40), ...Array(95).fill(10)];
  let report = null;
  meter.tick();
  for (const g of gaps) { t += g; report ??= meter.tick(); }
  assert.equal(report.medianMs, 10);
  assert.equal(report.p95Ms, 40);
  t += 10;
  assert.equal(meter.tick(), null);
});
