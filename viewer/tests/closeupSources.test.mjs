import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { arrivals, edgeCrossings, edgeDam, enteringRivers, Q0_CMS, qMinCms, realStarts, RIVER_MIN_CMS, riverStarts, STREAM_SNAP_M, streamStarts } from '../src/closeupBake/arriving.js';
import { mercLat } from '../src/closeupBake/detMath.js';
import { readClimate } from '../src/closeupBake/climate.js';
import { fillPolygon, realLakes } from '../src/closeupBake/lakes.js';
import { mercToLonLat, pyMod1 } from '../src/closeupBake/geo.js';
import { loadPieces } from '../src/closeupBake/pieces.js';
import { loadFixture } from './closeupFixtures.mjs';

// Written by experiments/closeup_fixtures.py (section sources): a 128 x 128 window over synthetic
// lakes, rivers and climate, cut into pieces, and what earth_closeup makes of them
const fx = loadFixture('sources');
const n = fx.n;
const elevIn = { data: fx.elevIn, ny: n, nx: n };

// Served gzipped, as closeup_pieces.py stores them; lakes with the climate (the window's tiles), rivers on the ring
const served = {
  'c0.lakes.binz': fx.pieces.lakes, 'h.rivers.binz': fx.pieces.rivers,
  'c0.climate.binz': fx.pieces.climate0, 'c1.climate.binz': fx.pieces.climate1,
};
const get = async (path) => {
  const a = served[path];
  if (!a) return null;
  const z = gzipSync(a);
  return z.buffer.slice(z.byteOffset, z.byteOffset + z.length);
};
const sources = await loadPieces({ climate: ['c0', 'c1'], hydro: ['h'] }, get);

// To the bit: read_climate scales CHELSA in float32 (numpy 2 takes the Python floats as float32);
// scaling in doubles left most values an ulp off and moved a real close-up's runoff
test('readClimate matches earth_closeup.read_climate to the bit, across two pieces', () => {
  assert.equal(sources.climate.length, 2);
  const out = readClimate(fx.u, fx.v, sources.climate);
  for (const key of ['temp', 'precip', 'season']) {
    const g = out[key];
    assert.ok(g.data instanceof Float32Array);
    assert.deepEqual([g.ny, g.nx], [n, n]);
    let differ = 0;
    for (let i = 0; i < g.data.length; i++) if (g.data[i] !== fx.climate[key][i]) differ++;
    assert.equal(differ, 0, `${key}: ${differ} values differ`);
    const lo = Math.min(...fx.climate[key]), hi = Math.max(...fx.climate[key]);
    assert.ok(hi - lo > 1, `${key} should vary across the window`);
  }
});

test('readClimate: either piece alone gives the same values where it covers the window', () => {
  const [west, east] = sources.climate; // 7.5-8.0 (+0.1) and 8.0-8.5 (-0.1): the window spans 7.87-8.13
  const both = readClimate(fx.u, fx.v, [west, east]);
  const swapped = readClimate(fx.u, fx.v, [east, west]);
  for (let i = 0; i < n * n; i++) assert.ok(Math.abs(both.temp.data[i] - swapped.temp.data[i]) <= 1e-4);
});

test('readClimate fills cells no piece covers from the nearest ones, and refuses with no piece', () => {
  const [west] = sources.climate;
  const out = readClimate(fx.u, fx.v, [west]); // the east edge of the window is outside this piece
  assert.ok(out.temp.data.every(Number.isFinite));
  assert.throws(() => readClimate(fx.u, fx.v, []), /no climate pieces/);
});

test('readClimate reads round the 180 degree join and holds the top row north of 84 N, as Python does', async () => {
  const { grid, pieces, windows } = fx.climateJoin;
  for (const name of ['w', 'e']) served[`${name}.climate.binz`] = pieces[name === 'w' ? 0 : 1];
  const { climate } = await loadPieces({ climate: ['w', 'e'], hydro: [] }, get);
  assert.equal(climate.length, 2);
  for (const win of windows) {
    for (const order of [climate, [...climate].reverse()]) { // either side's piece may come first
      const out = readClimate(win.u, win.v, order, grid);
      for (const key of ['temp', 'precip', 'season']) {
        let differ = 0;
        for (let i = 0; i < out[key].data.length; i++) if (out[key].data[i] !== win.climate[key][i]) differ++;
        assert.equal(differ, 0, `${key}: ${differ} values differ`);
      }
    }
  }
});

