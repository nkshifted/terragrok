import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createFloePattern, createIceGrid, iceAt, ICE_TOP } from '../src/seaIce.js';
import { createSeaIceGround } from '../src/seaIceGround.js';
import { createVehicleState, regroundVehicle, stepVehicle, underSea } from '../src/vehiclePhysics.js';

const pattern = createFloePattern();
const N = 448;
const SPAN = 14400;
const POLE = { earth: { polar: 'n', pi: 17, pj: 17 } };
function gridAt(cover) {
  const plane = new Uint8Array(N * N).fill(Math.round(cover * 255));
  return createIceGrid({ cover: { n: N, north: plane, south: plane }, meta: POLE, centerX: 0, centerZ: 0, span: SPAN, n: 257 });
}

/** The terrain as main.js puts it together, on a bed of any shape. */
function terrainOf(ice, { bed = () => -8, lake = () => 0, vScale = 1 } = {}) {
  const ground = createSeaIceGround({ ice, bed, lake, vScale: () => vScale });
  return {
    ground,
    height: ground.height,
    ice: ground.under,
    footing: ground.footing,
    obstacle: ground.depth,
    lake,
    river: () => 0,
    move: (x, z, nx, nz) => ({ x: nx, z: nz, blocked: false }),
    seaMetresPerUnit: () => 20 / vScale,
  };
}
const DT = 1 / 60;
const go = (s, terrain, input) => stepVehicle(s, { throttle: 0, steer: 0, boost: false, action: false, ...input }, DT, terrain);

/** Places of ice, or of water, spread over the grid. */
function* places(want, terrain, count) {
  for (let i = 0, found = 0; found < count && i < 50000; i++) {
    const x = ((i * 733.7) % 9000) - 4500;
    const z = ((i * 1291.3) % 9000) - 4500;
    if (terrain.ice(x, z) !== want) continue;
    found++;
    yield [x, z];
  }
}

test('the ground is the ice where there is ice on the sea, and the bed elsewhere', () => {
  const ice = { pattern, grid: gridAt(0.7) };
  const { ground } = terrainOf(ice, { vScale: 1.5 });
  let [on, off] = [0, 0];
  for (let i = 0; i < 2000; i++) {
    const [x, z] = [(i * 37.7) % 4000, (i * 91.3) % 4000];
    const there = iceAt(pattern, ice.grid, x, z).ice;
    assert.equal(ground.under(x, z), there);
    assert.equal(ground.height(x, z), there ? ICE_TOP * 1.5 : -8);
    if (there) on++;
    else off++;
  }
  assert.ok(on > 500 && off > 200, `${on} ${off}`);
});

test('there is no ice on land, on a lake, on the last of the beach or without a grid', () => {
  const grid = gridAt(1);
  for (const given of [{ bed: () => 3 }, { bed: () => -0.05 }, { lake: () => 0.1 }]) {
    const { ground } = terrainOf({ pattern, grid }, given);
    const bed = (given.bed ?? (() => -8))();
    for (let i = 0; i < 50; i++) {
      assert.deepEqual([ground.height(i * 40, 9), ground.under(i * 40, 9), ground.depth(i * 40, 9)], [bed, false, 0]);
    }
  }
  const { ground } = terrainOf({ pattern: null, grid: null });
  assert.deepEqual([ground.height(5, 5), ground.under(5, 5), ground.depth(5, 5), ground.footing(5, 5, 9, 9)], [-8, false, 0, -8]);
});

test('off the ice the bed is asked once, and nothing else', () => {
  let [beds, lakes] = [0, 0];
  const count = (bed) => ({ bed: () => (beds++, bed), lake: () => (lakes++, 0) });
  terrainOf({ pattern: null, grid: null }, count(-8)).ground.height(0, 0);
  terrainOf({ pattern, grid: gridAt(1) }, count(4)).ground.height(0, 0);
  assert.deepEqual([beds, lakes], [2, 0]);
});

test('no slope is read over the edge of a floe, but the shore beside it is seen', () => {
  // Land west of x = 0
  const ice = { pattern, grid: gridAt(0.7) };
  const { ground } = terrainOf(ice, { bed: (x) => (x < 0 ? 6 : -8) });
  let edges = 0;
  for (let x = 20; x < 4000; x += 3) {
    const [here, ahead] = [ground.under(x, 50), ground.under(x + 3, 50)];
    if (here === ahead) continue;
    edges++;
    assert.equal(ground.footing(x + 3, 50, x, 50), here ? ICE_TOP : -8);
    assert.equal(ground.footing(x, 50, x + 3, 50), ahead ? ICE_TOP : -8);
  }
  assert.ok(edges > 4);
  const [x, z] = [...places(true, { ice: ground.under }, 1)][0];
  assert.equal(ground.footing(-3, 0, x, z), 6);
  assert.equal(ground.footing(x, z, -3, 0), ICE_TOP);
});

