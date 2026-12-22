import assert from 'node:assert/strict';
import test from 'node:test';
import { addIceFronts, clearSight, fallCarry, fallsOffIce, stopsAtWall, wallBetween, wallDepth, wallHeight } from '../src/iceFront.js';
import { buildSeamAtlas, prepareTileSlot, sampleAtlasHeight, tileKey, wallSideAt } from '../src/seamAtlas.js';
import { WALK_SPEED, createVehicleState, decayCarry, stepDownSpot, stepVehicle, summonSpot } from '../src/vehiclePhysics.js';

const SPAN = 600;
const N = 128; // 4.7-unit cells, as Earth's
const DT = 1 / 60;
const EAST = Math.PI / 2; // heading is atan2(dx, dz): +x
const WEST = -Math.PI / 2;

/** An atlas with an ice shelf (by default west of x = 0), high enough for a wall about 20 high,
 *  and sea beyond it. */
function shelfAtlas(isIce = (x) => x < 0) {
  const tiles = new Map();
  for (const qj of [-1, 0, 1]) {
    for (const qi of [-1, 0, 1]) {
      const m = N + 1;
      const heights = new Float32Array(m * m);
      const masks = new Uint8Array(m * m * 4);
      const climate = new Uint8Array(m * m * 4);
      for (let r = 0, i = 0; r < m; r++) {
        for (let c = 0; c < m; c++, i++) {
          heights[i] = isIce((qi + c / N - 0.5) * SPAN, (qj + r / N - 0.5) * SPAN) ? 9.6 : -5;
          climate[i * 4 + 3] = 0; // all ice
        }
      }
      const slot = prepareTileSlot({ heights, size: m, masks, climate, climateSize: m }, N, N / 2);
      tiles.set(tileKey(qi, qj), { qi, qj, ghost: false, slot });
    }
  }
  return addIceFronts(buildSeamAtlas({ tiles, tileN: N, climN: N / 2, worldSpan: SPAN, keepClimateAlpha: true }));
}

const atlas = shelfAtlas();
const LINE = atlas.front.lines[0].x[atlas.front.lines[0].x.length >> 1]; // x of the front line
const TOP = sampleAtlasHeight(atlas, LINE - 2, 0);

/** The ground as main.js hands it to the vehicles, at vertical scale 1. */
const terrain = {
  height: (x, z) => sampleAtlasHeight(atlas, x, z) ?? -30,
  lake: () => 0,
  move: (x, z, nx, nz) => ({ x: nx, z: nz, blocked: false }),
  seaMetresPerUnit: () => 20,
  obstacle: (x, z) => wallDepth(atlas, x, z),
  walled: (ax, az, bx, bz) => wallBetween(atlas, ax, az, bx, bz),
  footing: (x, z, fromX, fromZ) =>
    terrain.walled(x, z, fromX, fromZ) ? terrain.height(fromX, fromZ) : terrain.height(x, z),
};

function run(s, input, seconds) {
  for (let i = 0; i < seconds / DT; i++) stepVehicle(s, { throttle: 0, steer: 0, boost: false, action: false, ...input }, DT, terrain);
  return s;
}

test('the shelf used here has a wall about 20 high', () => {
  assert.ok(TOP > 19 && TOP < 22, `top ${TOP}`);
  assert.equal(wallSideAt(atlas, LINE - 2, 0), 'ice');
  assert.equal(wallSideAt(atlas, LINE + 2, 0), 'sea');
});

test('a swimmer is stopped at the foot of a wall', () => {
  assert.equal(stopsAtWall(atlas, LINE + 0.3, 0, LINE - 0.3, 0, -0.4, 1), true);
  assert.equal(stopsAtWall(atlas, LINE - 0.3, 0, LINE + 0.3, 0, -0.4, 1), false, 'going down');
  assert.equal(stopsAtWall(atlas, LINE + 0.3, 0, LINE - 0.3, 0, TOP - 1, 1), false, 'as high as the top');
});

