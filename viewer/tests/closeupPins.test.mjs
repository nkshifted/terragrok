// The close-ups' pins on the globe page (src/closeupPins.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { flatSpot, globeSpot, labelLeft, nearestPin, pinsWanted, tapPin } from '../src/closeupPins.js';

const DEG = Math.PI / 180;

test('a pin on the globe lands where the camera draws its place', () => {
  for (const box of [{ w: 800, h: 800 }, { w: 402, h: 780 }, { w: 1300, h: 770 }]) {
    for (const view of [{ lat: 25, lon: 10, dist: 4.3 }, { lat: -40, lon: 170, dist: 1.6 }]) {
      // As createGlobe sets them up
      const camera = new THREE.PerspectiveCamera((2 * Math.atan(Math.tan(15 * DEG) * Math.max(box.h / box.w, 1))) / DEG, box.w / box.h, 0.1, 50);
      camera.position.set(0, 0, view.dist);
      camera.updateMatrixWorld();
      const globe = new THREE.Object3D();
      globe.rotation.set(view.lat * DEG, -view.lon * DEG, 0, 'XYZ');
      globe.updateMatrixWorld();
      const [lat, lon] = [view.lat + 12, view.lon + 14];
      const c = Math.cos(lat * DEG);
      const p = new THREE.Vector3(c * Math.sin(lon * DEG), Math.sin(lat * DEG), c * Math.cos(lon * DEG));
      p.applyMatrix4(globe.matrixWorld).project(camera);
      const spot = globeSpot({ lat, lon }, view, box);
      assert.ok(spot.seen);
      assert.ok(Math.abs(spot.x - ((p.x + 1) / 2) * box.w) < 1e-6, `x ${spot.x}`);
      assert.ok(Math.abs(spot.y - ((1 - p.y) / 2) * box.h) < 1e-6, `y ${spot.y}`);
    }
  }
});

test('a pin past the edge of the globe is not seen, nearer in when the camera is close', () => {
  const box = { w: 800, h: 800 };
  const at = (lon, dist) => globeSpot({ lat: 0, lon }, { lat: 0, lon: 0, dist }, box).seen;
  assert.equal(at(180, 4.3), false);
  assert.equal(at(70, 4.3), true); // the horizon is acos(1 / 4.3) = 76.6 degrees away
  assert.equal(at(80, 4.3), false);
  assert.equal(at(40, 1.25), false); // acos(1 / 1.25) = 36.9
});

test('a pin on the flat map follows its zoom, and a pole has none', () => {
  const box = { w: 400, h: 400 };
  assert.deepEqual(flatSpot({ lat: 0, lon: 0 }, { zoom: 1, u: 0.5, v: 0.5 }, box), { x: 200, y: 200, seen: true });
  const near = flatSpot({ lat: 0, lon: 90 }, { zoom: 2, u: 0.5, v: 0.5 }, box);
  assert.ok(Math.abs(near.x - 400) < 1e-9);
  assert.equal(flatSpot({ lat: 88, lon: 0 }, { zoom: 1, u: 0.5, v: 0.5 }, box).seen, false);
});

test('the pointer takes the nearest pin in reach, and none that is hidden', () => {
  const pins = [
    { id: 'a', x: 100, y: 100, seen: true },
    { id: 'b', x: 112, y: 100, seen: true },
    { id: 'c', x: 300, y: 100, seen: false },
  ];
  // The middle of a pin's head is 15 px above its tip
  assert.equal(nearestPin(pins, 110, 85, 24)?.id, 'b');
  assert.equal(nearestPin(pins, 101, 85, 24)?.id, 'a');
  assert.equal(nearestPin(pins, 300, 85, 24), null);
  assert.equal(nearestPin(pins, 200, 85, 24), null);
});

test('a first tap names a pin, a second opens it, another pin is named instead', () => {
  assert.deepEqual(tapPin(null, 'a'), { named: 'a', open: false });
  assert.deepEqual(tapPin('a', 'a'), { named: 'a', open: true });
  assert.deepEqual(tapPin('a', 'b'), { named: 'b', open: false });
});

test('pins show until the visitor hides them', () => {
  assert.equal(pinsWanted(null), true);
  assert.equal(pinsWanted('shown'), true);
  assert.equal(pinsWanted('hidden'), false);
});

test('a name near the side of the map stays on it', () => {
  assert.equal(labelLeft(200, 80, 400), 160);
  assert.equal(labelLeft(10, 80, 400), 6);
  assert.equal(labelLeft(395, 80, 400), 314);
});