test('a jeep crosses closed ice without a jolt', () => {
  const grid = gridAt(1);
  const terrain = terrainOf({ pattern, grid });
  let seams = 0;
  for (const heading of [0.3, 1.9, 4]) {
    const s = createVehicleState('jeep', 10, 20, heading, terrain);
    for (let i = 0; i < 60 * 20; i++) {
      go(s, terrain, { throttle: 1 });
      seams += iceAt(pattern, grid, s.x, s.z).seam;
      assert.deepEqual([s.y, s.air, s.blocked, s.swamped], [ICE_TOP, false, false, false]);
      assert.ok(Math.abs(s.pitch) + Math.abs(s.roll) < 1e-9);
    }
  }
  assert.ok(seams > 20, `${seams} places in seams`);
});

test('jeeps and horses on floes stop at open water, and can turn back', () => {
  for (const vScale of [0.5, 1, 2]) {
    const terrain = terrainOf({ pattern, grid: gridAt(0.6) }, { vScale });
    let stopped = 0;
    for (const [x, z] of places(true, terrain, 12)) {
      for (const kind of ['jeep', 'horse']) {
        const s = createVehicleState(kind, x, z, x + z, terrain);
        for (let i = 0; i < 60 * 12 && !s.blocked; i++) {
          go(s, terrain, { throttle: 1 });
          assert.ok(terrain.ice(s.x, s.z) && !s.air && !s.swamped, `${kind} off the ice at ${s.x}, ${s.z}`);
        }
        assert.equal(s.blocked, 'deep');
        stopped++;
        const at = [s.x, s.z];
        for (let i = 0; i < 60; i++) go(s, terrain, { throttle: -1 });
        assert.ok(Math.hypot(s.x - at[0], s.z - at[1]) > 3, `${kind} stuck at ${at}`);
        assert.ok(!s.swamped);
      }
    }
    assert.equal(stopped, 24);
  }
});

test('a boat sails among floes, never onto one, and backs out', () => {
  const terrain = terrainOf({ pattern, grid: gridAt(0.8) });
  let stopped = 0;
  for (const [x, z] of places(false, terrain, 60)) {
    if (terrain.obstacle(x, z) > 0) continue;
    const s = createVehicleState('boat', x, z, x * 7, terrain);
    for (let i = 0; i < 60 * 8 && !s.blocked; i++) {
      go(s, terrain, { throttle: 1 });
      assert.equal(terrain.obstacle(s.x, s.z), 0);
    }
    if (!s.blocked) continue;
    stopped++;
    let nearest = Infinity;
    for (let i = 0; i < 60 * 40 && nearest > 2; i++) {
      go(s, terrain, { throttle: -1 });
      nearest = Math.min(nearest, Math.hypot(s.x - x, s.z - z));
    }
    assert.ok(nearest <= 2, `back to ${nearest} from where it began`);
  }
  assert.ok(stopped > 10, `${stopped}`);
});

/** Units from a place on the ice to the nearest water. */
function toWater(terrain, x, z) {
  for (let r = 5; r < 600; r += 5) {
    for (let k = 0; k < 48; k++) if (!terrain.ice(x + Math.cos(k * 0.131) * r, z + Math.sin(k * 0.131) * r)) return r;
  }
  return 600;
}

test('a boat with ice come down on it can leave', () => {
  const ice = { pattern, grid: null };
  const terrain = terrainOf(ice);
  const grid = gridAt(0.6);
  const open = terrainOf({ pattern, grid });
  let [edge, deep] = [0, 0];
  for (const [x, z] of places(true, open, 600)) {
    const off = toWater(open, x, z);
    if (off > 20 && off < 150) continue;
    if (off >= 150 ? deep++ >= 12 : edge++ >= 12) continue;
    for (const kind of ['boat', 'canoe']) {
      for (const throttle of [1, -1]) {
        ice.grid = null;
        const s = createVehicleState(kind, x, z, x - z, terrain);
        ice.grid = grid;
        regroundVehicle(s, terrain, true);
        assert.ok(s.y > ICE_TOP, 'it lies on the ice, not in it');
        let t = 0;
        while (t < 120 && (terrain.ice(s.x, s.z) || terrain.obstacle(s.x, s.z) > 0)) {
          go(s, terrain, { throttle });
          t += DT;
          if (s.blocked) break;
        }
        assert.ok(!terrain.ice(s.x, s.z), `${kind} ${off} from water, still on the ice after ${t} s, ${s.blocked}`);
        assert.equal(s.y, 0);
        // Between floes, it has not come to be shut in
        const at = [s.x, s.z];
        let went = 0;
        for (const way of [1, -1]) {
          for (let i = 0; i < 60; i++) {
            go(s, terrain, { throttle: way });
            went = Math.max(went, Math.hypot(s.x - at[0], s.z - at[1]));
          }
        }
        assert.ok(went > 2, `${kind} stuck at ${at}`);
        assert.ok(!terrain.ice(s.x, s.z), 'and it does not go back up on the ice');
      }
    }
  }
  assert.ok(edge >= 12 && deep >= 8, `${edge} by an edge, ${deep} deep in`);
});