test('fillPolygon covers exactly the pixels ImageDraw.polygon does, dense and half-pixel snapped ones included', () => {
  assert.ok(fx.polygons.some(({ pts }) => pts.length / 2 >= 300), 'the fixture has dense polygons');
  for (const { pts, mask } of fx.polygons) {
    const xs = Float64Array.from({ length: pts.length / 2 }, (_, i) => pts[2 * i]);
    const ys = Float64Array.from({ length: pts.length / 2 }, (_, i) => pts[2 * i + 1]);
    const got = new Uint8Array(96 * 96);
    fillPolygon(xs, ys, 96, (y, x0, x1) => {
      for (let x = Math.max(x0, 0); x <= Math.min(x1, 95); x++) got[y * 96 + x] = 1;
    });
    assert.deepEqual(Array.from(got), Array.from(mask));
  }
});

test('realLakes matches earth_closeup.real_lakes: masks, levels and ground exactly', () => {
  const before = Float32Array.from(elevIn.data);
  const out = realLakes(elevIn, fx.u, fx.v, fx.unitsPerM, sources.lakes);
  assert.deepEqual(Array.from(elevIn.data), Array.from(before), 'input left alone');
  assert.ok(out.elev.data instanceof Float32Array && out.mask.data instanceof Uint8Array && out.level.data instanceof Float32Array);
  assert.deepEqual([out.elev.ny, out.elev.nx, out.mask.ny, out.level.nx], [n, n, n, n]);

  let lake = 0;
  for (let i = 0; i < out.mask.data.length; i++) {
    lake += fx.lakeMask[i];
    assert.equal(out.mask.data[i], fx.lakeMask[i], `mask ${i}`);
    assert.equal(out.level.data[i], fx.lakeLevel[i], `level ${i}`);
    assert.ok(Math.abs(out.elev.data[i] - fx.lakeElev[i]) <= 1e-3, `elev ${i}: ${out.elev.data[i]} vs ${fx.lakeElev[i]}`);
  }
  assert.ok(lake > 1000, `only ${lake} lake pixels: the fixture should have lakes`);
  // Islands are not lake: the ring inside the first shore is land
  assert.equal(out.mask.data[45 * n + 40], 0);
  assert.equal(out.mask.data[45 * n + 25], 1);
});

test('realLakes with no lake in the window returns the ground untouched', () => {
  const far = Float64Array.from(fx.u, (x) => x + 0.25);
  const out = realLakes(elevIn, far, fx.v, fx.unitsPerM, sources.lakes);
  assert.ok(out.mask.data.every((m) => m === 0));
  assert.deepEqual(Array.from(out.elev.data), Array.from(elevIn.data));
});

test('enteringRivers finds the one river that arrives, as earth_closeup.entering_rivers does', () => {
  assert.equal(RIVER_MIN_CMS, 8);
  const got = enteringRivers(elevIn, fx.u, fx.v, fx.realMPerUnit, sources.rivers);
  // Five reaches: R0 -> R1 arrive from the west (found once, on R1); R2 starts inside; R3 is
  // under 8 m3/s; R4 arrives from the north but runs out to the sea before it is 48 px in
  assert.equal(fx.arriving.length, 1);
  assert.equal(got.length, 1);
  const [a, b] = [got[0], fx.arriving[0]];
  assert.ok(Math.abs(a.r - b.r) <= 1 / 127 && Math.abs(a.c - b.c) <= 1 / 127, `${a.r},${a.c} vs ${b.r},${b.c}`);
  assert.ok(Math.abs(a.q - b.q) <= 1e-6 * b.q);
  assert.equal(a.cms, 25);
  assert.equal(b.cms, 25);
});

