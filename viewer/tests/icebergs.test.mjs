import assert from 'node:assert/strict';
import test from 'node:test';
import { BERG_KINDS, bergKind, createBergField, placeBergs, sunkShare } from '../src/icebergs.js';
import { createVehicleState, stepVehicle } from '../src/vehiclePhysics.js';

const SPAN = 4800;
const DT = 1 / 60;

/** A straight front along x at z = oz, `length` long, the sea to the north (-z). */
function straightFront({ length = 2000, ox = 0, oz = 0, top = 20 } = {}) {
  const count = Math.round(length / 4.5) + 1;
  return {
    x: Float32Array.from({ length: count }, (_, i) => ox + i * 4.5),
    z: new Float32Array(count).fill(oz),
    nx: new Float32Array(count),
    nz: new Float32Array(count).fill(-1),
    top: new Float32Array(count).fill(top),
    closed: false,
  };
}

/** How far a point is from a straightFront. */
function offFront({ x, z }, px, pz) {
  const along = Math.max(x[0], Math.min(x.at(-1), px));
  return Math.hypot(px - along, pz - z[0]);
}

const north = (x, z) => z < 0;
const placed = (front = {}) => placeBergs({ lines: [straightFront(front)], isSea: north, span: SPAN });
const calved = (over = {}) => ({ x: 0, z: 0, r: 8, h: 6, seed: 0.4, born: 0, vx: 0, vz: 0, ...over });
const open = () => true;

test('bergs lie off the front, in the sea', () => {
  const front = straightFront({ length: 4000 });
  const bergs = placeBergs({ lines: [front], isSea: north, span: SPAN });
  assert.ok(bergs.length > 10, `${bergs.length} bergs`);
  for (const { x, z, r, h, seed, born, vx, vz } of bergs) {
    assert.ok(r >= 3 && r <= 14, `radius ${r}`);
    assert.ok(h >= 0.5 * r - 1e-9 && h <= 1.1 * r + 1e-9, `${h} high, radius ${r}`);
    const off = offFront(front, x, z);
    assert.ok(off >= 30 + r - 0.1 && off <= 500, `${off} from the front, radius ${r}`);
    for (let a = 0; a < 2 * Math.PI; a += 0.1) {
      assert.ok(north(x + Math.cos(a) * (r + 5), z + Math.sin(a) * (r + 5)), `sea all round ${x}, ${z}`);
    }
    assert.ok(seed >= 0 && seed < 1);
    assert.deepEqual([born, vx, vz], [null, 0, 0]);
  }
});

test('a rock or a bank near by keeps a berg away', () => {
  const rock = (x, z) => Math.hypot(((x % 60) + 60) % 60 - 30, ((z % 60) + 60) % 60 - 30) < 3;
  const bergs = placeBergs({ lines: [straightFront({ length: 4000 })], isSea: (x, z) => z < 0 && !rock(x, z), span: SPAN });
  assert.ok(bergs.length > 0);
  for (const { x, z, r } of bergs) {
    for (let d = 0; d <= r + 1; d += 1) {
      for (let a = 0; a < 2 * Math.PI; a += 0.1) assert.ok(!rock(x + Math.cos(a) * d, z + Math.sin(a) * d), `rock ${d} from ${x}, ${z}`);
    }
  }
});

test('the same bergs after a reload', () => {
  const here = placed();
  for (const [i, j] of [[1, 0], [-3, 2]]) {
    const oz = j * SPAN;
    const there = placeBergs({ lines: [straightFront({ ox: i * SPAN, oz })], isSea: (x, z) => z < oz, span: SPAN });
    assert.equal(there.length, here.length);
    there.forEach((berg, n) => {
      const moved = { ...here[n], x: here[n].x + i * SPAN, z: here[n].z + oz };
      for (const key of ['x', 'z', 'r', 'h', 'seed']) assert.ok(Math.abs(berg[key] - moved[key]) < 1e-6, `${key} of berg ${n}`);
    });
  }
});

test('a berg stays when more of the front is loaded', () => {
  const some = placed({ length: 2000 });
  const more = placed({ length: 4000 });
  for (const berg of some.filter((b) => b.x < 1400)) {
    assert.ok(more.some((b) => b.x === berg.x && b.z === berg.z && b.r === berg.r), `the one at ${berg.x}, ${berg.z}`);
  }
});

test('a front is never bare', () => {
  for (let k = 0; k < 40; k++) {
    const front = straightFront({ ox: (k * 733) % SPAN, oz: -((k * 1571) % SPAN) });
    const bergs = placeBergs({ lines: [front], isSea: (x, z) => z < front.z[0], span: SPAN });
    assert.ok(bergs.length >= 3, `${bergs.length} by the front at ${front.x[0]}, ${front.z[0]}`);
  }
});

