import assert from 'node:assert/strict';
import { test } from 'node:test';

import { flowAccumulation, priorityFlood } from '../src/closeupBake/flood.js';
import { solveHydrologyMultires, solvePhysicalHydrology, zoom0 } from '../src/closeupBake/hydrology.js';
import { zoom1 } from '../src/closeupBake/ndimage.js';
import { loadFixture } from './closeupFixtures.mjs';

// Written by experiments/closeup_fixtures.py (section hydrology)
const fx = loadFixture('hydrology');
const mfx = loadFixture('hydrology_multires');

const grid = (a) => ({ data: a, ny: a.shape[0], nx: a.shape[1] });
const n = fx.n;

/** The router's input as solve_physical_hydrology builds it: ocean at 0, everything shifted to >= 1. */
function routerInput(elev) {
  // Ocean: cells <= 0 8-connected to the border (as in hydrology.js, recomputed here independently)
  const N = n * n, ocean = new Uint8Array(N), stack = [];
  for (let i = 0; i < N; i++) {
    const r = (i / n) | 0, c = i % n;
    if ((r === 0 || c === 0 || r === n - 1 || c === n - 1) && elev[i] <= 0) { ocean[i] = 1; stack.push(i); }
  }
  while (stack.length) {
    const i = stack.pop(), r = (i / n) | 0, c = i % n;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const rr = r + dr, cc = c + dc;
      if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
      const j = rr * n + cc;
      if (!ocean[j] && elev[j] <= 0) { ocean[j] = 1; stack.push(j); }
    }
  }
  const z = new Float64Array(N);
  let lo = Infinity;
  for (let i = 0; i < N; i++) { z[i] = ocean[i] ? 0 : elev[i]; lo = Math.min(lo, z[i]); }
  const shift = Math.max(0, -lo) + 1;
  for (let i = 0; i < N; i++) z[i] += shift;
  const boundary = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const r = (i / n) | 0, c = i % n;
    boundary[i] = ocean[i] || r === 0 || c === 0 || r === n - 1 || c === n - 1 ? 1 : 0;
  }
  return { z: { data: z, ny: n, nx: n }, boundary, ocean, shift };
}

const iou = (a, b) => {
  let inter = 0, uni = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] > 0, y = b[i] > 0;
    if (x && y) inter++;
    if (x || y) uni++;
  }
  return uni === 0 ? 1 : inter / uni;
};
const meanAbs = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
};
const toPx = (w, size, span) => (w / span + 0.5) * (size - 1);

/**
 * Beyond the brief's thresholds: the port reproduces the Python exactly, so pin that too. Lakes and
 * rivers deep-equal (every field, through a JSON round trip, so -0 and 0 count as the same), masks
 * byte-equal, carved heights bit-equal.
 */
function assertExact(got, want, label) {
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(got.lakes), plain(want.lakes), `${label}: lakes`);
  assert.deepEqual(plain(got.rivers), plain(want.rivers), `${label}: rivers`);
  assert.ok(Buffer.from(got.riverU8.data).equals(Buffer.from(want.riverU8)), `${label}: river mask bytes`);
  assert.ok(Buffer.from(got.lakeU8.data).equals(Buffer.from(want.lakeU8)), `${label}: lake mask bytes`);
  assert.ok(Buffer.from(got.carved.data.buffer).equals(Buffer.from(want.carved.buffer)), `${label}: carved bits`);
}

/** Lakes and rivers agree in count, and each river's ends are within 2 px of the Python one's. */
function assertFeatures(got, want, size, span, label) {
  assert.equal(got.lakes.length, want.lakes.length, `${label}: lake count`);
  assert.equal(got.rivers.length, want.rivers.length, `${label}: river count`);
  for (let k = 0; k < want.rivers.length; k++) {
    const g = got.rivers[k], w = want.rivers[k];
    assert.equal(g.source, w.source, `${label}: river ${k} source`);
    assert.equal(g.dest, w.dest, `${label}: river ${k} dest`);
    for (const [gp, wp] of [[g.points[0], w.points[0]], [g.points.at(-1), w.points.at(-1)]]) {
      const d = Math.hypot(toPx(gp[0], size, span) - toPx(wp[0], size, span), toPx(gp[1], size, span) - toPx(wp[1], size, span));
      assert.ok(d <= 2, `${label}: river ${k} endpoint ${d.toFixed(2)} px off`);
    }
  }
}

