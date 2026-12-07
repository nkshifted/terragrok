/**
 * Summonable vehicles: their meshes and the mount / dismount bookkeeping. How each one moves
 * is in vehiclePhysics.js.
 *
 * One vehicle exists at a time. Summoning puts the player on it; dismounting leaves it parked
 * (a glider is packed away) until it is mounted again or another is summoned.
 *
 * Each builder returns { group, seat, animate(state, dt, t) }, front towards -Z like the
 * explorer group and in explorer scale (the character stands 3.3 units tall); `seat` is where
 * the rider's origin goes, in the vehicle's frame. The builders make a stand-in from primitives
 * that is on screen at once. MODELS then swaps in a downloaded glTF (packed by
 * experiments/pack_vehicles.py) when it has loaded; the glider and the canoe have none and are
 * simply what their builders make, as are the car skins whose MODELS entry has `build` and no
 * `url`. A builder may also set `hideRider` (a closed cab).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VEHICLES, createVehicleState, findNearby, stepVehicle, summonSpot } from './vehiclePhysics.js';

const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.82, flatShading: true, ...extra });

function box(parent, w, h, d, material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  m.castShadow = true;
  parent.add(m);
  return m;
}

function tube(parent, radius, from, to, material) {
  const a = new THREE.Vector3(...from);
  const b = new THREE.Vector3(...to);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, a.distanceTo(b), 6), material);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  m.castShadow = true;
  parent.add(m);
  return m;
}

/** A flat outline in X/Z (z negative = bow) extruded downwards from y = top. */
function hullSlab(outline, depth, top, material) {
  const shape = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, z)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
  geo.rotateX(Math.PI / 2); // shape y -> z, extrusion -> downwards
  const m = new THREE.Mesh(geo, material);
  m.position.y = top;
  m.castShadow = true;
  return m;
}

function buildBoat() {
  const group = new THREE.Group();
  const outline = (s) => [
    [-1.7 * s, 4.3 * s],
    [1.7 * s, 4.3 * s],
    [1.9 * s, 1.0 * s],
    [1.3 * s, -3.0 * s],
    [0, -5.2 * s],
    [-1.3 * s, -3.0 * s],
    [-1.9 * s, 1.0 * s],
  ];
  group.add(hullSlab(outline(1), 1.5, 1.0, mat('#b9552f')));
  group.add(hullSlab(outline(1.06), 0.16, 1.08, mat('#f1e6cf')));
  group.add(hullSlab(outline(0.84), 0.1, 1.1, mat('#5b3a22'))); // the well of the boat
  const wood = mat('#c9a26b');
  box(group, 3.0, 0.18, 0.8, wood, 0, 1.25, 1.2);
  box(group, 2.6, 0.18, 0.7, wood, 0, 1.25, -1.6);
  box(group, 0.7, 1.3, 0.8, mat('#30363d'), 0, 1.5, 4.5); // outboard motor
  box(group, 0.16, 0.16, 1.5, mat('#30363d'), 0.5, 1.9, 3.6);
  return {
    group,
    seat: new THREE.Vector3(0, 0.35, 1.2),
    animate(state, dt, t) {
      const run = Math.min(1, Math.abs(state.speed) / VEHICLES.boat.maxSpeed);
      group.position.y += Math.sin(t * 1.7) * 0.12;
      group.rotation.x += Math.sin(t * 1.3) * 0.025 + run * 0.07; // the bow lifts under power
      group.rotation.z += Math.sin(t * 1.1 + 1) * 0.03;
    },
  };
}