test('a swimmer stops where the face is drawn, out to sea of the line', () => {
  assert.equal(stopsAtWall(atlas, LINE + 4.6, 0, LINE + 3.6, 0, -0.4, 1), true);
  assert.equal(stopsAtWall(atlas, LINE + 6, 0, LINE + 5, 0, -0.4, 1), false, 'still short of it');
  assert.equal(stopsAtWall(atlas, LINE + 2, 0, LINE + 2.5, 0, -0.4, 1), false, 'swimming away');
  assert.equal(stopsAtWall(atlas, LINE + 2, 0, LINE + 2, 1, -0.4, 1), false, 'swimming along');
});

test('sliding along a slanting wall never brings a swimmer into the face', () => {
  // The same shelf, its front bulging east towards a swimmer passing by
  const bay = shelfAtlas((x, z) => x < 40 * Math.exp(-((z / 30) ** 2)));
  let x = 30;
  let z = -80;
  let least = Infinity;
  for (let i = 0; i < 600; i++) {
    // Heading south-west, into the bulge, one axis at a time when the whole step is stopped
    const step = [[-0.3, 0.3], [-0.3, 0], [0, 0.3]].find(([dx, dz]) => !stopsAtWall(bay, x, z, x + dx, z + dz, -0.4, 1));
    if (!step) break;
    x += step[0];
    z += step[1];
    least = Math.min(least, 8 - wallDepth(bay, x, z));
  }
  assert.ok(least > 3.5, `came to ${least} of the line`);
});

test('the vertical scale does not change who is stopped', () => {
  for (const vScale of [0.5, 1, 2]) {
    assert.equal(stopsAtWall(atlas, LINE + 0.3, 0, LINE - 0.3, 0, (TOP - 2) * vScale, vScale), false, `${vScale}`);
    assert.equal(stopsAtWall(atlas, LINE + 0.3, 0, LINE - 0.3, 0, (TOP - 3) * vScale, vScale), true, `${vScale}`);
  }
});

test('where there is no front nothing stops and nothing is deep', () => {
  const plain = { ...atlas, front: null };
  assert.equal(stopsAtWall(plain, LINE + 0.3, 0, LINE - 0.3, 0, -0.4, 1), false);
  assert.equal(wallDepth(plain, LINE + 2, 0), 0);
  assert.equal(wallBetween(plain, LINE + 2, 0, LINE - 2, 0), false);
  assert.equal(stopsAtWall(null, 0, 0, 1, 0, 0, 1), false);
  assert.equal(wallDepth(null, 0, 0), 0);
});

test('walking off the top is a fall', () => {
  assert.equal(fallsOffIce({ fromSide: 'ice', toSide: 'sea', y: 12, floorY: -0.4 }), true);
  assert.equal(fallsOffIce({ fromSide: 'ice', toSide: 'ice', y: 12, floorY: -0.4 }), false);
  assert.equal(fallsOffIce({ fromSide: 'ice', toSide: 'sea', y: 0.6, floorY: -0.4 }), false, 'a drop of 1');
  assert.equal(fallsOffIce({ fromSide: null, toSide: 'sea', y: 12, floorY: -0.4 }), false);
});

test('depth is measured in from 8 units off the line, on the sea side', () => {
  for (const [out, depth] of [[1, 7], [5, 3], [9, 0], [40, 0], [-2, 0], [500, 0]]) {
    assert.ok(Math.abs(wallDepth(atlas, LINE + out, 0) - depth) < 0.1, `${out} off: ${wallDepth(atlas, LINE + out, 0)}`);
  }
});

test('a wall lies between the two sides of the line only', () => {
  assert.equal(wallBetween(atlas, LINE + 2, 0, LINE - 2, 0), true);
  assert.equal(wallBetween(atlas, LINE - 2, 0, LINE - 6, 0), false);
  assert.equal(wallBetween(atlas, LINE - 2, 0, LINE - 500, 0), false, 'one point is nowhere near');
});

