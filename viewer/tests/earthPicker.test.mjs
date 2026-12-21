import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CAP_EDGE_LAT_DEG, CAP_K, bakedTest, capUV, pickTile, tipLat } from '../src/earthPicker.js';

const near = (a, b, tol, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} != ${b}`);

test('capUV: the pole is the middle of its overview image', () => {
  for (const lon of [-180, -45, 0, 90, 179]) {
    const n = capUV('n', 90, lon);
    near(n.u, 0.5, 1e-12, 'n u');
    near(n.v, 0.5, 1e-12, 'n v');
    const s = capUV('s', -90, lon);
    near(s.u, 0.5, 1e-12, 's u');
    near(s.v, 0.5, 1e-12, 's v');
  }
});

test('capUV: 84 degrees is the circle through the middles of the image edges', () => {
  assert.equal(CAP_EDGE_LAT_DEG, 84);
  for (const lon of [0, 37, 90, -120, 180]) {
    const { u, v } = capUV('s', -84, lon);
    near(Math.hypot(u - 0.5, v - 0.5), 0.5, 1e-12, `s lon ${lon}`);
  }
  // At longitude 0 the south edge circle meets the top edge (z = -r: image rows run with +z)
  const s0 = capUV('s', -84, 0);
  near(s0.u, 0.5, 1e-12);
  near(s0.v, 0, 1e-12);
  // ... and the north one the bottom edge; east is to the right on both
  const n0 = capUV('n', 84, 0);
  near(n0.v, 1, 1e-12);
  near(capUV('n', 84, 90).u, 1, 1e-12);
  near(capUV('s', -84, 90).u, 1, 1e-12);
});

test('capUV agrees with write_polar_overview (earth_bake.py / earth_polar.py)', () => {
  // (x / half + 1) / 2 and (z / half + 1) / 2 from the Python projection
  const cases = [
    ['n', 86, 30, 0.6665819939781716, 0.7885284771963261],
    ['s', -87, -120, 0.283642107997494, 0.6249142871889468],
    ['n', 84.5, -150, 0.27086682004893314, 0.10312969062492972],
    ['s', -85, 60, 0.8607430636179331, 0.291724895111896],
  ];
  for (const [pole, lat, lon, u, v] of cases) {
    const got = capUV(pole, lat, lon);
    near(got.u, u, 1e-9, `${pole} ${lat} ${lon} u`);
    near(got.v, v, 1e-9, `${pole} ${lat} ${lon} v`);
  }
});

test("CAP_K is the shader's scale: n.x / (1 + |n.y|) / CAP_K spans -1..1 across the image", () => {
  for (const [pole, lat, lon] of [['n', 86, 30], ['s', -87, -120], ['s', -84.7, 200]]) {
    const phi = (lat * Math.PI) / 180;
    const lam = (lon * Math.PI) / 180;
    const n = { x: Math.cos(phi) * Math.sin(lam), y: Math.sin(phi), z: Math.cos(phi) * Math.cos(lam) };
    const sgn = pole === 'n' ? 1 : -1;
    const { u, v } = capUV(pole, lat, lon);
    near(0.5 + (0.5 * n.x) / (1 + Math.abs(n.y)) / CAP_K, u, 1e-9, 'u');
    near(0.5 + (0.5 * sgn * n.z) / (1 + Math.abs(n.y)) / CAP_K, v, 1e-9, 'v');
  }
});

test('tipLat: the globe tips all the way to either pole, and no further', () => {
  assert.equal(tipLat(90), 90);
  assert.equal(tipLat(-90), -90);
  assert.equal(tipLat(88), 88);
  assert.equal(tipLat(97), 90);
  assert.equal(tipLat(-120), -90);
});

test('pickTile: a polar tile poleward of 83 degrees, Mercator otherwise', () => {
  const sp = pickTile(-90, 0);
  assert.equal(sp.id, 'earth_s_x17_y17');
  assert.equal(sp.kind, 's');
  assert.equal(pickTile(89.9, 10).id, 'earth_n_x17_y17');
  const m = pickTile(51.5, -0.1);
  assert.equal(m.kind, 'merc');
  assert.ok(Number.isInteger(m.gi) && Number.isInteger(m.gj));
  assert.match(m.id, /^earth_x\d+_y\d+$/);
});

test('bakedTest: Mercator tiles from "tiles", polar tiles from "polar"', () => {
  const manifest = {
    tiles: [[3, 4]],
    polar: { n: { grid: 35, tiles: [[17, 17]] }, s: { grid: 35, tiles: [[17, 17], [16, 18]] } },
  };
  const baked = bakedTest(manifest);
  assert.equal(baked({ gi: 3, gj: 4 }), true);
  assert.equal(baked({ gi: 4, gj: 3 }), false);
  assert.equal(baked({ kind: 's', i: 16, j: 18 }), true);
  assert.equal(baked({ kind: 'n', i: 16, j: 18 }), false);
  assert.equal(baked(pickTile(-90, 0)), true);
  // A manifest from before the polar maps: no polar tile is baked
  assert.equal(bakedTest({ tiles: [[3, 4]] })({ kind: 'n', i: 17, j: 17 }), false);
});
