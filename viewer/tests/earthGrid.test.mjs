import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EARTH_PLACES, earthTileAt, earthTileId, lonLatToMerc, mercToLonLat } from '../src/earthGrid.js';

test('the Matterhorn is in the tile the baker puts it in', () => {
  // experiments/earth_grid.py: tile_at(7.66, 45.98) == (41, 28)
  const { u, v } = lonLatToMerc(7.66, 45.98);
  const t = earthTileAt(u, v);
  assert.equal(t.id, 'earth_x41_y28');
  assert.ok(Math.abs(t.x) <= 2400 && Math.abs(t.z) <= 2400);
});

test('Mercator round trip', () => {
  for (const [lon, lat] of [[0, 0], [-90.2, 29.9], [86.92, 27.99], [179, -60]]) {
    const { u, v } = lonLatToMerc(lon, lat);
    const back = mercToLonLat(u, v);
    assert.ok(Math.abs(back.lon - lon) < 1e-9 && Math.abs(back.lat - lat) < 1e-9);
  }
});

test('position inside a tile: centre is the origin, east and south are positive', () => {
  const c = earthTileAt(41.5 / 80, 28.5 / 80);
  assert.ok(Math.abs(c.x) < 1e-6 && Math.abs(c.z) < 1e-6);
  const se = earthTileAt(41.75 / 80, 28.75 / 80);
  assert.ok(Math.abs(se.x - 1200) < 1e-6 && Math.abs(se.z - 1200) < 1e-6);
});

test('tile ids wrap in longitude and every listed place lands on the grid', () => {
  assert.equal(earthTileId(80, 3), 'earth_x00_y03');
  assert.equal(earthTileId(-1, 3), 'earth_x79_y03');
  for (const [name, lat, lon] of EARTH_PLACES) {
    const { u, v } = lonLatToMerc(lon, lat);
    assert.match(earthTileAt(u, v).id, /^earth_x\d\d_y\d\d$/, name);
  }
});

test('a close-up is found where the explorer stands, and maps the spot both ways', async () => {
  const { closeupAt, closeupXZ, closeupLatLon } = await import('../src/earthGrid.js');
  const list = [
    { id: 'earth_closeup_matterhorn', name: 'Matterhorn', lat: 45.9766, lon: 7.6585, km: 45 },
    { id: 'earth_closeup_everest', name: 'Everest', lat: 27.9881, lon: 86.925, km: 45 },
  ];
  assert.equal(closeupAt(list, 45.9766, 7.6585).name, 'Matterhorn');
  assert.equal(closeupAt(list, 46.02, 7.75).name, 'Matterhorn'); // Zermatt, 8 km away
  assert.equal(closeupAt(list, 46.5, 7.66), null); // 58 km north: outside the 45 km square
  assert.equal(closeupAt(list, 46.17, 7.66), null); // inside the square but too near its edge
  assert.equal(closeupAt([], 45.9766, 7.6585), null);

  // 45 km across 4800 units: Zermatt is about 7 km east and 5 km north of the summit
  const p = closeupXZ(list[0], 46.02, 7.75);
  assert.ok(p.inside && Math.abs(p.x - 755) < 15 && Math.abs(p.z + 515) < 15, JSON.stringify(p));
  const back = closeupLatLon(list[0], p.x, p.z);
  assert.ok(Math.abs(back.lat - 46.02) < 1e-6 && Math.abs(back.lon - 7.75) < 1e-6);
});

test('a typed latitude and longitude is read in the usual ways', async () => {
  const { parseLatLon, formatLatLonPrecise } = await import('../src/earthGrid.js');
  assert.deepEqual(parseLatLon('45.98, 7.66'), { lat: 45.98, lon: 7.66 });
  assert.deepEqual(parseLatLon(' 45.98 7.66 '), { lat: 45.98, lon: 7.66 });
  assert.deepEqual(parseLatLon('33.9S 18.4E'), { lat: -33.9, lon: 18.4 });
  assert.deepEqual(parseLatLon('36.1° N, 112.1° W'), { lat: 36.1, lon: -112.1 });
  assert.deepEqual(parseLatLon('-33.9,-70.6'), { lat: -33.9, lon: -70.6 });
  assert.equal(parseLatLon('Matterhorn'), null);
  assert.equal(parseLatLon('95, 10'), null);
  assert.equal(parseLatLon('45.98'), null);
  assert.equal(formatLatLonPrecise(45.9766, 7.6585), '45.9766°N 7.6585°E');
  assert.equal(formatLatLonPrecise(-33.9, -70.6), '33.9000°S 70.6000°W');
});

test('coordinates copy as signed decimal degrees, latitude first', async () => {
  const { formatLatLonCopy } = await import('../src/earthGrid.js');
  assert.equal(formatLatLonCopy(64.1234564, -22.1234566), '64.123456, -22.123457');
  assert.equal(formatLatLonCopy(-33.9, 18.4), '-33.900000, 18.400000');
  // No "-0.000000" for a hair south of the equator
  assert.equal(formatLatLonCopy(-0.0000001, -0.0000002), '0.000000, 0.000000');
  // Longitude wraps into -180..180
  assert.equal(formatLatLonCopy(10, 190), '10.000000, -170.000000');
  // And the copy reads back where it came from
  const { parseLatLon } = await import('../src/earthGrid.js');
  assert.deepEqual(parseLatLon(formatLatLonCopy(65.5, -23.25)), { lat: 65.5, lon: -23.25 });
});

test('at a pole the readout is the pole alone, with no longitude', async () => {
  const { formatLatLon, formatLatLonPrecise } = await import('../src/earthGrid.js');
  assert.equal(formatLatLon(-90, 123), '90°S');
  assert.equal(formatLatLon(90, -45), '90°N');
  assert.equal(formatLatLonPrecise(-90, 123), '90°S');
  // Within 5 m of the pole likewise (R = 40075017 / 2π m)
  const deg5m = ((5 / (40075017 / (2 * Math.PI))) * 180) / Math.PI;
  assert.equal(formatLatLon(90 - deg5m * 0.99, 10), '90°N');
  assert.equal(formatLatLonPrecise(-(90 - deg5m * 0.99), 10), '90°S');
  // ...but not 10 m away
  assert.notEqual(formatLatLonPrecise(90 - 2 * deg5m, 10), '90°N');
  assert.equal(formatLatLon(45.5, 7.25), '45.5°N 7.3°E');
});
