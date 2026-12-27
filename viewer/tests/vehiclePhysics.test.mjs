import test from 'node:test';
import assert from 'node:assert/strict';

import { VEHICLES, WALK_SPEED, createVehicleState, footFloor, isWater, pushBoat, regroundVehicle, seaDepthMetres, seaSwell, shoveBoat, stepVehicle, summonSpot } from '../src/vehiclePhysics.js';

/** Terrain from a height function; nothing blocks movement unless `wallX` is set. */
function world(height, { lake = () => 0, river = () => 0, wallX = Infinity } = {}) {
  return {
    height,
    lake,
    river,
    move: (x, z, nx, nz) => (nx > wallX ? { x, z, blocked: true } : { x: nx, z: nz, blocked: false }),
  };
}

const FLAT = world(() => 10);
// Dry land for x < 0, sea deepening to the east
const COAST = world((x) => (x < 0 ? 5 : -Math.min(30, x * 0.5) - 0.3));
const DT = 1 / 60;

function run(s, terrain, input, seconds) {
  for (let i = 0; i < seconds / DT; i++) stepVehicle(s, { throttle: 0, steer: 0, boost: false, action: false, ...input }, DT, terrain);
  return s;
}

const EAST = Math.PI / 2; // heading is atan2(dx, dz): +x

test('every vehicle has a distinct summon key', () => {
  const keys = Object.values(VEHICLES).map((v) => v.key);
  assert.equal(new Set(keys).size, keys.length);
});

test('a jeep accelerates to its top speed in a straight line', () => {
  const s = run(createVehicleState('jeep', 0, 0, EAST, FLAT), FLAT, { throttle: 1 }, 8);
  assert.ok(Math.abs(s.speed - VEHICLES.jeep.maxSpeed) < 0.5);
  assert.ok(s.x > 400 && Math.abs(s.z) < 1e-6);
});

test('steering right turns clockwise seen from above (heading decreases)', () => {
  const s = run(createVehicleState('horse', 0, 0, 0, FLAT), FLAT, { throttle: 1, steer: 1 }, 0.5);
  assert.ok(s.heading < 0);
  // Heading 0 is +z (south); a right turn from there bends towards -x (west)
  assert.ok(s.x < 0);
});

test('a jeep cannot turn on the spot but a horse can', () => {
  const jeep = run(createVehicleState('jeep', 0, 0, 0, FLAT), FLAT, { steer: 1 }, 1);
  const horse = run(createVehicleState('horse', 0, 0, 0, FLAT), FLAT, { steer: 1 }, 1);
  assert.equal(jeep.heading, 0);
  assert.ok(horse.heading < -1);
});

const ramp = (deg) => world((x) => Math.max(0, x) * Math.tan((deg * Math.PI) / 180) + 5);

test('a very steep slope stops a jeep that a horse still climbs', () => {
  const hill = ramp(56);
  const jeep = run(createVehicleState('jeep', -50, 0, EAST, hill), hill, { throttle: 1 }, 6);
  const horse = run(createVehicleState('horse', -50, 0, EAST, hill), hill, { throttle: 1 }, 6);
  assert.ok(jeep.x < 12 && jeep.blocked === 'terrain', `jeep reached x=${jeep.x}`);
  assert.ok(horse.x > 60, `horse reached x=${horse.x}`);
  assert.ok(horse.pitch > 0.7, 'the horse is nose-up on the climb');
});

test('both climb a slope a person would scramble up, and neither climbs a wall', () => {
  const steep = ramp(45);
  assert.ok(run(createVehicleState('jeep', -50, 0, EAST, steep), steep, { throttle: 1 }, 6).x > 60);
  const wall = ramp(75);
  for (const kind of ['jeep', 'horse']) {
    const s = run(createVehicleState(kind, -50, 0, EAST, wall), wall, { throttle: 1 }, 6);
    assert.ok(s.x < 12 && s.blocked === 'terrain', `${kind} reached x=${s.x}`);
  }
});

test('climbing costs speed', () => {
  const flat = run(createVehicleState('jeep', 0, 0, EAST, FLAT), FLAT, { throttle: 1 }, 8);
  const hill = ramp(40);
  const up = run(createVehicleState('jeep', 20, 0, EAST, hill), hill, { throttle: 1 }, 8);
  assert.ok(up.speed < flat.speed * 0.7 && up.speed > flat.speed * 0.4, `uphill ${up.speed} vs flat ${flat.speed}`);
});

test('a horse and a jeep jump, a boat does not', () => {
  for (const kind of ['horse', 'jeep']) {
    const s = run(createVehicleState(kind, 0, 0, EAST, FLAT), FLAT, { throttle: 1 }, 2);
    const x0 = s.x;
    stepVehicle(s, { throttle: 1, steer: 0, boost: false, action: true }, DT, FLAT);
    assert.ok(s.air, `${kind} leaves the ground`);
    let peak = s.y;
    let t = 0;
    while (s.air && t < 5) {
      stepVehicle(s, { throttle: 1, steer: 0, boost: false, action: false }, DT, FLAT);
      peak = Math.max(peak, s.y);
      t += DT;
    }
    assert.ok(peak - 10 > 3 && peak - 10 < 12, `${kind} rose ${peak - 10}`);
    assert.equal(s.y, 10, 'and lands back on the ground');
    assert.ok(s.x - x0 > 20, `${kind} carried ${s.x - x0} forward`);
  }
  const boat = createVehicleState('boat', 80, 0, EAST, COAST);
  stepVehicle(boat, { throttle: 1, steer: 0, boost: false, action: true }, DT, COAST);
  assert.equal(boat.air, false);
});

