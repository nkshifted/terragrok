import assert from 'node:assert/strict';
import { test } from 'node:test';

import { frameOf, polarTileId } from '../src/earthFrame.js';
import { earthTileAt, earthTileId, lonLatToMerc } from '../src/earthGrid.js';
import { atPole, carryAcross, carryAzimuth, startTileFor, switchManifestOf, switchTarget, trueNorthYaw } from '../src/mapSwitch.js';

const near = (a, b, tol, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} != ${b}`);
const lonDiff = (a, b) => ((((a - b + 180) % 360) + 360) % 360) - 180;
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const polarMeta = (pole, pi = 17, pj = 17) => ({ id: polarTileId(pole, pi, pj), worldSpan: 4800, earth: { polar: pole, grid: 35, pi, pj } });
const mercMeta = (gi, gj) => ({ id: earthTileId(gi, gj), worldSpan: 4800, earth: { gi, gj, grid: 80 } });

/** A place on Mercator: the tile holding it, and where in it. */
function onMerc(lat, lon) {
  const m = lonLatToMerc(lon, lat);
  const t = earthTileAt(m.u, m.v);
  return { meta: mercMeta(t.gi, t.gj), x: t.x, z: t.z };
}

/** A place on a polar map, relative to the pole tile. */
function onPolar(lat, lon) {
  const meta = polarMeta(lat > 0 ? 'n' : 's');
  const p = frameOf(meta).toXZ(lat, lon);
  return { meta, x: p.x, z: p.z };
}

/** The compass heading (radians, from true north toward east) of a camera yaw at a place. */
const compass = (meta, x, z, yaw) => trueNorthYaw(meta, x, z) - yaw;

test('no switch short of the margin, on either map', () => {
  for (const sign of [1, -1]) {
    for (const lon of [-40, 0, 100, 179.9]) {
      const m = onMerc(sign * 83.04, lon);
      assert.equal(switchTarget(m.meta, m.x, m.z, 0.3), null, `merc ${sign * 83.04} ${lon}`);
      const p = onPolar(sign * 82.96, lon);
      assert.equal(switchTarget(p.meta, p.x, p.z, 0.3), null, `polar ${sign * 82.96} ${lon}`);
    }
  }
});

test('past 83.05 on Mercator: the same place on the polar map, same true heading', () => {
  for (const sign of [1, -1]) {
    for (const lon of [-40, 0, 100, -170]) {
      const lat = sign * 83.06;
      const m = onMerc(lat, lon);
      const yaw = 0.7;
      const t = switchTarget(m.meta, m.x, m.z, yaw);
      assert.ok(t, `a target at ${lat} ${lon}`);
      assert.equal(t.worldId, polarTileId(sign > 0 ? 'n' : 's', 17, 17));
      const tmeta = polarMeta(sign > 0 ? 'n' : 's');
      const at = frameOf(tmeta).toLatLon(t.x, t.z);
      near(at.lat, lat, 1e-7, 'lat');
      near(lonDiff(at.lon, lon), 0, 1e-7, 'lon');
      near(angDiff(compass(tmeta, t.x, t.z, t.yaw), compass(m.meta, m.x, m.z, yaw)), 0, 1e-9, 'heading');
      near(angDiff(t.yaw - yaw, t.turn), 0, 1e-12, 'turn');
    }
  }
});

test('back equatorward of 82.95: the same place on Mercator, and the round trip is exact', () => {
  for (const sign of [1, -1]) {
    for (const lon of [-40, 0, 100, -170]) {
      const start = onMerc(sign * 83.06, lon);
      const yaw = -2.1;
      const there = switchTarget(start.meta, start.x, start.z, yaw);
      const tmeta = polarMeta(sign > 0 ? 'n' : 's');
      const back = carryAcross(tmeta, there.x, there.z, there.yaw, start.meta);
      near(back.x, start.x, 1e-6, 'x');
      near(back.z, start.z, 1e-6, 'z');
      near(angDiff(back.yaw, yaw), 0, 1e-9, 'yaw');

      const p = onPolar(sign * 82.94, lon);
      const t = switchTarget(p.meta, p.x, p.z, yaw);
      assert.ok(t, `a target at ${sign * 82.94} ${lon}`);
      const home = onMerc(sign * 82.94, lon).meta;
      assert.equal(t.worldId, home.id);
      const at = frameOf(home).toLatLon(t.x, t.z);
      near(at.lat, sign * 82.94, 1e-7, 'lat');
      near(lonDiff(at.lon, lon), 0, 1e-7, 'lon');
      near(angDiff(compass(home, t.x, t.z, t.yaw), compass(p.meta, p.x, p.z, yaw)), 0, 1e-9, 'heading');
    }
  }
});

test('lingering at the switch latitude after one switch does not switch again', () => {
  const start = onMerc(83.06, 20);
  const t = switchTarget(start.meta, start.x, start.z, 0);
  const meta = polarMeta('n');
  for (let k = 0; k < 200; k++) {
    const lat = 83 + 0.04 * Math.sin(k * 0.7);
    const lon = 20 + 0.01 * Math.cos(k * 1.3);
    const p = frameOf(meta).toXZ(lat, lon);
    assert.equal(switchTarget(meta, p.x, p.z, t.yaw), null, `switched at ${lat}`);
  }
  // ...and the same back on Mercator after switching down
  const p = onPolar(82.94, 20);
  const down = switchTarget(p.meta, p.x, p.z, 0);
  const home = frameOf(onMerc(82.94, 20).meta);
  for (let k = 0; k < 200; k++) {
    const lat = 83 + 0.04 * Math.sin(k * 0.7);
    const q = home.toXZ(lat, 20);
    assert.equal(switchTarget(onMerc(82.94, 20).meta, q.x, q.z, down.yaw), null, `switched back at ${lat}`);
  }
});

test('trueNorthYaw: 0 on Mercator, and on a polar map a camera at that yaw looks toward the pole side north', () => {
  const m = onMerc(70, 10);
  assert.equal(trueNorthYaw(m.meta, m.x, m.z), 0);
  for (const sign of [1, -1]) {
    for (const lon of [-135, -40, 0, 60, 150]) {
      const p = onPolar(sign * 84, lon);
      const yaw = trueNorthYaw(p.meta, p.x, p.z);
      // The camera looks along (-sin yaw, -cos yaw): a step that way goes north
      const f = frameOf(p.meta);
      const ahead = f.toLatLon(p.x - Math.sin(yaw) * 10, p.z - Math.cos(yaw) * 10);
      const here = f.toLatLon(p.x, p.z);
      assert.ok(ahead.lat > here.lat, `north at ${sign * 84} ${lon}`);
      near(lonDiff(ahead.lon, here.lon), 0, 1e-9, 'straight north');
    }
  }
});

test('trueNorthYaw agrees across the switch: the compass reads the same before and after', () => {
  for (const [lat, lon] of [[83.07, -60], [-83.2, 120], [83.1, 179.5]]) {
    const m = onMerc(lat, lon);
    for (const yaw of [0, 1, -2.5]) {
      const t = switchTarget(m.meta, m.x, m.z, yaw);
      const tmeta = polarMeta(lat > 0 ? 'n' : 's');
      near(angDiff(trueNorthYaw(tmeta, t.x, t.z) - t.yaw, trueNorthYaw(m.meta, m.x, m.z) - yaw), 0, 1e-9);
    }
  }
});

test('the Mercator home is a baked tile: the one underfoot if baked, else the nearest', () => {
  const p = onPolar(82.9, 100);
  const under = onMerc(82.9, 100).meta.earth;
  const baked = new Set([`${under.gi - 3},${under.gj + 1}`, `${under.gi + 9},${under.gj}`]);
  const t = switchTarget(p.meta, p.x, p.z, 0, { mercBaked: baked });
  assert.equal(t.worldId, earthTileId(under.gi - 3, under.gj + 1));
  const home = mercMeta(under.gi - 3, under.gj + 1);
  const at = frameOf(home).toLatLon(t.x, t.z);
  near(at.lat, 82.9, 1e-7);
  near(lonDiff(at.lon, 100), 0, 1e-7);
  baked.add(`${under.gi},${under.gj}`);
  assert.equal(switchTarget(p.meta, p.x, p.z, 0, { mercBaked: baked }).worldId, onMerc(82.9, 100).meta.id);
  // ...across the 180th meridian too
  const q = onPolar(-82.9, 179.9);
  const qu = onMerc(-82.9, 179.9).meta.earth;
  assert.equal(qu.gi, 79);
  const t2 = switchTarget(q.meta, q.x, q.z, 0, { mercBaked: new Set([`1,${qu.gj}`, `70,${qu.gj}`]) });
  assert.equal(t2.worldId, earthTileId(1, qu.gj));
});

test('atPole: within 5 m of either pole', () => {
  assert.equal(atPole(90), true);
  assert.equal(atPole(-90), true);
  assert.equal(atPole(90 - 4 / 111195), true);
  assert.equal(atPole(90 - 6 / 111195), false);
  assert.equal(atPole(83), false);
});

test('the sun keeps its bearing from true north across the switch, both ways', () => {
  const sunAz = 48;
  // The sun's bearing from true north, in the same sense as the compass
  const bearing = (meta, x, z, azDeg) => (azDeg * Math.PI) / 180 - trueNorthYaw(meta, x, z);
  for (const sign of [1, -1]) {
    for (const lon of [-60, 0, 120, 179.5, -179.5]) {
      const m = onMerc(sign * 83.06, lon);
      const t = switchTarget(m.meta, m.x, m.z, 0);
      const inAz = carryAzimuth(sunAz, t.turn);
      near(angDiff(bearing(t.meta, t.x, t.z, inAz), bearing(m.meta, m.x, m.z, sunAz)), 0, 1e-9, `in ${sign} ${lon}`);
      assert.ok(inAz >= 0 && inAz < 360, `in [0, 360): ${inAz}`);
      // A real swing unless at longitude 0
      if (lon !== 0) assert.ok(Math.abs(angDiff((inAz * Math.PI) / 180, (sunAz * Math.PI) / 180)) > 0.1, `turns at ${lon}`);
      // ...and back down to Mercator, where the sun is where it started
      const tmeta = polarMeta(sign > 0 ? 'n' : 's');
      const back = onPolar(sign * 82.94, lon);
      const b = switchTarget(tmeta, back.x, back.z, 0);
      const outAz = carryAzimuth(carryAzimuth(sunAz, frameTurn(m, tmeta)), b.turn);
      near(angDiff(bearing(b.meta, b.x, b.z, outAz), bearing(m.meta, m.x, m.z, sunAz)), 0, 1e-9, `out ${sign} ${lon}`);
      near(angDiff((outAz * Math.PI) / 180, (sunAz * Math.PI) / 180), 0, 1e-9, `back to ${sunAz}`);
    }
  }
});

/** The turn of a switch from a Mercator place onto `tmeta`. */
function frameTurn(m, tmeta) {
  return carryAcross(m.meta, m.x, m.z, 0, tmeta).turn;
}

test('carryAzimuth wraps into [0, 360)', () => {
  near(carryAzimuth(350, (20 * Math.PI) / 180), 10, 1e-9);
  near(carryAzimuth(10, (-20 * Math.PI) / 180), 350, 1e-9);
  near(carryAzimuth(48, 0), 48, 0);
});

test('no switch onto a polar map the manifest does not list', () => {
  const north = onMerc(83.2, 10);
  const south = onMerc(-83.2, 10);
  const none = switchManifestOf({ tiles: [[1, 2]] });
  assert.deepEqual(none.polar, {});
  assert.equal(switchTarget(north.meta, north.x, north.z, 0, none), null);
  assert.equal(switchTarget(south.meta, south.x, south.z, 0, none), null);
  const onlyN = switchManifestOf({ tiles: [[1, 2]], polar: { n: { grid: 35, tiles: [[17, 17]] } } });
  assert.ok(switchTarget(north.meta, north.x, north.z, 0, onlyN));
  assert.equal(switchTarget(south.meta, south.x, south.z, 0, onlyN), null);
  // Down from a polar map needs no polar key
  const p = onPolar(82.9, 10);
  assert.ok(switchTarget(p.meta, p.x, p.z, 0, none));
});

test('switchManifestOf: the baked Mercator tiles as "gi,gj"; junk reads as nothing', () => {
  const m = switchManifestOf({ tiles: [[3, 4], [70, 9]], polar: { s: { tiles: [] } } });
  assert.deepEqual([...m.mercBaked], ['3,4', '70,9']);
  assert.deepEqual(Object.keys(m.polar), ['s']);
  for (const junk of [null, undefined, {}, { tiles: 'x', polar: 3 }]) {
    const j = switchManifestOf(junk);
    assert.equal(j.mercBaked.size, 0);
    assert.deepEqual(j.polar, {});
  }
});

const startManifest = switchManifestOf({
  tiles: [[30, 5], [3, 4], [40, 20]],
  polar: { n: { grid: 35, tiles: [[17, 17], [16, 25]] }, s: { grid: 35, tiles: [[17, 17], [16, 18]] } },
});

test('startTileFor: a baked place opens its own tile', () => {
  assert.equal(startTileFor(-90, 0, startManifest), 'earth_s_x17_y17');
  assert.equal(startTileFor(89.9, 10, startManifest), 'earth_n_x17_y17');
  const mid = mercMeta(40, 20);
  const at = frameOf(mid).toLatLon(0, 0);
  assert.equal(startTileFor(at.lat, at.lon, startManifest), mid.id);
});

test('startTileFor: open water past 83 degrees opens from the pole tile, all the way round', () => {
  for (const lat of [83.2, 84.5, 86, 88.5]) {
    for (const lon of [-180, -120, -45, 60, 150, 179.9]) {
      assert.equal(startTileFor(lat, lon, startManifest), 'earth_n_x17_y17', `${lat} ${lon}`);
    }
  }
});

test('startTileFor: open water from 80 to 83 degrees opens from the nearest baked tile', () => {
  const at = frameOf(mercMeta(33, 6)).toLatLon(0, 0);
  assert.ok(at.lat > 80 && at.lat < 83);
  assert.equal(startTileFor(at.lat, at.lon, startManifest), earthTileId(30, 5));
  assert.equal(startTileFor(82.5, 179, startManifest), earthTileId(3, 4)); // across the date line
});

test('startTileFor: the seas with ice on them open, as far from the poles as the ice reaches', () => {
  // The lowest latitudes with drawn ice in earth_sea_ice.u8z: 70 north, 63.5 south
  for (const [lat, lon] of [[70, -150], [79, 0], [-72.2, -55], [-63.5, -56]]) {
    assert.match(startTileFor(lat, lon, startManifest) ?? 'none', /^earth_x/, `${lat} ${lon}`);
  }
});

test('startTileFor: open sea elsewhere, or a map the manifest does not list, has no start', () => {
  assert.equal(startTileFor(30, -40, startManifest), null);
  assert.equal(startTileFor(69, 0, startManifest), null);
  assert.equal(startTileFor(-62, -130, startManifest), null);
  assert.equal(startTileFor(88, 0, switchManifestOf({ tiles: [[3, 4]] })), null);
});
