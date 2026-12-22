import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSlab } from '../src/iceSlabShape.js';
import { FACE_ROWS, buildWall } from '../src/iceWallShape.js';

const SPAN = 4800;

/** A front along x that bows out to sea, the sea to the north (-z). */
function bowed() {
  const count = 60;
  const x = Float32Array.from({ length: count }, (_, i) => i * 4.5);
  const z = x.map((v) => 6 * Math.sin(v / 40));
  const slope = x.map((v) => (6 / 40) * Math.cos(v / 40));
  return {
    x,
    z,
    nx: slope.map((s) => s / Math.hypot(1, s)),
    nz: slope.map((s) => -1 / Math.hypot(1, s)),
    top: x.map((v) => 18 + 3 * Math.sin(v / 15)),
    closed: false,
  };
}

const line = bowed();
const slabAt = (i, width, seed = 0.37) => ({ x: line.x[i], z: line.z[i], nx: line.nx[i], nz: line.nz[i], width, top: line.top[i], seed, age: 0 });
const build = (slab) => buildSlab({ lines: [line], slab, span: SPAN });
const point = (a, i) => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];

test('the front of a slab is the face of the wall', () => {
  const wall = buildWall({ lines: [line], heightAt: (x, z) => (z < 0 ? -1 : 12), span: SPAN });
  const { position, share, along, fresh } = build(slabAt(30, 38));
  const near = (p) => {
    let least = Infinity;
    for (let i = 0; i < share.length; i++) {
      if (!fresh[i]) least = Math.min(least, Math.hypot(...point(position, i).map((v, k) => v - p[k])));
    }
    return least;
  };
  for (let i = 27; i <= 33; i++) {
    for (let r = 0; r < FACE_ROWS; r++) assert.ok(near(point(wall.position, i * FACE_ROWS + r)) < 1e-4, `column ${i}, row ${r}`);
  }
  for (let i = 0; i < share.length; i++) {
    assert.ok(share[i] >= 0 && share[i] <= 1);
    assert.ok(Math.hypot(along[i * 2] - line.x[30], along[i * 2 + 1] - line.z[30]) <= 19 + 0.1, 'no wider than the slab');
  }
});

test('its blocks are closed, but for the underside, and face outwards', () => {
  for (const width of [10, 23, 40]) {
    const { position, normal, block, index } = build(slabAt(25, width));
    assert.ok(position.every(Number.isFinite) && normal.every(Number.isFinite));
    const blocks = new Map();
    for (let t = 0; t < index.length; t += 3) {
      const key = block[index[t] * 4];
      if (!blocks.has(key)) blocks.set(key, []);
      blocks.get(key).push([...index.slice(t, t + 3)].map((i) => point(position, i)));
    }
    assert.equal(blocks.size, Math.max(1, Math.round(width / 11)));
    for (const triangles of blocks.values()) {
      // Every edge has a triangle on each side of it, except round the underside
      const edges = new Map();
      let volume = 0;
      for (const [a, b, c] of triangles) {
        // From a point on the underside's level, which so adds nothing
        const [p, q, r] = [a, b, c].map(([x, y, z]) => [x - line.x[25], y + 7, z - line.z[25]]);
        volume += (p[0] * (q[1] * r[2] - q[2] * r[1]) + p[1] * (q[2] * r[0] - q[0] * r[2]) + p[2] * (q[0] * r[1] - q[1] * r[0])) / 6;
        for (const [m, n] of [[a, b], [b, c], [c, a]]) {
          const key = [m, n].map((v) => v.map((o) => o.toFixed(3)).join()).sort().join('|');
          edges.set(key, (edges.get(key) ?? 0) + 1);
        }
      }
      for (const [key, uses] of edges) {
        const under = key.split('|').every((v) => v.split(',')[1] === '-7.000');
        assert.equal(uses, under ? 1 : 2, key);
      }
      assert.ok(volume > 200, `volume ${volume}`);
    }
  }
});

test('the same slab has the same shape, another its own', () => {
  assert.deepEqual(build(slabAt(30, 30)), build(slabAt(30, 30)));
  assert.notDeepEqual(build(slabAt(30, 30)).position, build(slabAt(30, 30, 0.8)).position);
});

test('no slab where there is no front, or not enough of it', () => {
  assert.equal(buildSlab({ lines: [], slab: slabAt(30, 30), span: SPAN }), null);
  assert.equal(build({ ...slabAt(30, 30), z: 200 }), null);
});

test('a slab across the seam of a closed front is whole', () => {
  const count = 80;
  const turn = Array.from({ length: count }, (_, i) => (i / count) * 2 * Math.PI);
  const ring = {
    x: Float32Array.from(turn, (a) => 60 * Math.cos(a)),
    z: Float32Array.from(turn, (a) => 60 * Math.sin(a)),
    nx: Float32Array.from(turn, Math.cos),
    nz: Float32Array.from(turn, Math.sin),
    top: new Float32Array(count).fill(15),
    closed: true,
  };
  const { along } = buildSlab({ lines: [ring], slab: { x: 60, z: 0, nx: 1, nz: 0, width: 30, top: 15, seed: 0.2, age: 0 }, span: SPAN });
  const across = along.filter((_, i) => i % 2 === 1);
  assert.ok(Math.min(...across) < -13 && Math.max(...across) > 13);
});
