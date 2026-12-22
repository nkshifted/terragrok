import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createVehicles } from '../src/vehicles.js';

const DT = 1 / 60;
const STILL = { throttle: 0, steer: 0, boost: false, action: false };
const WAVE = { y: 1.5, tiltX: 0.2, tiltZ: -0.1, pushX: 1, pushZ: 0 };
const CALM = { y: 0, tiltX: 0, tiltZ: 0, pushX: 0, pushZ: 0 };

/** The canoe and the glider are built here; the others would be downloaded. */
function aboard(kind, swell) {
  const scene = new THREE.Scene();
  const terrain = {
    height: () => (kind === 'canoe' ? -5 : 5),
    lake: () => 0,
    river: () => 0,
    move: (x, z, nx, nz) => ({ x: nx, z: nz, blocked: false }),
  };
  const vehicles = createVehicles({ scene, terrain, swell });
  assert.ok(vehicles.summon(kind, 0, 0, 0.7).ok);
  return { vehicles, group: scene.children[0] };
}

/** The way a group's own up points. */
const up = (group) => new THREE.Vector3(0, 1, 0).applyQuaternion(group.quaternion);

test('a boat is drawn riding the swell, ridden or parked, and its own height does not change', () => {
  for (const ridden of [true, false]) {
    const flat = aboard('canoe', () => CALM);
    const wave = aboard('canoe', () => WAVE);
    for (const { vehicles } of [flat, wave]) {
      if (!ridden) vehicles.dismount({ inPlace: true });
      vehicles.update(DT, STILL, 3);
    }
    assert.ok(Math.abs(wave.group.position.y - flat.group.position.y - 1.5) < 1e-9);
    assert.equal(wave.vehicles.state.y, flat.vehicles.state.y);
    // About the world's axes, whichever way the boat faces
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0.2, 0, -0.1).normalize(), Math.hypot(0.2, 0.1));
    assert.ok(up(wave.group).distanceTo(up(flat.group).applyQuaternion(turn)) < 1e-6);
    assert.ok(wave.vehicles.state.x > 0, 'and nudged along');
    assert.equal(flat.vehicles.state.x, 0);
    // The rider goes with it
    if (!ridden) continue;
    const rider = new THREE.Group();
    wave.vehicles.placeRider(rider);
    assert.ok(up(rider).distanceTo(up(wave.group)) < 1e-6);
  }
});

test('a boat settled is out of the swell', () => {
  const { vehicles, group } = aboard('canoe', () => WAVE);
  vehicles.update(DT, STILL, 0);
  vehicles.settle();
  assert.ok(Math.abs(group.position.y) < 0.2 && up(group).y > 0.998, `${group.position.y}`);
});

test('a glider is drawn the same in swell and with none', () => {
  const [wave, none] = [aboard('glider', () => WAVE), aboard('glider')];
  for (const { vehicles } of [wave, none]) vehicles.update(DT, STILL, 1);
  assert.deepEqual(wave.group.position, none.group.position);
  assert.deepEqual(wave.group.quaternion.toArray(), none.group.quaternion.toArray());
});

test('a boat stays on the water when the ground is put back under the vehicles', () => {
  const { vehicles, group } = aboard('canoe');
  vehicles.dismount({ inPlace: true });
  const { y } = vehicles.state;
  const drawn = group.position.y;
  vehicles.reground();
  assert.equal(vehicles.state.y, y);
  assert.equal(group.position.y, drawn);
  vehicles.release();
  vehicles.reground(); // nothing there: nothing done
});