/** A slim open canoe, 1.5 wide: narrow enough for a creek. Built here; there is no model. */
function buildCanoe() {
  const group = new THREE.Group();
  const outline = (w, l) => [
    [0, -3.7 * l],
    [0.5 * w, -2.5 * l],
    [0.75 * w, -0.9 * l],
    [0.75 * w, 0.9 * l],
    [0.5 * w, 2.5 * l],
    [0, 3.7 * l],
    [-0.5 * w, 2.5 * l],
    [-0.75 * w, 0.9 * l],
    [-0.75 * w, -0.9 * l],
    [-0.5 * w, -2.5 * l],
  ];
  group.add(hullSlab(outline(1, 1), 0.8, 0.62, mat('#2f7d5b')));
  group.add(hullSlab(outline(1.08, 1.01), 0.1, 0.68, mat('#d9c08a')));
  group.add(hullSlab(outline(0.8, 0.9), 0.06, 0.7, mat('#3a2a1c'))); // the open inside
  const wood = mat('#c9a26b');
  box(group, 1.3, 0.1, 0.3, wood, 0, 0.72, -1.5);
  box(group, 1.3, 0.1, 0.3, wood, 0, 0.72, 1.9);
  // A paddle laid across the gunwales in front of the paddler
  const paddle = new THREE.Group();
  tube(paddle, 0.05, [-1.5, 0, 0], [1.1, 0, 0], wood);
  box(paddle, 0.75, 0.05, 0.36, wood, 1.45, 0, 0);
  paddle.position.set(0, 0.8, -0.35);
  paddle.rotation.y = 0.25;
  group.add(paddle);
  return {
    group,
    seat: new THREE.Vector3(0, -0.42, 0.75),
    animate(state, dt, t) {
      group.position.y += Math.sin(t * 2.1) * 0.06;
      group.rotation.z += Math.sin(t * 1.6) * 0.035;
      // The paddle dips side to side with the stroke
      const stroke = Math.min(1, Math.abs(state.speed) / 12);
      paddle.rotation.z = Math.sin(t * 4.2) * 0.45 * stroke;
    },
  };
}

function buildJeep() {
  const group = new THREE.Group();
  const paint = mat('#5f7a3c');
  const dark = mat('#23272b');
  box(group, 3.5, 0.9, 7.2, paint, 0, 1.75, 0);
  box(group, 3.3, 0.75, 2.3, paint, 0, 2.5, -2.4); // bonnet
  box(group, 3.5, 0.95, 0.22, paint, 0, 2.65, 3.5); // tailgate
  box(group, 0.22, 0.95, 3.4, paint, -1.64, 2.65, 1.8);
  box(group, 0.22, 0.95, 3.4, paint, 1.64, 2.65, 1.8);
  box(group, 3.6, 0.3, 0.5, dark, 0, 1.4, -3.75); // bumpers
  box(group, 3.6, 0.3, 0.5, dark, 0, 1.4, 3.75);
  const glass = mat('#9fd0e6', { transparent: true, opacity: 0.45 });
  const screen = box(group, 3.2, 1.2, 0.1, glass, 0, 3.45, -1.2);
  screen.rotation.x = -0.2;
  tube(group, 0.09, [-1.6, 2.9, -1.1], [-1.6, 4.1, -1.35], dark);
  tube(group, 0.09, [1.6, 2.9, -1.1], [1.6, 4.1, -1.35], dark);
  tube(group, 0.1, [-1.6, 3.0, 1.2], [-1.6, 4.6, 1.2], dark); // roll bar
  tube(group, 0.1, [1.6, 3.0, 1.2], [1.6, 4.6, 1.2], dark);
  tube(group, 0.1, [-1.6, 4.6, 1.2], [1.6, 4.6, 1.2], dark);
  const seatMat = mat('#3b2f26');
  for (const x of [-0.8, 0.8]) {
    box(group, 1.2, 0.3, 1.3, seatMat, x, 2.25, 0.5);
    box(group, 1.2, 1.5, 0.28, seatMat, x, 2.9, 1.2);
  }
  const wheelGeo = new THREE.CylinderGeometry(0.98, 0.98, 0.75, 12);
  wheelGeo.rotateZ(Math.PI / 2);
  const wheels = [];
  for (const [x, z] of [
    [-1.85, -2.45],
    [1.85, -2.45],
    [-1.85, 2.45],
    [1.85, 2.45],
  ]) {
    const w = new THREE.Mesh(wheelGeo, dark);
    w.position.set(x, 0.98, z);
    w.castShadow = true;
    group.add(w);
    wheels.push(w);
    box(w, 0.8, 0.5, 0.5, mat('#8d949b'), 0, 0, 0); // hub, so the spin is visible
  }
  const spare = new THREE.Mesh(wheelGeo, dark);
  spare.rotation.y = Math.PI / 2;
  spare.position.set(0, 2.7, 3.95);
  group.add(spare);
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.07, 6, 14), dark);
  wheel.position.set(-0.8, 3.05, -0.75);
  wheel.rotation.x = -0.5;
  group.add(wheel);
  for (const x of [-1.15, 1.15]) box(group, 0.5, 0.4, 0.1, mat('#fff3c4', { emissive: '#665b2a' }), x, 2.45, -3.6);
  return {
    group,
    seat: new THREE.Vector3(-0.8, 1.42, 0.55),
    animate(state, dt) {
      for (const w of wheels) w.rotation.x -= (state.speed / 0.98) * dt;
      wheel.rotation.z = -state.steer * 0.9;
    },
  };
}

