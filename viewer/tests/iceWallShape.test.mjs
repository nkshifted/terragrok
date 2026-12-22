import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FACE_ROWS, buildWall, periodicNoise } from '../src/iceWallShape.js';

const SPAN = 4800;
const near = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} is not ${b}`);

/** A straight front along x at z = oz, the sea to the north (-z). */
function straightLine({ count = 200, ox = 0, oz = 0, top = () => 12 } = {}) {
  const x = Float32Array.from({ length: count }, (_, i) => ox + i * 4.5);
  return {
    x,
    z: new Float32Array(count).fill(oz),
    nx: new Float32Array(count),
    nz: new Float32Array(count).fill(-1),
    top: Float32Array.from({ length: count }, (_, i) => top(i)),
    closed: false,
  };
}

/** A round island of ice. */
function roundLine({ count = 60, radius = 43, top = 12 } = {}) {
  const angle = (i) => (i / count) * 2 * Math.PI;
  const of = (f) => Float32Array.from({ length: count }, (_, i) => f(angle(i)));
  const line = { x: of((a) => radius * Math.cos(a)), z: of((a) => radius * Math.sin(a)) };
  return { ...line, nx: of(Math.cos), nz: of(Math.sin), top: new Float32Array(count).fill(top), closed: true };
}

/** Land south of z = 0, rising inland; sea bed north of it. */
const slope = (x, z) => (z >= 0 ? 12 + z * 0.1 + x * 0.001 : -0.6);

/** The wall's vertices as objects. The first `count` x FACE_ROWS of them are the first line's face. */
function vertices({ position, face, along }) {
  return Array.from({ length: position.length / 3 }, (_, i) => ({
    x: position[i * 3],
    y: position[i * 3 + 1],
    z: position[i * 3 + 2],
    share: face[i * 2],
    onFace: face[i * 2 + 1] === 1,
    ax: along[i * 2],
    az: along[i * 2 + 1],
  }));
}

const faceOf = (wall, line) => vertices(wall).slice(0, line.x.length * FACE_ROWS);
const capOf = (wall) => vertices(wall).filter((v) => !v.onFace);

function triangles({ position, index }, from = 0, to = index.length) {
  const out = [];
  const at = (i) => [position[i * 3], position[i * 3 + 1], position[i * 3 + 2]];
  for (let t = from; t < to; t += 3) out.push([index[t], index[t + 1], index[t + 2]].map(at));
  return out;
}

function area([a, b, c]) {
  const u = b.map((v, k) => v - a[k]);
  const w = c.map((v, k) => v - a[k]);
  return Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2;
}

test('the wall meets the ground', () => {
  const line = straightLine({ top: (i) => slope(i * 4.5, 0) });
  const wall = buildWall({ lines: [line], heightAt: slope, span: SPAN });
  const face = faceOf(wall, line);
  for (let i = 0; i < line.x.length; i++) {
    const crown = face[i * FACE_ROWS + FACE_ROWS - 1];
    near(crown.y, line.top[i], 1e-5, 'top row');
    assert.equal(crown.share, 1);
    near(face[i * FACE_ROWS].y, -1.5, 1e-6, 'bottom row');
  }
  const cap = capOf(wall);
  assert.ok(Math.max(...cap.map((v) => v.z)) > 47.9, 'the cap reaches 48 inland');
  for (const v of cap) {
    // Out over the water the ground is sea bed: there the cap keeps the height of the line's top
    const ground = v.z < 0 ? slope(v.ax, 0) : slope(v.x, v.z);
    near(v.y, ground + 0.03, 1e-4, 'cap');
  }
});

test('the face stands 1 to 4.5 units to sea', () => {
  for (const line of [straightLine(), roundLine()]) {
    const out = faceOf(buildWall({ lines: [line], heightAt: slope, span: SPAN }), line).map((v, k) => {
      const i = Math.floor(k / FACE_ROWS);
      return (v.x - line.x[i]) * line.nx[i] + (v.z - line.z[i]) * line.nz[i];
    });
    assert.ok(Math.min(...out) >= 1 - 1e-4, `nearest ${Math.min(...out)}`);
    assert.ok(Math.max(...out) <= 4.5 + 1e-4, `farthest ${Math.max(...out)}`);
    assert.ok(Math.max(...out) - Math.min(...out) > 1.5, 'it is jagged');
  }
});

test('one wall has no gaps', () => {
  const line = straightLine();
  const wall = buildWall({ lines: [line], heightAt: slope, span: SPAN });
  const count = wall.position.length / 3;
  assert.ok(wall.index.every((i) => i < count));
  for (const t of triangles(wall)) assert.ok(area(t) > 1e-6, `a triangle with no area: ${t}`);
  // Two triangles in every quad between two columns, on the columns' own vertices
  const quads = new Map();
  for (let t = 0; t < (line.x.length - 1) * (FACE_ROWS - 1) * 6; t += 3) {
    const of = [...wall.index.slice(t, t + 3)];
    const column = Math.floor(Math.min(...of) / FACE_ROWS);
    const row = Math.min(...of.map((i) => i % FACE_ROWS));
    assert.ok(of.every((i) => Math.floor(i / FACE_ROWS) - column <= 1 && (i % FACE_ROWS) - row <= 1));
    const key = `${column},${row}`;
    quads.set(key, (quads.get(key) ?? 0) + 1);
  }
  assert.equal(quads.size, (line.x.length - 1) * (FACE_ROWS - 1));
  assert.ok([...quads.values()].every((n) => n === 2));
});

test('the face looks out to sea and the cap up', () => {
  const line = straightLine();
  const wall = buildWall({ lines: [line], heightAt: slope, span: SPAN });
  const normalOf = ([a, b, c]) => {
    const u = b.map((v, k) => v - a[k]);
    const w = c.map((v, k) => v - a[k]);
    return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
  };
  const quads = (line.x.length - 1) * (FACE_ROWS - 1) * 6;
  for (const t of triangles(wall, 0, quads)) assert.ok(normalOf(t)[2] < 0);
  for (const t of triangles(wall, wall.faceCount)) assert.ok(normalOf(t)[1] > 0);
});

test('a closed line closes', () => {
  const line = roundLine();
  const wall = buildWall({ lines: [line], heightAt: () => 12, span: SPAN });
  const last = line.x.length - 1;
  const columns = new Set();
  for (let t = 0; t < wall.faceCount; t += 3) {
    const of = [...wall.index.slice(t, t + 3)].map((i) => Math.floor(i / FACE_ROWS));
    if (of.includes(0) && of.includes(last)) columns.add(t);
  }
  assert.equal(columns.size, 2 * (FACE_ROWS - 1));
});

test('an open end is shut back to the line', () => {
  const line = straightLine();
  const wall = buildWall({ lines: [line], heightAt: slope, span: SPAN });
  const ends = vertices(wall).slice(line.x.length * FACE_ROWS, (line.x.length + 2) * FACE_ROWS);
  for (const [k, i] of [[0, 0], [1, line.x.length - 1]]) {
    for (const v of ends.slice(k * FACE_ROWS, (k + 1) * FACE_ROWS)) {
      near(v.x, line.x[i], 1e-4, 'x');
      near(v.z, line.z[i], 1e-4, 'z');
      assert.ok(v.onFace);
    }
  }
  const joined = (i, k) => {
    const [a, b] = [i * FACE_ROWS, (line.x.length + k) * FACE_ROWS];
    const within = (v, from) => v >= from && v < from + FACE_ROWS;
    let count = 0;
    for (let t = 0; t < wall.faceCount; t += 3) {
      const of = [...wall.index.slice(t, t + 3)];
      if (of.some((v) => within(v, b)) && of.every((v) => within(v, a) || within(v, b))) count++;
    }
    return count;
  };
  assert.equal(joined(0, 0), 2 * (FACE_ROWS - 1));
  assert.equal(joined(line.x.length - 1, 1), 2 * (FACE_ROWS - 1));
});

test('the same place is the same after a reload', () => {
  const [mx, mz] = [4800, -9600];
  const top = (i) => 12 + Math.sin(i / 9);
  const here = straightLine({ ox: 37, oz: 90, top });
  const there = straightLine({ ox: 37 + mx, oz: 90 + mz, top });
  const ground = (x, z) => (z >= 90 ? 12 : -0.6);
  const a = buildWall({ lines: [here], heightAt: ground, span: SPAN });
  const b = buildWall({ lines: [there], heightAt: (x, z) => ground(x - mx, z - mz), span: SPAN });
  assert.equal(a.position.length, b.position.length);
  for (let i = 0; i < a.position.length; i += 3) {
    near(b.position[i] - mx, a.position[i], 1e-3, 'x');
    near(b.position[i + 1], a.position[i + 1], 1e-3, 'y');
    near(b.position[i + 2] - mz, a.position[i + 2], 1e-3, 'z');
  }
});

test('a wall runs down to rock without a hole', () => {
  const line = straightLine({ count: 40, top: (i) => 10 - (9.8 * i) / 39 });
  const wall = buildWall({ lines: [line], heightAt: (x, z) => (z >= 0 ? 5 : -0.6), span: SPAN });
  const face = faceOf(wall, line);
  for (let i = 0; i < 40; i++) near(face[i * FACE_ROWS + FACE_ROWS - 1].y, line.top[i], 1e-5, `top at ${i}`);
  for (const t of triangles(wall)) assert.ok(area(t) > 1e-6);
});

test('the cap of a narrow tongue stops at its other shore', () => {
  const line = straightLine();
  const tongue = (x, z) => (z >= 0 && z < 20 ? 12 : -0.6);
  const cap = capOf(buildWall({ lines: [line], heightAt: tongue, span: SPAN }));
  assert.ok(cap.every((v) => v.y > 11.9), 'no cap vertex on the sea bed');
  assert.ok(cap.some((v) => v.z > 10));
});

/** Height of the cap over (x, z), the highest where it folds; null where there is none. */
function capOver(wall) {
  const flat = triangles(wall, wall.faceCount);
  return (x, z) => {
    let top = null;
    for (const [a, b, c] of flat) {
      const all = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]);
      const v = ((x - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (z - a[2])) / all;
      const w = ((b[0] - a[0]) * (z - a[2]) - (x - a[0]) * (b[2] - a[2])) / all;
      if (v < 0 || w < 0 || v + w > 1) continue;
      top = Math.max(top ?? -Infinity, a[1] + v * (b[1] - a[1]) + w * (c[1] - a[1]));
    }
    return top;
  };
}

test('no cap over an inlet between two columns', () => {
  const line = straightLine({ count: 40 }); // columns at x = 99 and 103.5
  const inlet = (x, z) => (z < 0 || (x > 100 && x < 102.5) ? -0.6 : 12);
  const cap = capOver(buildWall({ lines: [line], heightAt: inlet, span: SPAN }));
  for (let z = 0.5; z < 47; z += 1.5) {
    assert.equal(cap(101.2, z), null, `over the inlet, ${z} inland`);
    near(cap(97, z), 12.03, 1e-4, `beside it, ${z} inland`);
  }
  // The ground is cut from the line out to the face, so there it stays
  near(cap(101.2, -0.5), 12.03, 1e-4, 'in front of the inlet');
});

test('the cap goes down into a hollow between two rows', () => {
  for (const middle of [3.5, 9, 14.5, 22, 31, 42]) {
    // One cell of the height map 6 lower than those round it. On the line itself the ground may
    // come out as either side's
    const hollow = (x, z) => (z < 0.1 ? -0.6 : 12 - 6 * Math.max(0, 1 - Math.abs(z - middle) / 4.69));
    const line = straightLine({ count: 40, top: () => hollow(0, 0.1) });
    const cap = capOver(buildWall({ lines: [line], heightAt: hollow, span: SPAN }));
    for (let z = 0.2; z < 47.5; z += 0.4) {
      const over = cap(71, z) - hollow(71, z);
      // With no cap there would be a hole: by the line the drawn ground is down under the water
      assert.ok(cap(71, z) !== null, `no cap ${z} inland, hollow at ${middle}`);
      assert.ok(over < 1.5, `${over} over the ground at ${z}, hollow at ${middle}`);
    }
  }
});

test('no cap over an inlet where columns spread', () => {
  // The shore of a round bay: 48 inland, neighbouring columns are three times as far apart
  const bay = roundLine({ count: 36, radius: 26 });
  bay.nx = bay.nx.map((v) => -v);
  bay.nz = bay.nz.map((v) => -v);
  const at = ((2 * Math.PI) / 36) * 5.25; // a quarter of the way between two columns
  const inlet = (x, z) => {
    const out = Math.hypot(x, z);
    const off = Math.abs(Math.atan2(z, x) - at) * out;
    return out < 26 || (off < 1.4 && out > 50) ? -0.6 : 12;
  };
  const cap = capOver(buildWall({ lines: [bay], heightAt: inlet, span: SPAN }));
  for (let r = 53; r < 73; r += 2) assert.equal(cap(r * Math.cos(at), r * Math.sin(at)), null, `${r} out`);
  assert.ok(cap(40 * Math.cos(at), 40 * Math.sin(at)) > 12);
});

test('points that fall together make no spike', () => {
  const line = straightLine({ count: 6 });
  line.x[3] = line.x[2]; // the same point twice, facing two ways
  line.nx[3] = Math.SQRT1_2;
  line.nz[3] = -Math.SQRT1_2;
  const { position, normal } = buildWall({ lines: [line], heightAt: slope, span: SPAN });
  assert.ok(position.every(Number.isFinite));
  assert.ok(normal.every(Number.isFinite));
  assert.ok(position.every((v) => Math.abs(v) < 80));
});

test('blocks lie in the water at the foot, in places', () => {
  const line = straightLine({ count: 1000 });
  const wall = buildWall({ lines: [line], heightAt: slope, span: SPAN });
  const blocks = vertices(wall).filter((v) => v.onFace).slice((line.x.length + 2) * FACE_ROWS);
  assert.ok(blocks.length > 0);
  assert.ok(blocks.length / 8 < line.x.length / 2, 'not everywhere');
  assert.ok(blocks.every((v) => v.z < 0 && v.z > -15 && v.y < 3));
});

test('noise: 0 to 1, smooth, and the same a span away', () => {
  let low = 1;
  let high = 0;
  for (let i = 0; i < 4000; i++) {
    const x = i * 3.7 - 5000;
    const z = i * 1.3;
    const v = periodicNoise(x, z, 12, SPAN);
    low = Math.min(low, v);
    high = Math.max(high, v);
    near(periodicNoise(x + SPAN, z - 2 * SPAN, 12, SPAN), v, 1e-9, 'a span away');
    near(periodicNoise(x + 0.01, z, 12, SPAN), v, 0.01, 'close by');
  }
  assert.ok(low >= 0 && low < 0.1 && high <= 1 && high > 0.9);
});
