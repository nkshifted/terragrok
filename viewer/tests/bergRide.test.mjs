import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { bergTop, createBergRide } from '../src/bergRide.js';
import { bergKind, bergPose, createBergField } from '../src/icebergs.js';
import { buildBergShape } from '../src/icebergShape.js';

const DT = 1 / 60;
const STEEPNESS = [0.55, 0.7, 0.9, 1.05]; // one of each kind

function setUp({ water = () => 0, vScale = 1, ...berg } = {}) {
  const field = createBergField({ isSea: () => true });
  field.add([{ x: 0, z: 0, r: 9, h: 9 * STEEPNESS[0], seed: 0.4, born: 0, vx: 0, vz: 0, ...berg }]);
  let now = 100;
  field.step(DT, now);
  const ride = createBergRide({ field, waterAt: water, vScale: () => vScale });
  const walker = { pos: { x: 0, y: 0, z: 0 }, velY: 0, grounded: true };
  /** One frame on foot, as main.js has it; `way` is a step in units a second. */
  const frame = (way = null) => {
    now += DT;
    field.step(DT, now);
    ride.carry(walker);
    if (way) {
      const [x, z] = [walker.pos.x + way[0] * DT, walker.pos.z + way[1] * DT];
      if (!ride.move(walker, x, z, DT)) [walker.pos.x, walker.pos.z] = [x, z];
    }
    if (ride.on && walker.grounded) ride.settle(walker, DT);
    ride.done(walker);
  };
  const stand = (x = 0, z = 0) => {
    Object.assign(walker.pos, { x, z });
    ride.land(walker, ride.topAt(x, z));
    ride.done(walker);
  };
  return { field, ride, walker, frame, stand, time: () => now, skip: (s) => (now += s) };
}

test('the footing is the top of the ice as three.js draws it', () => {
  for (const [kind, steepness] of STEEPNESS.entries()) {
    const berg = { r: 9, h: 9 * steepness, seed: 0.37, scale: 0.8, born: 0 };
    assert.equal(bergKind(berg), kind);
    const shape = buildBergShape(kind);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(shape.position, 3));
    geo.setIndex(new THREE.BufferAttribute(shape.index, 1));
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const now = 3; // still tipping
    const pose = bergPose(berg, now);
    mesh.rotation.set(pose.turnX, pose.turnY, pose.turnZ);
    mesh.position.y = pose.y;
    mesh.scale.set(pose.across, pose.up, pose.across);
    mesh.updateMatrixWorld();
    let met = 0;
    for (let x = -8; x <= 8; x += 1.7) {
      for (let z = -8; z <= 8; z += 1.7) {
        const ray = new THREE.Raycaster(new THREE.Vector3(x, 50, z), new THREE.Vector3(0, -1, 0));
        const hit = ray.intersectObject(mesh)[0];
        const top = bergTop(berg, x, z, now);
        assert.equal(top === null, !hit, `${kind} at ${x}, ${z}`);
        if (!hit) continue;
        met++;
        assert.ok(Math.abs(top - hit.point.y) < 1e-3, `${top} and ${hit.point.y}`);
      }
    }
    assert.ok(met > 30);
  }
});

test('one who stands on a drifting berg goes with it, and up and down with the water', () => {
  let level = 0;
  const { walker, frame, stand, ride } = setUp({ vx: 1, water: () => level });
  stand(1, 1);
  const { x, y, z } = walker.pos;
  for (let i = 0; i < 600; i++) {
    level = 0.4 * Math.sin(i / 60);
    frame();
    assert.ok(Math.abs(walker.pos.y - ride.topAt(walker.pos.x, walker.pos.z).y) < 1e-9);
  }
  assert.ok(Math.abs(walker.pos.x - x - 10) < 0.05 && walker.pos.z === z);
  assert.ok(Math.abs(walker.pos.y - y) < 1);
});

test('a swimmer who keeps on climbs out onto every kind of berg', () => {
  for (const steepness of STEEPNESS) {
    for (const turn of [0, 1, 2, 3, 4, 5]) {
      const { ride, walker, frame } = setUp({ h: 9 * steepness });
      const way = [Math.cos(turn), Math.sin(turn)];
      Object.assign(walker.pos, { x: -12 * way[0], y: -0.4, z: -12 * way[1] });
      let seconds = 0;
      let last = walker.pos.y;
      while (!(ride.on && !ride.climbing && Math.hypot(walker.pos.x, walker.pos.z) < 4)) {
        frame([way[0] * 14, way[1] * 14]);
        assert.ok(walker.pos.y - last <= 7 * DT + 0.03, 'no jumps up');
        last = walker.pos.y;
        assert.ok((seconds += DT) < 8, `stuck at ${walker.pos.x}, ${walker.pos.y}, ${walker.pos.z}`);
      }
      assert.ok(walker.pos.y > 1);
    }
  }
});

test('off the edge is a fall, and the berg is left', () => {
  const { ride, walker, frame, stand } = setUp({ h: 9 * STEEPNESS[0] });
  stand();
  for (let i = 0; i < 120 && walker.grounded; i++) frame([14, 0]);
  assert.equal(walker.grounded, false);
  assert.ok(Math.hypot(walker.pos.x, walker.pos.z) > 4);
  for (let i = 0; i < 60; i++) frame([14, 0]);
  assert.equal(ride.topAt(walker.pos.x, walker.pos.z), null);
});