function buildHorse() {
  const group = new THREE.Group();
  const coat = mat('#7a4a2a');
  const dark = mat('#2a1b12');
  const body = new THREE.Group();
  group.add(body);
  box(body, 1.35, 1.55, 3.7, coat, 0, 2.75, 0);
  box(body, 1.25, 1.35, 1.0, coat, 0, 2.85, -2.1); // chest
  const neck = box(body, 0.75, 1.9, 0.95, coat, 0, 3.75, -2.35);
  neck.rotation.x = 0.55;
  const head = box(body, 0.62, 0.7, 1.5, coat, 0, 4.45, -3.2);
  head.rotation.x = 0.35;
  box(body, 0.14, 0.3, 0.14, coat, -0.22, 4.95, -2.75);
  box(body, 0.14, 0.3, 0.14, coat, 0.22, 4.95, -2.75);
  const mane = box(body, 0.2, 1.7, 0.5, dark, 0, 4.05, -1.95);
  mane.rotation.x = 0.55;
  const tail = box(body, 0.26, 1.7, 0.26, dark, 0, 2.7, 2.05);
  tail.rotation.x = 0.35;
  box(body, 1.45, 0.22, 1.4, mat('#3a2a20'), 0, 3.6, 0.1); // saddle
  box(body, 1.5, 0.5, 0.2, mat('#3a2a20'), 0, 3.4, -0.45);
  const legs = [];
  for (const [x, z, phase] of [
    [-0.45, -1.5, 0],
    [0.45, -1.5, Math.PI],
    [-0.45, 1.5, Math.PI],
    [0.45, 1.5, 0],
  ]) {
    const hip = new THREE.Group();
    hip.position.set(x, 2.05, z);
    box(hip, 0.4, 2.05, 0.42, coat, 0, -1.0, 0);
    box(hip, 0.44, 0.3, 0.46, dark, 0, -1.9, 0);
    group.add(hip);
    legs.push({ hip, phase });
  }
  let gait = 0;
  return {
    group,
    seat: new THREE.Vector3(0, 2.72, 0.15),
    animate(state, dt) {
      const run = Math.min(1.6, Math.abs(state.speed) / VEHICLES.horse.maxSpeed);
      gait += dt * (4 + run * 9) * Math.sign(state.speed || 1);
      const swing = Math.min(0.75, run * 0.8);
      for (const { hip, phase } of legs) hip.rotation.x = Math.sin(gait + phase) * swing;
      body.position.y = Math.abs(Math.sin(gait)) * 0.16 * Math.min(1, run);
      tail.rotation.x = 0.35 + run * 0.5;
    },
    riderBob: () => body.position.y,
  };
}

function buildGlider() {
  const group = new THREE.Group();
  const Y = 2.7; // the wing rides above the pilot
  const pts = { nose: [0, Y, -3.4], tail: [0, Y, 2.6], l: [-9.5, Y + 0.7, 3.0], r: [9.5, Y + 0.7, 3.0], li: [-3.6, Y + 0.25, 2.2], ri: [3.6, Y + 0.25, 2.2] };
  const panel = (verts, color) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts.flat(), 3));
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, mat(color, { side: THREE.DoubleSide, roughness: 0.6 }));
    m.castShadow = true;
    group.add(m);
  };
  panel([pts.nose, pts.li, pts.tail, pts.nose, pts.tail, pts.ri], '#f2c230');
  panel([pts.nose, pts.l, pts.li, pts.nose, pts.ri, pts.r], '#d9482f');
  const frame = mat('#c9ced3', { roughness: 0.4 });
  tube(group, 0.08, pts.nose, pts.tail, frame);
  tube(group, 0.08, pts.nose, pts.l, frame);
  tube(group, 0.08, pts.nose, pts.r, frame);
  tube(group, 0.07, [-5.2, Y + 0.4, 0.2], [5.2, Y + 0.4, 0.2], frame);
  tube(group, 0.06, [0, Y, -0.3], [-1.3, 0.2, -1.5], frame); // control frame
  tube(group, 0.06, [0, Y, -0.3], [1.3, 0.2, -1.5], frame);
  tube(group, 0.07, [-1.3, 0.2, -1.5], [1.3, 0.2, -1.5], frame);
  tube(group, 0.03, [0, Y, 0.3], [0, 0.5, 0.6], mat('#30363d')); // harness strap
  return { group, seat: new THREE.Vector3(0, 0, 0.4), animate() {} };
}