test('edgeCrossings and edgeDam match Python: where rivers cross the edge, and what is closed about them', () => {
  const { come, go } = edgeCrossings(n, fx.u, fx.v, sources.rivers, RIVER_MIN_CMS);
  assert.equal(come.length, 2);
  assert.deepEqual({ come, go }, { come: fx.crossings.come, go: fx.crossings.go });
  const dam = edgeDam(come.slice(0, 1), [...go, [-0.5, 100, 9]], n, 64, 50);
  assert.deepEqual(dam, fx.crossings.dam);
  assert.ok(dam.length > 5 && dam.length < 252);
  assert.deepEqual(edgeDam([], [[0, 5, 9]], n, 64, 50), []);
  // A cell as near to the way out as to the way in stays open; a brook's way out opens nothing
  const rows = (cms) => edgeDam([[0, 20, 9]], [[0, 24, cms]], 64, 64, 6).map(([r]) => r);
  assert.deepEqual([rows(4.5)[0], rows(4.5).at(-1), rows(4.4).at(-1)], [14, 21, 26]);
  // Over 192 px off, a brook's way out stays open
  const far = (y) => edgeDam([[0, 100, 9]], [[0, y, 1]], 1024, 1024, 400).filter(([, c]) => c === 0).map(([r]) => r).at(-1);
  assert.deepEqual([far(292), far(293)], [500, 196]);
});

test('arrivals matches Python: what is fed in, and the dam about the crossings and the feeds, of rivers and streams', async () => {
  const a = fx.arrivals, N2 = a.n;
  const one = async (path) => {
    const p = { 't.rivers.binz': fx.pieces.rivers2, 't.streams.binz': fx.pieces.streams2 }[path];
    if (!p) return null;
    const z = gzipSync(p);
    return z.buffer.slice(z.byteOffset, z.byteOffset + z.length);
  };
  const nets = await loadPieces({ climate: ['t'], hydro: ['t'] }, one, null, { streams: true });
  const elev = { data: Float32Array.from({ length: N2 * N2 }, (_, k) => ((k % N2) * 7 + Math.floor(k / N2) * 13) % 50), ny: N2, nx: N2 };
  const sizes = a.cases.map((c, i) => {
    const got = arrivals(elev, a.u, a.v, fx.realMPerUnit, c.realMPerPx, a.qMin, nets.rivers, c.streams ? nets.streams : null, a.hydroN);
    assert.deepEqual(got, { arriving: c.arriving, dam: c.dam }, `case ${i}`);
    return got.dam.length;
  });
  assert.ok(sizes[1] > sizes[0] && sizes[0] > sizes[2], String(sizes)); // finer pixels, a longer dam; no streams, a shorter one
});

test('enteringRivers stops at a reach that is not loaded', () => {
  const lonely = { ...sources.rivers, indexOfReach: (id) => (id === 0 ? 0 : -1) };
  assert.deepEqual(enteringRivers(elevIn, fx.u, fx.v, fx.realMPerUnit, lonely), []);
});

test('geo: the window\'s Mercator and degree arithmetic is Python\'s, operation for operation', () => {
  // earth_grid.lonlat_to_merc's ((lon + 180) / 360) % 1.0, from Python: ((x % 1) + 1) % 1 rounds
  // Grand Canyon's u an ulp off, and Baikal's the other way
  assert.equal(pyMod1((-112.10 + 180) / 360), 0.18861111111111112);
  assert.equal(pyMod1((107.40 + 180) / 360), 0.7983333333333332);
  assert.equal(pyMod1(-0.25), 0.75);
  // earth_closeup._lonlat's latitude is det_math.merc_lat (values from Python), not the C library's
  // atan(sinh(...)): that gives 58.1503756695596 for the first, and V8's Math functions disagree with it
  for (const [v, lat] of [[0.3004, 58.15037566955961], [0.3008, 58.074306918179936], [0.3013, 57.978992529106904]]) {
    assert.equal(mercToLonLat(0.5, v)[1], lat, `v ${v}`);
  }
});