test('ice stands from the drawn face inland, as high as the wall', () => {
  for (const out of [-6, -1, 1, 3.5]) {
    assert.ok(Math.abs(wallHeight(atlas, LINE + out, 0) - TOP) < 0.5, `${out} off: ${wallHeight(atlas, LINE + out, 0)}`);
  }
  assert.equal(wallHeight(atlas, LINE + 4.5, 0), -Infinity, 'clear of the face');
  assert.equal(wallHeight(atlas, LINE - 500, 0), -Infinity, 'no wall near');
  assert.equal(wallHeight(null, 0, 0), -Infinity);
});

test('a boat stops 8 units short of a wall', () => {
  const s = run(createVehicleState('boat', LINE + 60, 0, WEST, terrain), { throttle: 1 }, 4);
  assert.equal(s.blocked, 'terrain');
  assert.equal(s.speed, 0);
  assert.ok(s.x - LINE >= 7 && s.x - LINE <= 9, `${s.x - LINE} off the line`);
});

test('a boat inside an obstacle can back out but not go deeper', () => {
  const s = createVehicleState('boat', LINE + 4, 0, WEST, terrain);
  run(s, { throttle: 1 }, 1);
  assert.equal(s.x, LINE + 4);
  run(s, { throttle: -1 }, 1);
  assert.ok(s.x > LINE + 8, `backed to ${s.x - LINE}`);
});

test('a car at the edge can drive inland', () => {
  const s = createVehicleState('jeep', LINE - 2, 0, WEST, terrain);
  run(s, { throttle: 1 }, 1);
  assert.ok(s.x < LINE - 10, `at ${s.x - LINE}`);
  assert.equal(s.blocked, false);
  assert.equal(s.air, false);
});

test('a car parked along the edge stands level', () => {
  const s = run(createVehicleState('jeep', LINE - 2, 0, 0, terrain), {}, 1);
  assert.ok(Math.abs(s.roll) < 0.2, `roll ${s.roll}`);
  assert.ok(Math.abs(s.y - TOP) < 0.5, `y ${s.y}`);
});

test('a car driven off the top is lost', () => {
  const s = createVehicleState('jeep', LINE - 30, 0, EAST, terrain);
  let flew = false;
  for (let i = 0; i < 5 / DT && !s.swamped; i++) {
    run(s, { throttle: 1 }, DT);
    flew ||= s.air;
  }
  assert.ok(flew, 'it went airborne');
  assert.equal(s.swamped, true);
  assert.ok(s.x > LINE && s.y < 0, `ended ${s.x - LINE} off the line at ${s.y}`);
});

/** The shelf with its front lowered to 4 raw, as a wall is where it comes down beside rock. */
function lowShelf() {
  const low = shelfAtlas();
  for (let i = 0; i < low.heights.length; i++) if (low.heights[i] > 4) low.heights[i] = 4;
  for (const line of low.front.lines) line.top.fill(4);
  return low;
}

// The explorer's jump from the water (main.js): launched at 22 from 0.4 under, gravity 58
const APEX = -0.4 + 22 ** 2 / (2 * 58);

test('a jump from the water does not get over a wall, at any vertical scale', () => {
  for (const [name, wall] of [['lowest', shelfAtlas()], ['low', lowShelf()]]) {
    for (const vScale of [0.5, 1, 2]) {
      const what = `${name} wall at ${vScale}`;
      assert.equal(stopsAtWall(wall, LINE + 4.6, 0, LINE + 3.6, 0, APEX, vScale, true), true, what);
      assert.equal(stopsAtWall(wall, LINE + 0.3, 0, LINE - 0.3, 0, APEX, vScale, true), true, what);
    }
  }
});

test('what comes down from above a wall is not stopped by it', () => {
  for (const vScale of [0.5, 1, 2]) {
    assert.equal(stopsAtWall(atlas, LINE + 0.3, 0, LINE - 0.3, 0, (TOP + 3) * vScale, vScale), false);
    assert.equal(stopsAtWall(atlas, LINE + 4.6, 0, LINE + 3.6, 0, (TOP + 3) * vScale, vScale), false);
  }
});