test('a ramp taken at speed throws the vehicle across a gap', () => {
  // Up a 25° ramp to x = 80, then a 40-wide trench, then level ground at the ramp-top height
  const top = 80 * Math.tan((25 * Math.PI) / 180) + 100;
  const gap = world((x) => (x < 0 ? 100 : x <= 80 ? x * Math.tan((25 * Math.PI) / 180) + 100 : x < 120 ? top - 60 : top));
  const fast = createVehicleState('jeep', -260, 0, EAST, gap);
  let flew = false;
  let lowest = Infinity;
  for (let i = 0; i < 8 / DT && fast.x < 140; i++) {
    stepVehicle(fast, { throttle: 1, steer: 0, boost: false, action: false }, DT, gap);
    flew ||= fast.air;
    if (fast.x > 80 && fast.x < 120) lowest = Math.min(lowest, fast.y);
  }
  assert.ok(flew, 'it left the ground at the lip');
  assert.ok(fast.x >= 120 && lowest > top - 20, `cleared the trench (x=${fast.x}, lowest ${lowest} vs lip ${top})`);
  // Crawling over the same lip just drops in
  const slow = createVehicleState('jeep', 70, 0, EAST, gap);
  for (let i = 0; i < 6 / DT; i++) stepVehicle(slow, { throttle: slow.speed < 12 ? 1 : 0, steer: 0, boost: false, action: false }, DT, gap);
  assert.ok(slow.x < 120 && slow.y < top - 40, `the slow one fell in (x=${slow.x}, y=${slow.y})`);
});

test('rolling ground does not make a vehicle hop', () => {
  const rolling = world((x) => 20 + 6 * Math.sin(x / 40));
  const s = createVehicleState('jeep', 0, 0, EAST, rolling);
  let hops = 0;
  for (let i = 0; i < 10 / DT; i++) {
    stepVehicle(s, { throttle: 1, steer: 0, boost: false, action: false }, DT, rolling);
    if (s.air) hops++;
  }
  assert.equal(hops, 0);
});

// A beach: dry land sloping gently under the sea to the east
const BEACH = world((x) => 3 - Math.max(0, x + 60) * 0.05);

test('land vehicles stop where a beach gets too deep, and a boat stops at the shore', () => {
  const jeep = run(createVehicleState('jeep', -60, 0, EAST, BEACH), BEACH, { throttle: 1 }, 8);
  assert.ok(BEACH.height(jeep.x) >= -VEHICLES.jeep.wadeDepth - 0.2 && jeep.blocked === 'deep' && !jeep.swamped, `jeep at x=${jeep.x}`);
  const horse = run(createVehicleState('horse', -60, 0, EAST, BEACH), BEACH, { throttle: 1 }, 8);
  assert.ok(horse.x > jeep.x + 5 && !horse.swamped, 'a horse wades further out');
  const boat = run(createVehicleState('boat', 80, 0, -EAST, COAST), COAST, { throttle: 1 }, 8);
  assert.ok(boat.x >= 0 && boat.x < 3 && boat.blocked === 'terrain', `boat reached x=${boat.x}`);
  assert.equal(boat.y, 0);
  assert.ok(isWater(COAST, boat.x, boat.z));
});

// An Earth map tile draws the sea floor at 1/20 of its real depth: 8 m of real sea (Mezen Bay)
// is only 0.4 world units down, shallower than a jeep wades in world units
const SHALLOW_MAP_SEA = { ...world((x) => (x < 0 ? 2 : -0.4)), seaMetresPerUnit: () => 20 };

test('wading depth is real metres: 8 m of map sea stops a jeep and a horse at the shore', () => {
  for (const kind of ['jeep', 'horse']) {
    const s = run(createVehicleState(kind, -60, 0, EAST, SHALLOW_MAP_SEA), SHALLOW_MAP_SEA, { throttle: 1 }, 6);
    assert.ok(s.x < 0.5 && s.blocked === 'deep' && !s.swamped, `${kind} reached x=${s.x}`);
  }
  // Water within its real wading depth (0.5 m) is still crossed
  const wadeable = { ...world((x) => (x < 0 ? 2 : -0.025)), seaMetresPerUnit: () => 20 };
  const jeep = run(createVehicleState('jeep', -60, 0, EAST, wadeable), wadeable, { throttle: 1 }, 6);
  assert.ok(jeep.x > 100 && !jeep.swamped, `jeep reached x=${jeep.x}`);
});

test('a jeep that comes down in map sea deeper than it wades is lost', () => {
  const s = createVehicleState('jeep', 10, 0, EAST, SHALLOW_MAP_SEA);
  s.y = 5;
  s.air = true;
  run(s, SHALLOW_MAP_SEA, {}, 2);
  assert.ok(s.swamped, `landed at y=${s.y}`);
});

test('real sea depth: world units times the scale, zero on land, a lake or dry ground below sea level', () => {
  assert.equal(seaDepthMetres(SHALLOW_MAP_SEA, 5, 0), 8);
  assert.equal(seaDepthMetres(SHALLOW_MAP_SEA, -5, 0), 0);
  assert.equal(seaDepthMetres({ ...SHALLOW_MAP_SEA, lake: () => 0.5 }, 5, 0), 0);
  // A terrain with no scale (an invented world) is measured in world units
  assert.equal(seaDepthMetres(COAST, 10, 0), 5.3);
});

test('driving off a cliff into the sea is an arc and a splash, not a wall', () => {
  // A 60-high cliff at x = 0 with deep sea below it
  const cliff = world((x) => (x < 0 ? 60 : -25));
  for (const kind of ['jeep', 'horse']) {
    const s = createVehicleState(kind, -150, 0, EAST, cliff);
    let flew = false;
    let stalled = false;
    let t = 0;
    while (!s.swamped && t < 15) {
      stepVehicle(s, { throttle: 1, steer: 0, boost: true, action: false }, DT, cliff);
      flew ||= s.air;
      stalled ||= s.air && s.speed === 0;
      for (const k of ['x', 'y', 'z', 'vy', 'speed', 'pitch']) assert.ok(Number.isFinite(s[k]), `${kind} ${k} is ${s[k]}`);
      t += DT;
    }
    assert.ok(flew && !stalled, `${kind} keeps moving through the air`);
    assert.ok(s.swamped && s.x > 30, `${kind} came down out at sea (x=${s.x})`);
    assert.ok(s.y <= 0 && s.y >= -VEHICLES[kind].wadeDepth, `${kind} ends at the surface (y=${s.y})`);
  }
});

test('a frame with no elapsed time changes nothing', () => {
  const s = run(createVehicleState('jeep', 0, 0, EAST, FLAT), FLAT, { throttle: 1 }, 2);
  const before = JSON.stringify(s);
  assert.equal(stepVehicle(s, { throttle: 1, steer: 1, boost: false, action: true }, 0, FLAT), 0);
  assert.equal(JSON.stringify(s), before);
  // ...and a jump afterwards is still a finite arc
  stepVehicle(s, { throttle: 1, steer: 0, boost: false, action: true }, DT, FLAT);
  run(s, FLAT, { throttle: 1 }, 1);
  assert.ok(Number.isFinite(s.y) && Number.isFinite(s.vy));
});

