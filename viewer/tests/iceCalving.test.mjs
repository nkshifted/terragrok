import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalving } from '../src/iceCalving.js';

const DT = 0.05;
const G = 58 * 0.35; // what a slab falls under
const PLAYER = { x: 500, z: -200 };
const NORTH = [0, -1]; // to the sea, away from the front
const SOUTH = [0, 1]; // at the front
const STAGES = ['crack', 'fall', 'splash', 'bergs'];

/** Numbers 0..1 from a seed (mulberry32). */
function seeded(seed = 1) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A straight front along x at z = 0, the sea to the north (-z). */
function front({ length = 1000, ox = 0, top = 20, mountain = false } = {}) {
  const count = Math.round(length / 4.5) + 1;
  return {
    x: Float32Array.from({ length: count }, (_, i) => ox + (i * length) / (count - 1)),
    z: new Float32Array(count),
    nx: new Float32Array(count),
    nz: new Float32Array(count).fill(-1),
    top: new Float32Array(count).fill(top),
    closed: false,
    mountain,
    length,
  };
}

function context({ player = PLAYER, view = SOUTH, lines = [front()], active = true, now = 0 } = {}) {
  return { player, viewX: view[0], viewZ: view[1], lines, active, now };
}

/** Step for `seconds` and give what happened, each event with the time it came at. */
function run(calving, seconds, ctx, { dt = DT, from = 0 } = {}) {
  const out = [];
  for (let n = 1; n <= Math.round(seconds / dt); n++) {
    for (const event of calving.step(dt, ctx)) out.push({ ...event, at: from + n * dt, age: event.slab.age });
  }
  return out;
}

/** Step until the next event of a type, and give it. */
function until(calving, type, ctx, limit = 200) {
  for (let t = 0; t < limit; t += DT) {
    const event = calving.step(DT, ctx).find((e) => e.type === type);
    if (event) return event;
  }
  return assert.fail(`no ${type} in ${limit} s`);
}

const cracks = (events) => events.filter((e) => e.type === 'crack');
const make = (seed) => createCalving({ random: seeded(seed) });

test('the first comes within a minute, the rest 45 to 150 s apart', () => {
  const times = cracks(run(make(1), 1800, context())).map((e) => e.at);
  assert.ok(times[0] >= 20 && times[0] <= 60 + DT, `first at ${times[0]}`);
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  assert.ok(gaps.length >= 11, `${gaps.length} gaps`);
  for (const gap of gaps) assert.ok(gap >= 45 - DT && gap <= 150 + DT, `gap ${gap}`);
  assert.ok(Math.max(...gaps) - Math.min(...gaps) > 40, 'the gaps vary');
});

test('nothing happens far from a front, or when not active', () => {
  const far = context({ player: { x: 500, z: -601 } });
  assert.deepEqual(run(make(), 600, far), []);
  assert.deepEqual(run(make(), 600, context({ active: false })), []);
  assert.deepEqual(run(make(), 600, context({ lines: [] })), []);
  assert.deepEqual(run(make(), 600, context({ lines: null })), []);
  assert.ok(cracks(run(make(), 61, context({ player: { x: 500, z: -599 } }))).length === 1, 'near enough');
});

test('leaving and returning does not queue up calvings', () => {
  const calving = make();
  run(calving, 10, context()); // the clock is under way
  assert.deepEqual(run(calving, 1000, context({ active: false })), []);
  assert.deepEqual(run(calving, 1000, context({ player: { x: 500, z: -5000 } })), []);
  assert.equal(cracks(run(calving, 60, context())).length, 1);
});

test('after a long pause there is no burst, and every stage still comes, in order', () => {
  const calving = make();
  const events = calving.step(3600, context());
  assert.deepEqual(events.map((e) => e.type), ['crack']);
  assert.equal(events[0].slab.age, 0);
  assert.deepEqual(calving.step(0, context()), []);
  assert.deepEqual(calving.step(NaN, context()), []);
  const rest = calving.step(20, context({ active: false }));
  assert.deepEqual(rest.map((e) => e.type), STAGES.slice(1));
  const [notch] = calving.notches;
  assert.ok(Math.abs(notch.age - 18.5) < 1e-9, `notch ${notch.age}`);
  for (const value of Object.values(calving.swellAt(events[0].slab.x, -100))) assert.ok(Number.isFinite(value));
});

test('a step without the clock of the berg field is an error', () => {
  const { now, ...ctx } = context();
  assert.throws(() => make().step(DT, ctx), /ctx\.now/);
});

