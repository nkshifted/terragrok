import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyIce, iceAt, iceChunksFor, loadIceChunks, polarStereographic } from '../src/closeupBake/ice.js';
import { loadFixture } from './closeupFixtures.mjs';

// earth_ice.ice_at and apply_ice on 64 x 64 windows of real BedMachine, with the chunks they read
// (experiments/closeup_fixtures.py, section ice)
const fx = loadFixture('ice');
const PLACES = ['greenland', 'antarctica', 'nares'];

const serve = (place) => {
  const files = new Map(Object.entries(place.chunks).map(([rc, bytes]) => [`${place.meta.path}/${rc}.icez`, bytes.buffer]));
  return async (path) => files.get(path) ?? null;
};

/** Largest |a - b| and how many of a and b are not the same float. */
function compare(a, b) {
  let max = 0, differ = 0;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i]) && a[i] !== b[i]) differ++;
    max = Math.max(max, Math.abs(a[i] - b[i]));
  }
  return { max, differ };
}

test('polarStereographic is det_math.polar_stereographic, bit for bit', () => {
  for (const region of ['greenland', 'antarctica']) {
    const p = fx.proj[region];
    const proj = polarStereographic(fx[region].meta.proj);
    for (let i = 0; i < p.lon.length; i++) {
      assert.deepEqual(proj.forward(p.lon[i], p.lat[i]), [p.detX[i], p.detY[i]], `${region} ${p.lon[i]} ${p.lat[i]}`);
    }
  }
});

test('polarStereographic projects as rasterio does, to tens of nanometres', () => {
  for (const region of ['greenland', 'antarctica']) {
    const p = fx.proj[region];
    const proj = polarStereographic(fx[region].meta.proj);
    let max = 0;
    for (let i = 0; i < p.lon.length; i++) {
      const [x, y] = proj.forward(p.lon[i], p.lat[i]);
      max = Math.max(max, Math.abs(x - p.x[i]), Math.abs(y - p.y[i]));
    }
    assert.ok(max < 2e-8, `${region}: off by ${max} m`);
  }
});

for (const name of PLACES) {
  test(`iceAt and applyIce match earth_ice at ${name}`, async () => {
    const place = fx[name];
    const keys = iceChunksFor(place.u, place.v, place.meta);
    assert.ok(keys.length > 0);
    const pieces = await loadIceChunks(place.meta, keys, serve(place));
    const s = iceAt(place.u, place.v, [pieces]);
    assert.ok(s, 'BedMachine covers the window');
    assert.equal(s.cover.ny, 64);
    assert.equal(s.cover.nx, 64);
    for (const [key, want, tol] of [['cover', place.cover, 1e-3], ['ice', place.ice, 1e-3], ['ocean', place.ocean, 1e-3], ['surface', place.surface, 1e-3]]) {
      const { max, differ } = compare(s[key].data, want);
      assert.ok(max <= tol, `${name} ${key}: off by ${max}`);
      assert.equal(differ, 0, `${name} ${key}: ${differ} of 4096 values not the same float32`); // exact in node
    }
    // the chunks keep the bed only near the sea, the only place apply_ice reads it
    const sea = (a) => a.filter((_, i) => place.ocean[i] >= 0.5);
    assert.equal(compare(sea(s.bed.data), sea(place.bed)).differ, 0, `${name} bed under the sea`);
    const { elev, iceLand } = applyIce({ data: place.elevIn, ny: 64, nx: 64 }, s);
    const { max, differ } = compare(elev.data, place.elevOut);
    assert.ok(max <= 0.05, `${name} applyIce: off by ${max} m`);
    assert.equal(differ, 0, `${name} applyIce: ${differ} heights not the same float32`);
    assert.deepEqual([...iceLand], [...place.iceLand]);
  });
}

test('a window BedMachine does not reach reads as null, and applyIce then changes nothing', () => {
  const place = fx.greenland;
  const far = Float64Array.from(place.u, (x) => x + 0.2); // 72 degrees east: Siberia, off the Greenland grid
  assert.deepEqual(iceChunksFor(far, place.v, place.meta), []);
  assert.equal(iceAt(far, place.v, [{ region: place.meta, chunks: new Map() }]), null);
  const elevM = { data: place.elevIn, ny: 64, nx: 64 };
  assert.equal(applyIce(elevM, null).elev, elevM);
  assert.equal(applyIce(elevM, null).iceLand, null);
});

test('a chunk the index lists but the server lacks is an error', async () => {
  const place = fx.greenland;
  const keys = iceChunksFor(place.u, place.v, place.meta);
  await assert.rejects(loadIceChunks(place.meta, keys, async () => null), /ice sheet data could not be fetched/);
});
