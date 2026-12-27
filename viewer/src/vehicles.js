/**
 * Summonable vehicles: their meshes and the mount / dismount bookkeeping. How each one moves
 * is in vehiclePhysics.js.
 *
 * One vehicle exists at a time. Summoning puts the player on it; dismounting leaves it parked
 * (a glider is packed away) until it is mounted again or another is summoned.
 *
 * Each builder returns { group, seat, animate(state, dt, t) }, front towards -Z like the
 * explorer group and in explorer scale (the character stands 3.3 units tall); `seat` is where
 * the rider's origin goes, in the vehicle's frame. The builders make a stand-in from primitives;
 * a vehicle in MODELS is a downloaded glTF instead (packed by experiments/pack_vehicles.py). Each
 * is loaded once, ahead of time (preload), and copied for every summon, so it is there from the
 * first frame. The stand-in shows only if the model fails or is slow to load; the glider and the canoe have none and are
 * simply what their builders make, as are the open jeep, the inner tube and the air mattress
 * (skins whose MODELS entry has `build` and no `url`). A builder may also set `rider`, the
 * pose to ride in, in place of the vehicle's.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneModel } from 'three/addons/utils/SkeletonUtils.js';
import { VEHICLES, createVehicleState, findNearby, pushBoat, shoveBoat, regroundVehicle, stepDownSpot, stepVehicle, summonSpot } from './vehiclePhysics.js';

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

/** A truck inner tube: the rider sits in the hole, knees over the front of the ring. */
function buildInnerTube() {
  const group = new THREE.Group();
  const rubber = mat('#2a2c2f', { roughness: 0.6, flatShading: false });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.38, 14, 32), rubber);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.12;
  ring.castShadow = true;
  group.add(ring);
  // The valve stem, pointing up off the inner edge
  tube(group, 0.05, [0.62, 0.3, 0.2], [0.68, 0.5, 0.22], mat('#9aa0a6', { metalness: 0.6, roughness: 0.4 }));
  return {
    group,
    // The sitting pose has its hips a little behind the rider's origin: this puts them in the
    // hole, low in the ring
    seat: new THREE.Vector3(0, -0.6, -0.2),
    rider: 'sit',
    animate(state, dt, t) {
      group.position.y += Math.sin(t * 1.9) * 0.07;
      group.rotation.z += Math.sin(t * 1.3) * 0.05;
      group.rotation.x += Math.sin(t * 1.1 + 1) * 0.04;
    },
  };
}

/** An inflatable pool mattress: ribbed, with a pillow at the head. The rider lies on it face down
 * and paddles with their arms. */