test('summoning respects the medium', () => {
  assert.equal(summonSpot('boat', FLAT, 0, 0).ok, false);
  const afloat = summonSpot('boat', COAST, -40, 0);
  assert.ok(afloat.ok && afloat.x >= 0, 'the boat appears on the nearest water');
  const ashore = summonSpot('jeep', COAST, 40, 0);
  assert.ok(ashore.ok && ashore.x < 0, 'the jeep appears on the nearest land');
  assert.equal(summonSpot('horse', COAST, 900, 0).ok, false);
  assert.equal(summonSpot('glider', COAST, 40, 0).ok, false);
  assert.equal(summonSpot('glider', FLAT, 0, 0).ok, true);
});

test('a boat rides at the real lake surface when the terrain knows it', () => {
  // A basin 6 deep: bed at 40, water standing at 46
  const tarn = { ...world(() => 40, { lake: (x) => (Math.abs(x) < 50 ? 1 : 0) }), lakeLevel: (x) => (Math.abs(x) < 50 ? 46 : null) };
  const s = createVehicleState('boat', 0, 0, EAST, tarn);
  assert.equal(s.y, 46);
  run(s, tarn, { throttle: 1 }, 2);
  assert.equal(s.y, 46);
});

test('a lake floats a boat above its bed', () => {
  const lake = world(() => 40, { lake: (x) => (Math.abs(x) < 50 ? 1 : 0) });
  const s = createVehicleState('boat', 0, 0, EAST, lake);
  assert.ok(s.y > 40);
  run(s, lake, { throttle: 1 }, 6);
  assert.ok(s.x < 50, 'and keeps it inside the lake');
});

test('a canoe follows a river that a boat cannot enter', () => {
  // A river along z = 0 on dry land, 16 wide, running east into a lake at x > 200
  const land = world(() => 30, { river: (x, z) => (Math.abs(z) < 8 ? 1 : 0), lake: (x) => (x > 200 ? 1 : 0) });
  assert.ok(isWater(land, 0, 0, true) && !isWater(land, 0, 0, false));
  assert.equal(summonSpot('boat', land, 0, 0).ok, false);
  const put = summonSpot('canoe', land, 0, 40);
  assert.ok(put.ok && Math.abs(put.z) < 8, 'the canoe appears on the river');
  const canoe = run(createVehicleState('canoe', 0, 0, EAST, land), land, { throttle: 1 }, 16);
  assert.ok(canoe.x > 250, 'downriver and out onto the lake');
  const ashore = run(createVehicleState('canoe', 0, 0, 0, land), land, { throttle: 1, steerKey: true }, 3);
  assert.ok(Math.abs(ashore.z) < 8.5 && ashore.blocked === 'terrain', 'but not up the bank');
  const boat = run(createVehicleState('boat', 300, 0, -EAST, land), land, { throttle: 1 }, 8);
  assert.ok(boat.x > 199, 'the boat stays on the lake');
});

test('a canoe keeps going down a narrow, winding, cluttered creek', () => {
  // A creek only 5 wide, snaking east (centre line z = 14 sin(x / 40)), with a strong mask only
  // in mid-channel, a 6-long gravel bar across it at x = 150 and reeds thinning the mask
  const centre = (x) => 14 * Math.sin(x / 40);
  const creek = world(() => 30, {
    river: (x, z) => {
      if (x > 150 && x < 156) return 0;
      const off = Math.abs(z - centre(x));
      return off < 1 ? 0.8 : off < 2.5 ? 0.2 : 0;
    },
  });
  const s = createVehicleState('canoe', 0, 0, EAST, creek);
  let stuck = 0;
  let bent = 0;
  let worst = 0;
  for (let i = 0; i < 40 / DT && s.x < 400; i++) {
    stepVehicle(s, { throttle: 1, steer: 0, boost: false, action: false }, DT, creek);
    if (s.blocked) stuck++;
    bent += Math.abs(s.bent);
    if (!(s.x > 148 && s.x < 158)) worst = Math.max(worst, Math.abs(s.z - centre(s.x)));
  }
  assert.ok(s.x >= 400, `reached x=${s.x} (blocked on ${stuck} steps)`);
  assert.ok(worst < 6, `stayed in or beside the channel (strayed ${worst})`);
  assert.ok(bent > 1, 'it turned with the creek by itself');
  // Steering by key turns that help off: aimed at the bank, it stops
  const manual = createVehicleState('canoe', 0, 0, 0, creek);
  for (let i = 0; i < 4 / DT; i++) stepVehicle(manual, { throttle: 1, steer: 0, steerKey: true, boost: false, action: false }, DT, creek);
  assert.ok(Math.abs(manual.z) < 20 && manual.blocked === 'terrain', `held the key and ran aground at z=${manual.z}`);
  // A boat gets no such help
  assert.equal(summonSpot('boat', creek, 0, 0).ok, false);
});

test('a canoe tilts with a river that runs downhill, and lies level on a lake', () => {
  // A river along z = 0 dropping 35 degrees to the east, into a level lake beyond x = 300
  const drop = Math.tan((35 * Math.PI) / 180);
  const falls = world((x) => 400 - Math.min(x, 300) * drop, { river: (x, z) => (x <= 300 && Math.abs(z) < 6 ? 1 : 0), lake: (x) => (x > 300 ? 1 : 0) });
  const down = run(createVehicleState('canoe', 0, 0, EAST, falls), falls, { throttle: 1 }, 4);
  assert.ok(Math.abs(down.pitch + (35 * Math.PI) / 180) < 0.05, `bow down going downstream (pitch ${down.pitch})`);
  const up = run(createVehicleState('canoe', 200, 0, -EAST, falls), falls, { throttle: 1 }, 4);
  assert.ok(up.pitch > 0.5, `bow up going upstream (pitch ${up.pitch})`);
  const lake = run(createVehicleState('canoe', 400, 0, EAST, falls), falls, { throttle: 1 }, 4);
  assert.ok(Math.abs(lake.pitch) < 1e-6);
});