// The streams (HydroRIVERS below the map's rivers): the same synthetic networks and answers as
// tests/test_earth_closeup_streams.py, served as a `streams` piece and read through loadPieces
const SN = 64;
const [SU0, SV0, SDU] = [0.53, 0.33, 1e-5]; // about 400 m a pixel; only the pixel positions matter here
const SU = Float64Array.from({ length: SN }, (_, i) => SU0 + i * SDU);
const SV = Float64Array.from({ length: SN }, (_, i) => SV0 + i * SDU);
// A bowl: lowest at the middle pixel, rising every way
const BOWL = { data: Float32Array.from({ length: SN * SN }, (_, k) => (Math.floor(k / SN) - 32) ** 2 + ((k % SN) - 32) ** 2), ny: SN, nx: SN };
const SECONDS_PER_YEAR = 3.156e7;

/** A rivers-format piece (closeup_pieces.py) of reaches given as (pixel vertices, q, index of the next reach or -1). */
function streamsPiece(reaches) {
  const nPts = reaches.reduce((a, [p]) => a + p.length, 0);
  const n = reaches.length;
  const buf = new ArrayBuffer(12 + 4 * (n + n + (n + 1) + 4 * n + n + 2 * nPts));
  new Uint32Array(buf, 0, 3).set([0x56524754, n, nPts]);
  let pos = 12;
  const take = (Type, len) => { const a = new Type(buf, pos, len); pos += 4 * len; return a; };
  const [id, down, off, bbox, q, xy] = [take(Int32Array, n), take(Int32Array, n), take(Int32Array, n + 1), take(Float32Array, 4 * n), take(Float32Array, n), take(Float32Array, 2 * nPts)];
  reaches.forEach(([pts, qq, d], r) => {
    id[r] = r; // global reach index, as in load_streams()
    down[r] = d;
    q[r] = qq;
    off[r + 1] = off[r] + pts.length;
    const ll = pts.map(([x, y]) => [(SU0 + x * SDU) * 360.0 - 180.0, mercLat(SV0 + y * SDU)]);
    bbox.set([Math.min(...ll.map((a) => a[0])), Math.min(...ll.map((a) => a[1])), Math.max(...ll.map((a) => a[0])), Math.max(...ll.map((a) => a[1]))], 4 * r);
    ll.forEach(([lon, lat], k) => xy.set([lon, lat], 2 * (off[r] + k)));
  });
  return new Uint8Array(buf);
}

/** The merged streams loadPieces makes of those reaches. */
async function streamNet(reaches) {
  const z = gzipSync(streamsPiece(reaches));
  const one = async (path) => (path === 't.streams.binz' ? z.buffer.slice(z.byteOffset, z.byteOffset + z.length) : null);
  return (await loadPieces({ climate: ['t'], hydro: [] }, one, null, { streams: true })).streams;
}

/** The merged rivers loadPieces makes of those reaches (a rivers piece of a hydro tile). */
async function riverNet(reaches) {
  const z = gzipSync(streamsPiece(reaches));
  const one = async (path) => (path === 't.rivers.binz' ? z.buffer.slice(z.byteOffset, z.byteOffset + z.length) : null);
  return (await loadPieces({ climate: [], hydro: ['t'] }, one)).rivers;
}

const at = (s) => [Math.round(s.r * (SN - 1)), Math.round(s.c * (SN - 1))];

test('qMinCms is earth_hydro.q_min_cms: 0.5 m3/s at 45 km, 8 from 180 km', () => {
  assert.equal(Q0_CMS, 0.5);
  assert.equal(STREAM_SNAP_M, 250);
  // Python's values, to the bit
  assert.equal(qMinCms(8), 0.01580246913580247);
  assert.equal(qMinCms(20), 0.09876543209876543);
  assert.equal(qMinCms(45), 0.5);
  assert.equal(qMinCms(100), 2.469135802469136);
  assert.ok(qMinCms(179) < 8);
  assert.equal(qMinCms(180), 8);
  assert.equal(qMinCms(400), 8);
});

test('streamStarts: the start is the head of the first reach that carries min_cms', async () => {
  const net = await streamNet([
    [[[10, 32], [20, 32]], 0.05, 1], // a: too small
    [[[32, 32], [40, 32]], 0.3, 2], // b: the first that carries min_cms
    [[[40, 32], [50, 40]], 1.0, -1], // c: fed by b, so not a start
  ]);
  const starts = streamStarts(BOWL, SU, SV, 50.0, 0.1, net);
  assert.equal(starts.length, 1);
  assert.deepEqual(at(starts[0]), [32, 32]);
  assert.equal(starts[0].cms, Math.fround(0.3));
});