test('it picks a place in view when there is one', () => {
  for (let seed = 1; seed <= 20; seed++) {
    // Looking east along the front, from in front of its middle
    const { slab } = until(make(seed), 'crack', context({ view: [1, 0] }));
    const dx = slab.x - PLAYER.x;
    const dz = slab.z - PLAYER.z;
    assert.ok(dx / Math.hypot(dx, dz) >= Math.SQRT1_2 - 1e-6, `slab at ${slab.x}`);
  }
  // Nothing to see out at sea: a place behind will do
  const { slab } = until(make(), 'crack', context({ view: NORTH }));
  assert.equal(slab.z, 0);
  assert.deepEqual([slab.nx, slab.nz, slab.top], [0, -1, 20]);
  assert.ok(slab.seed >= 0 && slab.seed < 1);
});

test('never within 40 units of the player, over 600, near an end or on low ice', () => {
  const low = front({ ox: 2000, top: 5 });
  for (let seed = 1; seed <= 40; seed++) {
    const player = { x: 30, z: -10 };
    const { slab } = until(make(seed), 'crack', context({ player, lines: [front(), low] }));
    const d = Math.hypot(slab.x - player.x, slab.z - player.z);
    assert.ok(d >= 40 && d <= 600, `${d} from the player`);
    assert.ok(slab.x >= 25 && slab.x <= 975, `${slab.x} along the front`);
  }
});

test('with nowhere to break it looks again soon', () => {
  const calving = make();
  assert.deepEqual(run(calving, 100, context({ lines: [front({ top: 4 })] })), []);
  assert.equal(cracks(run(calving, 5 + DT, context())).length, 1);
});

test('a short front gives a narrow slab or none', () => {
  const near = { x: 30, z: -100 };
  for (let seed = 1; seed <= 20; seed++) {
    const { slab } = until(make(seed), 'crack', context({ player: near, lines: [front({ length: 70 })] }));
    assert.ok(slab.width >= 10 && slab.width <= 20, `width ${slab.width}`);
  }
  assert.deepEqual(run(make(), 600, context({ player: near, lines: [front({ length: 55 })] })), []);
  const widths = Array.from({ length: 20 }, (_, i) => until(make(i + 1), 'crack', context()).slab.width);
  assert.ok(widths.every((w) => w >= 10 && w <= 40), `${widths}`);
  assert.ok(Math.max(...widths) > 30 && Math.min(...widths) < 20, `${widths}`);
});

test('a slab cracks, falls, splashes and leaves bergs in that order', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const calving = make(seed);
    const ctx = context({ now: 1234 });
    const crack = until(calving, 'crack', ctx);
    const { slab } = crack;
    assert.deepEqual(calving.events, [crack]);
    assert.equal(calving.notches.length, 0);
    // The player leaves: what has cracked still finishes
    const events = run(calving, 10, context({ now: 1234, active: false, player: { x: 9000, z: 0 } }));
    assert.deepEqual(events.map((e) => e.type), STAGES.slice(1));
    assert.ok(events.every((e) => e.slab === slab), 'one slab');
    const splash = 1.5 + Math.sqrt((2 * slab.top) / G);
    [1.5, splash, splash + 1.5].forEach((due, i) => {
      assert.ok(events[i].age >= due - 1e-9 && events[i].age < due + DT + 1e-9, `${events[i].type} at ${events[i].age}`);
    });
    assert.deepEqual(calving.events, []);

    const { bergs } = events[2];
    assert.ok(bergs.length >= 3 && bergs.length <= 7, `${bergs.length} bergs`);
    for (const { x, z, r, h, born, vx, vz, ...rest } of bergs) {
      assert.ok(r >= 2 && r <= Math.min(9, slab.width / 3), `radius ${r} of ${slab.width}`);
      assert.ok(h >= 0.5 * r && h <= 1.1 * r, `${h} high`);
      assert.ok(-z >= 15 && -z <= 40, `${-z} out`);
      assert.ok(Math.abs(x - slab.x) <= slab.width / 2, `${x - slab.x} along`);
      assert.ok(Math.abs(vx) === 0 && -vz >= 0.6 && -vz <= 1.2, `drift ${vx}, ${vz}`);
      assert.equal(born, 1234);
      assert.deepEqual(Object.keys(rest), ['seed']);
      assert.ok(rest.seed >= 0 && rest.seed < 1);
    }
  }
});