/** Wheels (front towards -Z) that roll with the speed; returns their animate step. */
function wheelSet(group, spots, radius, width, tyre, hub) {
  const geo = new THREE.CylinderGeometry(radius, radius, width, 14);
  geo.rotateZ(Math.PI / 2);
  const wheels = spots.map(([x, z, r = radius]) => {
    const w = new THREE.Mesh(r === radius ? geo : geo.clone().scale(1, r / radius, r / radius), tyre);
    w.position.set(x, r, z);
    w.castShadow = true;
    w.userData.r = r;
    group.add(w);
    box(w, width + 0.06, r * 0.5, r * 0.5, hub, 0, 0, 0); // hub, so the spin is visible
    return w;
  });
  return (state, dt) => {
    for (const w of wheels) w.rotation.x -= (state.speed / w.userData.r) * dt;
  };
}

const lamp = () => mat('#fff3c4', { emissive: '#665b2a' });
const glassMat = () => mat('#9fd0e6', { transparent: true, opacity: 0.45 });

/** A delivery van: one tall closed box, the driver inside. */
function buildVan() {
  const group = new THREE.Group();
  const paint = mat('#e8e4da');
  const dark = mat('#23272b');
  const tint = mat('#2b3a46', { roughness: 0.3 });
  box(group, 3.5, 3.0, 6.0, paint, 0, 2.95, 0.9); // the load box and cab, one shell
  box(group, 3.4, 1.7, 1.7, paint, 0, 2.3, -2.95); // the short bonnet
  const screen = box(group, 3.2, 1.35, 0.12, tint, 0, 3.75, -2.25);
  screen.rotation.x = -0.35;
  box(group, 3.56, 0.9, 1.9, tint, 0, 3.75, -1.15); // side windows of the cab
  box(group, 3.56, 0.5, 6.0, mat('#3d7fb8'), 0, 2.1, 0.9); // a stripe along the side
  box(group, 3.6, 0.35, 0.4, dark, 0, 1.45, -3.85); // bumpers
  box(group, 3.6, 0.35, 0.4, dark, 0, 1.45, 3.95);
  for (const x of [-1.15, 1.15]) box(group, 0.55, 0.4, 0.1, lamp(), x, 2.6, -3.82);
  const roll = wheelSet(group, [[-1.6, -2.6], [1.6, -2.6], [-1.6, 2.6], [1.6, 2.6]], 0.85, 0.6, dark, mat('#8d949b'));
  return { group, seat: new THREE.Vector3(-0.8, 1.6, -1.0), hideRider: true, animate: roll };
}

/** A box lorry: a cab up front, a tall cargo box behind, twin rear axles. */
function buildTruck() {
  const group = new THREE.Group();
  const cab = mat('#b8322a');
  const dark = mat('#23272b');
  const tint = mat('#2b3a46', { roughness: 0.3 });
  box(group, 3.2, 0.45, 10.2, dark, 0, 1.35, 0.6); // the chassis
  box(group, 3.6, 3.1, 2.9, cab, 0, 3.0, -3.3); // cab
  box(group, 3.3, 1.2, 0.12, tint, 0, 3.75, -4.78); // windscreen
  box(group, 3.66, 1.0, 1.4, tint, 0, 3.75, -3.5); // cab side windows
  box(group, 3.8, 3.9, 6.6, mat('#d7d9dc'), 0, 3.7, 1.95); // the cargo box
  box(group, 3.86, 0.45, 6.6, mat('#2f5f9e'), 0, 4.6, 1.95); // a band of livery on it
  box(group, 3.7, 0.4, 0.4, dark, 0, 1.25, -4.9);
  for (const x of [-1.2, 1.2]) box(group, 0.55, 0.4, 0.1, lamp(), x, 2.0, -4.78);
  const roll = wheelSet(group, [[-1.6, -3.4], [1.6, -3.4], [-1.6, 2.6], [1.6, 2.6], [-1.6, 4.4], [1.6, 4.4]], 0.95, 0.7, dark, mat('#8d949b'));
  return { group, seat: new THREE.Vector3(-0.8, 1.95, -3.2), hideRider: true, animate: roll };
}