for (const land of ['valley', 'coast']) {
  const flood = fx.cases.find((c) => c.land === land && c.flood).flood;

  test(`priorityFlood on the ${land}: filled within 1e-4, receivers on >= 99 % of cells`, () => {
    const { z, boundary } = routerInput(fx[land]);
    const got = priorityFlood(z, boundary);
    let worst = 0, same = 0;
    for (let i = 0; i < n * n; i++) {
      worst = Math.max(worst, Math.abs(got.filled.data[i] - flood.filled[i]));
      if (got.receiver[i] === flood.receiver[i]) same++;
    }
    assert.ok(worst <= 1e-4, `filled off by ${worst}`);
    assert.ok(same / (n * n) >= 0.99, `receivers agree on ${(100 * same / (n * n)).toFixed(2)} %`);
    // and exactly: the fill is bit-identical and every receiver the same
    assert.equal(worst, 0, 'filled bit-identical');
    assert.equal(same, n * n, 'every receiver identical');
  });

  test(`flowAccumulation on the ${land} matches the router's discharge`, () => {
    const { z, boundary } = routerInput(fx[land]);
    const { receiver, order } = priorityFlood(z, boundary);
    const cell = fx.worldSpanM / (n - 1);
    const weight = new Float64Array(n * n);
    for (let i = 0; i < n * n; i++) {
      const flux = Math.min(Math.max(fx.runoff[i], 0.001), 4.0);
      weight[i] = boundary[i] ? 0 : flux * cell * cell;
    }
    // The recorded run's inflows, added as solve_physical_hydrology adds them
    const { inflows } = fx.cases.find((c) => c.land === land && c.flood).opts;
    if (inflows.length) {
      let mean = 0;
      for (let i = 0; i < n * n; i++) mean += Math.min(Math.max(fx.runoff[i], 0.001), 4.0);
      mean /= n * n;
      const defaultQ = mean * cell * cell * 0.12 * n * n;
      for (const [r, c, q] of inflows) weight[r * n + c] += ((q ?? defaultQ) / (cell * cell)) * cell * cell;
    }
    const q = flowAccumulation(receiver, order, weight, boundary);
    let worst = 0;
    for (let i = 0; i < n * n; i++) worst = Math.max(worst, Math.abs(q[i] - flood.discharge[i]) / Math.max(1, flood.discharge[i]));
    // Within an ulp or so, not exact: landlab's donor order among equal heights (np.argsort,
    // unstable) and this test's own inflow arithmetic can each move the last bit
    assert.ok(worst <= 1e-12, `discharge off by ${worst} (relative)`);
  });
}

fx.cases.forEach((c, k) => {
  test(`solvePhysicalHydrology case ${k} (${c.land}${c.noRunoff ? ', no runoff map' : ''}${c.opts.lakeSeed ? ', known lakes' : ''}${c.opts.inflows.length ? ', inflows' : ''})`, () => {
    const elev = grid(fx[c.land]);
    let lakeSeed = null;
    if (c.opts.lakeSeed) {
      const mask = new Uint8Array(n * n), level = new Float32Array(n * n);
      for (let i = 0; i < n * n; i++) { mask[i] = fx.seedLabels[i] > 0 ? 1 : 0; level[i] = fx.seedLevels[fx.seedLabels[i]]; }
      lakeSeed = { mask: { data: mask, ny: n, nx: n }, level: { data: level, ny: n, nx: n } };
    }
    const got = solvePhysicalHydrology(elev, fx.worldSpanM, {
      ...c.opts, runoffMap: c.noRunoff ? null : grid(fx.runoff), lakeSeed,
    });
    assertFeatures(got, c, n, fx.worldSpanM, `case ${k}`);
    assert.ok(iou(got.riverU8.data, c.riverU8) >= 0.95, `river IoU ${iou(got.riverU8.data, c.riverU8)}`);
    assert.ok(iou(got.lakeU8.data, c.lakeU8) >= 0.95, `lake IoU ${iou(got.lakeU8.data, c.lakeU8)}`);
    const mad = meanAbs(got.carved.data, c.carved);
    assert.ok(mad < 0.02, `carved mean abs diff ${mad}`);
    assertExact(got, c, `case ${k}`);
  });
});

test('zoom0 matches scipy zoom(order=0)', () => {
  const big = new Uint8Array(256 * 256);
  for (let r = 0; r < 256; r++) for (let c = 0; c < 256; c++) big[r * 256 + c] = fx.seedLabels[(r >> 1) * n + (c >> 1)];
  const got = zoom0({ data: big, ny: 256, nx: 256 }, 0.5);
  assert.deepEqual(Array.from(got.data), Array.from(mfx.cases[0].seedZoomed));
});