/** A calving that has just splashed, and the slab. */
function splashed(seed = 1, options) {
  const calving = make(seed);
  const { slab } = until(calving, 'splash', context(options));
  return { calving, slab };
}

/** The most that the water moves at `r` from a splash, in the 30 s after it. */
function swellAcross(r) {
  const { calving, slab } = splashed();
  const ctx = context({ active: false });
  let first = null;
  let height = 0;
  for (let t = DT; t < 31; t += DT) {
    calving.step(DT, ctx);
    const { y } = calving.swellAt(slab.x, slab.z - r);
    if (y !== 0) first ??= t;
    height = Math.max(height, Math.abs(y));
  }
  return { first, height, slab };
}

test('the swell reaches a boat late and fades with distance', () => {
  const near = swellAcross(50);
  const far = swellAcross(300);
  for (const [r, { first, height, slab }] of [[50, near], [300, far]]) {
    // It splashed up to a step before the first of these
    assert.ok(first >= r / 22 - DT && first < r / 22 + 2 * DT, `at ${r} after ${first} s`);
    const most = 1.6 * (slab.width / 40) * Math.exp(-r / 250);
    assert.ok(height <= most && height > 0.6 * most, `${height} of ${most} at ${r}`);
  }
  assert.ok(near.height > far.height);
});

test('the swell pushes outwards, tilts with the water, and is gone after 30 s', () => {
  const { calving, slab } = splashed();
  const ctx = context({ active: false });
  run(calving, 3, ctx);
  let pushed = 0;
  for (let r = 40; r < 80; r += 0.25) {
    const { pushX, pushZ } = calving.swellAt(slab.x, slab.z - r);
    assert.ok(Math.abs(pushX) < 1e-9 && pushZ <= 0, `push ${pushX}, ${pushZ}`);
    pushed = Math.max(pushed, -pushZ);
    // tiltX turns about x, so water that rises to the south (+z) lifts the south side: tiltX < 0
    const rise = calving.swellAt(slab.x, slab.z - r + 0.01).y - calving.swellAt(slab.x, slab.z - r - 0.01).y;
    const { tiltX, tiltZ } = calving.swellAt(slab.x, slab.z - r);
    assert.ok(Math.abs(tiltZ) < 1e-9);
    if (Math.abs(rise) > 1e-4) assert.equal(Math.sign(tiltX), -Math.sign(rise), `tilt ${tiltX} on a rise of ${rise}`);
  }
  assert.ok(pushed > 0.3, `pushed ${pushed}`);
  assert.equal(calving.swellAt(slab.x, slab.z).y, 0, 'the ring has moved on');
  run(calving, 27.1, ctx);
  for (let r = 0; r < 800; r += 1) assert.equal(calving.swellAt(slab.x, slab.z - r).y, 0);
});

/** The most that the water tilts and pushes off a straight front in the `seconds` to come. */
function worstSwell(calving, seconds) {
  let tilt = 0;
  let push = 0;
  for (let t = 0; t < seconds; t += DT) {
    calving.step(DT, context({ active: false }));
    for (let x = 0; x <= 1000; x += 4) {
      for (const z of [-2, -20, -50]) {
        const s = calving.swellAt(x, z);
        tilt = Math.max(tilt, Math.hypot(s.tiltX, s.tiltZ));
        push = Math.max(push, Math.hypot(s.pushX, s.pushZ));
      }
    }
  }
  return { tilt, push };
}

test('swell is bounded, where rings overlap too', () => {
  // Left alone, slabs are at least 45 s apart and a ring lasts 30: only when made to do several
  // overlap. Every slab here is of the widest.
  const make = () => createCalving({ random: () => 0.999 });
  const one = make();
  assert.ok(until(one, 'splash', context()).slab.width > 39);
  const alone = worstSwell(one, 6);
  const three = make();
  for (let n = 0; n < 3; n++) {
    three.breakSoon();
    assert.deepEqual(three.step(DT, context()).map((e) => e.type), ['crack']);
  }
  run(three, 3, context({ active: false }));
  assert.equal(three.rings.length, 3);
  const together = worstSwell(three, 6);
  assert.ok(alone.tilt < 0.35 && alone.push > 2, `alone ${alone.tilt}, ${alone.push}`);
  assert.ok(together.tilt <= 0.35 + 1e-9 && together.tilt > 0.349, `tilt ${together.tilt}`);
  assert.ok(together.push <= 3 + 1e-9 && together.push > 2.999, `push ${together.push}`);
});