test('holding the action key lifts a glider, up to its ceiling', () => {
  const s = createVehicleState('glider', 0, 0, EAST, FLAT);
  run(s, FLAT, {}, 3);
  const y0 = s.y;
  run(s, FLAT, { action: true }, 10);
  assert.ok(s.lifting && s.y > y0 + 80, `climbed ${s.y - y0}`);
  run(s, FLAT, { action: true }, 120);
  assert.ok(s.y - 10 < VEHICLES.glider.ceiling + 40, `stopped near the ceiling at ${s.y - 10}`);
  assert.ok(!s.landed);
});

test('a glider climbs off the launch, glides down and lands', () => {
  const s = createVehicleState('glider', 0, 0, EAST, FLAT);
  let peak = s.y;
  let t = 0;
  while (!s.landed && t < 120) {
    stepVehicle(s, { throttle: 0, steer: 0, boost: false, action: false }, DT, FLAT);
    peak = Math.max(peak, s.y);
    t += DT;
  }
  assert.ok(peak > 10 + 15, `launch gained ${peak - 10} m`);
  assert.ok(s.landed, 'it comes down by itself');
  assert.ok(s.x > 200, `it covered ${s.x} m`);
});

test('diving a glider is faster and steeper than flaring', () => {
  const dive = run(createVehicleState('glider', 0, 0, EAST, world(() => -5000)), world(() => -5000), { throttle: 1 }, 8);
  const flare = run(createVehicleState('glider', 0, 0, EAST, world(() => -5000)), world(() => -5000), { throttle: -1 }, 8);
  assert.ok(dive.speed > flare.speed * 2);
  assert.ok(dive.vy < flare.vy - 10);
  assert.ok(dive.pitch < flare.pitch, 'nose lower in the dive');
});

test('the world edge stops a vehicle without teleporting it', () => {
  const edge = world(() => 10, { wallX: 30 });
  const s = run(createVehicleState('horse', 0, 0, EAST, edge), edge, { throttle: 1 }, 4);
  assert.ok(s.x <= 30 && s.x > 25 && s.blocked === 'edge');
});

test('a vehicle sets off at a walk and builds to full speed over about six seconds', () => {
  const water = world(() => -5);
  for (const [kind, terrain] of [['horse', FLAT], ['jeep', FLAT], ['boat', water]]) {
    const top = VEHICLES[kind].maxSpeed;
    const at = (seconds) => run(createVehicleState(kind, 0, 0, EAST, terrain), terrain, { throttle: 1 }, seconds).speed;
    const early = at(1.0);
    assert.ok(early >= WALK_SPEED - 0.5 && early < WALK_SPEED + (top - WALK_SPEED) * 0.3, `${kind} after 1 s: ${early}`);
    const mid = at(3.5);
    assert.ok(mid > early && mid < top * 0.85, `${kind} after 3.5 s: ${mid}`);
    assert.ok(at(5.5) < top - 1, `${kind} after 5.5 s: ${at(5.5)}`);
    assert.ok(Math.abs(at(7.5) - top) < 0.5, `${kind} after 7.5 s: ${at(7.5)}`);
  }
});

test('the shallowest sea a baker leaves still floats a canoe', async () => {
  const { isWater } = await import('../src/vehiclePhysics.js');
  const at = (h) => ({ height: () => h, lake: () => 0, river: () => 0 });
  assert.equal(isWater(at(-0.2), 0, 0), true); // earth_bake.py SEA_MIN_DEPTH
  assert.equal(isWater(at(0.0), 0, 0), false);
  assert.equal(isWater(at(0.05), 0, 0), false);
});

test('dry ground below sea level is not water, and a lake below sea level is', async () => {
  const { isWater, waterLevel, NOT_SEA_MASK } = await import('../src/vehiclePhysics.js');
  const at = (h, lake, level = null) => ({ height: () => h, lake: () => lake, river: () => 0, lakeLevel: () => level });
  assert.equal(isWater(at(-4, 0), 0, 0), true); // open sea
  assert.equal(isWater(at(-4, 32 / 255), 0, 0), false); // the Qattara Depression's floor
  assert.ok(32 / 255 > NOT_SEA_MASK);
  assert.equal(isWater(at(-14, 1, -12.9), 0, 0), true); // the Dead Sea
  assert.equal(waterLevel(at(-14, 1, -12.9), 0, 0), -12.9);
});

// A lake east of x = 40: its bed shelves gently from the shore to 6 under a surface at 10
const LAKE = {
  ...world((x) => (x < 40 ? 10 + (40 - x) * 0.02 : 10 - Math.min(6, (x - 40) * 0.1)), { lake: (x) => (x > 40 ? 1 : 0) }),
  lakeLevel: (x) => (x > 40 ? 10 : null),
};

test('lake depth is the surface over the bed, and nothing outside a lake', async () => {
  const { lakeDepth } = await import('../src/vehiclePhysics.js');
  assert.equal(lakeDepth(LAKE, 0, 0), 0);
  assert.ok(Math.abs(lakeDepth(LAKE, 50, 0) - 1) < 1e-9);
  assert.equal(lakeDepth(LAKE, 150, 0), 6);
  // A lake whose surface the terrain does not know counts as deep (the explorer swims in one)
  const unknown = world(() => 3, { lake: () => 1 });
  assert.equal(lakeDepth(unknown, 0, 0), Infinity);
  // Sea and rivers are not lakes
  assert.equal(lakeDepth(COAST, 30, 0), 0);
});

test('a jeep or a horse driven into a deep lake is lost, but both cross its shallow edge', () => {
  for (const kind of ['jeep', 'horse']) {
    const s = createVehicleState(kind, 0, 0, EAST, LAKE);
    let t = 0;
    let deepest = 0;
    while (!s.swamped && t < 10) {
      stepVehicle(s, { throttle: 1, steer: 0, boost: false, action: false }, DT, LAKE);
      if (!s.swamped && !s.air) deepest = Math.max(deepest, 10 - LAKE.height(s.x));
      t += DT;
    }
    assert.ok(s.swamped, `${kind} never left the lake bed (x=${s.x})`);
    // It went in past the wading depth, and no further than one frame beyond it
    // (a horse wades deeper in the sea, but not deeper than a person stands in a lake)
    const limit = Math.min(VEHICLES[kind].wadeDepth, 1.1);
    assert.ok(deepest > 0.2 && deepest <= limit + 0.1, `${kind} deepest ${deepest}`);
    assert.ok(s.speed === 0);
  }
});