mfx.cases.forEach((c, k) => {
  test(`solveHydrologyMultires on the ${c.land} at 256 px, solving at 128`, () => {
    const elev = zoom1(grid(fx[c.land]), 2.0, 'nearest');
    let sum = 0;
    for (const v of elev.data) sum += v;
    assert.ok(Math.abs(sum - c.elevSum) <= 1e-6 * Math.abs(c.elevSum), 'the grown input matches');
    const runoff = zoom1(grid(fx.runoff), 2.0, 'nearest');
    let lakeSeed = null;
    if (c.seeded) {
      const N = 256 * 256, mask = new Uint8Array(N), level = new Float32Array(N);
      for (let r = 0; r < 256; r++) for (let q = 0; q < 256; q++) {
        const l = fx.seedLabels[(r >> 1) * n + (q >> 1)];
        mask[r * 256 + q] = l > 0 ? 1 : 0;
        level[r * 256 + q] = fx.seedLevels[l];
      }
      lakeSeed = { mask: { data: mask, ny: 256, nx: 256 }, level: { data: level, ny: 256, nx: 256 } };
    }
    const got = solveHydrologyMultires({
      elev, worldSpanM: fx.worldSpanM, hydroProf: { ...mfx.profile, runoff_map: runoff }, minLakeDepthM: 0.55,
      lakeSeed, inflowPoints: c.inflowPoints, hydroN: 128,
    });
    assert.equal(got.lakeGridSize, c.lakeGridSize);
    assertFeatures(got, c, 128, fx.worldSpanM, `multires ${c.land}`);
    assert.ok(iou(got.riverU8.data, c.riverU8) >= 0.95, `river IoU ${iou(got.riverU8.data, c.riverU8)}`);
    assert.ok(iou(got.lakeU8.data, c.lakeU8) >= 0.95, `lake IoU ${iou(got.lakeU8.data, c.lakeU8)}`);
    const mad = meanAbs(got.carved.data, c.carved);
    assert.ok(mad < 0.02, `carved mean abs diff ${mad}`);
    assertExact(got, c, `multires ${c.land}`);
  });
});

// Real stream starts in place of invented springs (closeup_fixtures.py, section hydrology)
const sfx = loadFixture('hydrology_starts');

/** fx's known lakes as a lake seed at `size` px (fx's 128 px labels grown by repetition). */
function seedAt(size) {
  const k = size / n, N = size * size, mask = new Uint8Array(N), level = new Float32Array(N);
  for (let r = 0; r < size; r++) for (let q = 0; q < size; q++) {
    const l = fx.seedLabels[Math.floor(r / k) * n + Math.floor(q / k)];
    mask[r * size + q] = l > 0 ? 1 : 0;
    level[r * size + q] = fx.seedLevels[l];
  }
  return { mask: { data: mask, ny: size, nx: size }, level: { data: level, ny: size, nx: size } };
}

test('solvePhysicalHydrology with starts matches Python', () => {
  const c = sfx.single;
  const got = solvePhysicalHydrology(grid(fx[c.land]), fx.worldSpanM, {
    ...c.opts, runoffMap: grid(fx.runoff), lakeSeed: seedAt(n),
  });
  assertFeatures(got, c, n, fx.worldSpanM, 'starts');
  assert.ok(iou(got.riverU8.data, c.riverU8) >= 0.95, `river IoU ${iou(got.riverU8.data, c.riverU8)}`);
  assert.ok(iou(got.lakeU8.data, c.lakeU8) >= 0.95, `lake IoU ${iou(got.lakeU8.data, c.lakeU8)}`);
  assertExact(got, c, 'starts');
  // The start in the lake is skipped; the other is the only spring, and starts where it was put
  const springs = got.rivers.filter((r) => r.source === 'spring');
  assert.equal(springs.length, 1);
  const [sr, sc] = c.opts.starts[1];
  assert.ok(Math.abs(toPx(springs[0].points[0][0], n, fx.worldSpanM) - sc) < 0.01, 'spring starts at its column');
  assert.ok(Math.abs(toPx(springs[0].points[0][1], n, fx.worldSpanM) - sr) < 0.01, 'spring starts at its row');
});

