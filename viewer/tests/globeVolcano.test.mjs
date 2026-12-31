import test from 'node:test';
import assert from 'node:assert/strict';
import { CONE_REACH, CONE_ROWS, CONE_SEA_FLOOR, GLOBE_VOLCANO_GLSL, INDEX_FACE, MAX_VOLCANOES, coneAt, coneIndexCube, coneParams, coneShape, coneTextureData, pyHash01 } from '../src/globeVolcano.js';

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

test('a breached cone and a caldera are the ones stamp_volcanoes builds', () => {
  // As the cone test above, for the same site with volcano.py's `breach` and `flat` fields
  const cases = [
    [{ breach: 1.0, breachWidth: 0.9, lava: 0.5 }, [[0, 4, 133.8477, 0.5], [0, 20, 93.3715, 0.5], [20, 0, 70.3651, 0.5], [25, 16, 14.4329, 0.5], [-30, 10, 50.7265, 0.5], [40, 40, 15.0183, 0.4933]]],
    [{ crater: 0.5, craterDepth: 0.2, flat: true, lava: 0.25 }, [[0, 0, 34.5853, 0.25], [0, 4, 35.111, 0.25], [0, 20, 34.4601, 0.25], [20, 0, 24.6693, 0.25], [25, 16, 40.2614, 0.25], [0, 50, 19.1621, 0.25], [40, 40, 15.0183, 0.2466]]],
  ];
  for (const [extra, py] of cases) {
    const p = coneParams({ ...site, ...extra }, PATCH_RADIUS, 20);
    for (const [dr, dc, elev, lava] of py) {
      const c = coneShape(p, Math.hypot(dr, dc) / 64, Math.atan2(dr, dc), 5);
      assert.ok(Math.abs(c.elev - elev) < 0.02, `${JSON.stringify(extra)} height at ${dr},${dc}: ${c.elev} vs ${elev}`);
      assert.ok(Math.abs(c.lava - lava) < 0.002, `lava at ${dr},${dc}: ${c.lava} vs ${lava}`);
    }
  }
});

test('a breached cone is open on one side only, and a caldera is a low ring round a flat floor', () => {
  const whole = coneParams(site, PATCH_RADIUS, 20);
  const breached = coneParams({ ...site, breach: 1.0, breachWidth: 0.9 }, PATCH_RADIUS, 20);
  assert.ok(coneShape(breached, 0.4, 1.0, 5).elev < coneShape(whole, 0.4, 1.0, 5).elev - 30, 'the flank that slid away is gone');
  assert.equal(coneShape(breached, 0.4, 1.0 + Math.PI, 5).elev, coneShape(whole, 0.4, 1.0 + Math.PI, 5).elev);
  const caldera = coneParams({ ...site, crater: 0.5, craterDepth: 0.3, flat: true }, PATCH_RADIUS, 20);
  const floor = [0, 0.1, 0.2].map((rho) => coneShape(caldera, rho, 2, 5).elev);
  const rim = coneShape(caldera, 0.5, 2, 5).elev;
  assert.ok(Math.max(...floor) - Math.min(...floor) < 6, `floor ${floor}`);
  assert.ok(rim > Math.max(...floor) + 8 && rim < coneShape(whole, 0, 0, 5).elev * 0.6, `rim ${rim} over floor ${floor}`);
});

test('the shader gets every volcano as a column of a texture', () => {
  const p = coneParams({ ...site, breach: 1.0, breachWidth: 0.9, lava: 0.5 }, PATCH_RADIUS, 20);
  const t = coneTextureData(Array(MAX_VOLCANOES + 3).fill(p));
  assert.equal(t.count, MAX_VOLCANOES);
  assert.equal(t.data.length, MAX_VOLCANOES * CONE_ROWS * 4);
  const cell = (i, row) => [...t.data.subarray((row * MAX_VOLCANOES + i) * 4, (row * MAX_VOLCANOES + i) * 4 + 4)];
  assert.ok(Math.abs(cell(5, 0)[3] - site.radius) < 1e-7 && Math.abs(cell(5, 1)[3] - 180) < 1e-4);
  assert.deepEqual(cell(5, 6).map((x) => Number(x.toFixed(4))), [0, 0.5, 1, 0.9]);
  assert.ok(GLOBE_VOLCANO_GLSL.includes('uVolcIndex'));
});

test('the index cube lists every volcano that reaches a direction', () => {
  // 24 sites spread over the sphere, some close enough to share texels
  const sites = [];
  for (let i = 0; i < 24; i++) {
    const y = 1 - (2 * (i + 0.5)) / 24;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.39996;
    sites.push(coneParams({ ...site, id: 1000 + i, dir: [Math.cos(a) * r, y, Math.sin(a) * r], radius: 0.03 + 0.002 * i }, PATCH_RADIUS, 20));
  }
  const faces = coneIndexCube(sites);
  assert.equal(faces.length, 6);
  assert.equal(faces[0].length, INDEX_FACE * INDEX_FACE * 4);
  // The texel WebGL reads for a direction: its major axis picks the face, the other two the texel
  const texel = (x, y, z) => {
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    let f, sc, tc, ma;
    if (ax >= ay && ax >= az) [f, sc, tc, ma] = x > 0 ? [0, -z, -y, ax] : [1, z, -y, ax];
    else if (ay >= az) [f, sc, tc, ma] = y > 0 ? [2, x, z, ay] : [3, x, -z, ay];
    else [f, sc, tc, ma] = z > 0 ? [4, x, -y, az] : [5, -x, -y, az];
    const c = Math.min(INDEX_FACE - 1, Math.floor(((sc / ma + 1) / 2) * INDEX_FACE));
    const r = Math.min(INDEX_FACE - 1, Math.floor(((tc / ma + 1) / 2) * INDEX_FACE));
    return [...faces[f].subarray((r * INDEX_FACE + c) * 4, (r * INDEX_FACE + c) * 4 + 4)];
  };
  let s = 12345;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  let reached = 0;
  for (let k = 0; k < 20000; k++) {
    const d = [rnd(), rnd(), rnd()];
    const len = Math.hypot(...d);
    if (len < 0.1) continue;
    const u = d.map((v) => v / len);
    const listed = texel(...u);
    sites.forEach((p, i) => {
      if (u[0] * p.dir[0] + u[1] * p.dir[1] + u[2] * p.dir[2] < Math.cos(p.radius * CONE_REACH)) return;
      reached++;
      assert.ok(listed.includes(i + 1), `volcano ${i} reaches ${u} but its texel lists ${listed}`);
    });
  }
  assert.ok(reached > 300, `${reached} samples fell on a cone`);
});