test('streamStarts: a head outside the window is not a start', async () => {
  const net = await streamNet([[[[-10, 32], [20, 32]], 0.5, -1]]);
  assert.deepEqual(streamStarts(BOWL, SU, SV, 50.0, 0.1, net), []);
});

test('streamStarts: a start is moved to the lowest ground within STREAM_SNAP_M', async () => {
  // 50 m a pixel: the snap reaches ceil(250 / 50) = 5 pixels
  const net = await streamNet([
    [[[36, 32], [36, 20]], 0.5, -1], // the bowl's floor is 4 px away: reached
    [[[45, 32], [50, 32]], 0.4, -1], // 13 px away: only as far as 40
    [[[1, 1], [3, 3]], 0.3, -1], // at the edge: the square is kept in the grid, centred at (5, 5)
  ]);
  assert.deepEqual(streamStarts(BOWL, SU, SV, 50.0, 0.1, net).map(at), [[32, 32], [32, 40], [10, 10]]);
  // 251 m a pixel: the snap reaches ceil(250 / 251) = 1 pixel
  assert.deepEqual(streamStarts(BOWL, SU, SV, 251.0, 0.1, net).map(at), [[32, 35], [32, 44], [2, 2]]);
});

test('enteringRivers: a stream that joins a drawn river before it is well inside is still fed in', async () => {
  // It crosses in from the west and joins a drawn river (down -1) 20 px inside, before it is
  // ENTRY_DEPTH_PX in: fed in at its deepest point, then to the valley floor
  const net = await streamNet([[[[-10, 32], [5, 31], [20, 30]], 0.5, -1]]);
  const arriving = enteringRivers(BOWL, SU, SV, 10.0, net, 0.1, true);
  assert.equal(arriving.length, 1);
  assert.equal(arriving[0].cms, Math.fround(0.5));
  assert.equal(arriving[0].q, (arriving[0].cms * SECONDS_PER_YEAR) / 10.0 ** 2);
  assert.deepEqual(at(arriving[0]), [32, 32]);
  assert.deepEqual(streamStarts(BOWL, SU, SV, 50.0, 0.1, net), []); // its head is outside: not a start too
  // A stream that ends right at the edge (less than a pixel inside) is not fed in
  const edge = await streamNet([[[[-10, 32], [0.5, 32]], 0.5, -1]]);
  assert.deepEqual(enteringRivers(BOWL, SU, SV, 10.0, edge, 0.1, true), []);
  // The map's rivers keep today's rule: no feeding at the end
  const big = await streamNet([[[[-10, 32], [5, 31], [20, 30]], 9.0, -1]]);
  assert.deepEqual(enteringRivers(BOWL, SU, SV, 10.0, big), []);
});

test('enteringRivers: fed at its end through two reaches, at the first deepest vertex, with that reach\'s discharge', async () => {
  // Its deepest vertex, 20 px in, ends the first reach and heads the second (a tie: the first
  // found, in the first reach, wins): fed in there with the first reach's discharge
  const net = await streamNet([
    [[[-10, 32], [15, 32], [20, 20]], 0.5, 1],
    [[[20, 20], [8, 10], [3, -5]], 0.8, -1],
  ]);
  const arriving = enteringRivers(BOWL, SU, SV, 10.0, net, 0.1, true);
  assert.equal(arriving.length, 1);
  assert.equal(arriving[0].cms, Math.fround(0.5));
  assert.deepEqual(at(arriving[0]), [32, 32]);
  // Above 0.5 m3/s only the second reach counts, and it starts inside: no stream arrives
  assert.deepEqual(enteringRivers(BOWL, SU, SV, 10.0, net, 0.6, true), []);
  // Neither head is a start: the first is outside, the second is fed by the first
  assert.deepEqual(streamStarts(BOWL, SU, SV, 50.0, 0.1, net), []);
});

