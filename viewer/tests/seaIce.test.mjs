import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { frameOf, polarLonLatToXZ, polarXZToLonLat } from '../src/earthFrame.js';
import { EARTH_WORLD_SPAN, lonLatToMerc } from '../src/earthGrid.js';
import {
  CLOSING, FLOE_N, FLOE_SPAN, LEAST_COVER, SEA_ICE_GLSL,
  coverAt, createFloePattern, createIceGrid, createSeaIceMap, iceAt, iceDepthFor,
} from '../src/seaIce.js';
import { vectorFunctions } from './glslToJs.mjs';

const N = 448; // the ice file's
const CELL = 1200;
const WINDOW = 3 * EARTH_WORLD_SPAN;
const pattern = createFloePattern();

const byteOf = (share) => Math.round(share * 255);
const evenCover = (share) => {
  const plane = new Uint8Array(N * N).fill(byteOf(share));
  return { n: N, north: plane, south: plane };
};
/** The north's cover by a function of the place on its polar map; the south has none. */
function northCover(shareAt) {
  const north = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) north[i] = byteOf(Math.min(1, Math.max(0, shareAt(((i % N) - N / 2) * CELL, (Math.floor(i / N) - N / 2) * CELL))));
  return { n: N, north, south: new Uint8Array(N * N) };
}
const polarTile = (pi, pj, pole = 'n') => ({ earth: { polar: pole, pi, pj } });
const POLE = polarTile(17, 17);
function mercTile(lat, lon) {
  const { u, v } = lonLatToMerc(lon, lat);
  return { earth: { gi: Math.floor(u * 80), gj: Math.floor(v * 80) } };
}
const gridOf = (cover, meta, more = {}) => createIceGrid({ cover, meta, centerX: 0, centerZ: 0, span: WINDOW, n: 257, fronts: [], ...more });

/** The same numbers each run. */
function randoms(seed = 1) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Pattern units in a world unit at (x, z), which is what a Mercator tile's floes are smaller by. */
function patternScale(meta, x, z) {
  const { toLatLon } = frameOf(meta);
  const at = (px) => {
    const { lat, lon } = toLatLon(px, z);
    return polarLonLatToXZ('n', lon, lat);
  };
  const [a, b] = [at(x - 1), at(x + 1)];
  return Math.hypot(b.x - a.x, b.z - a.z) / 2;
}

/** Can a boat's middle get from the west to the east side of the square round (0, 0)? */
function boatCrosses(grid, across, step) {
  const n = Math.floor(across / step);
  const seen = new Uint8Array(n * n);
  const stack = [];
  const look = (c, r) => {
    if (c < 0 || r < 0 || c >= n || r >= n || seen[r * n + c]) return;
    seen[r * n + c] = 1;
    if (iceDepthFor(pattern, grid, (c - n / 2) * step, (r - n / 2) * step) === 0) stack.push(r * n + c);
  };
  for (let r = 0; r < n; r++) look(0, r);
  while (stack.length) {
    const i = stack.pop();
    const [c, r] = [i % n, Math.floor(i / n)];
    if (c === n - 1) return true;
    look(c - 1, r);
    look(c, r - 1);
    look(c, r + 1);
    look(c + 1, r);
  }
  return false;
}

/** Which floe a texel of the pattern is of, by its random number and the middle it points to. */
function floeOf(i) {
  const texel = FLOE_SPAN / FLOE_N;
  const middle = (at, step) => ((Math.round(((at + 0.5) * texel + (step - 128) * 4) / 16) * 16 + FLOE_SPAN) % FLOE_SPAN);
  return `${middle(i % FLOE_N, pattern.floe[i * 4])},${middle(Math.floor(i / FLOE_N), pattern.floe[i * 4 + 1])}`;
}

test('the pattern repeats', () => {
  const { edge, n } = pattern;
  assert.equal(n, FLOE_N);
  assert.equal(edge.length, n * n);
  // A distance changes by up to a texel's width from one to the next (4.7 units), and is kept to half a unit
  const most = FLOE_SPAN / FLOE_N + 1;
  for (let i = 0; i < n; i++) {
    assert.ok(Math.abs(edge[i * n] - edge[i * n + n - 1]) / 2 <= most, `row ${i}`);
    assert.ok(Math.abs(edge[i] - edge[(n - 1) * n + i]) / 2 <= most, `column ${i}`);
  }
  // Floes lie over the joins as they do elsewhere
  const joined = (step, at) => Array.from({ length: n }, (_, i) => floeOf(at(i)) === floeOf(at(i) + step)).filter(Boolean).length;
  assert.ok(joined(n - 1, (i) => i * n) > 0.9 * n);
  assert.ok(joined((n - 1) * n, (i) => i) > 0.9 * n);
});