test('at the North Pole, in closed ice, there is ground to plant the flag in', () => {
  const terrain = terrainOf({ pattern, grid: gridAt(0.98) });
  assert.equal(terrain.ice(0, 0), true);
  assert.equal(underSea(terrain, 0, 0), false);
});

const grids = {}; // by the tile in the middle
/** A terrain whose tiles are loaded within three of `at.tile`, as main.js has it: past them the bed is a
 *  made-up -30 and nothing is known. The ice is within 12000 units of the pole; land where `land` says. */
function loadedRound(land = () => false) {
  const plane = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) if (Math.hypot((i % N) - 224, Math.floor(i / N) - 224) < 10) plane[i] = 250;
  const cover = { n: N, north: plane, south: plane };
  const ice = { pattern, grid: null };
  let tile = [0, 0];
  const known = (x, z) => Math.max(Math.abs(Math.round(x / 4800) - tile[0]), Math.abs(Math.round(z / 4800) - tile[1])) <= 3;
  const terrain = { ...terrainOf(ice, { bed: (x, z) => (known(x, z) ? (land(x, z) ? 3 : -8) : -30) }), known };
  const look = (i, j) => {
    tile = [i, j];
    ice.grid = grids[tile] ??= createIceGrid({ cover, meta: POLE, centerX: i * 4800, centerZ: j * 4800, span: 7.5 * 4800, n: 193 });
  };
  look(0, 0);
  return { terrain, look, ice };
}
const AWAY = [1, 2, 3, 4, 5, 6, 8, 10];

test('a vehicle whose tile is not loaded for a while is as it was, on ice and on land, parked and aboard', () => {
  for (const land of [() => false, () => true]) {
    for (const ridden of [true, false]) {
      for (const [di, dj] of [[0, 1], [1, 0]]) {
        const { terrain, look } = loadedRound(land);
        for (const kind of ['jeep', 'horse', 'boat']) {
          for (const [x, z] of [[0, 0], [100, 50], [-1200, 900], [1900, -1700]]) {
            if (!land() && !terrain.ice(x, z)) continue;
            const s = createVehicleState(kind, x, z, 1, terrain);
            regroundVehicle(s, terrain, ridden);
            const before = { ...s };
            for (const d of [...AWAY, ...AWAY.toReversed(), 0]) {
              look(di * d, dj * d);
              regroundVehicle(s, terrain, ridden);
              assert.deepEqual(s, before, `${kind} with the map ${d} tiles away`);
            }
          }
        }
      }
    }
  }
});

test('coming back to a vehicle before its tiles have, one waits for them', () => {
  for (const land of [() => false, () => true]) {
    for (const kind of ['jeep', 'horse', 'boat']) {
      const { terrain, look } = loadedRound(land);
      const s = createVehicleState(kind, 0, 0, 1, terrain);
      regroundVehicle(s, terrain, true);
      const { x, y, z } = s;
      look(0, 8);
      regroundVehicle(s, terrain, true);
      for (let i = 0; i < 90; i++) go(s, terrain, { throttle: 1, action: true });
      assert.deepEqual([s.x, s.y, s.z, s.swamped, s.air, s.blocked], [x, y, z, false, false, 'edge'], kind);
      look(0, 0);
      regroundVehicle(s, terrain, true);
      for (let i = 0; i < 60; i++) go(s, terrain, { throttle: 1 });
      if (kind !== 'boat' || !land()) assert.ok(Math.hypot(s.x - x, s.z - z) > 3, `${kind} goes on`);
      assert.equal(s.swamped, false);
    }
  }
});

test('ice is not read past the end of its grid', () => {
  const grid = gridAt(1);
  const { ground } = terrainOf({ pattern, grid });
  const end = grid.x0 + (grid.n - 1) * grid.step;
  assert.equal(ground.under(end - 100, 0), true);
  for (const [x, z] of [[end + 1, 0], [grid.x0 - 1, 0], [0, end + 1], [0, grid.z0 - 1]]) {
    assert.deepEqual([ground.under(x, z), ground.height(x, z), ground.depth(x, z)], [false, -8, 0]);
  }
});