test('streamStarts: largest first; a tie keeps the reaches\' order', async () => {
  const net = await streamNet([
    [[[10, 10], [12, 12]], 0.5, -1],
    [[[50, 10], [52, 12]], 2.0, -1],
    [[[10, 50], [12, 52]], 1.0, -1],
    [[[50, 50], [52, 52]], 2.0, -1],
  ]);
  const starts = streamStarts(BOWL, SU, SV, 250.0, 0.1, net);
  assert.deepEqual(starts.map((s) => s.cms), [2.0, 2.0, 1.0, 0.5]);
  assert.deepEqual(starts.slice(0, 2).map(at), [[11, 49], [49, 49]]);
});

test('discharge is compared with min_cms in float32, as NumPy does', async () => {
  // A min_cms a hair above the stored 0.3 (that rounds to it in float32) still keeps the reach
  const m = Math.fround(0.3) + 1e-12;
  assert.equal(streamStarts(BOWL, SU, SV, 50.0, m, await streamNet([[[[32, 32], [40, 32]], 0.3, -1]])).length, 1);
  assert.equal(enteringRivers(BOWL, SU, SV, 10.0, await streamNet([[[[-10, 32], [5, 31], [20, 30]], 0.3, -1]]), m, true).length, 1);
});

// Starts from the rivers set (the map's drawn reaches): a drawn river whose head is in the window is
// drawn from its head, unless a qualifying stream already reaches that head from upstream

test('riverStarts: a drawn river\'s head in the window with no feeder is a start', async () => {
  const rivers = await riverNet([[[[32, 32], [40, 32]], 9.0, -1]]);
  const starts = riverStarts(BOWL, SU, SV, 50.0, 0.1, rivers);
  assert.deepEqual(starts.map(at), [[32, 32]]);
  assert.equal(starts[0].cms, 9.0);
  // q_min 8 (no streams loaded): still a start
  assert.deepEqual(realStarts(BOWL, SU, SV, 50.0, 8.0, rivers).map(at), [[32, 32]]);
});

test('riverStarts: a head fed by a qualifying drawn reach is not a start', async () => {
  const rivers = await riverNet([
    [[[20, 32], [32, 32]], 9.0, 1], // a: a start (no feeder)
    [[[32, 32], [40, 32]], 12.0, -1], // b: fed by a
  ]);
  assert.deepEqual(riverStarts(BOWL, SU, SV, 50.0, 0.1, rivers).map(at), [[32, 25]]);
  // Above a's 9 m3/s, b is where the river first carries min_cms
  const starts = riverStarts(BOWL, SU, SV, 50.0, 10.0, rivers);
  assert.deepEqual(starts.map(at), [[32, 32]]);
  assert.equal(starts[0].cms, 12.0);
});

test('riverStarts: a head where a qualifying stream ends is not a start', async () => {
  const rivers = await riverNet([[[[32, 32], [40, 32]], 9.0, -1]]);
  const streams = await streamNet([[[[20, 20], [32, 32]], 0.5, -1]]); // joins the drawn river at its head
  assert.deepEqual(riverStarts(BOWL, SU, SV, 50.0, 0.1, rivers, streams), []);
  const starts = realStarts(BOWL, SU, SV, 50.0, 0.1, rivers, streams);
  assert.deepEqual(starts.map((s) => [at(s), s.cms]), [[[25, 25], Math.fround(0.5)]]); // the stream's head instead
  // Without the streams (q_min 8, none loaded) the river's head is the start
  assert.deepEqual(realStarts(BOWL, SU, SV, 50.0, 8.0, rivers).map(at), [[32, 32]]);
});

test('riverStarts: a head where a small or offset stream ends is a start', async () => {
  const rivers = await riverNet([[[[32, 32], [40, 32]], 9.0, -1]]);
  const small = await streamNet([[[[20, 20], [32, 32]], 0.05, -1]]); // below min_cms
  assert.deepEqual(riverStarts(BOWL, SU, SV, 50.0, 0.1, rivers, small).map(at), [[32, 32]]);
  assert.deepEqual(realStarts(BOWL, SU, SV, 50.0, 0.1, rivers, small).map(at), [[32, 32]]);
  const near = await streamNet([[[[20, 20], [32.01, 32]], 0.5, -1]]); // ends near the head, not at it: the join is exact
  assert.deepEqual(riverStarts(BOWL, SU, SV, 50.0, 0.1, rivers, near).map(at), [[32, 32]]);
});