test('floes are 100 to 400 units across', () => {
  const area = new Map();
  for (let i = 0; i < FLOE_N * FLOE_N; i++) area.set(floeOf(i), (area.get(floeOf(i)) ?? 0) + (FLOE_SPAN / FLOE_N) ** 2);
  const across = [...area.values()].map((a) => Math.sqrt((a * 4) / Math.PI));
  const good = across.filter((d) => d >= 100 && d <= 400).length;
  assert.ok(good >= 0.9 * across.length, `${good} of ${across.length}`);
});

test('the pattern and the grid are made in little time', () => {
  const least = (f) => Math.min(...[1, 2, 3].map(() => {
    const t = performance.now();
    f();
    return performance.now() - t;
  }));
  // Twice what the page may take, so that a busy machine does not fail this
  assert.ok(least(createFloePattern) < 800);
  const cover = evenCover(0.8);
  assert.ok(least(() => gridOf(cover, mercTile(80, 10))) < 120);
});

test('the ice covers what the map says', () => {
  const share = (cover) => {
    const grid = gridOf(evenCover(cover), POLE);
    if (!grid) return 0;
    const random = randoms();
    let ice = 0;
    for (let i = 0; i < 20000; i++) if (iceAt(pattern, grid, (random() - 0.5) * FLOE_SPAN, (random() - 0.5) * FLOE_SPAN).ice) ice++;
    return ice / 20000;
  };
  for (const cover of [0.3, 0.5, 0.7, 0.85]) assert.ok(Math.abs(share(cover) - cover) < 0.08, `${share(cover)} at ${cover}`);
  assert.equal(share(0.14), 0);
  assert.ok(share(0.96) > 0.97);
});

test('sea with too little ice for a floe has none, beside sea that has', () => {
  const grid = gridOf(northCover((x) => (x + 7200) / 14400), POLE);
  const random = randoms();
  for (let i = 0; i < 4000; i++) {
    // A floe over the line at LEAST_COVER may reach this far beyond it
    const x = -7200 + random() * (LEAST_COVER * 14400 - 300);
    assert.equal(iceAt(pattern, grid, x, (random() - 0.5) * WINDOW).ice, false);
  }
});

test('an open crack is 25 units wide', () => {
  const grid = gridOf(evenCover(0.8), POLE);
  const random = randoms(3);
  let cracks = 0;
  for (let i = 0; i < 40000; i++) {
    const x = (random() - 0.5) * FLOE_SPAN;
    const z = (random() - 0.5) * FLOE_SPAN;
    const { ice, inside } = iceAt(pattern, grid, x, z);
    if (ice || inside > -14) continue; // the middle of a crack
    cracks++;
    let clear = false;
    for (let a = 0; a < 16 && !clear; a++) {
      const [dx, dz] = [Math.cos((a * Math.PI) / 16), Math.sin((a * Math.PI) / 16)];
      clear = [3, 6, 9, 12].every((d) => !iceAt(pattern, grid, x + dx * d, z + dz * d).ice && !iceAt(pattern, grid, x - dx * d, z - dz * d).ice);
    }
    assert.ok(clear, `${x}, ${z}`);
    // And no ice is nearer than `inside` says
    for (let a = 0; a < 8; a++) {
      const d = -inside - 1.5;
      assert.equal(iceAt(pattern, grid, x + Math.cos(a) * d, z + Math.sin(a) * d).ice, false, `${x}, ${z}`);
    }
  }
  assert.ok(cracks > 300, `${cracks}`);
});

test('cracks join up to 0.85', () => {
  assert.ok(boatCrosses(gridOf(evenCover(0.8), POLE), FLOE_SPAN, 4));
  assert.ok(boatCrosses(gridOf(evenCover(CLOSING), POLE), FLOE_SPAN, 4));
  assert.equal(boatCrosses(gridOf(evenCover(0.97), POLE), FLOE_SPAN, 4), false);
});

