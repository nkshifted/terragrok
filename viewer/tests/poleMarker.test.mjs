import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as THREE from 'three';
import { polarTileId } from '../src/earthFrame.js';
import { earthTileId } from '../src/earthGrid.js';
import { createPoleMarker, disposePoleMarker, poleMarkerPlacement } from '../src/poleMarker.js';

const polarMeta = (pole, pi = 17, pj = 17) => ({ id: polarTileId(pole, pi, pj), worldSpan: 4800, earth: { polar: pole, grid: 35, pi, pj } });
const mercMeta = { id: earthTileId(10, 10), worldSpan: 4800, earth: { gi: 10, gj: 10, grid: 80 } };

test('no pole marker on a Mercator tile or a world that is not Earth', () => {
  assert.equal(poleMarkerPlacement(mercMeta), null);
  assert.equal(poleMarkerPlacement({ id: 'demo' }), null);
  assert.equal(poleMarkerPlacement(null), null);
});

test('the pole is at the middle of the pole tile', () => {
  const n = poleMarkerPlacement(polarMeta('n'));
  assert.equal(n.x, 0);
  assert.equal(n.z, 0);
  assert.equal(n.onWater, true);
  const s = poleMarkerPlacement(polarMeta('s'));
  assert.equal(s.x, 0);
  assert.equal(s.z, 0);
  assert.equal(s.onWater, false);
});

test('from a neighbour the pole is whole tiles away', () => {
  const p = poleMarkerPlacement(polarMeta('n', 18, 16));
  assert.equal(p.x, -4800);
  assert.equal(p.z, 4800);
  const q = poleMarkerPlacement(polarMeta('s', 15, 17));
  assert.equal(q.x, 2 * 4800);
  assert.equal(q.z, 0);
});

test('the marker is a flag on a pole with a sign, and the north one stands on a buoy', () => {
  for (const pole of ['n', 's']) {
    const g = createPoleMarker(pole);
    assert.ok(g instanceof THREE.Group);
    assert.equal(g.userData.sign, pole === 'n' ? 'North Pole · 90°N' : 'South Pole · 90°S');
    assert.ok(g.getObjectByName('pole'));
    assert.ok(g.getObjectByName('flag'));
    assert.ok(g.getObjectByName('sign'));
    assert.equal(Boolean(g.getObjectByName('buoy')), pole === 'n');
    const box = new THREE.Box3().setFromObject(g);
    assert.ok(box.max.y > 8 && box.max.y < 40, `height ${box.max.y}`);
  }
  assert.throws(() => createPoleMarker('x'));
});

test('disposePoleMarker frees every geometry, material and the sign texture', () => {
  for (const pole of ['n', 's']) {
    const g = createPoleMarker(pole);
    const things = new Set();
    g.traverse((o) => {
      if (o.geometry) things.add(o.geometry);
      for (const m of [].concat(o.material || [])) {
        things.add(m);
        if (m.map) things.add(m.map);
      }
    });
    assert.ok(things.size >= 8);
    const calls = new Map([...things].map((t) => [t, 0]));
    for (const t of things) {
      const orig = t.dispose.bind(t);
      t.dispose = () => {
        calls.set(t, calls.get(t) + 1);
        orig();
      };
    }
    disposePoleMarker(g);
    for (const [t, n] of calls) assert.equal(n, 1, `${t.type} disposed ${n} times`);
  }
});

/** The marker's `body` and own height after a while. */
function swayed(marker, y) {
  const body = marker.getObjectByName('body');
  let bob = 0;
  for (let t = 0; t < 10; t += 0.3) {
    marker.userData.update(t, y);
    bob = Math.max(bob, Math.abs(body.position.y), Math.abs(body.rotation.x), Math.abs(body.rotation.z));
  }
  return { bob, y: marker.position.y };
}

test('the north flag on the ice has no buoy and does not bob', () => {
  assert.equal(poleMarkerPlacement(polarMeta('n'), { ice: true }).onWater, false);
  const g = createPoleMarker('n', { onIce: true });
  assert.equal(g.userData.sign, 'North Pole · 90°N');
  assert.equal(g.getObjectByName('buoy'), undefined);
  assert.deepEqual(swayed(g, 1.2), { bob: 0, y: 1.2 });
  g.updateMatrixWorld(true);
  const pole = new THREE.Box3().setFromObject(g.getObjectByName('pole'));
  assert.ok(Math.abs(pole.min.y - 1.2) < 1e-6, `its foot at ${pole.min.y}`);
});

test('without ice it keeps its buoy', () => {
  for (const at of [poleMarkerPlacement(polarMeta('n')), poleMarkerPlacement(polarMeta('n'), { ice: false })]) assert.equal(at.onWater, true);
  const g = createPoleMarker('n', { onIce: false });
  assert.ok(g.getObjectByName('buoy'));
  assert.ok(swayed(g, 0).bob > 0.1);
});