test('a jeep jumping into a deep lake is lost when it comes down', () => {
  const s = createVehicleState('jeep', 38, 0, EAST, LAKE);
  s.speed = 90;
  stepVehicle(s, { throttle: 1, steer: 0, boost: false, action: true }, DT, LAKE);
  assert.ok(s.air);
  let t = 0;
  while (s.air && t < 5) {
    stepVehicle(s, { throttle: 1, steer: 0, boost: false, action: false }, DT, LAKE);
    t += DT;
  }
  assert.ok(s.swamped, `landed at x=${s.x} in ${10 - LAKE.height(s.x)} of water`);
});

test('forward momentum after leaving a glider dies away, then stops', async () => {
  const { decayCarry } = await import('../src/vehiclePhysics.js');
  let v = VEHICLES.glider.cruise;
  let t = 0;
  let dist = 0;
  const seen = [];
  while (v > 0 && t < 30) {
    const next = decayCarry(v, DT);
    assert.ok(next < v && next >= 0, 'always slowing, never reversing');
    dist += ((v + next) / 2) * DT;
    v = next;
    t += DT;
    seen.push(v);
  }
  assert.equal(v, 0, 'it reaches zero rather than creeping forever');
  assert.ok(t > 1.5 && t < 4, `stopped after ${t} s`);
  assert.ok(dist > 30 && dist < 120, `carried ${dist} forward`);
  assert.ok(seen[Math.round(0.5 / DT)] > VEHICLES.glider.cruise * 0.5, 'most of the speed is still there half a second in');
  assert.equal(decayCarry(0, DT), 0);
  assert.equal(decayCarry(10, 0), 10);
});

// Open water, with something a boat may not enter east of x = 20 (iceFront.js's wall foot)
const FOOTED = { ...world(() => -5), obstacle: (x) => Math.max(0, x - 20) };

test('a boat stops at an obstacle, and can leave one it is in', () => {
  for (const kind of ['boat', 'canoe']) {
    const s = run(createVehicleState(kind, 0, 0, EAST, FOOTED), FOOTED, { throttle: 1 }, 3);
    assert.ok(s.x <= 20 && s.x > 18 && s.speed === 0 && s.blocked === 'terrain', `${kind} at ${s.x}`);
    const inside = createVehicleState(kind, 30, 0, EAST, FOOTED);
    run(inside, FOOTED, { throttle: 1 }, 1);
    assert.equal(inside.x, 30);
    run(inside, FOOTED, { throttle: -1 }, 2);
    assert.ok(inside.x < 20, `${kind} backed to ${inside.x}`);
  }
});

test('slopes are read through footing where the terrain has it', () => {
  // A drop east of x = 0 that footing hides: without it the jeep would tip and refuse to leave
  const edge = world((x) => (x < 0 ? 20 : 0));
  const footed = { ...edge, footing: (x, z, fromX) => edge.height((x < 0) === (fromX < 0) ? x : fromX, z) };
  const s = run(createVehicleState('jeep', -2, 0, -EAST, footed), footed, { throttle: 1 }, 1);
  assert.ok(s.x < -10 && s.blocked === false, `at ${s.x}`);
  const stuck = run(createVehicleState('jeep', -2, 0, -EAST, edge), edge, { throttle: 1 }, 1);
  assert.equal(stuck.blocked, 'terrain');
});

const PUSH_EAST = { y: 1, tiltX: 0, tiltZ: 0.2, pushX: 3, pushZ: 0.5 };

/** Push a vehicle for `seconds`, and give the most that it was inside an obstacle. */
function pushed(s, terrain, seconds, swell = PUSH_EAST) {
  let depth = terrain.obstacle?.(s.x, s.z) ?? 0;
  for (let i = 0; i < seconds / DT; i++) {
    pushBoat(s, swell, DT, terrain);
    assert.ok(isWater(terrain, s.x, s.z, true), `out of the water at ${s.x}`);
    const now = terrain.obstacle?.(s.x, s.z) ?? 0;
    assert.ok(now <= depth, `${now} inside at ${s.x}, after ${depth}`);
    depth = now;
  }
  return s;
}

test('swell nudges a boat but never ashore', () => {
  const shore = world((x) => (x < 20 ? -5 : 5));
  for (const kind of ['boat', 'canoe']) {
    const free = pushed(createVehicleState(kind, 0, 0, 0, shore), shore, 1);
    assert.ok(Math.abs(free.x - 3) < 1e-6 && Math.abs(free.z - 0.5) < 1e-6, `${kind} to ${free.x}, ${free.z}`);
    assert.deepEqual([free.y, free.speed, free.heading], [0, 0, 0]);
    // Toward a shore, a wall and the end of the loaded world, for a minute
    for (const terrain of [shore, FOOTED, world(() => -5, { wallX: 20 })]) {
      const s = pushed(createVehicleState(kind, 0, 0, 0, terrain), terrain, 60);
      assert.ok(s.x > 19 && s.x <= 20, `${kind} at ${s.x}`);
    }
    // Inside an obstacle already, as when a berg has come up under it: out, but not further in
    assert.equal(pushed(createVehicleState(kind, 25, 0, 0, FOOTED), FOOTED, 5).x, 25);
    const out = pushed(createVehicleState(kind, 25, 0, 0, FOOTED), FOOTED, 5, { ...PUSH_EAST, pushX: -3 });
    assert.ok(out.x < 11, `${kind} at ${out.x}`);
  }
});

test('swell does not move a land vehicle or a glider', () => {
  for (const kind of ['jeep', 'horse', 'glider']) {
    for (const terrain of [FLAT, world(() => -5)]) {
      const s = createVehicleState(kind, 0, 0, 0, terrain);
      const before = { ...s };
      pushBoat(s, PUSH_EAST, 1, terrain);
      assert.deepEqual(s, before);
    }
  }
});

test('the swell of the sea does not reach lakes and rivers', () => {
  const water = seaSwell(world((x) => (x < 0 ? -5 : 5), { lake: (x) => (x < -100 ? 1 : 0), river: (x) => (x > 0 ? 1 : 0) }), () => PUSH_EAST);
  assert.equal(water(-50, 0), PUSH_EAST);
  for (const x of [-150, 50]) assert.deepEqual(water(x, 0), { y: 0, tiltX: 0, tiltZ: 0, pushX: 0, pushZ: 0 });
});