test('a boat gets through on Mercator too', () => {
  for (const lat of [79, 76]) {
    const meta = mercTile(lat, 10);
    const across = FLOE_SPAN / patternScale(meta, 0, 0);
    assert.ok(across < FLOE_SPAN * 0.7, 'the floes are smaller there');
    assert.ok(boatCrosses(gridOf(evenCover(0.8), meta), across, 2), `${lat}`);
  }
});

test('a boat is stopped short of ice, deeper the further in', () => {
  const random = randoms(5);
  for (const share of [0.6, 0.91]) {
    const grid = gridOf(evenCover(share), POLE);
    let shut = 0;
    for (let i = 0; i < 6000; i++) {
      const x = (random() - 0.5) * FLOE_SPAN;
      const z = (random() - 0.5) * FLOE_SPAN;
      const depth = iceDepthFor(pattern, grid, x, z);
      const { ice, inside, seam } = iceAt(pattern, grid, x, z);
      if (ice) assert.ok(depth >= 5, `${depth}`);
      else assert.ok(depth < 5.5);
      if (inside > 0 && ice) assert.ok(depth >= 5 + inside - 1e-9);
      shut += seam;
      if (depth > 0) continue;
      for (let a = 0; a < 8; a++) assert.equal(iceAt(pattern, grid, x + Math.cos(a * 0.785) * 4, z + Math.sin(a * 0.785) * 4).ice, false, `${x}, ${z}`);
    }
    assert.equal(shut > 0, share > CLOSING);
  }
});

test('a floe is whole', () => {
  const slopes = [
    [POLE, northCover((x) => (x + 7200) / 14400)],
    [POLE, northCover((x, z) => (z + 3000) / 6000)],
    [mercTile(77, 10), northCover((x, z) => 1.4 - Math.hypot(x, z) / 100000)],
    [mercTile(80, -120), northCover((x) => (x + 90000) / 25000)],
  ];
  for (const [meta, cover] of slopes) {
    const grid = gridOf(cover, meta);
    const { toLatLon } = frameOf(meta);
    const there = new Map();
    const random = randoms(7);
    let floes = 0;
    for (let i = 0; i < 150000; i++) {
      const x = (random() - 0.5) * WINDOW * 0.97;
      const z = (random() - 0.5) * WINDOW * 0.97;
      const { lat, lon } = toLatLon(x, z);
      const p = polarLonLatToXZ('n', lon, lat);
      const wrap = (v) => ((v % FLOE_SPAN) + FLOE_SPAN) % FLOE_SPAN;
      const [c, r] = [wrap(p.x), wrap(p.z)].map((v) => Math.floor((v / FLOE_SPAN) * FLOE_N));
      const texel = r * FLOE_N + c;
      if (pattern.edge[texel] < 2 * 62) continue; // it may be a crack here
      // The square of the pattern that the floe's middle is in tells it from its repeats
      const middleAt = (v, i) => Math.round((Math.floor((v * FLOE_N) / FLOE_SPAN) + 0.5) * (FLOE_SPAN / FLOE_N) / 16 + (pattern.floe[texel * 4 + i] - 128) / 4) * 16;
      const square = [middleAt(p.x, 0), middleAt(p.z, 1)].map((v) => Math.floor(v / FLOE_SPAN));
      const key = `${floeOf(texel)} ${square}`;
      const { ice } = iceAt(pattern, grid, x, z);
      if (!there.has(key)) {
        there.set(key, ice);
        floes++;
      } else assert.equal(ice, there.get(key), `${key} at ${x}, ${z}`);
    }
    const present = [...there.values()].filter(Boolean).length;
    assert.ok(floes > 100 && present > 20 && present < floes - 20, `${present} of ${floes}`);
  }
});

/** Two readings of a place agree, but for places at a floe's edge. */
function assertSame(a, b, what) {
  if (Math.abs(a.inside) <= 1 && Math.abs(b.inside) <= 1) return;
  assert.equal(a.ice, b.ice, what);
  // In world units, of which a floe has one or two in a hundred more or less on the other map
  assert.ok(Math.abs(a.inside - b.inside) < 1 + 0.02 * Math.abs(a.inside), `${what}: ${a.inside}, ${b.inside}`);
}