/** A wheel loader: big tyres, a glass cab on top and a bucket on two arms out front. */
function buildTractorShovel() {
  const group = new THREE.Group();
  const yellow = mat('#e2a21b');
  const dark = mat('#23272b');
  const steel = mat('#6f757b');
  box(group, 3.0, 1.6, 6.2, yellow, 0, 2.2, 0.4); // the body
  box(group, 3.1, 1.3, 2.0, yellow, 0, 2.3, 3.3); // the engine and counterweight at the back
  box(group, 2.7, 0.2, 2.4, dark, 0, 3.1, 0.6); // the cab floor
  const glass = glassMat();
  box(group, 2.7, 2.4, 0.1, glass, 0, 4.3, -0.6);
  box(group, 2.7, 2.4, 0.1, glass, 0, 4.3, 1.8);
  box(group, 0.1, 2.4, 2.4, glass, -1.35, 4.3, 0.6);
  box(group, 0.1, 2.4, 2.4, glass, 1.35, 4.3, 0.6);
  box(group, 3.0, 0.22, 2.8, yellow, 0, 5.6, 0.6); // the cab roof
  for (const [x, z] of [[-1.3, -0.55], [1.3, -0.55], [-1.3, 1.75], [1.3, 1.75]]) tube(group, 0.07, [x, 3.2, z], [x, 5.5, z], dark);
  box(group, 1.1, 0.3, 1.0, mat('#3b2f26'), 0, 3.4, 0.95); // the seat
  box(group, 1.1, 1.1, 0.25, mat('#3b2f26'), 0, 3.95, 1.4);
  tube(group, 0.12, [0, 5.0, 2.9], [0, 6.1, 2.9], dark); // exhaust
  // The loader arms and bucket: lifted a little when driving, so it clears the ground
  const arms = new THREE.Group();
  arms.position.set(0, 2.8, -1.4);
  group.add(arms);
  for (const x of [-1.25, 1.25]) {
    const arm = box(arms, 0.3, 0.4, 3.6, yellow, x, -0.5, -1.6);
    arm.rotation.x = 0.35;
  }
  const bucket = new THREE.Group();
  bucket.position.set(0, -1.55, -3.6);
  arms.add(bucket);
  box(bucket, 3.9, 0.18, 1.6, steel, 0, -0.55, -0.5); // floor
  box(bucket, 3.9, 1.5, 0.18, steel, 0, 0.15, 0.25); // back
  box(bucket, 0.18, 1.3, 1.6, steel, -1.9, 0.0, -0.5);
  box(bucket, 0.18, 1.3, 1.6, steel, 1.9, 0.0, -0.5);
  for (const x of [-1.0, 1.0]) box(group, 0.5, 0.4, 0.1, lamp(), x, 5.35, -0.75);
  const roll = wheelSet(group, [[-1.9, -1.6, 1.15], [1.9, -1.6, 1.15], [-1.9, 2.9, 1.15], [1.9, 2.9, 1.15]], 1.15, 0.95, dark, yellow);
  let lift = 0;
  return {
    group,
    seat: new THREE.Vector3(0, 2.55, 0.75),
    animate(state, dt) {
      roll(state, dt);
      // The bucket rides up off the ground once it is moving, and rocks a little on its arms
      lift += ((Math.abs(state.speed) > 2 ? 0.22 : 0) - lift) * Math.min(1, dt * 3);
      arms.rotation.x = lift + Math.sin(performance.now() / 260) * 0.01 * Math.min(1, Math.abs(state.speed) / 20);
    },
  };
}

const BUILDERS = { boat: buildBoat, canoe: buildCanoe, horse: buildHorse, jeep: buildJeep, glider: buildGlider };

/**
 * Downloaded models. `fit` scales the model so that its length (along Z) or height matches, in
 * explorer units; `yaw` turns its front to -Z; `seat` replaces the stand-in's; `view` is the
 * nearest the third-person camera may come, for a model too big for the usual distance.
 */