// heading 0 is south (+z), so a rider's left (heading + 90 degrees) is then east, out to sea
test('getting off beside the edge steps down on the inland side', () => {
  const south = stepDownSpot(terrain, createVehicleState('jeep', LINE - 2, 0, 0, terrain));
  assert.ok(Math.abs(south.x - (LINE - 6.5)) < 1e-6, `at ${south.x - LINE}`);
  const north = stepDownSpot(terrain, createVehicleState('horse', LINE - 2, 0, Math.PI, terrain));
  assert.ok(Math.abs(north.x - (LINE - 6.5)) < 1e-6, `left was inland: at ${north.x - LINE}`);
});

test('with a wall on both sides the rider gets off where the vehicle is', () => {
  const s = createVehicleState('jeep', LINE - 2, 3, 0, terrain);
  assert.deepEqual(stepDownSpot({ ...terrain, walled: () => true }, s), { x: s.x, z: s.z });
});

/** Where a walk off the edge comes down: main.js's fall, with no key held after the edge. */
function land(yaw, drop, dt) {
  let x = LINE + 0.3;
  let z = 0;
  let { carry, heading } = fallCarry(atlas, x, z, yaw, drop);
  for (let y = drop, velY = 0; y > 0; ) {
    const next = decayCarry(carry, dt);
    x += Math.sin(heading) * ((carry + next) / 2) * dt;
    z += Math.cos(heading) * ((carry + next) / 2) * dt;
    carry = next;
    velY -= 58 * dt;
    y += velY * dt;
  }
  return { out: x - LINE, along: z };
}

test('a walk off the edge at any angle comes down clear of the face', () => {
  for (const degrees of [0, 45, 70, 85, 90, -80]) {
    const yaw = EAST - (degrees * Math.PI) / 180;
    for (const drop of [1.2, 4, 9.2, 40]) {
      for (const dt of [1 / 60, 0.05]) {
        const { out, along } = land(yaw, drop, dt);
        assert.ok(out > 4.5, `${degrees} degrees, ${drop} down, ${dt}: ${out} out`);
        if (degrees !== 0) assert.ok(along * Math.sign(degrees) > 0, 'still going the way they walked');
      }
    }
  }
});

test('a walk straight off a tall wall is left as it is', () => {
  const { carry, heading } = fallCarry(atlas, LINE + 0.3, 0, EAST, 20);
  assert.ok(Math.abs(carry - WALK_SPEED) < 1e-6 && Math.abs(heading - EAST) < 1e-6, `${carry} ${heading}`);
});

test('the camera comes in front of a wall, no nearer than it may', () => {
  // Swimming 8 off, looking out to sea: the camera is westwards, over the wall
  const west = -Math.PI / 2;
  const sight = (out, dist, floor, pitch = 0.02) => clearSight(atlas, LINE + out, 3.8, 0, west, pitch, dist, floor, 1);
  assert.equal(sight(8, 30, 6), 6);
  assert.equal(sight(8, 30, 12), 12);
  assert.ok(sight(20, 30, 6) <= 16 && sight(20, 30, 6) > 10, `${sight(20, 30, 6)}`);
  assert.ok(sight(12, 120, 6) <= 8, 'a camera far inland, past the marks');
  assert.equal(sight(8, 30, 6, 1.35), 30, 'looking down over the top');
  assert.equal(sight(60, 30, 6), 30, 'short of the wall');
  assert.equal(sight(8, 62, 62), 62, 'never further out than asked');
  assert.equal(clearSight(null, 0, 3.8, 0, west, 0.02, 30, 6, 1), 30);
});

test('a boat summoned at the foot of a wall is clear of it and does not point into it', () => {
  for (const out of [4, -20]) {
    const spot = summonSpot('boat', terrain, LINE + out, 0, WEST);
    assert.equal(spot.ok, true);
    assert.equal(wallDepth(atlas, spot.x, spot.z), 0, `${spot.x - LINE} out`);
    assert.equal(wallDepth(atlas, spot.x + Math.sin(spot.heading) * 6, spot.z + Math.cos(spot.heading) * 6), 0, 'its bow');
  }
  assert.equal(summonSpot('boat', terrain, LINE + 100, 0, WEST).heading, WEST, 'as asked where there is room');
});