test('the switch at 83N keeps the floes', () => {
  const cover = northCover((x, z) => 0.75 + 0.2 * Math.sin(x / 9000) * Math.cos(z / 7000));
  const random = randoms(9);
  let ice = 0;
  for (let i = 0; i < 200; i++) {
    const lat = 82.9 + random() * 0.2;
    const lon = -180 + Math.floor(i / 20) * 36 + random(); // twenty places on each of ten tiles
    const merc = mercTile(82.95, lon);
    const at = polarLonLatToXZ('n', lon, lat);
    const polar = polarTile(Math.floor(at.x / FLOE_SPAN + 17.5), Math.floor(at.z / FLOE_SPAN + 17.5));
    const read = [merc, polar].map((meta) => {
      const { x, z } = frameOf(meta).toXZ(lat, lon);
      return iceAt(pattern, gridOf(cover, meta, { n: 129 }), x, z);
    });
    assertSame(...read, `${lat}, ${lon}`);
    if (read[0].ice) ice++;
  }
  assert.ok(ice > 40 && ice < 195, `${ice}`);
});

test('moving the window keeps the floes', () => {
  const cover = northCover((x, z) => 0.6 + 0.4 * Math.sin(x / 5000) * Math.cos(z / 4000));
  const south = { ...cover, south: cover.north };
  for (const meta of [POLE, mercTile(79, 170), mercTile(-72, -50)]) {
    const a = gridOf(south, meta);
    const b = gridOf(south, meta, { centerX: FLOE_SPAN, centerZ: -FLOE_SPAN });
    // And the same window with the next tile for its home
    const home = structuredClone(meta);
    if (home.earth.polar) home.earth.pi++;
    else home.earth.gi = (home.earth.gi + 1) % 80;
    const c = gridOf(south, home, { centerX: -FLOE_SPAN });
    const random = randoms(11);
    for (let i = 0; i < 3000; i++) {
      const x = -2400 + random() * 9600;
      const z = -7200 + random() * 9600;
      const here = iceAt(pattern, a, x, z);
      assertSame(here, iceAt(pattern, b, x, z), `${x}, ${z}`);
      assertSame(here, iceAt(pattern, c, x - FLOE_SPAN, z), `${x}, ${z}, the next home`);
    }
  }
});

test('the sea joins up at 180 degrees', () => {
  const cover = evenCover(0.6);
  for (const lat of [-70, 79]) {
    const [west, east] = [mercTile(lat, -179.9), mercTile(lat, 179.9)];
    assert.deepEqual([west.earth.gi, east.earth.gi], [0, 79]);
    const [a, b] = [gridOf(cover, west), gridOf(cover, east)];
    const random = randoms(13);
    for (let i = 0; i < 3000; i++) {
      const x = (random() - 0.5) * FLOE_SPAN;
      const z = (random() - 0.5) * WINDOW;
      assertSame(iceAt(pattern, a, x - FLOE_SPAN / 2, z), iceAt(pattern, b, x + FLOE_SPAN / 2, z), `${lat}: ${x}, ${z}`);
    }
  }
});

test('the pole lies among floes like any other place', () => {
  const grid = gridOf(evenCover(0.85), POLE);
  // A tile over, the pattern is the same one; with this much ice no floe is missing
  for (let x = -600; x <= 600; x += 7) {
    for (let z = -600; z <= 600; z += 31) assertSame(iceAt(pattern, grid, x, z), iceAt(pattern, grid, x + FLOE_SPAN, z), `${x}, ${z}`);
  }
});

test('a Mercator window that reaches past the end of the map goes on', () => {
  const meta = { earth: { gi: 40, gj: 1 } }; // its window reaches a tile beyond 85.05N
  const grid = gridOf(evenCover(0.7), meta);
  for (let i = 0; i < grid.data.length; i++) assert.ok(Number.isFinite(grid.data[i]));
  const ice = Array.from({ length: 1000 }, (_, i) => iceAt(pattern, grid, i * 7 - 3500, -6800).ice).filter(Boolean).length;
  assert.ok(ice > 300 && ice < 950, `${ice}`);
});