const MODELS = {
  // Several skins: summoning a boat while aboard one switches to the next
  boat: [
    { label: 'Speedboat', url: '/vehicles/watercraft/boat-speed-e.glb', fit: { length: 7.4 }, yaw: Math.PI, y: -0.42, seat: [0, 0.72, 1.2] },
    // The helm is inside the cabin, so the sailor is not drawn
    { label: 'Sailboat', url: '/vehicles/watercraft/boat-sail-a.glb', fit: { length: 9.6 }, yaw: Math.PI, y: -0.5, seat: [0, 0.75, 2.6], hideRider: true },
    { label: 'Fan boat', url: '/vehicles/watercraft/boat-fan.glb', fit: { length: 7.4 }, yaw: Math.PI, y: 0.9, seat: [0, 0.9, -0.6] },
    { label: 'Sloop', url: '/vehicles/watercraft/boat-sail-b.glb', fit: { length: 10.4 }, yaw: Math.PI, y: -0.5, seat: [0, 0.75, 2.6], hideRider: true },
    // The two ships keep the kit's scale beside the boats: far bigger than anything else here
    { label: 'Tall ship', url: '/vehicles/watercraft/ship-large.glb', fit: { length: 33.9 }, yaw: Math.PI, y: -1.2, seat: [0, 5.0, 8.0], hideRider: true, view: 62 },
    { label: 'Ocean liner', url: '/vehicles/watercraft/ship-ocean-liner.glb', fit: { length: 55.0 }, yaw: Math.PI, y: -1.5, seat: [0, 12.0, -12.0], hideRider: true, view: 95 },
  ],
  // Several skins too: J while driving switches to the next. The SUV has a closed cab, so the
  // driver is inside and not drawn. The rest are built here from primitives: the open jeep that
  // was the SUV's stand-in, and the tractor shovel, truck and van.
  jeep: [
    { label: 'SUV', url: '/vehicles/car/suv.glb', fit: { length: 8.0 }, yaw: Math.PI, y: 0, seat: [0, 1.0, 0], hideRider: true, wheels: /^wheel-(front|back)-(left|right)$/ },
    { label: 'Jeep', build: buildJeep },
    { label: 'Tractor shovel', build: buildTractorShovel },
    { label: 'Truck', build: buildTruck },
    { label: 'Van', build: buildVan },
  ],
  horse: [{ url: '/vehicles/horse/horse.glb', fit: { height: 4.5 }, yaw: Math.PI, y: 0, seat: [0, 2.05, -0.55], clips: { idle: 'Idle', walk: 'Walk', gallop: 'Gallop', jump: 'Gallop_Jump', jumpStand: 'Jump_toIdle' }, saddleBone: 'Torso', jumpSpan: { jump: [0.33, 1.15], jumpStand: [0.3, 1.2] } }],
};
const skinIndex = {};
const skinOf = (kind) => MODELS[kind]?.[(skinIndex[kind] || 0) % MODELS[kind].length];
const loader = new GLTFLoader();