test('a shelf has mostly flat bergs, a high front mostly others, none much higher than the ice they came from', () => {
  const flat = (top) => {
    const bergs = placed({ length: 4500, top });
    for (const { h } of bergs) assert.ok(h <= top + 1e-6, `${h} high off a front of ${top}`);
    return bergs.filter((b) => bergKind(b) === BERG_KINDS.indexOf('tabular')).length / bergs.length;
  };
  assert.ok(flat(9) > 0.4, `${flat(9)} of a shelf's`);
  assert.ok(flat(25) < 0.35, `${flat(25)} of a high front's`);
});

test('standing bergs sway close to their place and do not go', () => {
  const field = createBergField({ isSea: open });
  const standing = placed();
  field.setStanding(standing);
  let moved = 0;
  for (let now = 0; now < 2000; now += 7) {
    field.step(7, now);
    const list = field.list(now);
    assert.equal(list.length, standing.length);
    list.forEach((b, n) => {
      const off = Math.hypot(b.x - standing[n].x, b.z - standing[n].z);
      assert.ok(off <= 5, `${off} off its place`);
      moved = Math.max(moved, off);
      assert.equal(b.scale, 1);
    });
  }
  assert.ok(moved > 1, `they moved ${moved}`);
});

test('a calved berg drifts out and melts', () => {
  const field = createBergField({ isSea: open });
  field.add([calved({ vz: -0.5 })]);
  const at = {};
  for (let now = 1; now <= 601; now++) {
    field.step(1, now);
    at[now] = field.list(now)[0];
  }
  assert.ok(Math.abs(at[400].z + 200) < 1e-6 && at[400].x === 0, `at ${at[400].x}, ${at[400].z}`);
  assert.equal(at[400].scale, 1);
  assert.ok(at[540].scale > 0 && at[540].scale < 1, `${at[540].scale}`);
  assert.ok(at[590].scale < at[540].scale);
  assert.equal(at[601], undefined);
});

test('a melting berg is a smaller obstacle, and one that has gone is none', () => {
  const field = createBergField({ isSea: open });
  field.add([calved()]);
  const depth = (now) => {
    field.step(1, now);
    return field.obstacle(0, 0);
  };
  assert.ok(depth(400) > 8);
  assert.ok(depth(560) < depth(400) && depth(560) > 0);
  assert.equal(depth(601), 0);
});

test('the oldest goes first', () => {
  const field = createBergField({ isSea: open });
  for (let n = 0; n < 30; n += 3) field.add([0, 1, 2].map((k) => calved({ x: (n + k) * 50, born: n + k })));
  field.step(1, 30);
  field.step(16, 46);
  const born = field.list(46).map((b) => b.born);
  assert.deepEqual(born.sort((a, b) => a - b), Array.from({ length: 24 }, (_, i) => i + 6));
});

test('one too many melts away over 15 seconds, and is a smaller obstacle meanwhile', () => {
  const field = createBergField({ isSea: open });
  field.add(Array.from({ length: 24 }, (_, n) => calved({ x: n * 50, born: n })));
  field.step(1, 100);
  field.add([calved({ x: 24 * 50, born: 100 })]);
  const oldest = (now) => {
    field.step(1, now);
    return { scale: field.list(now).find((b) => b.born === 0)?.scale, depth: field.obstacle(0, 0) };
  };
  assert.equal(field.list(100).length, 25);
  let before = oldest(100);
  assert.equal(before.scale, 1);
  for (let now = 101; now < 115; now++) {
    const { scale, depth } = oldest(now);
    assert.ok(scale > 0 && before.scale - scale < 0.1 && scale < before.scale, `${scale} at ${now}`);
    assert.ok(Math.abs(before.depth - depth - 8 * (before.scale - scale)) < 1, `depth ${depth} at ${now}`);
    // More calve meanwhile: it does not start again
    if (now === 105) field.add([calved({ x: 25 * 50, born: 105 })]);
    before = { scale, depth };
  }
  assert.deepEqual(oldest(116), { scale: undefined, depth: 0 });
  assert.equal(field.list(125).length, 24);
});

test('a berg does not drift ashore', () => {
  const field = createBergField({ isSea: (x) => x < 100 });
  field.add([calved({ vx: 2 })]);
  for (let now = 0; now < 400; now += 0.5) field.step(0.5, now);
  const { x, r } = field.list(400)[0];
  assert.ok(x > 80, `stopped at ${x}`);
  assert.ok(x + r <= 100, `its side is at ${x + r}`);
});

