import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createBergField } from '../src/icebergs.js';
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

/** A canoe among icebergs, on a sea that is all there is unless `water` says less. */
function amongBergs(list, water = () => true) {
  const bergs = createBergField({ isSea: () => true });
  bergs.add(list.map((b) => ({ x: 0, z: 0, r: 8, h: 6, seed: 0.4, born: -50, vx: 0, vz: 0, ...b })));
  const terrain = {
    height: (x, z) => (water(x, z) ? -5 : 5),
    lake: () => 0,
    river: () => 0,
    move: (x, z, nx, nz) => ({ x: nx, z: nz, blocked: false }),
    obstacle: (x, z) => bergs.obstacle(x, z),
  };
  const vehicles = createVehicles({ scene: new THREE.Scene(), terrain, bergs });
  assert.ok(vehicles.summon('canoe', 0, 0, 0).ok);
  let now = 0;
  const run = (seconds) => {
    for (let i = 0; i < seconds * 60; i++) {
      bergs.step(DT, (now += DT));
      vehicles.update(DT, STILL, now);
    }
  };
  return { bergs, vehicles, run };
}

test('a drifting berg pushes a boat, sailed or parked, even one that was held before', () => {
  for (const ridden of [true, false]) {
    const { bergs, vehicles, run } = amongBergs([{ x: 16, vx: -1 }]);
    if (!ridden) vehicles.dismount({ inPlace: true });
    vehicles.state.held = true;
    run(20);
    assert.ok(vehicles.state.x < -10, `at ${vehicles.state.x}`);
    assert.ok(bergs.obstacle(vehicles.state.x, vehicles.state.z) < 0.1);
  }
});

test('several bergs against a boat that cannot get away all wait', () => {
  const strait = (x, z) => Math.abs(z) < 1 && Math.abs(x) < 1;
  const { bergs, vehicles, run } = amongBergs([{ x: 16, vx: -1 }, { x: -16, vx: 1 }, { z: 16, vz: -0.8 }], strait);
  run(120);
  assert.ok(bergs.obstacle(vehicles.state.x, vehicles.state.z) < 0.3, `${bergs.obstacle(vehicles.state.x, vehicles.state.z)}`);
});

/** Vehicles on flat ground whose models come from `load`, and how to see what is drawn of them. */
function garage(load) {
  const scene = new THREE.Scene();
  const terrain = { height: () => 5, lake: () => 0, river: () => 0, move: (x, z, nx, nz) => ({ x: nx, z: nz, blocked: false }) };
  const loads = [];
  const vehicles = createVehicles({ scene, terrain, loadModel: (url) => (loads.push(url), load(url)) });
  const drawn = () => {
    const names = new Set();
    scene.traverseVisible((o) => o.isMesh && names.add(o.name === 'model' ? 'model' : 'stand-in'));
    return [...names].join();
  };
  return { vehicles, loads, drawn, scene };
}

function fakeModel() {
  const scene = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 2), new THREE.MeshBasicMaterial());
  mesh.name = 'model';
  scene.add(mesh);
  return { scene, animations: [] };
}
const settled = () => new Promise((r) => setImmediate(r));

test('a car or horse loaded ahead is drawn as its model from the start, every time, and loaded once', async () => {
  const { vehicles, loads, drawn } = garage(async () => fakeModel());
  await vehicles.preload();
  const before = loads.length;
  for (const kind of ['jeep', 'horse', 'jeep', 'horse']) {
    vehicles.summon(kind, 0, 0, 0);
    assert.equal(drawn(), 'model', kind);
  }
  assert.equal(loads.length, before);
});

test('letting a vehicle go keeps the loaded model for the next', async () => {
  const gltf = fakeModel();
  let disposed = 0;
  gltf.scene.children[0].geometry.addEventListener('dispose', () => disposed++);
  const { vehicles, scene } = garage(async () => gltf);
  await vehicles.preload();
  vehicles.summon('horse', 0, 0, 0);
  vehicles.release();
  assert.equal(scene.children.length, 0);
  assert.equal(disposed, 0);
});

test('a model still loading: nothing at first, and the stand-in only if it is slow', async () => {
  let arrive;
  const { vehicles, drawn } = garage(() => new Promise((r) => (arrive = r)));
  vehicles.summon('horse', 0, 0, 0);
  assert.equal(drawn(), '');
  for (let t = 0; t < 1; t += DT) vehicles.update(DT, STILL, t);
  assert.equal(drawn(), '');
  for (let t = 1; t < 2; t += DT) vehicles.update(DT, STILL, t);
  assert.equal(drawn(), 'stand-in');
  arrive(fakeModel());
  await settled();
  assert.equal(drawn(), 'model');
});

test('a model that cannot be had leaves the stand-in, and the next summon tries again', async (t) => {
  t.mock.method(console, 'warn', () => {});
  let works = false;
  const { vehicles, drawn } = garage(async () => {
    if (!works) throw new Error('offline');
    return fakeModel();
  });
  vehicles.summon('horse', 0, 0, 0);
  await settled();
  assert.equal(drawn(), 'stand-in');
  works = true;
  vehicles.release();
  vehicles.summon('horse', 0, 0, 0);
  await settled();
  assert.equal(drawn(), 'model');
});

test('a car parked at the edge of a floe is drawn where it is put when that edge moves', () => {
  let edge = 0;
  const scene = new THREE.Scene();
  const terrain = {
    height: (x) => (x <= edge ? 1.2 : -8),
    ice: (x) => x <= edge,
    lake: () => 0,
    move: (x, z, nx, nz) => ({ x: nx, z: nz, blocked: false }),
  };
  const vehicles = createVehicles({ scene, terrain, loadModel: () => new Promise(() => {}) });
  assert.ok(vehicles.summon('jeep', 0, 0, 0).ok);
  vehicles.dismount();
  edge = -2;
  vehicles.reground();
  const { x, y } = vehicles.state;
  assert.ok(x <= -2 && x > -5 && y === 1.2, `at ${x}, ${y}`);
  assert.equal(scene.children[0].position.x, x);
});
