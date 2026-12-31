// The nudge behind the globe's surface detail, and that Stage 2's samples use it (terragrok-ixf)
import test from 'node:test';
import assert from 'node:assert/strict';
import { NUDGE_OCTAVES, globeNoiseBytes, nudgeDir, nudgeGlsl, octaveTexelRad } from '../src/globeNudge.js';
import { extractChartTile, extractGhostElev, generateStage1Planet } from '../src/stage1Conditioning.js';

const dirs = [];
for (let i = 0; i < 400; i++) {
  const y = 1 - (2 * (i + 0.5)) / 400;
  const r = Math.sqrt(1 - y * y);
  const a = i * 2.399963;
  dirs.push([Math.cos(a) * r, y, Math.sin(a) * r]);
}
const angle = (a, b) => Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));

test('the noise volume is the same bytes every time', () => {
  const b = globeNoiseBytes();
  assert.equal(b.length, 64 ** 3 * 4);
  assert.deepEqual([...b.subarray(0, 6)], [102, 48, 143, 140, 76, 99]);
  assert.equal(globeNoiseBytes(), b);
});

test('a nudged direction is a unit vector, moved by a grid cell or so at most', () => {
  const cell = 2 / 384; // the planet's grid, in radians at a face's centre
  let most = 0;
  let moved = 0;
  for (const d of dirs) {
    const n = nudgeDir(d[0], d[1], d[2]);
    assert.ok(Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) < 1e-12);
    const a = angle(d, n);
    most = Math.max(most, a);
    if (a > cell * 0.05) moved++;
    assert.deepEqual(nudgeDir(d[0], d[1], d[2]), n);
  }
  assert.ok(most < cell * 1.6, `largest nudge ${most} rad`);
  assert.ok(moved > dirs.length / 2, `only ${moved} of ${dirs.length} moved`);
});

test('nearby points are nudged alike: the push is smooth, not speckle', () => {
  for (const d of dirs.slice(0, 100)) {
    const e = [d[0] + 1e-5, d[1] - 1e-5, d[2] + 1e-5];
    const l = Math.hypot(...e);
    const a = nudgeDir(d[0], d[1], d[2]);
    const b = nudgeDir(e[0] / l, e[1] / l, e[2] / l);
    assert.ok(angle(a, b) < 1e-4);
  }
});

test('octaves finer than the caller\'s samples are left out; a coarse grid gets no nudge', () => {
  const d = dirs[137];
  assert.deepEqual(nudgeDir(d[0], d[1], d[2], [0, 0, 0], 0.05), d);
  const all = nudgeDir(d[0], d[1], d[2]);
  const three = nudgeDir(d[0], d[1], d[2], [0, 0, 0], octaveTexelRad(NUDGE_OCTAVES[2]));
  assert.notDeepEqual(three, all);
  assert.ok(angle(three, all) < 0.0014);
});

test('the shader\'s lines are written from the same table', () => {
  const glsl = nudgeGlsl('U');
  for (const o of NUDGE_OCTAVES) assert.ok(glsl.includes(`${o.name} = detailNoise(U, `));
  assert.ok(glsl.includes('nA = detailNoise(U, 2.4, vec3(0.13, 0.71, 0.37));'));
  assert.ok(glsl.includes('nD = detailNoise(U, 54.0, '));
  assert.ok(glsl.includes('vec3 warp = nA.xyz * 0.01 + nB.xyz * 0.005 + nC.yzx * 0.0022 + nD.zxy * 0.00087 + nE.xyz * 0.00033;'));
});

test('a chart tile without the nudge is as before; with it, the reference moves and the coarse grid does not', () => {
  const planet = generateStage1Planet({ seed: 523 });
  // A coast: the first direction whose surroundings hold both land and sea
  const chart = { homeLatDeg: 38.6, homeLonDeg: -56.8, spanDeg: 46, coarseSize: 8, margin: true };
  const plain = extractChartTile(planet, chart);
  const off = extractChartTile(planet, { ...chart, nudge: false });
  const on = extractChartTile(planet, { ...chart, nudge: true });
  assert.deepEqual(off.ref.elev, plain.ref.elev);
  assert.deepEqual(on.coarse.elev, plain.coarse.elev);
  let land = 0;
  let sea = 0;
  let flipped = 0;
  for (let i = 0; i < plain.ref.elev.length; i++) {
    if (plain.ref.elev[i] > 0) land++;
    else sea++;
    if (plain.ref.elev[i] > 0 !== on.ref.elev[i] > 0) flipped++;
  }
  assert.ok(land > 1000 && sea > 1000, `the test tile needs a coast (${land} land, ${sea} sea)`);
  assert.ok(flipped > 50, `the coast moved in only ${flipped} cells`);
  assert.ok(flipped < plain.ref.elev.length * 0.1, `the coast moved in ${flipped} cells: more than a nudge`);

  // Neighbours agree along their shared edge, nudged or not: both read one field
  const east = extractChartTile(planet, { ...chart, qi: 1, nudge: true });
  const n = on.refSize + 2 * on.refPad;
  for (let r = 0; r < n; r += 7) {
    // column c of the east tile is column c + refSize of the home tile
    const c = on.refPad;
    assert.equal(east.ref.elev[r * n + c], on.ref.elev[r * n + c + on.refSize]);
  }

  // A ghost at the server's size is nudged; one too coarse to hold any octave is not
  const ghost = extractGhostElev(planet, { ...chart, size: 256 });
  assert.notDeepEqual(extractGhostElev(planet, { ...chart, size: 256, nudge: true }), ghost);
  assert.deepEqual(extractGhostElev(planet, { ...chart, size: 32, nudge: true }), extractGhostElev(planet, { ...chart, size: 32 }));
});