/** Open sea with a field's bergs in it. */
const seaWith = (obstacle) => ({
  height: () => -10,
  lake: () => 0,
  move: (x, z, nx, nz) => ({ x: nx, z: nz, blocked: false }),
  obstacle,
});

function sail(s, throttle, seconds, terrain) {
  for (let i = 0; i < seconds / DT; i++) stepVehicle(s, { throttle, steer: 0, boost: false, action: false }, DT, terrain);
  return s;
}

test('a berg that comes up is an obstacle as wide as what is out of the water', () => {
  for (const seed of [0, 0.5, 0.99]) {
    const field = createBergField({ isSea: open });
    field.add([calved({ seed })]);
    let before = 0;
    let up = false;
    for (let now = 0; now < 20; now += 0.05) {
      field.step(0.05, now);
      const depth = field.obstacle(0, 0, 0);
      const out = Math.min(1, Math.max(0, 1 - sunkShare(now, seed)));
      assert.ok(Math.abs(depth - 8 * out) < 1e-9, `${depth} deep at ${now}, ${out} of it out`);
      if (out === 0) assert.equal(field.obstacle(0, 0), 0, 'no room round it either while it is hidden');
      assert.ok(depth - before < 1.2, 'no jump');
      up ||= depth === 8;
      before = depth;
    }
    assert.ok(up && before > 7.99);
  }
});

test('a boat stops at a berg', () => {
  const field = createBergField({ isSea: open });
  field.add([calved()]);
  field.step(1, 20);
  const terrain = seaWith(field.obstacle);
  const s = sail(createVehicleState('boat', 0, 80, Math.PI, terrain), 1, 6, terrain);
  assert.equal(s.blocked, 'terrain');
  assert.equal(s.speed, 0);
  assert.ok(s.z > 8 && s.z < 16, `stopped ${s.z} from its middle`);
  assert.ok(sail(s, -1, 3, terrain).z > 30, 'and backs away');
});

test('a swimmer may come closer than a boat, but not into it', () => {
  const field = createBergField({ isSea: open });
  field.add([calved()]);
  field.step(1, 20);
  assert.ok(field.obstacle(11, 0) > 0);
  assert.equal(field.obstacle(11, 0, 1), 0);
  assert.ok(field.obstacle(8, 0, 1) > 0);
});

test('a berg that surfaces on a boat lets it leave', () => {
  for (const [x, z] of [[0, 0], [3, 2], [-2, 6], [0, -7]]) {
    const field = createBergField({ isSea: open });
    const terrain = seaWith(field.obstacle);
    const s = createVehicleState('boat', x, z, 0, terrain);
    field.add([calved()]);
    field.step(1, 20);
    const ahead = sail({ ...s }, 1, 5, terrain);
    const back = sail({ ...s }, -1, 5, terrain);
    assert.ok(Math.max(ahead.z, -back.z) > 20, `from ${x}, ${z}: ahead to ${ahead.z}, back to ${back.z}`);
  }
});

test('clear leaves the standing ones', () => {
  const field = createBergField({ isSea: open });
  const standing = placed();
  field.setStanding(standing);
  field.add([calved(), calved({ x: 100 })]);
  assert.equal(field.list(0).length, standing.length + 2);
  field.clear();
  assert.equal(field.list(0).length, standing.length);
  assert.ok(field.list(0).every((b) => b.born === null));
});

test('setStanding replaces the standing ones and keeps the calved', () => {
  const field = createBergField({ isSea: open });
  field.setStanding(placed());
  field.add([calved()]);
  field.setStanding([]);
  assert.deepEqual(field.list(0).map((b) => b.born), [0]);
});

test('touching gives the berg a point is deepest in, and which way is out', () => {
  const field = createBergField({ isSea: () => true });
  field.add([calved({ r: 8, born: -100 }), calved({ x: 40, r: 8, born: -100 })]);
  field.step(DT, 0);
  const hit = field.touching(10, 0, 5);
  assert.equal(hit.berg.x, 0);
  assert.ok(Math.abs(hit.depth - 3) < 1e-6);
  assert.deepEqual([hit.nx, hit.nz], [1, 0]);
  assert.equal(field.touching(20, 0, 5), null);
  assert.equal(field.touching(10, 0, 5, (b) => b.x > 20), null, 'only those asked for');
});

test('a berg that is held waits, and goes on when it is let go', () => {
  const field = createBergField({ isSea: () => true });
  field.add([calved({ born: 0, vx: 1 })]);
  field.step(DT, 100);
  const x = () => field.list(100)[0].x;
  const before = x();
  field.hold(field.around(0, 0)[0].berg);
  field.step(DT, 100 + DT);
  assert.equal(x(), before);
  field.step(DT, 102);
  assert.ok(x() > before);
});