/** Replace a stand-in's meshes with its downloaded model. Resolves false if there is none. */
async function upgradeModel(model, kind, stillWanted) {
  const spec = skinOf(kind);
  if (!spec?.url) return false;
  const gltf = await loader.loadAsync(spec.url);
  const root = gltf.scene;
  if (!stillWanted()) {
    disposeTree(root);
    return false;
  }
  root.rotation.y = spec.yaw;
  root.updateMatrixWorld(true);
  const size = new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3());
  root.scale.setScalar(spec.fit.length ? spec.fit.length / size.z : spec.fit.height / size.y);
  root.position.y = spec.y;
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    if (o.isSkinnedMesh) o.frustumCulled = false; // bounds are the bind pose's
  });
  for (const part of model.group.children) part.visible = false;
  model.group.add(root);
  model.seat.set(...spec.seat);
  model.hideRider = Boolean(spec.hideRider);
  model.view = spec.view || 0;
  model.riderBob = null;
  model.riderShift = null;
  model.clipTiltsInAir = false;

  const standInAnimate = model.animate;
  if (spec.wheels) {
    const wheels = [];
    root.traverse((o) => spec.wheels.test(o.name) && wheels.push(o));
    const radius = 0.3 * root.scale.x; // the kit's wheels
    model.animate = (state, dt) => {
      // The model is turned half a circle, so rolling forward is +X here
      for (const w of wheels) w.rotation.x += (state.speed / radius) * dt;
    };
  } else if (spec.clips) {
    const mixer = new THREE.AnimationMixer(root);
    const actions = {};
    for (const [name, clip] of Object.entries(spec.clips)) {
      const found = THREE.AnimationClip.findByName(gltf.animations, clip);
      if (found) actions[name] = mixer.clipAction(found);
    }
    // A jump clip is not played on its own clock: it is scrubbed by where the jump is in its
    // arc, so the push-off, the stretch and the reach for the ground happen when they really
    // do. `jumpSpan` is the part of each clip from leaving the ground to touching down.
    for (const name of ['jump', 'jumpStand']) {
      if (!actions[name]) continue;
      actions[name].setLoop(THREE.LoopOnce, 1);
      actions[name].clampWhenFinished = true;
    }
    const launch = VEHICLES[kind].jump || 1;
    model.clipTiltsInAir = Boolean(actions.jump || actions.jumpStand);
    let current = null;
    const top = VEHICLES[kind].maxSpeed;
    model.animate = (state, dt) => {
      const v = Math.abs(state.speed);
      const inJump = current === actions.jump || current === actions.jumpStand;
      // In the air the legs gather and reach; which clip depends on how the jump began
      const name = state.air ? (inJump ? (current === actions.jump ? 'jump' : 'jumpStand') : v < top * 0.3 ? 'jumpStand' : 'jump') : v < 1.5 ? 'idle' : v < top * 0.55 ? 'walk' : 'gallop';
      const next = actions[name] || (state.air ? current : null);
      if (next && next !== current) {
        next.reset().fadeIn(0.25).play();
        if (current) current.fadeOut(0.25);
        current = next;
      }
      if (current === actions.jump || current === actions.jumpStand) {
        // Rising at the launch speed is the start of the arc, falling at it is the end (a longer
        // drop holds the landing reach; riding off a ledge starts from the middle)
        const [from, to] = spec.jumpSpan[current === actions.jump ? 'jump' : 'jumpStand'];
        const arc = THREE.MathUtils.clamp((launch - state.vy) / (2 * launch), 0, 1);
        current.time = from + (to - from) * arc;
        current.timeScale = 1e-6; // held where it is put, but still counted as running
      } else if (current) current.timeScale = name === 'walk' ? 0.7 + (v / (top * 0.55)) * 1.1 : name === 'gallop' ? 0.75 + (v / top) * 0.35 : 1;
      mixer.update(dt);
    };
    model.riderBob = () => (current === actions.gallop ? Math.abs(Math.sin(mixer.time * 10.8)) * 0.14 : 0);
    // A jump clip lifts and tips the horse's body well clear of where it stands: the rider goes
    // with the bone under the saddle, by as much as the jump clip is in control
    const saddle = spec.saddleBone && root.getObjectByName(spec.saddleBone);
    if (saddle) {
      const inGroup = (out) => model.group.worldToLocal(saddle.getWorldPosition(out));
      model.group.updateMatrixWorld(true);
      const rest = inGroup(new THREE.Vector3());
      const shift = new THREE.Vector3();
      model.riderShift = () => {
        // (an action that has never played still reports full weight)
        const live = (act) => (act && (act === current || act.isRunning()) ? act.getEffectiveWeight() : 0);
        const w = Math.max(live(actions.jump), live(actions.jumpStand));
        return inGroup(shift).sub(rest).multiplyScalar(w);
      };
    }
  } else {
    model.animate = standInAnimate;
  }
  return true;
}

function disposeTree(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.dispose();
    for (const m of [].concat(o.material)) {
      m.map?.dispose();
      m.dispose();
    }
  });
}
const MOUNT_RANGE = 14;

/**
 * @param {object} opts
 * @param {THREE.Scene} opts.scene
 * @param {{height: Function, lake: Function, move: Function}} opts.terrain  see vehiclePhysics.js
 */