test('made to break, a slab does at once, and the next is not brought nearer', () => {
  const calving = make();
  calving.breakSoon();
  assert.equal(cracks(calving.step(DT, context())).length, 1);
  assert.equal(cracks(run(calving, 44, context())).length, 0);
});

test('a notch closes only out of view', () => {
  const calving = make();
  const { slab } = until(calving, 'fall', context());
  const [notch] = calving.notches;
  assert.deepEqual([notch.x, notch.z, notch.width, notch.depth], [slab.x, slab.z, slab.width, 1]);
  // Watched: it stays, however old. Not active, so that no more break
  run(calving, 600, context({ active: false }), { dt: 1 });
  assert.equal(calving.notches[0].depth, 1);
  assert.ok(notch.age >= 600);
  // Turned away: it closes over 30 s, and goes on closing when looked at again
  run(calving, 15, context({ view: NORTH, active: false }), { dt: 1 });
  assert.ok(notch.depth > 0.45 && notch.depth < 0.6, `depth ${notch.depth}`);
  run(calving, 17, context({ active: false }), { dt: 1 });
  assert.deepEqual(calving.notches, []);
});

test('a young notch stays out of view, and a far one closes in view', () => {
  const calving = make();
  until(calving, 'fall', context());
  run(calving, 230, context({ view: NORTH, active: false }), { dt: 1 });
  assert.equal(calving.notches[0].depth, 1);
  run(calving, 20, context({ player: { x: 500, z: -1100 }, active: false }), { dt: 1 });
  assert.ok(calving.notches[0].depth < 1);
});

test("a narrow glacier's front calves, nearer its ends than an ice sheet's", () => {
  /** Slabs, by many seeds, from one front of its own. */
  const slabs = (length, mountain) => {
    const ctx = context({ player: { x: length / 2, z: -100 }, lines: [front({ length, mountain })] });
    return Array.from({ length: 40 }, (_, seed) => cracks(run(make(seed + 1), 61, ctx, { dt: 1 }))).flat().map((e) => e.slab);
  };
  for (const length of [25, 30, 45, 59]) {
    const found = slabs(length, true);
    assert.equal(found.length, 40, `${length} units`);
    for (const { x, width } of found) {
      assert.ok(x >= 0.3 * length - 1e-4 && x <= 0.7 * length + 1e-4, `${x} along ${length}`);
      assert.ok(width >= 10 && width <= 0.4 * length + 1e-4, `${width} wide on ${length}`);
    }
  }
  assert.deepEqual(slabs(24, true), [], 'no room for the least slab');
  assert.deepEqual(slabs(59, false), [], 'an ice sheet');
  // The line's own length counts, not its points': they cut the corners
  const jagged = { ...front({ length: 24, mountain: true }), length: 25 };
  assert.equal(cracks(run(make(), 61, context({ player: { x: 12, z: -100 }, lines: [jagged] }), { dt: 1 })).length, 1);
  // From 60 units on, as an ice sheet's
  assert.deepEqual(slabs(80, true), slabs(80, false));
  assert.ok(slabs(80, true).every(({ x }) => x >= 25 && x <= 55));
});

test('no slab breaks by an open notch, whatever the lines are now', () => {
  const calving = make();
  const places = [];
  // A front barely long enough for a place or two, traced anew each time as when the window moves
  for (let t = 0; t < 1800; t += 1) {
    const events = calving.step(1, context({ player: { x: 100, z: -100 }, lines: [front({ length: 200 })] }));
    places.push(...cracks(events).map((e) => e.slab.x));
    for (const a of calving.notches) {
      for (const b of calving.notches) assert.ok(a === b || Math.abs(a.x - b.x) >= 60, `${a.x} and ${b.x}`);
    }
  }
  assert.ok(places.length >= 2 && places.length <= 3, `${places}`);
});

test('clear stops everything', () => {
  const { calving, slab } = splashed();
  run(calving, 1, context({ active: false }));
  assert.ok(calving.events.length && calving.notches.length && calving.swellAt(slab.x, -15).y !== 0);
  calving.clear();
  assert.deepEqual([calving.events, calving.notches], [[], []]);
  assert.deepEqual({ ...calving.swellAt(slab.x, -15) }, { y: 0, tiltX: 0, tiltZ: 0, pushX: 0, pushZ: 0 });
  const events = run(calving, 61, context());
  assert.equal(cracks(events).length, 1);
  assert.ok(events[0].at >= 20, 'the first wait again');
});