test('a berg lets go of its rider when it is too small, is taken away, or they are put elsewhere', () => {
  const melting = setUp();
  melting.stand();
  melting.skip(490); // at 590 s a twelfth is left
  melting.frame();
  assert.equal(melting.ride.on, false);
  assert.equal(melting.walker.grounded, false);

  const cleared = setUp();
  cleared.stand();
  cleared.field.clear();
  cleared.frame();
  assert.equal(cleared.ride.on, false);

  const moved = setUp({ vx: 1 });
  moved.stand();
  moved.walker.pos.x = 500;
  moved.frame();
  assert.equal(moved.ride.on, false);
  assert.equal(moved.walker.pos.x, 500);
});

test('the smallest pieces that calve can be swum onto, jumped onto and stepped onto from a boat', () => {
  for (const steepness of STEEPNESS) {
    const small = { r: 2, h: 2 * steepness };
    const swum = setUp(small);
    Object.assign(swum.walker.pos, { x: -5, y: -0.4 });
    for (let i = 0; i < 200 && !(swum.ride.on && !swum.ride.climbing); i++) swum.frame([5, 0]);
    assert.ok(swum.ride.on && swum.walker.pos.y > 0.2, `swum onto ${steepness}`);

    const { ride, walker } = setUp(small);
    const top = ride.topAt(0, 0);
    walker.pos.y = top.y - 0.2;
    walker.grounded = false;
    assert.ok(ride.meet(walker, top.y + 0.2, DT) && ride.on, `jumped onto ${steepness}`);
    assert.ok(setUp(small).ride.landing(6, 0, 10), `stepped onto ${steepness}`);
    assert.equal(ride.radius, 2);
  }
});

test('the last of a melted berg, and those still coming up, carry nobody', () => {
  assert.equal(setUp({ r: 1.4, h: 1 }).ride.topAt(0, 0), null);
  assert.equal(setUp({ born: 98 }).ride.topAt(0, 0), null);
  assert.ok(setUp({ born: null }).ride.topAt(0, 0));
});

test('from a boat one steps onto the ice near its edge', () => {
  for (const steepness of STEEPNESS) {
    const { ride } = setUp({ h: 9 * steepness });
    const spot = ride.landing(14, 0, 10);
    assert.ok(spot && spot.x > 0 && spot.x < 9 && spot.distance > 4, JSON.stringify(spot));
    assert.equal(ride.topAt(spot.x, spot.z).y, spot.top.y);
    assert.equal(ride.landing(30, 0, 10), null);
  }
});

test('the vertical scale raises the footing too', () => {
  const [one, two] = [setUp(), setUp({ vScale: 2 })];
  assert.ok(Math.abs(two.ride.topAt(0, 0).y - 2 * one.ride.topAt(0, 0).y) < 1e-9);
});

test('a jump on a berg rises clear of it, goes along with it, and lands on it again', () => {
  const { ride, walker, frame, stand, time } = setUp({ vx: 1 });
  stand();
  const from = walker.pos.y;
  walker.grounded = false;
  let velY = 22;
  let high = 0;
  for (let i = 0; i < 120 && !walker.grounded; i++) {
    frame();
    velY -= 58 * DT;
    walker.pos.y += velY * DT;
    high = Math.max(high, walker.pos.y);
    const top = ride.topAt(walker.pos.x, walker.pos.z);
    if (walker.pos.y <= top.y) ride.land(walker, top);
  }
  assert.ok(high > from + 3, `it rose ${high - from}`);
  assert.ok(walker.grounded && ride.on);
  assert.ok(Math.abs(walker.pos.x - (time() - 100)) < 0.05, 'over the same place on the berg');
});

test('one who comes against its side in the air climbs from there, and is not put on top', () => {
  const { ride, walker } = setUp();
  Object.assign(walker.pos, { x: 2, y: 0.5, z: 0 });
  walker.grounded = false;
  assert.ok(ride.meet(walker, 0.8, DT));
  assert.ok(ride.on && ride.climbing && walker.grounded && walker.pos.y <= 0.8 + 7 * DT + 1e-9, `${walker.pos.y}`);
  // From above it is a landing, and clear of it nothing
  const top = ride.topAt(2, 0).y;
  Object.assign(walker.pos, { y: top - 0.3 });
  walker.grounded = false;
  assert.ok(ride.meet(walker, top + 0.1, DT));
  assert.ok(walker.pos.y === top && !ride.climbing);
  walker.pos.y = top + 1;
  assert.equal(ride.meet(walker, top + 2, DT), false);
});

test('a climber whose height is set by something else goes on from where they were', () => {
  const { ride, walker, frame } = setUp();
  Object.assign(walker.pos, { x: -12, y: -0.4 });
  for (let i = 0; i < 300 && !(ride.climbing && walker.pos.y > 1.5); i++) frame([13, 0]);
  const { y } = walker.pos;
  assert.ok(ride.climbing && y > 1.5);
  walker.pos.y = 0.2; // as when the ground is stitched again
  frame([13, 0]);
  assert.ok(walker.pos.y >= y);
});