test('no swell function, no change', () => {
  const s = createVehicleState('boat', 0, 0, 0, FOOTED);
  const before = { ...s };
  pushBoat(s, undefined, 1, FOOTED);
  pushBoat(s, { ...PUSH_EAST, pushX: 0, pushZ: 0 }, 1, FOOTED);
  pushBoat(s, PUSH_EAST, 0, FOOTED);
  assert.deepEqual(s, before);
});

test('when the ground rises under a parked car or horse it is put back on it, at rest', () => {
  let top = 10;
  const land = world(() => top);
  for (const kind of ['jeep', 'horse']) {
    for (const next of [22, 10]) {
      const s = createVehicleState(kind, 0, 0, EAST, land);
      Object.assign(s, { vy: -3, vyGround: 4 });
      top = next;
      regroundVehicle(s, land, false);
      assert.deepEqual([s.y, s.vy, s.vyGround, s.air], [next, 0, 0, false], `${kind} to ${next}`);
      top = 32 - next;
    }
    // One left in the middle of a jump comes down too
    const s = createVehicleState(kind, 0, 0, EAST, land);
    Object.assign(s, { y: top + 6, vy: 9, air: true });
    regroundVehicle(s, land, false);
    assert.deepEqual([s.y, s.vy, s.air], [top, 0, false]);
  }
});

test('a ridden car does not hop when the ground rises or falls under it', () => {
  for (const [from, to] of [[10, 22], [22, 10]]) {
    let top = from;
    const land = world(() => top);
    const s = run(createVehicleState('jeep', 0, 0, EAST, land), land, { throttle: 1 }, 3);
    const { speed } = s;
    top = to;
    regroundVehicle(s, land, true);
    for (let i = 0; i < 30; i++) {
      run(s, land, { throttle: 1 }, DT);
      assert.equal(s.y, to);
      assert.equal(s.air, false);
    }
    assert.ok(s.speed >= speed);
  }
});

test('ground that has not changed leaves a ridden car as it was, and one in a jump flies on', () => {
  const s = run(createVehicleState('jeep', 0, 0, EAST, FLAT), FLAT, { throttle: 1 }, 2);
  s.vyGround = -20;
  const before = { ...s };
  regroundVehicle(s, FLAT, true);
  assert.deepEqual(s, before);
  Object.assign(s, { y: 18, vy: 7, air: true });
  const flying = { ...s };
  regroundVehicle(s, FLAT, true);
  assert.deepEqual(s, flying);
  s.y = 4; // the ground has come up over it
  regroundVehicle(s, FLAT, true);
  assert.deepEqual([s.y, s.vy, s.air], [10, 0, false]);
});

test('boats and gliders are not put on the ground', () => {
  for (const kind of ['boat', 'canoe', 'glider']) {
    const s = createVehicleState(kind, 20, 0, EAST, COAST);
    s.y += 3;
    const before = { ...s };
    for (const ridden of [true, false]) regroundVehicle(s, COAST, ridden);
    assert.deepEqual(s, before);
  }
});

const pushTerrain = ({ berg, water = () => true, wall = () => 0 }) => ({
  height: (x, z) => (water(x, z) ? -20 : 3),
  lake: () => 0,
  lakeLevel: () => 0,
  river: () => 0,
  move: (x, z, nx, nz) => ({ x: nx, z: nz, blocked: false }),
  seaMetresPerUnit: () => 1,
  wall,
  obstacle: (x, z) => Math.max(wall(x, z), 13 - Math.hypot(x - berg.x, z - berg.z), 0),
});
const against = (berg, s) => {
  const d = Math.hypot(s.x - berg.x, s.z - berg.z);
  return d >= 13 ? null : { berg, depth: 13 - d, nx: (s.x - berg.x) / d, nz: (s.z - berg.z) / d };
};

test('a berg that drifts against a boat pushes it along, off to one side', () => {
  const berg = { x: 0, z: 0 };
  const terrain = pushTerrain({ berg });
  const s = createVehicleState('boat', 14, 1, 0, terrain);
  for (let i = 0; i < 60 * 30; i++) {
    berg.x += 1 / 60;
    const hit = against(berg, s);
    if (hit) assert.ok(shoveBoat(s, hit, 1 / 60, terrain));
    assert.ok(terrain.obstacle(s.x, s.z) < 0.1, `inside the ice at ${i}`);
  }
  assert.ok(s.x > 30, 'pushed along');
  assert.ok(s.z > 2, 'and sideways');
});

test('a boat pinned on a shore or a wall is not pushed onto it', () => {
  const berg = { x: 0, z: 0 };
  for (const over of [{ water: (x) => x < 13 }, { wall: (x) => Math.max(0, x - 12.4) }]) {
    const terrain = pushTerrain({ berg, ...over });
    const s = createVehicleState('boat', 12.5, 0, 0, terrain);
    const hit = { ...against(berg, s), depth: 3 };
    // Sideways is shut as well
    const shut = { ...terrain, move: (x, z, nx, nz) => ({ x: nx, z: nz, blocked: Math.abs(nz) > 1e-9 }) };
    assert.equal(shoveBoat(s, hit, 0.2, shut), false);
    assert.equal(s.x, 12.5);
  }
});

// Sea ice: floes 1.2 high on a sea 8 deep, which are [from, to] along x and endless along z
const TOP = 1.2;
function floes(list, { bed = () => -8 } = {}) {
  const on = (x) => bed(x) < -0.1 && list.some(([from, to]) => x >= from && x <= to);
  const terrain = world((x) => (on(x) ? TOP : bed(x)));
  return Object.assign(terrain, {
    list,
    ice: (x) => on(x),
    footing: (x, z, fromX) => (bed(x) >= -0.1 ? bed(x) : on(fromX) ? TOP : bed(fromX) < -0.1 ? bed(x) : terrain.height(x)),
    obstacle: (x) => Math.max(0, ...list.map(([from, to]) => 5 + Math.min(x - from, to - x))),
    seaMetresPerUnit: () => 20,
  });
}

test('a boat stops at a floe and backs out', () => {
  const sea = floes([[50, 400]]);
  for (const kind of ['boat', 'canoe']) {
    const s = run(createVehicleState(kind, 0, 0, EAST, sea), sea, { throttle: 1 }, 6);
    assert.ok(s.x > 43 && s.x <= 45 && s.blocked === 'terrain' && s.y === 0, `${kind} at ${s.x}`);
    run(s, sea, { throttle: -1 }, 3);
    assert.ok(s.x < 25, `${kind} backed to ${s.x}`);
  }
});