test('riverStarts: a head outside the window is not a start', async () => {
  const rivers = await riverNet([[[[-10, 32], [20, 32]], 9.0, -1]]);
  assert.deepEqual(riverStarts(BOWL, SU, SV, 50.0, 0.1, rivers), []);
  assert.deepEqual(realStarts(BOWL, SU, SV, 50.0, 8.0, rivers), []);
});

test('realStarts: largest first; on a tie the stream starts, then the rivers starts by reach', async () => {
  const streams = await streamNet([
    [[[50, 50], [52, 52]], 1.0, -1],
    [[[10, 10], [8, 8]], 2.0, -1],
    [[[40, 40], [42, 42]], 2.0, -1],
  ]);
  const rivers = await riverNet([
    [[[50, 10], [52, 8]], 2.0, -1],
    [[[10, 50], [8, 52]], 9.0, -1],
    [[[20, 10], [18, 8]], 2.0, -1],
  ]);
  const starts = realStarts(BOWL, SU, SV, 250.0, 0.1, rivers, streams);
  assert.deepEqual(starts.map((s) => s.cms), [9.0, 2.0, 2.0, 2.0, 2.0, 1.0]);
  assert.deepEqual(starts.map(at), [[49, 11], [11, 11], [39, 39], [11, 49], [11, 21], [49, 49]]);
});

test('riverStarts: discharge is compared with min_cms in float32', async () => {
  const m = Math.fround(0.3) + 1e-12;
  assert.equal(riverStarts(BOWL, SU, SV, 50.0, m, await riverNet([[[[32, 32], [40, 32]], 0.3, -1]])).length, 1);
});

// A window wide enough for a river to get ENTRY_DEPTH_PX (48) inside: 128 px, the bowl's floor at (64, 64)
const SN2 = 128;
const SU2 = Float64Array.from({ length: SN2 }, (_, i) => SU0 + i * SDU);
const SV2 = Float64Array.from({ length: SN2 }, (_, i) => SV0 + i * SDU);
const BOWL2 = { data: Float32Array.from({ length: SN2 * SN2 }, (_, k) => (Math.floor(k / SN2) - 64) ** 2 + ((k % SN2) - 64) ** 2), ny: SN2, nx: SN2 };

test('enteringRivers: a drawn reach under RIVER_MIN_CMS arrives at q_min (bake feeds the rivers at min(qm, 8))', async () => {
  // Drawn creek a (2 m3/s) enters from the west and feeds drawn river b (9 m3/s) 60 px inside: at q_min
  // 0.5 a arrives, and b's head is no start (a feeds it). At 8 a would not arrive and b would never be traced
  const rivers = await riverNet([
    [[[-10, 64], [60, 64]], 2.0, 1], // a
    [[[60, 64], [110, 64]], 9.0, -1], // b
  ]);
  const qm = 0.5;
  const arriving = enteringRivers(BOWL2, SU2, SV2, 10.0, rivers, Math.min(qm, RIVER_MIN_CMS));
  assert.equal(arriving.length, 1);
  assert.equal(arriving[0].cms, Math.fround(2.0));
  assert.deepEqual([Math.round(arriving[0].r * (SN2 - 1)), Math.round(arriving[0].c * (SN2 - 1))], [64, 64]);
  assert.deepEqual(riverStarts(BOWL2, SU2, SV2, 50.0, qm, rivers), []);
  // At RIVER_MIN_CMS a is not fed in (b begins inside, so it does not arrive either)
  assert.deepEqual(enteringRivers(BOWL2, SU2, SV2, 10.0, rivers), []);
  // Fed-at-end stays off for the rivers set: a small drawn reach that ends 20 px in is not fed in
  const shallow = await riverNet([[[[-10, 64], [20, 64]], 2.0, -1]]);
  assert.deepEqual(enteringRivers(BOWL2, SU2, SV2, 10.0, shallow, qm), []);
});
