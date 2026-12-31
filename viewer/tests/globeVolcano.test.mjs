import test from 'node:test';
import assert from 'node:assert/strict';
import { CONE_REACH, CONE_SEA_FLOOR, GLOBE_VOLCANO_GLSL, MAX_VOLCANOES, coneAt, coneParams, coneShape, coneUniformArrays, pyHash01 } from '../src/globeVolcano.js';

// A patch is 4800 across for 46 degrees: with this planet radius the globe's units are the patch's
const PATCH_RADIUS = 4800 / ((46 * Math.PI) / 180);
const site = { id: 844181, kind: 'strato', dir: [0, 0, 1], radius: 300 / PATCH_RADIUS, aspect: 0.6, crater: 0.1, craterDepth: 0.14 };

test('the hash is volcano.py\'s', () => {
  // _hash01(844181, salt) and _hash01(7, 1) as Python prints them
  const py = { 1: 0.13825, 2: 0.006936, 3: 0.709211, 10: 0.092799, 20: 0.31729, 30: 0.630432, 40: 0.449914, 6: 0.356595, 9: 0.608915 };
  for (const [salt, want] of Object.entries(py)) assert.ok(Math.abs(pyHash01(844181, Number(salt)) - want) < 1e-6, `salt ${salt}`);
  assert.ok(Math.abs(pyHash01(7, 1) - 0.9299237730447203) < 1e-12);
});

test('the cone is the one stamp_volcanoes builds', () => {
  // stamp_volcanoes on flat ground at 5, base 20, radius 64 px of a 1024 px, 4800 m tile:
  // [rows south, columns east, height, lava cover]
  const py = [
    [0, 0, 125.6426, 1.0],
    [0, 4, 133.8477, 1.0],
    [0, 20, 93.3715, 1.0],
    [20, 0, 70.3651, 1.0],
    [-30, 10, 50.7265, 1.0],
    [0, 50, 19.1621, 1.0],
    [40, 40, 15.0183, 0.9865],
    [0, 70, 6.909, 0.0708],
    [-75, 0, 5.0, 0.0],
  ];
  const p = coneParams(site, PATCH_RADIUS, 20);
  assert.ok(Math.abs(p.height - 180) < 1e-6);
  for (const [dr, dc, elev, lava] of py) {
    const c = coneShape(p, Math.hypot(dr, dc) / 64, Math.atan2(dr, dc), 5);
    assert.ok(Math.abs(c.elev - elev) < 0.02, `height at ${dr},${dc}: ${c.elev} vs ${elev}`);
    assert.ok(Math.abs(c.lava - lava) < 0.002, `lava at ${dr},${dc}: ${c.lava} vs ${lava}`);
  }
});

test('on the sphere the cone stands at its site and leaves the far ground alone', () => {
  const p = coneParams(site, PATCH_RADIUS, 20);
  const top = coneAt([p], 0, 0, 1, 5);
  assert.ok(Math.abs(top.elev - 125.6426) < 0.02);
  assert.equal(top.bowl, 1);
  // East of the site by 20 px of that tile: the same height as the flat cone there
  const a = (20 * 4800) / 1024 / PATCH_RADIUS;
  assert.ok(Math.abs(coneAt([p], Math.sin(a) * p.east[0], Math.sin(a) * p.east[1], Math.cos(a), 5).elev - 93.3715) < 0.05);
  const far = site.radius * (CONE_REACH + 0.01);
  assert.deepEqual(coneAt([p], Math.sin(far), 0, Math.cos(far), 5), { elev: 5, lava: 0, bowl: 0, state: 0 });
});

test('a cone beside deep sea makes land near the summit and leaves the deep floor as it was', () => {
  const p = coneParams(site, PATCH_RADIUS, 20);
  assert.ok(coneShape(p, 0.5, 0, -300).elev > 0);
  assert.equal(coneShape(p, 1.2, 0, -300).elev, -300);
  assert.ok(CONE_SEA_FLOOR < 0);
});

test('a shield has no gullies, and the crater carries the volcano\'s state', () => {
  const shield = coneParams({ ...site, kind: 'shield', aspect: 0.15, hotSpring: true }, PATCH_RADIUS, 20);
  assert.ok(shield.gullies.every((g) => g.amp === 0));
  assert.equal(coneAt([shield], 0, 0, 1, 5).state, 2);
  assert.equal(coneParams({ ...site, active: true }, PATCH_RADIUS, 20).state, 1);
});

test('a tall cone on high ground is held under the patch\'s summit limit', () => {
  const p = coneParams({ ...site, aspect: 1.5 }, PATCH_RADIUS, 200);
  assert.ok(Math.abs(p.height - 320) < 1e-6); // 520 - 200
});

test('the shader gets every site in fixed-size arrays', () => {
  const p = coneParams(site, PATCH_RADIUS, 20);
  const u = coneUniformArrays(Array(MAX_VOLCANOES + 3).fill(p));
  assert.equal(u.count, MAX_VOLCANOES);
  assert.equal(u.dir.length, MAX_VOLCANOES * 4);
  assert.equal(u.gullies.length, MAX_VOLCANOES * 16);
  assert.ok(Math.abs(u.dir[3] - site.radius) < 1e-7 && Math.abs(u.east[3] - 180) < 1e-4);
  assert.ok(GLOBE_VOLCANO_GLSL.includes(`uVolcDir[${MAX_VOLCANOES}]`));
});