test('a boat passes a 25-unit crack', () => {
  const sea = floes([[-200, -12.5], [12.5, 200]]);
  const s = run(createVehicleState('boat', 3, 0, 0, sea), sea, { throttle: 1 }, 5);
  assert.ok(s.z > 200 && !s.blocked);
});

test('a boat in a crack that closes backs out', () => {
  // A crack along z that narrows by one unit in ten, to nothing at z = 200
  const half = (z) => Math.max(0, 20 - z / 10);
  const sea = {
    ...world(() => -8),
    height: (x, z) => (Math.abs(x) > half(z) || z >= 200 ? TOP : -8),
    ice: (x, z) => Math.abs(x) > half(z) || z >= 200,
    obstacle: (x, z) => Math.max(0, 5 + Math.abs(x) - half(z)),
  };
  const s = run(createVehicleState('boat', 0, 0, 0, sea), sea, { throttle: 1 }, 6);
  assert.ok(s.z > 140 && s.z <= 150 && s.blocked === 'terrain', `at ${s.z}`);
  run(s, sea, { throttle: -1 }, 6);
  assert.ok(s.z < 50, `backed to ${s.z}`);
});

test('a jeep and a horse drive over a floe, from the shore and back', () => {
  const sea = floes([[0, 900]], { bed: (x) => (x < 0 ? Math.min(20, -x * 0.1) : -8) });
  for (const kind of ['jeep', 'horse']) {
    const s = createVehicleState(kind, -60, 0, EAST, sea);
    for (let i = 0; i < 6 / DT; i++) {
      run(s, sea, { throttle: 1 }, DT);
      assert.ok(!s.air && !s.blocked && !s.swamped, `${kind} at ${s.x}`);
      if (s.x > 40) assert.equal(s.y, TOP);
    }
    assert.ok(s.x > 150, `${kind} at ${s.x}`);
    s.heading = -EAST;
    for (let i = 0; i < 14 / DT && s.x > -80; i++) run(s, sea, { throttle: 1 }, DT);
    assert.ok(s.x <= -80 && !s.swamped, `${kind} ashore, at ${s.x}`);
  }
});

test("a jeep over a floe's edge does as at a shore as deep", () => {
  const sea = floes([[-300, 50]]);
  const shore = { ...world((x) => (x < 0 ? 0.5 : -0.5 - x)), seaMetresPerUnit: () => 20 };
  const ashore = run(createVehicleState('jeep', -100, 0, EAST, shore), shore, { throttle: 1 }, 5);
  for (const kind of ['jeep', 'horse']) {
    const s = run(createVehicleState(kind, -100, 0, EAST, sea), sea, { throttle: 1 }, 5);
    assert.deepEqual([s.blocked, s.swamped, s.y], [ashore.blocked, false, TOP], kind);
    assert.ok(s.x > 45 && s.x <= 50, `${kind} at ${s.x}`);
    run(s, sea, { throttle: -1 }, 3);
    assert.ok(s.x < 30, `${kind} backed to ${s.x}`);
    // A jump takes it in, and there it is lost, as anywhere
    s.x = 49;
    s.speed = 28;
    run(s, sea, { throttle: 1, action: true }, DT);
    run(s, sea, { throttle: 1 }, 2);
    assert.ok(s.swamped, kind);
  }
});

test('a jeep jumps a crack onto the next floe', () => {
  const sea = floes([[-400, 0], [25, 400]]);
  const s = run(createVehicleState('jeep', -300, 0, EAST, sea), sea, { throttle: 1 }, 3);
  while (s.x < -8) run(s, sea, { throttle: 1 }, DT);
  run(s, sea, { throttle: 1, action: true }, DT);
  run(s, sea, { throttle: 1 }, 1.2);
  assert.ok(s.x > 25 && s.y === TOP && !s.swamped, `at ${s.x}, ${s.y}`);
});

test('a glider lands on a floe, launches from it, and is not lifted by its edge', () => {
  const sea = floes([[0, 2000]]);
  const s = createVehicleState('glider', 500, 0, EAST, sea);
  s.age = 5;
  for (let i = 0; i < 40 / DT && !s.landed; i++) run(s, sea, { throttle: 1 }, DT);
  assert.ok(s.landed && Math.abs(s.y - TOP - 1.2) < 1e-9, `at ${s.y}`);
  assert.equal(summonSpot('glider', sea, 500, 0).ok, true);
  // The same flight towards a floe and over open water
  const flight = (terrain) => run(Object.assign(createVehicleState('glider', -200, 0, EAST, terrain), { y: 200, vy: 0 }), terrain, {}, 5).y;
  assert.ok(Math.abs(flight(sea) - flight(floes([]))) < 1.5);
});

test('a boat summoned on a floe takes water within reach, or says there is none', () => {
  const sea = floes([[-300, 40]]);
  const near = summonSpot('boat', sea, 0, 0, 0);
  assert.ok(near.ok && near.x >= 45, `at ${near.x}`);
  const far = summonSpot('boat', sea, -150, 0, 0);
  assert.equal(far.ok, false);
  assert.match(far.reason, /none within reach/);
  assert.ok(summonSpot('jeep', sea, 80, 0).x <= 40, 'a swimmer gets a jeep on the ice');
});

test('a boat that ice has come down on lies on it, and settles when the ice goes', () => {
  const ice = [];
  const sea = floes(ice);
  const s = createVehicleState('boat', 0, 0, EAST, sea);
  ice.push([-300, 30]);
  regroundVehicle(s, sea, false);
  assert.ok(s.y >= TOP && s.y < TOP + 0.5, `at ${s.y}`);
  // It goes slowly over the ice, and then sails
  let fastest = 0;
  while (s.x < 30) {
    run(s, sea, { throttle: 1 }, DT);
    fastest = Math.max(fastest, s.speed);
    assert.equal(s.blocked, false);
  }
  assert.ok(fastest < 40, `${fastest}`);
  run(s, sea, { throttle: 1 }, 5);
  assert.ok(s.x > 100 && s.y === 0);
  s.x = 0;
  regroundVehicle(s, sea, false);
  ice.length = 0;
  regroundVehicle(s, sea, false);
  assert.equal(s.y, 0);
});