export function createVehicles({ scene, terrain }) {
  let model = null;
  let state = null;
  let riding = false;
  const seatWorld = new THREE.Vector3();

  function pose(t = 0, dt = 0) {
    const g = model.group;
    g.position.set(state.x, state.y, state.z);
    // A model whose jump clip tips its own body does not also take the physics' tilt in the air
    let pitch = state.pitch;
    if (model.clipTiltsInAir) {
      model.airBlend = THREE.MathUtils.clamp((model.airBlend || 0) + (state.air ? 1 : -1) * dt * 6, 0, 1);
      pitch *= 1 - 0.85 * model.airBlend;
    }
    g.rotation.set(pitch, state.heading + Math.PI, -state.roll, 'YXZ');
    model.animate(state, dt, t);
    g.updateMatrixWorld(true);
  }

  function release() {
    if (model) {
      scene.remove(model.group);
      disposeTree(model.group);
    }
    model = null;
    state = null;
    riding = false;
  }

  return {
    get riding() {
      return riding;
    },
    get kind() {
      return state?.kind || null;
    },
    get state() {
      return state;
    },
    /** True while the rider is inside a closed vehicle and should not be drawn. */
    get hideRider() {
      return riding && Boolean(model?.hideRider);
    },
    /** The nearest the third-person camera may come to the vehicle being ridden (0: no limit). */
    get viewDistance() {
      return riding ? model?.view || 0 : 0;
    },
    release,

    /** Bring a vehicle to the player and put them on it. */
    summon(kind, x, z, heading) {
      const skins = MODELS[kind] || [];
      const swap = riding && state.kind === kind && skins.length > 1;
      if (swap) {
        // Already aboard one: same vehicle, next look
        skinIndex[kind] = ((skinIndex[kind] || 0) + 1) % skins.length;
        scene.remove(model.group);
        disposeTree(model.group);
      } else {
        const spot = summonSpot(kind, terrain, x, z);
        if (!spot.ok) return spot;
        release();
        state = createVehicleState(kind, spot.x, spot.z, heading, terrain);
        state.steer = 0;
      }
      const built = (skinOf(kind)?.build || BUILDERS[kind])();
      built.hideRider = Boolean(built.hideRider);
      model = built;
      scene.add(model.group);
      riding = true;
      pose();
      upgradeModel(built, kind, () => model === built).catch((err) => console.warn(`[vehicles] ${kind} model failed to load, keeping the stand-in:`, err.message));
      return { ok: true, label: skinOf(kind)?.label || VEHICLES[kind].label, swapped: swap, skins: skins.length };
    },

    /** Mount the parked vehicle if the player is next to it. */
    mountNearby(x, z) {
      if (!state || riding) return false;
      if (Math.hypot(state.x - x, state.z - z) > MOUNT_RANGE) return false;
      riding = true;
      return true;
    },

    /**
     * Step off. Returns where the player ends up: beside a land vehicle, on the nearest shore
     * (or in the water) from a boat, or in mid-air from a glider. `inPlace`: where the vehicle
     * is, for one lost to the water.
     */
    dismount({ inPlace = false } = {}) {
      if (!riding) return null;
      const cfg = VEHICLES[state.kind];
      const out = { x: state.x, y: state.y, z: state.z, vy: 0, airborne: false, heading: state.heading };
      if (cfg.medium === 'air') {
        out.vy = state.vy;
        out.airborne = !state.landed;
        out.speed = out.airborne ? state.speed : 0; // carried on, dying away, in the fall
        release();
        return out;
      }
      riding = false;
      state.speed = 0;
      if (inPlace) {
        // Left where it sank: the explorer's own rules float them at the surface
      } else if (cfg.medium === 'water') {
        const shore = findNearby(terrain, state.x, state.z, false, 40, 5);
        if (shore) Object.assign(out, shore);
      } else {
        // Step down on the vehicle's left
        const lx = state.x + Math.sin(state.heading + Math.PI / 2) * 4.5;
        const lz = state.z + Math.cos(state.heading + Math.PI / 2) * 4.5;
        const step = terrain.move(state.x, state.z, lx, lz);
        out.x = step.x;
        out.z = step.z;
      }
      out.y = Math.max(terrain.height(out.x, out.z), -0.4);
      return out;
    },

    /**
     * @param {{throttle: number, steer: number, boost: boolean}} input
     * @returns {{turned: number, landed: boolean, swamped: boolean} | null} null when nobody is riding
     */
    update(dt, input, t) {
      if (!state) return null;
      if (!riding) {
        pose(t, dt); // a parked boat keeps bobbing
        return null;
      }
      state.steer = input.steer;
      const turned = stepVehicle(state, input, dt, terrain);
      pose(t, dt);
      return { turned, landed: state.landed, swamped: state.swamped };
    },

    /** Put the rider group on the seat, turned and tilted with the vehicle. */
    placeRider(rider) {
      seatWorld.copy(model.seat);
      if (model.riderBob) seatWorld.y += model.riderBob();
      if (model.riderShift) seatWorld.add(model.riderShift());
      model.group.localToWorld(seatWorld);
      rider.position.copy(seatWorld);
      rider.rotation.copy(model.group.rotation);
    },
  };
}