test('no floes by an ice front', () => {
  const line = { x: Float32Array.from({ length: 500 }, (_, i) => -1000 + i * 4), z: new Float32Array(500).fill(300) };
  for (const meta of [POLE, mercTile(78, 10)]) {
    const grid = gridOf(evenCover(1), meta, { fronts: [line] });
    const random = randoms(15);
    let far = 0;
    for (let i = 0; i < 20000; i++) {
      const x = (random() - 0.5) * 6000;
      const z = 300 + (random() - 0.5) * 6000;
      const off = Math.hypot(Math.max(-1000 - x, 0, x - 996), z - 300);
      const { ice } = iceAt(pattern, grid, x, z);
      if (off < 500) assert.equal(ice, false, `${off} units off`);
      else if (off > 1400) far += ice ? 0 : 1;
    }
    assert.equal(far, 0, 'and all of it closed further off');
  }
});

test('sea without ice costs nothing', () => {
  const cover = northCover((x, z) => (Math.hypot(x, z) < 90000 ? 1 : 0));
  assert.equal(gridOf(cover, mercTile(60, 10)), null);
  assert.equal(gridOf(cover, mercTile(-70, 10)), null);
  assert.equal(gridOf(cover, mercTile(0, 10)), null);
  assert.equal(gridOf(null, POLE), null);
  assert.equal(gridOf(cover, {}), null);
  assert.equal(gridOf(cover, { ...POLE, closeup: { lat: 80, lon: 0, km: 20 } }), null);
  assert.equal(gridOf(evenCover(1), polarTile(17, 17, 's')), null, 'there is no sea on the south polar map');
  assert.ok(gridOf(cover, POLE));
});

test('cover is read smoothly by latitude and longitude', () => {
  const one = { n: N, north: new Uint8Array(N * N), south: new Uint8Array(N * N) };
  one.north[(224 - 60) * N + 224 + 20] = 255;
  one.south[(224 + 30) * N + 224 - 70] = 255;
  const n = polarXZToLonLat('n', 20 * CELL, -60 * CELL);
  const s = polarXZToLonLat('s', -70 * CELL, 30 * CELL);
  // A cubic B-spline: 2/3 each way at the cell itself, 1/6 at the next
  assert.ok(Math.abs(coverAt(one, n.lat, n.lon) - 4 / 9) < 1e-6);
  assert.ok(Math.abs(coverAt(one, s.lat, s.lon) - 4 / 9) < 1e-6);
  const next = polarXZToLonLat('n', 21 * CELL, -60 * CELL);
  assert.ok(Math.abs(coverAt(one, next.lat, next.lon) - 1 / 9) < 1e-6);
  assert.equal(coverAt(one, -n.lat, n.lon), 0);
  assert.equal(coverAt(evenCover(1), 10, 0), 0, 'the file ends near 60 degrees');
  // As the grid has it
  const cover = northCover((x, z) => 0.5 + 0.5 * Math.sin(x / 5000) * Math.cos(z / 4000));
  const meta = mercTile(80, 33);
  const grid = gridOf(cover, meta);
  for (const i of [0, 5000, 30000, grid.n * grid.n - 1]) {
    const { lat, lon } = frameOf(meta).toLatLon(grid.x0 + (i % grid.n) * grid.step, grid.z0 + Math.floor(i / grid.n) * grid.step);
    assert.ok(Math.abs(coverAt(cover, lat, lon) - grid.data[i * 4 + 2]) < 1e-6);
  }
});

/** As experiments/tile_pack.py's pack_planes. */
function packed(planes) {
  const out = planes.map((plane) => plane.map((v, i) => (i % N ? v - plane[i - 1] : v)));
  return gzipSync(Buffer.concat(out));
}

test('the ice file is two planes, north first', async () => {
  const north = Uint8Array.from({ length: N * N }, (_, i) => (i * 7) % 251);
  const south = Uint8Array.from({ length: N * N }, (_, i) => (i * 11) % 241);
  const asked = [];
  const map = createSeaIceMap({ base: '/w', get: async (url) => (asked.push(url), packed([north, south])) });
  const cover = await map.load();
  assert.deepEqual(cover, { n: N, north, south });
  assert.equal(await map.load(), cover);
  assert.deepEqual(asked, ['/w/earth_sea_ice.u8z']);
});

