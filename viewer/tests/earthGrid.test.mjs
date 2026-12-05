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
