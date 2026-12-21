import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  POLAR_GRID,
  POLE_TILE,
  PROJ_M_PER_UNIT,
  SWITCH_LAT_DEG,
  SWITCH_MARGIN_DEG,
  earthTileFor,
  frameOf,
  polarLonLatToXZ,
  polarTileId,
  polarXZToLonLat,
} from '../src/earthFrame.js';
import { EARTH_GRID, EARTH_WORLD_SPAN, mercToLonLat } from '../src/earthGrid.js';

const C = 40075017.0;
const near = (a, b, tol, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} != ${b}`);
const lonDiff = (a, b) => ((((a - b + 180) % 360) + 360) % 360) - 180;
const polarMeta = (pole, pi, pj) => ({ id: polarTileId(pole, pi, pj), worldSpan: 4800, earth: { polar: pole, grid: 35, pi, pj } });
const mercMeta = (gi, gj) => ({ id: 'm', worldSpan: 4800, earth: { gi, gj, grid: 80 } });

test('the constants are experiments/earth_polar.py', () => {
  assert.equal(POLAR_GRID, 35);
  assert.equal(POLE_TILE, 17);
  assert.equal(SWITCH_LAT_DEG, 83.0);
  assert.equal(SWITCH_MARGIN_DEG, 0.05);
  near(PROJ_M_PER_UNIT, 12.766110, 1e-6);
});

test('a polar map matches Mercator scale at 83 degrees', () => {
  const want = (C * Math.cos((83 * Math.PI) / 180)) / (80 * 4800);
  near(want, 12.718531, 1e-6);
  near(frameOf(polarMeta('n', 17, 17)).groundMPerUnit(83), want, 1e-12 * want);
  near(frameOf(polarMeta('s', 17, 17)).groundMPerUnit(-83), want, 1e-12 * want);
});

test('polar round trip (test_earth_polar.py cases)', () => {
  for (const pole of ['n', 's']) {
    const sign = pole === 'n' ? 1 : -1;
    for (const lat of [83.0, 85.0, 89.0, 89.999]) {
      for (const lon of [-180.0, -90.0, 0.0, 45.0, 179.999]) {
        const { x, z } = polarLonLatToXZ(pole, lon, sign * lat);
        const back = polarXZToLonLat(pole, x, z);
        near(back.lat, sign * lat, 1e-9, 'lat');
        assert.ok(Math.abs(lonDiff(back.lon, lon)) < 1e-7, `lon ${back.lon} vs ${lon}`);
      }
    }
  }
});

test('the pole is the centre of tile (17, 17), and gives lon 0', () => {
  assert.deepEqual(polarXZToLonLat('n', 0, 0), { lon: 0, lat: 90 });
  assert.deepEqual(polarXZToLonLat('s', 0, 0), { lon: 0, lat: -90 });
  assert.equal(earthTileFor(-90, 0).id, 'earth_s_x17_y17');
  assert.equal(earthTileFor(90, 0).id, 'earth_n_x17_y17');
  for (const pole of ['n', 's']) {
    const at = frameOf(polarMeta(pole, 17, 17)).toLatLon(0, 0);
    assert.equal(at.lat, pole === 'n' ? 90 : -90);
    assert.ok(Number.isFinite(at.lon));
  }
});

test('at lon 0 a polar map is oriented like Mercator', () => {
  for (const [pole, lat] of [['n', 85], ['s', -85]]) {
    const p0 = polarLonLatToXZ(pole, 0, lat);
    assert.ok(polarLonLatToXZ(pole, 0.5, lat).x > p0.x, 'east is +x');
    assert.ok(polarLonLatToXZ(pole, 0, lat + 0.5).z < p0.z, 'north is -z');
    near(frameOf(polarMeta(pole, 17, 17)).northAngle(p0.x, p0.z), 0, 1e-12);
  }
});

test('north angle is -lon on the north map and +lon on the south map', () => {
  for (const pole of ['n', 's']) {
    const sign = pole === 'n' ? 1 : -1;
    const f = frameOf(polarMeta(pole, 17, 17));
    for (const lon of [90, -90, 45]) {
      const p = f.toXZ(sign * 85, lon);
      near(f.northAngle(p.x, p.z), ((-sign * lon) * Math.PI) / 180, 1e-12, `${pole} ${lon}`);
    }
    assert.ok(Number.isFinite(f.northAngle(0, 0)));
  }
  assert.equal(frameOf(mercMeta(38, 27)).northAngle(100, 100), 0);
});

test('tile ids and the tile holding a place', () => {
  assert.equal(polarTileId('s', 3, 17), 'earth_s_x03_y17');
  assert.equal(polarTileId('n', 0, 0), 'earth_n_x00_y00');
  const t = earthTileFor(83.01, 0);
  assert.deepEqual([t.kind, t.i, t.j], ['n', 17, 30]); // lon 0 lies along +z from the north pole
  const n = earthTileFor(89.5, 45);
  assert.equal(n.kind, 'n');
  assert.match(n.id, /^earth_n_x\d\d_y\d\d$/);
  const m = earthTileFor(45.98, 7.66);
  assert.deepEqual([m.kind, m.id, m.i, m.j], ['merc', 'earth_x41_y28', 41, 28]);
  assert.equal(earthTileFor(83.0, 10).kind, 'merc');
});

test('a Mercator frame is the explorer formula it replaces', () => {
  const f = frameOf(mercMeta(38, 27));
  assert.equal(f.kind, 'merc');
  for (const [x, z] of [[0, 0], [1234.5, -2000], [-2399, 2399], [9000, -7000]]) {
    const u = (38 + 0.5 + x / EARTH_WORLD_SPAN) / EARTH_GRID;
    const v = Math.min(Math.max((27 + 0.5 + z / EARTH_WORLD_SPAN) / EARTH_GRID, 0), 1);
    const want = mercToLonLat(((u % 1) + 1) % 1, v);
    const got = f.toLatLon(x, z);
    near(got.lat, want.lat, 1e-12);
    near(got.lon, want.lon, 1e-12);
    const back = f.toXZ(got.lat, got.lon);
    near(back.x, x, 1e-6);
    near(back.z, z, 1e-6);
  }
  assert.equal(frameOf({ id: 'w' }), null);
  assert.equal(frameOf(null), null);
});

test('a polar frame is home-tile relative', () => {
  const f = frameOf(polarMeta('n', 20, 15));
  assert.equal(f.kind, 'n');
  const pole = f.toXZ(90, 0);
  near(pole.x, -3 * 4800, 1e-9);
  near(pole.z, 2 * 4800, 1e-9);
  const p = polarLonLatToXZ('n', 30, 86);
  const q = f.toXZ(86, 30);
  near(q.x, p.x - 3 * 4800, 1e-6);
  near(q.z, p.z + 2 * 4800, 1e-6);
  // The other hemisphere is not on this map
  assert.equal(f.toXZ(-40, 10), null);
});

/** Map angle (from -z toward +x) of the step between two points. */
const stepAngle = (a, b) => Math.atan2(b.x - a.x, -(b.z - a.z));
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));

test('a place and a heading survive Mercator -> polar -> Mercator at the switch', () => {
  for (const lat of [83.0, -83.0]) {
    const pole = lat > 0 ? 'n' : 's';
    for (const lon of [-180, -179.99, 0, 90, 179.99]) {
      const mt = earthTileFor(lat, lon);
      assert.equal(mt.kind, 'merc');
      const merc = frameOf(mercMeta(mt.i, mt.j));
      const pt = earthTileFor(Math.sign(lat) * 83.01, lon);
      assert.equal(pt.kind, pole);
      const polar = frameOf(polarMeta(pole, pt.i, pt.j));
      const pm = merc.toXZ(lat, lon);
      const at = merc.toLatLon(pm.x, pm.z);
      const pp = polar.toXZ(at.lat, at.lon);
      const at2 = polar.toLatLon(pp.x, pp.z);
      const pm2 = merc.toXZ(at2.lat, at2.lon);
      near(pm2.x, pm.x, 1e-6, `x ${lat},${lon}`);
      near(pm2.z, pm.z, 1e-6, `z ${lat},${lon}`);
      near(at2.lat, lat, 1e-9);
      assert.ok(Math.abs(lonDiff(at2.lon, lon)) < 1e-7);
      // A heading: a short step on the Mercator map, seen on the polar map, turns by the
      // polar map's north angle (Mercator's is 0), and back
      for (const heading of [0, 0.7, -2.0, Math.PI]) {
        const d = 0.5; // world units
        const qm = { x: pm.x + d * Math.sin(heading), z: pm.z - d * Math.cos(heading) };
        const q = merc.toLatLon(qm.x, qm.z);
        const qp = polar.toXZ(q.lat, q.lon);
        const hp = stepAngle(pp, qp);
        const bearing = heading - merc.northAngle(pm.x, pm.z);
        near(wrapPi(hp - (bearing + polar.northAngle(pp.x, pp.z))), 0, 1e-4, `heading ${heading} at ${lat},${lon}`);
        const back = wrapPi(hp - polar.northAngle(pp.x, pp.z) + merc.northAngle(pm.x, pm.z));
        near(wrapPi(back - heading), 0, 1e-4);
      }
    }
  }
});