test('a missing, short or HTML file is open sea', async (t) => {
  const bad = {
    missing: async () => { throw new Error('HTTP 404'); },
    short: async () => packed([new Uint8Array(N * N)]),
    html: async () => new TextEncoder().encode('<!doctype html><title>No such page</title>').buffer,
  };
  for (const [name, get] of Object.entries(bad)) {
    const warn = t.mock.method(console, 'warn', () => {});
    let asked = 0;
    const map = createSeaIceMap({ base: '/w', get: (url) => (asked++, get(url)) });
    assert.equal(await map.load(), null, name);
    assert.equal(await map.load(), null, name);
    assert.equal(asked, 1, name);
    assert.equal(warn.mock.callCount(), 1, name);
    warn.mock.restore();
  }
});

/** SEA_ICE_GLSL's rule as a function of (x, z), with textures read as a GPU reads them. `round` is what
 *  its numbers are kept as. */
function shaderIceAt(grid, round) {
  const each = (f) => (a, b) => {
    const wide = Array.isArray(a) ? a : b;
    return Array.isArray(wide) ? wide.map((_, i) => round(f(Array.isArray(a) ? a[i] : a, Array.isArray(b) ? b[i] : b))) : round(f(a, b));
  };
  const { edge, floe } = pattern;
  const wrap = (i) => ((i % FLOE_N) + FLOE_N) % FLOE_N;
  const gl = vectorFunctions(SEA_ICE_GLSL, ['iceGridNode', 'floeTexel', 'iceCoverIn', 'iceGridStep', 'floeShare', 'floeFreeze', 'seaIceAt'], {
    '+': each((a, b) => a + b), '-': each((a, b) => a - b), '*': each((a, b) => a * b), '/': each((a, b) => a / b),
    uFloeEdge: 'edge',
    uFloe: 'floe',
    uIceGrid: 'grid',
    uIceGridAt: [grid.x0, grid.z0, grid.step, grid.n],
    texelFetch: (of, [c, r]) => {
      const [from, n, most] = of === 'grid' ? [grid.data, grid.n, 1] : [floe, FLOE_N, 255];
      assert.ok(c >= 0 && r >= 0 && c < n && r < n, `${of} has no ${c}, ${r}`);
      return [0, 1, 2, 3].map((k) => round(from[(r * n + c) * 4 + k] / most));
    },
    textureLod: (of, [u, v]) => {
      assert.equal(of, 'edge');
      const [x, z] = [u * FLOE_N - 0.5, v * FLOE_N - 0.5];
      const [c, r] = [Math.floor(x), Math.floor(z)];
      const at = (i, j) => edge[wrap(r + j) * FLOE_N + wrap(c + i)] / 255;
      const row = (j) => at(0, j) * (1 - (x - c)) + at(1, j) * (x - c);
      return [round(row(0) * (1 - (z - r)) + row(1) * (z - r)), 0, 0, 1];
    },
  });
  return (x, z) => gl.seaIceAt([x, z]);
}

test("the shader's rule is the page's", () => {
  const cover = northCover((x, z) => 0.72 + 0.28 * Math.sin(x / 3000) * Math.cos(z / 2500));
  cover.south = cover.north;
  for (const [round, near] of [[(v) => v, 1e-6], [Math.fround, 0.05]]) {
    for (const meta of [POLE, mercTile(78, -170), mercTile(-72, -50)]) {
      const grid = gridOf(cover, meta);
      const shader = shaderIceAt(grid, round);
      const random = randoms(17);
      const seen = { ice: 0, water: 0, seam: 0 };
      for (let i = 0; i < 500; i++) {
        const x = (random() - 0.5) * WINDOW;
        const z = (random() - 0.5) * WINDOW;
        const page = iceAt(pattern, grid, x, z);
        const [ice, inside, seam] = shader(x, z);
        assert.ok(Math.abs(inside - page.inside) < near, `${x}, ${z}: ${inside}, ${page.inside}`);
        if (near < 1e-3 || Math.abs(page.inside) > near) {
          assert.equal(ice, page.ice ? 1 : 0, `${x}, ${z}`);
          assert.equal(seam, page.seam, `${x}, ${z}`);
        }
        seen[page.ice ? 'ice' : 'water']++;
        seen.seam += page.seam;
      }
      assert.ok(seen.ice > 100 && seen.water > 50 && seen.seam > 0, JSON.stringify(seen));
    }
  }
});