function buildAirMattress() {
  const group = new THREE.Group();
  const LENGTH = 3.6;
  const WIDTH = 1.4;
  const RIBS = 5;
  const vinyl = [mat('#2f8fd8', { roughness: 0.45, flatShading: false }), mat('#f2f4f6', { roughness: 0.45, flatShading: false })];
  const r = WIDTH / RIBS / 2;
  for (let k = 0; k < RIBS; k++) {
    const rib = new THREE.Mesh(new THREE.CapsuleGeometry(r, LENGTH - 2 * r - 0.5, 4, 10), vinyl[k % 2]);
    rib.rotation.x = Math.PI / 2;
    rib.position.set(-WIDTH / 2 + r * (2 * k + 1), 0.1, 0.25);
    rib.castShadow = true;
    group.add(rib);
  }
  const pillow = new THREE.Mesh(new THREE.CapsuleGeometry(0.26, WIDTH - 0.52, 4, 10), vinyl[0]);
  pillow.rotation.z = Math.PI / 2;
  pillow.position.set(0, 0.2, -LENGTH / 2 + 0.3);
  pillow.castShadow = true;
  group.add(pillow);
  return {
    group,
    seat: new THREE.Vector3(0, 0.55, 0.35),
    rider: 'paddleLie', // face down, paddling with the arms only
    animate(state, dt, t) {
      group.position.y += Math.sin(t * 1.7) * 0.05;
      group.rotation.z += Math.sin(t * 1.2) * 0.025;
      group.rotation.x += Math.sin(t * 0.9 + 2) * 0.02;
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

const BUILDERS = { boat: buildBoat, canoe: buildCanoe, horse: buildHorse, jeep: buildJeep, glider: buildGlider };

/**
 * Downloaded models. `fit` scales the model so that its length (along Z) or height matches, in
 * explorer units; `yaw` turns its front to -Z; `seat` replaces the stand-in's; `view` is the
 * nearest the third-person camera may come, for a model too big for the usual distance.
 */
// The Car Kit's road wheels (not the SUV's spare, `wheel-back`)
const CAR_WHEELS = /^wheel-(front|back)-(left|right)$/;
const MODELS = {
  // Several skins: summoning a boat while aboard one switches to the next
  boat: [
    { label: 'Speedboat', url: '/vehicles/watercraft/boat-speed-e.glb', fit: { length: 7.4 }, yaw: Math.PI, y: -0.42, seat: [0, 0.72, 1.2] },
    // The helm is inside the cabin, so the sailor is not drawn
    { label: 'Sailboat', url: '/vehicles/watercraft/boat-sail-a.glb', fit: { length: 9.6 }, yaw: Math.PI, y: -0.5, seat: [0, 0.75, 2.6], hideRider: true },
    { label: 'Fan boat', url: '/vehicles/watercraft/boat-fan.glb', fit: { length: 7.4 }, yaw: Math.PI, y: 0.9, seat: [0, 0.9, -0.6], fan: 'fan' },
    { label: 'Sloop', url: '/vehicles/watercraft/boat-sail-b.glb', fit: { length: 10.4 }, yaw: Math.PI, y: -0.5, seat: [0, 0.75, 2.6], hideRider: true },
    // The two ships keep the kit's scale beside the boats: far bigger than anything else here
    { label: 'Tall ship', url: '/vehicles/watercraft/ship-large.glb', fit: { length: 33.9 }, yaw: Math.PI, y: -1.2, seat: [0, 5.0, 8.0], hideRider: true, view: 62 },
    { label: 'Ocean liner', url: '/vehicles/watercraft/ship-ocean-liner.glb', fit: { length: 55.0 }, yaw: Math.PI, y: -1.5, seat: [0, 12.0, -12.0], hideRider: true, view: 95 },
  ],
  // Several skins too: J while driving switches to the next. The Kenney ones have closed cabs,
  // so the driver is inside and not drawn; they keep the kit's sizes relative to the SUV (whose
  // 2.70 is 8.0 here). The open jeep is built here (it is also every car's stand-in).
  jeep: [
    { label: 'SUV', url: '/vehicles/car/suv.glb', fit: { length: 8.0 }, yaw: Math.PI, y: 0, seat: [0, 1.0, 0], hideRider: true, wheels: CAR_WHEELS },
    { label: 'Jeep', build: buildJeep },
    { label: 'Tractor shovel', url: '/vehicles/car/tractor-shovel.glb', fit: { length: 7.32 }, yaw: Math.PI, y: 0, seat: [0, 1.6, 0.6], hideRider: true, wheels: CAR_WHEELS },
    { label: 'Truck', url: '/vehicles/car/truck.glb', fit: { length: 8.74 }, yaw: Math.PI, y: 0, seat: [0, 1.0, -1.5], hideRider: true, wheels: CAR_WHEELS },
    { label: 'Van', url: '/vehicles/car/van.glb', fit: { length: 8.15 }, yaw: Math.PI, y: 0, seat: [0, 1.0, -1.0], hideRider: true, wheels: CAR_WHEELS },
  ],
  // Built here, no downloads: K while paddling switches to the next. Each sets its rider's pose
  canoe: [
    { label: 'Canoe', build: buildCanoe },
    { label: 'Inner tube', build: buildInnerTube },
    { label: 'Air mattress', build: buildAirMattress },
  ],
  horse: [{ url: '/vehicles/horse/horse.glb', fit: { height: 4.5 }, yaw: Math.PI, y: 0, seat: [0, 2.05, -0.55], clips: { idle: 'Idle', walk: 'Walk', gallop: 'Gallop', jump: 'Gallop_Jump', jumpStand: 'Jump_toIdle' }, saddleBone: 'Torso', jumpSpan: { jump: [0.33, 1.15], jumpStand: [0.3, 1.2] } }],
};
// A fan's full spin (radians a second) and the share of top speed it is reached at
const FAN_TOP_RATE = 24;
const FAN_FULL_AT = 0.4;
const FAN_MAX_STEP = 0.6;
const skinIndex = {};
const skinOf = (kind) => MODELS[kind]?.[(skinIndex[kind] || 0) % MODELS[kind].length];
const loader = new GLTFLoader();

// How long a summoned vehicle may stay undrawn while its model loads, before its stand-in shows
const STAND_IN_AFTER = 1.5;

/** The downloaded models, each loaded once and kept. */
function createModelStore(load) {
  const loading = new Map();
  const loaded = new Map();
  return {
    /** Resolves when the model is in; rejects if it cannot be had, and then the next call tries again. */
    fetch(url) {
      if (!loading.has(url)) {
        const got = load(url).then((gltf) => void loaded.set(url, gltf));
        got.catch(() => loading.delete(url));
        loading.set(url, got);
      }
      return loading.get(url);
    },
    has: (url) => loaded.has(url),
    /** A copy to put on screen, or null while it is not in. It shares the kept one's geometry and materials. */
    copy(url) {
      const gltf = loaded.get(url);
      if (!gltf) return null;
      const scene = cloneModel(gltf.scene);
      scene.userData.shared = true;
      return { scene, animations: gltf.animations };
    },
  };
}

/** Put a loaded model (`gltf`, for skin `spec`) in place of a stand-in's meshes. */
function fitModel(model, kind, spec, gltf) {
  const root = gltf.scene;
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
  model.group.visible = true;
  model.standInAfter = 0;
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
    // A wheel sits on the ground, so its hub's height is its radius (a tractor's differ)
    for (const w of wheels) w.userData.radius = Math.max(0.05, w.position.y) * root.scale.x;
    model.animate = (state, dt) => {
      // The model is turned half a circle, so rolling forward is +X here
      for (const w of wheels) w.rotation.x += (state.speed / w.userData.radius) * dt;
    };
  } else if (spec.fan) {
    // The fan at the back turns with the boat's speed, up to a whirr that still reads as turning
    const fan = root.getObjectByName(spec.fan);
    const top = VEHICLES[kind].maxSpeed;
    let rate = 0;
    model.animate = (state, dt, t) => {
      standInAnimate?.(state, dt, t); // the boat still bobs and lifts its bow
      if (!fan) return;
      const want = FAN_TOP_RATE * Math.min(1, Math.abs(state.speed) / (top * FAN_FULL_AT));
      rate += (want - rate) * Math.min(1, dt * 2.5); // spins up and winds down, not at once
      // At most 0.6 radians a frame: a four-blade fan looks the same every quarter
      // turn, so a bigger step on a slow frame would seem to spin it backwards
      fan.rotation.z += Math.min(rate * dt, FAN_MAX_STEP);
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
}

/** Free what a vehicle holds on the graphics card, but not what its model shares with the kept one. */
function disposeTree(root, shared = false) {
  shared ||= Boolean(root.userData.shared);
  if (root.isSkinnedMesh) root.skeleton.dispose(); // each copy has its own
  if (root.isMesh && !shared) {
    root.geometry.dispose();
    for (const m of [].concat(root.material)) {
      m.map?.dispose();
      m.dispose();
    }
  }
  for (const child of root.children) disposeTree(child, shared);
}
const MOUNT_RANGE = 14;

/**
 * @param {object} opts
 * @param {THREE.Scene} opts.scene
 * @param {{height: Function, lake: Function, move: Function}} opts.terrain  see vehiclePhysics.js
 * @param {(x: number, z: number) => object} [opts.swell]  what a calving's swell does to the water
 *        there, from vehiclePhysics.js's seaSwell: boats ride on it, and are nudged along
 * @param {ReturnType<typeof import('./icebergs.js').createBergField>} [opts.bergs]  they push boats
 * @param {(url: string) => Promise<object>} [opts.loadModel]  loads a glTF
 */
export function createVehicles({ scene, terrain, swell, bergs, loadModel = (url) => loader.loadAsync(url) }) {
  const models = createModelStore(loadModel);
  let model = null;
  let state = null;
  let riding = false;
  const seatWorld = new THREE.Vector3();
  const tiltAxis = new THREE.Vector3();
  const tilt = new THREE.Quaternion();

  /** An iceberg against a boat pushes it, sailed or parked, and waits if it cannot. Not one that is
   *  making its way out from between two (`held`). */
  function meetBergs(dt) {
    if (!bergs || VEHICLES[state.kind].medium !== 'water') return;
    if (!riding || terrain.obstacle(state.x, state.z) === 0 || state.speed === 0) state.held = false;
    if (state.held) return;
    const hit = bergs.touching(state.x, state.z);
    if (hit && !shoveBoat(state, hit, dt, terrain)) bergs.hold(state.x, state.z);
  }

  /** Have the swell carry a boat along, and give what it does to the water there; else null. */
  function rideSwell(dt) {
    if (!swell || VEHICLES[state.kind].medium !== 'water') return null;
    pushBoat(state, swell(state.x, state.z), dt, terrain);
    return swell(state.x, state.z);
  }

  /** Put the drawn vehicle where its state is, on the water as `water` has it (see rideSwell). */
  function pose(t = 0, dt = 0, water = null) {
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
    if (water) {
      g.position.y += water.y;
      const angle = Math.hypot(water.tiltX, water.tiltZ);
      // The tilt is about the world's axes, whichever way the boat faces
      if (angle > 0) g.quaternion.premultiply(tilt.setFromAxisAngle(tiltAxis.set(water.tiltX, 0, water.tiltZ).divideScalar(angle), angle));
    }
    g.updateMatrixWorld(true);
  }

  // Bumped by every summon and release, so a skin still downloading knows it is no longer wanted
  let swapToken = 0;

  /** Same vehicle, next look: the current one stays until the next is ready, then it changes. */
  function swapSkin(kind) {
    const spec = skinOf(kind);
    const token = ++swapToken;
    const finish = () => {
      if (token !== swapToken || !riding || state?.kind !== kind) return;
      const built = (spec.build || BUILDERS[kind])();
      const gltf = spec.url && models.copy(spec.url);
      if (gltf) fitModel(built, kind, spec, gltf);
      scene.remove(model.group);
      disposeTree(model.group);
      model = built;
      scene.add(model.group);
      pose();
    };
    if (!spec.url || models.has(spec.url)) return finish();
    models.fetch(spec.url).then(finish, (err) => {
      console.warn(`[vehicles] ${kind} model failed to load, using the stand-in:`, err.message);
      finish();
    });
  }

  /** Give a vehicle just built its model: now if it is loaded, else when it is. */
  function dress(built, kind, spec) {
    if (!spec?.url) return;
    const gltf = models.copy(spec.url);
    if (gltf) {
      fitModel(built, kind, spec, gltf);
      return;
    }
    // Nothing for a moment, not a stand-in that is about to change
    built.group.visible = false;
    built.standInAfter = STAND_IN_AFTER;
    models.fetch(spec.url).then(
      () => {
        if (model !== built) return;
        fitModel(built, kind, spec, models.copy(spec.url));
        pose();
      },
      (err) => {
        console.warn(`[vehicles] ${kind} model failed to load, keeping the stand-in:`, err.message);
        built.group.visible = true;
      }
    );
  }

  /** Show the stand-in of a vehicle whose model is slow to come. */
  function waitForModel(dt) {
    if (!(model.standInAfter > 0)) return;
    model.standInAfter -= dt;
    if (model.standInAfter <= 0) model.group.visible = true;
  }

  function release() {
    swapToken++;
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
    /** What is drawn of it, or null. */
    get group() {
      return model?.group ?? null;
    },
    /** How many looks it has. */
    get looks() {
      return MODELS[state?.kind]?.length ?? 0;
    },
    /** True while the rider is inside a closed vehicle and should not be drawn. */
    get hideRider() {
      return riding && Boolean(model?.hideRider);
    },
    /** The rider's pose on the current look (the vehicle's own, unless the look sets one). */
    get riderMotion() {
      return riding ? model?.rider || VEHICLES[state.kind].rider : null;
    },
    /** The nearest the third-person camera may come to the vehicle being ridden (0: no limit). */
    get viewDistance() {
      return riding ? model?.view || 0 : 0;
    },
    /** How near the camera may be brought, past an ice wall, without being inside what it looks at. */
    get cameraFloor() {
      return riding ? model?.view || 12 : 6; // the small craft are up to 10.4 long
    },
    release,

    /** Load ahead what each kind of vehicle looks like when it is next summoned. */
    async preload() {
      for (const kind of Object.keys(MODELS)) {
        const { url } = skinOf(kind);
        // One that fails is tried again when it is summoned
        if (url) await models.fetch(url).catch(() => {});
      }
    },

    /** Bring a vehicle to the player and put them on it. */
    summon(kind, x, z, heading) {
      const skins = MODELS[kind] || [];
      const swap = riding && state.kind === kind && skins.length > 1;
      if (swap) {
        // Already aboard one: same vehicle, next look
        skinIndex[kind] = ((skinIndex[kind] || 0) + 1) % skins.length;
        swapSkin(kind);
      } else {
        const spec = skinOf(kind);
        const spot = summonSpot(kind, terrain, x, z, heading, spec?.fit?.length / 2 || undefined);
        if (!spot.ok) return spot;
        release();
        state = createVehicleState(kind, spot.x, spot.z, spot.heading ?? heading, terrain);
        state.steer = 0;
        model = (spec?.build || BUILDERS[kind])();
        dress(model, kind, spec);
        scene.add(model.group);
        riding = true;
        pose();
      }
      return { ok: true, label: skinOf(kind)?.label || VEHICLES[kind].label, swapped: swap, skins: skins.length };
    },

    /** Is the parked vehicle near enough to get on? */
    inReach(x, z) {
      return Boolean(state) && !riding && Math.hypot(state.x - x, state.z - z) <= MOUNT_RANGE;
    },

    /** Mount the parked vehicle if the player is next to it. */
    mountNearby(x, z) {
      if (!this.inReach(x, z)) return false;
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
        Object.assign(out, stepDownSpot(terrain, state));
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
      waitForModel(dt);
      if (!riding) {
        meetBergs(dt);
        pose(t, dt, rideSwell(dt)); // a parked boat keeps bobbing
        return null;
      }
      state.steer = input.steer;
      const turned = stepVehicle(state, input, dt, terrain);
      meetBergs(dt);
      pose(t, dt, rideSwell(dt));
      return { turned, landed: state.landed, swamped: state.swamped };
    },

    /** Out of the swell: for a view that does not update it, or a boat would stay tipped there. */
    settle() {
      if (state) pose();
    },

    /** The ground may have changed height: see regroundVehicle. */
    reground() {
      if (!state) return;
      const { x, y, z } = state;
      regroundVehicle(state, terrain, riding);
      if (state.x !== x || state.y !== y || state.z !== z) pose();
    },

    /** The same place on another map (mapSwitch.js): move to (x, z) and turn, keeping the speed. */
    moveTo(x, z, turn) {
      if (!state) return;
      state.x = x;
      state.z = z;
      state.heading += turn;
      if (model) pose();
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