test('ice brought down on a boat is no way ashore', () => {
  const sea = floes([[-300, 300]], { bed: (x) => (x > 20 ? 0.5 : -8) });
  const s = run(createVehicleState('boat', 0, 0, EAST, sea), sea, { throttle: 1 }, 4);
  assert.ok(s.x <= 20 && s.blocked === 'terrain', `at ${s.x}`);
});

test('a jeep whose ice has gone is in the water, and lost to whoever rides it', () => {
  const ice = [[-300, 300]];
  const sea = floes(ice);
  for (const ridden of [true, false]) {
    ice[0] = [-300, 300];
    const s = createVehicleState('jeep', 0, 0, EAST, sea);
    ice[0] = [900, 1000];
    regroundVehicle(s, sea, ridden);
    assert.ok(s.y < 0 && s.swamped, `at ${s.y}`);
    // The same ice back again, as when its tiles are loaded again
    ice[0] = [-300, 300];
    regroundVehicle(s, sea, ridden);
    assert.deepEqual([s.y, s.swamped], [TOP, false]);
    // An edge that lies a hair further in on the other map does not cost one the jeep
    ice[0] = [-300, -1];
    regroundVehicle(s, sea, ridden);
    assert.ok(!s.swamped && s.y === TOP && s.x <= -1 && s.x > -5, `at ${s.x}`);
  }
  // One that waded there all along is not lost
  const shallow = { ...world(() => -0.02), ice: () => false, seaMetresPerUnit: () => 20 };
  const wading = createVehicleState('jeep', 0, 0, EAST, shallow);
  shallow.height = () => -0.2;
  regroundVehicle(wading, shallow, true);
  assert.equal(wading.swamped, false);
});

test('the swell stops at the floes', () => {
  const sea = floes([[0, 100]]);
  const water = seaSwell(sea, () => PUSH_EAST);
  assert.equal(water(-10, 0), PUSH_EAST);
  assert.equal(water(50, 0).y, 0);
  const s = pushed(createVehicleState('boat', -20, 0, 0, sea), sea, 30);
  assert.ok(s.x > -6 && s.x <= -5, `at ${s.x}`);
});

test('a boat between a berg and a floe is not pushed up on the ice', () => {
  const berg = { x: 0, z: 0 };
  const sea = floes([[20, 300]]);
  const ice = sea.obstacle;
  sea.obstacle = (x, z) => Math.max(ice(x), 13 - Math.hypot(x - berg.x, z - berg.z), 0);
  const s = createVehicleState('boat', 14, 0.5, 0, sea);
  for (let i = 0; i < 60 * 20; i++) {
    const hit = against(berg, s);
    if (!hit || shoveBoat(s, hit, DT, sea)) berg.x += DT * 0.5;
    assert.ok(isWater(sea, s.x, s.z), `on the ice at ${s.x}`);
  }
  // And it can sail away
  const from = s.z;
  run(s, sea, { throttle: 1 }, 3);
  assert.ok(s.z > from + 50, `from ${from} to ${s.z}`);
});

test('one lost with its ice is found again on any ground that it can stand on', () => {
  const ice = [[-300, 300]];
  let bed = -8;
  const sea = floes(ice, { bed: () => bed });
  const s = createVehicleState('jeep', 0, 0, EAST, sea);
  ice.length = 0;
  regroundVehicle(s, sea, false);
  regroundVehicle(s, sea, false);
  assert.equal(s.swamped, true);
  bed = 3;
  regroundVehicle(s, sea, false);
  assert.deepEqual([s.swamped, s.y], [false, 3]);
});

test('a boat where no sea ice comes or goes is left alone, though the terrain can have some', () => {
  const sea = floes([[500, 900]]);
  const s = createVehicleState('boat', 0, 0, EAST, sea);
  s.y += 3;
  const before = { ...s };
  for (const ridden of [true, false]) regroundVehicle(s, sea, ridden);
  assert.deepEqual(s, before);
});

test('feet rest on dry ground and on the bed where one wades; a swimmer floats just under the surface', () => {
  const at = (bed, more = {}) => footFloor({ ...world(() => bed), seaMetresPerUnit: () => 20, ...more }, 0, 0);
  assert.equal(at(3), 3);
  assert.equal(at(0.05), 0.05); // low shore: not up at the 0.2 where a pin stands
  assert.equal(at(-0.05), -0.05); // 1 m of water at most, waded
  assert.equal(at(-0.2), -0.2); // 4 m deep, but drawn shallower than a swimmer floats: on the bed
  assert.equal(at(-0.5), -0.4); // 10 m
  assert.equal(at(-30), -0.4);
  // A lake has its own surface; one whose level is not known has only its bed
  const lake = (level) => ({ lake: () => 1, lakeLevel: () => level });
  assert.equal(at(100, lake(105)), 104.6);
  assert.equal(at(100, lake(101)), 100);
  assert.equal(at(100, lake(null)), 100);
  // Dry ground below the sea
  assert.equal(at(-30, { lake: () => 0.1 }), -30);
});

test('a part push of the throttle gives that part of the top speed, forward and back', () => {
  for (const kind of ['jeep', 'horse']) {
    const half = run(createVehicleState(kind, 0, 0, EAST, FLAT), FLAT, { throttle: 0.5 }, 10);
    assert.ok(Math.abs(half.speed - VEHICLES[kind].maxSpeed / 2) < 0.5, `${kind}: ${half.speed}`);
    const back = run(createVehicleState(kind, 0, 0, EAST, FLAT), FLAT, { throttle: -0.5 }, 5);
    assert.ok(Math.abs(back.speed + VEHICLES[kind].reverse / 2) < 0.5, `${kind}: ${back.speed}`);
  }
});

test('a part push of the glider lies between its cruise and its dive', () => {
  const HIGH = world(() => 0);
  const speedAt = (throttle) => {
    const s = createVehicleState('glider', 0, 0, EAST, HIGH);
    s.y = 5000;
    return run(s, HIGH, { throttle }, 5).speed;
  };
  const { cruise, dive, flare } = VEHICLES.glider;
  assert.ok(Math.abs(speedAt(0.5) - (cruise + dive) / 2) < 0.5);
  assert.ok(Math.abs(speedAt(-0.5) - (cruise + flare) / 2) < 0.5);
  assert.ok(Math.abs(speedAt(1) - dive) < 0.5);
});