test('a river fed in before a bar turns back, and goes on through where the edge is dammed, as in Python', () => {
  const d = loadFixture('hydrology_dam');
  const flat = { data: new Float32Array(n * n).fill(0.01), ny: n, nx: n };
  const none = { mask: { data: new Uint8Array(n * n), ny: n, nx: n }, level: { data: new Float32Array(n * n), ny: n, nx: n } };
  for (const [name, x] of [['free', 300], ['dammed', -300]]) {
    const run = d.runs[name];
    const got = solvePhysicalHydrology(grid(d.canyon), fx.worldSpanM, {
      maxSpringRivers: 0, maxLakes: 0, runoffMap: flat, inflows: [[64, 117, 5e6]], lakeSeed: none, starts: [], dam: run.dam,
    });
    assert.deepEqual(got.rivers, run.rivers, name);
    assert.deepEqual(Array.from(got.carved.data), Array.from(run.carved), name);
    assert.deepEqual(Array.from(got.riverU8.data), Array.from(run.riverU8), name);
    assert.equal(got.rivers[0].points.at(-1)[0], x, name);
  }
  // As a bake solves it: 256 px in, 128 px solve
  const big = { ny: 2 * n, nx: 2 * n };
  const got = solveHydrologyMultires({
    elev: zoom1(grid(d.canyon), 2.0, 'nearest'), worldSpanM: fx.worldSpanM, minLakeDepthM: 0.55, startPoints: [], hydroN: 128, dam: d.runs.dammed.dam,
    hydroProf: { ...d.profile, runoff_map: { data: new Float32Array(4 * n * n).fill(0.01), ...big }, max_lakes: 0, max_spring_rivers: 0 },
    lakeSeed: { mask: { data: new Uint8Array(4 * n * n), ...big }, level: { data: new Float32Array(4 * n * n), ...big } },
    inflowPoints: [{ r: 64 / 127, c: 117 / 127, q: 5e6 }],
  });
  assert.deepEqual(got.rivers, d.multires.rivers);
  assert.deepEqual(Array.from(got.carved.data), Array.from(d.multires.carved));
  assert.equal(got.rivers[0].points.at(-1)[0], -300);
});

test('the dam spares the sea, and is left off where it would leave the water no way out', () => {
  const flat = { data: new Float32Array(n * n).fill(0.01), ny: n, nx: n };
  const none = { mask: { data: new Uint8Array(n * n), ny: n, nx: n }, level: { data: new Float32Array(n * n), ny: n, nx: n } };
  const run = (height, dam) => solvePhysicalHydrology({ data: Float32Array.from({ length: n * n }, (_, k) => height(k % n)), ny: n, nx: n }, fx.worldSpanM, {
    maxSpringRivers: 0, maxLakes: 0, runoffMap: flat, inflows: [[64, 90, 5e6]], lakeSeed: none, starts: [], dam,
  }).rivers;
  const east = Array.from({ length: n }, (_, r) => [r, n - 1]);
  // The sea is the last column alone, and all of it is in the dam
  const [toSea, ...others] = run((x) => (x === n - 1 ? -4 : 0.2 * (n - x)), east);
  assert.deepEqual([toSea.dest, others], ['sea', []]);
  assert.ok(Math.abs(toSea.points.at(-1)[1]) < 20); // straight on, not along the shore to a corner
  const all = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (r === 0 || c === 0 || r === n - 1 || c === n - 1) all.push([r, c]);
  const slope = (x) => 5 + 0.2 * (n - x);
  assert.deepEqual(run(slope, all), run(slope, null));
});

test('solveHydrologyMultires with startPoints matches Python', () => {
  const c = sfx.multires;
  const got = solveHydrologyMultires({
    elev: zoom1(grid(fx[c.land]), 2.0, 'nearest'), worldSpanM: fx.worldSpanM,
    hydroProf: { ...mfx.profile, runoff_map: zoom1(grid(fx.runoff), 2.0, 'nearest') }, minLakeDepthM: 0.55,
    lakeSeed: seedAt(256), startPoints: c.startPoints, hydroN: 128,
  });
  assert.equal(got.lakeGridSize, c.lakeGridSize);
  assertFeatures(got, c, 128, fx.worldSpanM, 'multires starts');
  assertExact(got, c, 'multires starts');
  assert.deepEqual(got.rivers.map((r) => r.source), ['lake', 'lake', 'spring']);
});

test('solvePhysicalHydrology: starts null invents springs, an empty list none', () => {
  const c = fx.cases[2]; // the coast, which grows invented springs
  const run = (starts) => solvePhysicalHydrology(grid(fx.coast), fx.worldSpanM, { ...c.opts, runoffMap: grid(fx.runoff), lakeSeed: null, starts });
  assertExact(run(null), c, 'starts null');
  const none = run([]);
  assert.ok(c.rivers.some((r) => r.source === 'spring'));
  assert.deepEqual(none.rivers.map((r) => r.source), c.rivers.filter((r) => r.source !== 'spring').map((r) => r.source));
});

test('solvePhysicalHydrology on a desert profile: an empty starts list stays dry, a real start runs', () => {
  const opts = { maxSpringRivers: 0, maxLakes: 0, runoffMap: grid(fx.runoff) };
  const dry = solvePhysicalHydrology(grid(fx.valley), fx.worldSpanM, { ...opts, starts: [] });
  assert.equal(dry.rivers.length, 0);
  const wet = solvePhysicalHydrology(grid(fx.valley), fx.worldSpanM, { ...opts, starts: [[12, 22]] });
  assert.deepEqual(wet.rivers.map((r) => r.source), ['spring']);
});
