import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { bakeCloseup, checkRelief, checkRequest } from '../src/closeupBake/bake.js';
import { piecesFor } from '../src/closeupBake/pieces.js';
import { polarStereographic } from '../src/closeupBake/ice.js';
import { slug } from '../src/closeupBake/slug.js';
import { createHandler } from '../src/closeupBake/worker.js';
import { decodeHeights, decodePlanes, gunzip } from '../src/tilePack.js';
import { loadFixture } from './closeupFixtures.mjs';

// The Task 2 fixture pieces (lakes, rivers and CHELSA climate around 46 N, 8 E), served under the
// tile ids a close-up there asks for, and a ground set and depth set cut in memory in the format
// ground_pieces.cut_ground and depth_pieces.cut_depth write
const fx = loadFixture('sources');
const [LAT, LON, KM] = [46.0, 8.0, 20];
const OPTS = { tilePx: 128 };
// The synthetic CHELSA raster the sources fixture's climate pieces were cut from (closeup_fixtures.write_sources)
const SOURCES_GRID = { west: 7.5, north: 46.5, dLon: 0.02, dLat: 0.02, cols: 50, rows: 50 };
const bytes = (a) => a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength);
const gz = (a) => bytes(gzipSync(a));
const OUT_OF_DATE = 'the close-up data index is out of date: reload the page (if it persists, try again in a few minutes)';

// The numbers of index7.json's ground sets (ground_pieces: CHUNK is larger here, to keep the tests quick)
const SET = { chunk: 256, quant: 0.25, offsetQ: 12000, sea: -32768 };
const TILE_SIDE = 1200; // a GLO-90 tile, with GLO-30's half-pixel offset
// The depth set: a 0.25 degree grid of 64-cell chunks, every chunk cut
const DEPTH = { chunk: 64, rows: 720, cols: 1440, west: -180.0, north: 90.0, step: 0.25, missing: -1, bandRows: 128 };
const DEPTH_PER_ROW = Math.ceil(DEPTH.cols / DEPTH.chunk);
const DEPTH_KEYS = Array.from({ length: Math.ceil(DEPTH.rows / DEPTH.chunk) * DEPTH_PER_ROW }, (_, k) => k);

// Two byte planes (low bytes, then high bytes) of int16 values, gzipped (ground_pieces.pack_ground_chunk)
function planes(values) {
  const n = values.length, raw = new Uint8Array(2 * n);
  for (let i = 0; i < n; i++) {
    raw[i] = values[i] & 0xff;
    raw[n + i] = (values[i] >> 8) & 0xff;
  }
  return gz(raw);
}

// Hills (200 to 1300 m)
const hills = (lon, lat) => 750 + 550 * Math.sin(lon * 40) * Math.cos(lat * 50);

/**
 * The whole fake world a bake reads: index7.json, the sources' pieces, the "90" ground set and the
 * depth set. The ground is land everywhere (hills), or none of it (`sea`), or land 200 m below sea
 * level (`basin`), or land only west of LON (`west`); `landM` gives the land one height. The sea is
 * `depth` metres deep everywhere. Each ground chunk's entry claims `bytesPerChunk` bytes.
 */
function groundServer({
  sea = false, basin = false, west = false, landM = null, depth = -200, bytesPerChunk = 1000, ice = false, hydro = true, km = KM,
  rivers = fx.pieces.rivers, height = null, lakes = true,
} = {}) {
  const ids = piecesFor(LAT, LON, km);
  const served = new Map();
  ids.climate.forEach((id, i) => served.set(`${id}.climate.binz`, gz(i % 2 ? fx.pieces.climate1 : fx.pieces.climate0)));
  const tiles = Object.fromEntries(ids.climate.map((id) => [id, { pieces: ['climate'], ice }]));
  if (hydro) {
    for (const id of ids.hydro) {
      if (lakes) served.set(`${id}.lakes.binz`, gz(fx.pieces.lakes));
      served.set(`${id}.rivers.binz`, gz(rivers));
      tiles[id] = { pieces: [...(tiles[id]?.pieces ?? []), ...(lakes ? ['lakes'] : []), 'rivers'], ice: tiles[id]?.ice ?? false };
    }
  }
  const index = {
    version: 7, tiles, ice: {}, climateGrid: SOURCES_GRID,
    ground: { 30: { folder: 'ground30/', cog: 10, ...SET }, 90: { folder: 'ground90/', cog: 30, ...SET } },
    depth: { index: 'depth/index.json' },
  };
  served.set('index7.json', new TextEncoder().encode(JSON.stringify(index)).buffer);
  const depthIndex = { ...DEPTH, bands: [0, 1, 2, 3, 4, 5], chunks: DEPTH_KEYS, bytes: DEPTH_KEYS.map(() => 1000) };
  served.set('depth/index.json', new TextEncoder().encode(JSON.stringify(depthIndex)).buffer);

  const isLand = (lon) => !sea && (!west || lon < LON);
  const heightAt = (lon, lat) => (height ? height(lon, lat) : basin ? -200 : landM ?? hills(lon, lat));
  const perRow = Math.ceil(TILE_SIDE / SET.chunk);
  const geometry = (name) => {
    const m = /_([NS])(\d+)_00_([EW])(\d+)_00_/.exec(name);
    const la = (m[1] === 'N' ? 1 : -1) * Number(m[2]), lo = (m[3] === 'E' ? 1 : -1) * Number(m[4]);
    return [1 / TILE_SIDE, 0, lo - 0.5 / TILE_SIDE, 0, -1 / TILE_SIDE, la + 1 + 0.5 / TILE_SIDE];
  };
  const entry = (name) => {
    const [a, , c] = geometry(name);
    const chunks = [];
    for (let cr = 0; cr < perRow; cr++) {
      for (let cc = 0; cc < perRow; cc++) if (isLand(c + (cc * SET.chunk + 0.5) * a)) chunks.push(cr * perRow + cc);
    }
    return { shape: [TILE_SIDE, TILE_SIDE], transform: geometry(name), chunks, bytes: chunks.map(() => bytesPerChunk) };
  };
  const chunkOf = (name, cr, cc) => {
    const [a, , c, , e, f] = geometry(name);
    const h = Math.min(SET.chunk, TILE_SIDE - cr * SET.chunk), w = Math.min(SET.chunk, TILE_SIDE - cc * SET.chunk);
    const values = new Int16Array(h * w);
    for (let y = 0; y < h; y++) {
      const lat = f + (cr * SET.chunk + y + 0.5) * e;
      for (let x = 0; x < w; x++) {
        const lon = c + (cc * SET.chunk + x + 0.5) * a;
        values[y * w + x] = isLand(lon) ? Math.round(heightAt(lon, lat) / SET.quant) - SET.offsetQ : SET.sea;
      }
    }
    return planes(values);
  };
  const depthChunk = (cr, cc) => {
    const h = Math.min(DEPTH.chunk, DEPTH.rows - cr * DEPTH.chunk), w = Math.min(DEPTH.chunk, DEPTH.cols - cc * DEPTH.chunk);
    return planes(new Int16Array(h * w).fill(depth));
  };
  return async (path) => {
    if (served.has(path)) return served.get(path);
    let m = /^ground(30|90)\/\.entries\/(.+)\.json$/.exec(path);
    if (m) {
      served.set(path, new TextEncoder().encode(JSON.stringify(entry(m[2]))).buffer);
      return served.get(path);
    }
    m = /^ground(30|90)\/(.+)\/(\d+)_(\d+)\.binz$/.exec(path);
    if (m) {
      served.set(path, chunkOf(m[2], Number(m[3]), Number(m[4])));
      return served.get(path);
    }
    m = /^depth\/(\d+)_(\d+)\.binz$/.exec(path);
    if (m) return depthChunk(Number(m[1]), Number(m[2]));
    return null;
  };
}

/** A getPiece serving `plain`, with index7.json changed by `change`. */
const withIndex = (plain, change) => async (path) => {
  if (path !== 'index7.json') return plain(path);
  const index = JSON.parse(new TextDecoder().decode(await plain(path)));
  return new TextEncoder().encode(JSON.stringify(change(index))).buffer;
};

const heightsOf = async (out) => {
  const { heightOffset, heightStep } = out.meta.packed;
  return decodeHeights(await gunzip(out.files['height.u16z']), out.meta.size, heightOffset, heightStep);
};

test('slug: NFKD, ASCII only, underscores, 40 characters', () => {
  assert.equal(slug('Zürich'), 'zurich');
  assert.equal(slug('東京'), '');
  assert.equal(slug('Lake Como!'), 'lake_como');
  assert.equal(slug('  --Mt. St. Helens--  '), 'mt_st_helens');
  assert.equal(slug('x'.repeat(50)).length, 40);
});

test('checkRequest gives the id and title, and refuses with Python\'s messages', () => {
  assert.deepEqual(checkRequest({ name: ' Lake Como! ', lat: 46, lon: 9.3, km: 45 }), { id: 'earth_closeup_local_lake_como', title: 'Lake Como!' });
  assert.equal(checkRequest({ name: 'a'.repeat(70), lat: 0, lon: 0, km: 8 }).title.length, 60);
  assert.throws(() => checkRequest({ name: '東京', lat: 35, lon: 139, km: 45 }), /needs a name with letters or digits/);
  assert.throws(() => checkRequest({ name: 'x', lat: 85.5, lon: 0, km: 45 }), /close-ups stop at 85°/);
  assert.throws(() => checkRequest({ name: 'x', lat: 86, lon: 0, km: 45 }), /^Error: close-ups stop at 85°$/);
  assert.throws(() => checkRequest({ name: 'x', lat: -89, lon: 0, km: 45 }), /close-ups stop at 85°/);
  assert.throws(() => checkRequest({ name: 'x', lat: 0, lon: NaN, km: 45 }), /not a place on the map/);
  assert.throws(() => checkRequest({ name: 'x', lat: 0, lon: 0, km: 7 }), /a close-up shows between 8 and 400 km/);
  assert.throws(() => checkRequest({ name: 'x', lat: 0, lon: 0, km: 401 }), /between 8 and 400 km/);
});

test('checkRequest refuses the edge of the map, and takes the 180 degree line', () => {
  assert.throws(() => checkRequest({ name: 'x', lat: 84.9, lon: 0, km: 45 }), /this close to the edge of the map can't be made yet/);
  assert.throws(() => checkRequest({ name: 'x', lat: -84.9, lon: 0, km: 45 }), /edge of the map/);
  for (const lon of [179.5, -180, 178.3]) assert.doesNotThrow(() => checkRequest({ name: 'x', lat: 0, lon, km: 45 }));
  assert.doesNotThrow(() => checkRequest({ name: 'x', lat: 0, lon: 170, km: 45 }));
});

test('bakeCloseup bakes the six files, and the heights decode', async () => {
  const steps = [];
  const out = await bakeCloseup({ name: 'Test Hills', lat: LAT, lon: LON, km: KM, redRock: 0.5 }, {
    getPiece: groundServer(), onProgress: (step, fraction) => steps.push([step, fraction]),
  }, OPTS);
  assert.equal(out.id, 'earth_closeup_local_test_hills');
  assert.deepEqual(Object.keys(out.files).sort(), ['climate.u8z', 'height.u16z', 'json', 'lakes.json', 'masks.u8z', 'rivers.json'].sort());
  for (const f of Object.values(out.files)) assert.ok(f instanceof Uint8Array && f.length > 0);

  const meta = JSON.parse(new TextDecoder().decode(out.files.json));
  assert.deepEqual(meta, JSON.parse(JSON.stringify(out.meta)));
  assert.ok(meta.closeup && meta.packed && meta.landmarks);
  assert.deepEqual(Object.keys(meta), [
    'id', 'title', 'subtitle', 'size', 'climateSize', 'lakeGridSize', 'resolution', 'biome', 'worldSpan', 'minElev', 'maxElev',
    'seaLevel', 'hasClimate', 'climateVersion', 'hasRock', 'packed', 'tempRange', 'precipRange', 'riverCount', 'lakeCount',
    'closeup', 'landmarks',
  ]);
  assert.equal(meta.title, 'Earth close-up · Test Hills');
  assert.equal(meta.subtitle, '46.00°N 8.00°E · 20 km across, 157 m/px, heights x1.5');
  assert.deepEqual([meta.size, meta.climateSize, meta.worldSpan, meta.seaLevel], [128, 512, 4800, 0]);
  assert.deepEqual(Object.keys(meta.closeup), ['name', 'latDeg', 'lonDeg', 'km', 'realMetresPerUnit', 'seaMetresPerUnit', 'redRock']);
  assert.deepEqual([meta.closeup.name, meta.closeup.latDeg, meta.closeup.km, meta.closeup.redRock], ['Test Hills', LAT, KM, 0.5]);
  assert.equal(meta.closeup.realMetresPerUnit, Math.round((KM * 1000 / 4800 / 1.5) * 1000) / 1000);
  assert.equal(meta.riverCount, JSON.parse(new TextDecoder().decode(out.files['rivers.json'])).length);
  assert.equal(meta.lakeCount, JSON.parse(new TextDecoder().decode(out.files['lakes.json'])).length);

  const heights = await heightsOf(out);
  const [lo, hi] = [Math.min(...heights), Math.max(...heights)];
  assert.ok(Math.abs(lo - meta.minElev) <= 0.05 && Math.abs(hi - meta.maxElev) <= 0.05, `${lo}..${hi} vs ${meta.minElev}..${meta.maxElev}`);
  assert.ok(hi - lo > 50, 'hills, not a plain');
  assert.equal(decodePlanes(await gunzip(out.files['masks.u8z']), 128, 4).length, 128 * 128 * 4);
  assert.equal(decodePlanes(await gunzip(out.files['climate.u8z']), 512, 4).length, 512 * 512 * 4);

  assert.deepEqual(steps.map(([s]) => s), ['pieces', 'elevation', 'climate', 'lakes', 'rivers', 'finishing', 'packing', 'done']);
  assert.ok(steps.every(([, p], i) => p >= 0 && p <= 1 && (i === 0 || p > steps[i - 1][1])), 'fractions only rise');
});

test('Earth invents no springs: with no streams listed and no drawn river beginning in the window, a bake has no spring rivers', async () => {
  const asked = [];
  const plain = groundServer({ rivers: riversPiece([]) });
  const spy = async (path) => { asked.push(path); return plain(path); };
  const out = await bakeCloseup({ name: 'No Springs', lat: LAT, lon: LON, km: KM }, { getPiece: spy }, OPTS);
  const rivers = JSON.parse(new TextDecoder().decode(out.files['rivers.json']));
  assert.deepEqual(rivers.filter((r) => r.source === 'spring'), []);
  assert.deepEqual(asked.filter((p) => p.includes('streams')), []); // none are listed
});

test('a bake reads the streams of the window\'s tiles when they are listed', async () => {
  // The fixture's rivers stand in for streams (the same format): asked for, from the climate tiles only
  const ids = piecesFor(LAT, LON, KM);
  const plain = groundServer();
  const asked = [];
  const spy = async (path) => {
    asked.push(path);
    return path.endsWith('.streams.binz') ? plain(path.replace('.streams.', '.rivers.')) : plain(path);
  };
  const listed = withIndex(spy, (index) => {
    for (const id of ids.climate) index.tiles[id].pieces.push('streams');
    return index;
  });
  await bakeCloseup({ name: 'Streams', lat: LAT, lon: LON, km: KM }, { getPiece: listed }, OPTS);
  assert.deepEqual(asked.filter((p) => p.includes('streams')).sort(), ids.climate.map((id) => `${id}.streams.binz`).sort());
});

/** A rivers piece (closeup_pieces.py's format) of reaches given as (lon/lat vertices, q, index of the next reach or -1). */
function riversPiece(reaches) {
  const nPts = reaches.reduce((a, [p]) => a + p.length, 0);
  const n = reaches.length;
  const buf = new ArrayBuffer(12 + 4 * (n + n + (n + 1) + 4 * n + n + 2 * nPts));
  new Uint32Array(buf, 0, 3).set([0x56524754, n, nPts]);
  let pos = 12;
  const take = (Type, len) => { const a = new Type(buf, pos, len); pos += 4 * len; return a; };
  const [id, down, off, bbox, q, xy] = [take(Int32Array, n), take(Int32Array, n), take(Int32Array, n + 1), take(Float32Array, 4 * n), take(Float32Array, n), take(Float32Array, 2 * nPts)];
  reaches.forEach(([ll, qq, d], r) => {
    id[r] = r;
    down[r] = d;
    q[r] = qq;
    off[r + 1] = off[r] + ll.length;
    bbox.set([Math.min(...ll.map((a) => a[0])), Math.min(...ll.map((a) => a[1])), Math.max(...ll.map((a) => a[0])), Math.max(...ll.map((a) => a[1]))], 4 * r);
    ll.forEach(([lon, lat], k) => xy.set([lon, lat], 2 * (off[r] + k)));
  });
  return new Uint8Array(buf);
}

test('from 180 km (q_min 8, no streams) a drawn river that begins in the window is drawn from its head', async () => {
  // One drawn river, its head south-west of the pin (clear of the fixture's lake), running east out of the window
  const head = [LON - 0.6, LAT - 0.4];
  const rivers = riversPiece([[[head, [LON + 0.4, LAT - 0.02], [LON + 2.0, LAT - 0.05]], 20.0, -1]]);
  const asked = [];
  const plain = groundServer({ km: 180, rivers });
  const spy = async (path) => { asked.push(path); return plain(path); };
  const out = await bakeCloseup({ name: 'River Head', lat: LAT, lon: LON, km: 180 }, { getPiece: spy }, OPTS);
  const traced = JSON.parse(new TextDecoder().decode(out.files['rivers.json']));
  assert.deepEqual(asked.filter((p) => p.includes('streams')), []); // q_min is 8: the streams are not needed
  assert.equal(traced.filter((r) => r.source === 'spring').length, 1);
});

test('a big river that meets a bar soon after it comes in goes on through the window', async () => {
  // A canyon along LAT from the east edge to the west one, falling west, with a bar across it past where the river is fed in
  const halfLon = (KM / 2) / (111.32 * Math.cos((LAT * Math.PI) / 180));
  const bar = LON + halfLon * (1 - 2 * (90 / 128)); // the river is fed in up to 48 + 28 px in
  const height = (lon, lat) => 500 + 200 * (lon - LON) + 60000 * Math.max(0, Math.abs(lat - LAT) - 0.004) + (Math.abs(lon - bar) < 0.004 ? 90 : 0);
  const rivers = riversPiece([[Array.from({ length: 121 }, (_, i) => [LON + 0.6 - i * 0.01, LAT]), 500.0, -1]]);
  const out = await bakeCloseup({ name: 'Bar', lat: LAT, lon: LON, km: KM }, { getPiece: groundServer({ rivers, height, lakes: false }) }, OPTS);
  const main = JSON.parse(new TextDecoder().decode(out.files['rivers.json'])).filter((r) => r.source === 'inflow' || r.points[0][0] > 0);
  assert.ok(main.length >= 1);
  assert.ok(main.some((r) => r.points.at(-1)[0] < -2300), JSON.stringify(main.map((r) => [r.source, r.points[0], r.points.at(-1)])));
});

test('the solver is given the dam about the rivers and the streams that come in, as long as the ground asks', async () => {
  const line = (a, b, q) => [Array.from({ length: 121 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / 120, a[1] + ((b[1] - a[1]) * i) / 120]), q, -1];
  const rivers = riversPiece([line([LON - 0.6, LAT], [LON + 0.6, LAT], 500.0)]); // through the middle, west to east
  const streams = riversPiece([line([LON, LAT + 0.6], [LON, LAT], 1.0)]); // in from the north
  const plain = groundServer({ rivers, landM: 500, lakes: false });
  const server = withIndex(async (path) => (path.endsWith('.streams.binz') ? gz(streams) : plain(path)), (index) => {
    for (const id of piecesFor(LAT, LON, KM).climate) index.tiles[id].pieces.push('streams');
    return index;
  });
  let given = null;
  const solve = (asked) => { given = asked; throw new Error('solved'); };
  await assert.rejects(bakeCloseup({ name: 'Dam', lat: LAT, lon: LON, km: KM }, { getPiece: server }, { tilePx: 1024, solve }), /solved/);
  assert.equal(given.inflowPoints.length, 2);
  const west = given.dam.filter(([, c]) => c === 0).map(([r]) => r), north = given.dam.filter(([r]) => r === 0).map(([, c]) => c);
  // 4.2 km is 215 px here: from the crossing (row 511.5) or the feed, up to 28 px off it
  assert.ok(west[0] >= 511 - 28 - 215 && west[0] <= 511 - 28 - 192, String(west[0]));
  assert.ok(Math.abs(north.at(-1) - north[0] - 2 * 215) <= 60, String([north[0], north.at(-1)]));
  assert.deepEqual(given.dam.filter(([, c]) => c === 1023), []); // the way out stays open
});

test('open sea: no rivers, no lakes, a flat sea', async () => {
  const out = await bakeCloseup({ name: 'Open Sea', lat: LAT, lon: LON, km: KM }, { getPiece: groundServer({ sea: true, hydro: false }) }, OPTS);
  assert.equal(out.meta.riverCount, 0);
  assert.equal(out.meta.lakeCount, 0);
  const heights = await heightsOf(out);
  const { heightStep } = out.meta.packed;
  assert.ok(Math.max(...heights) - Math.min(...heights) <= 2 * heightStep + 1e-9, `sea spans ${Math.min(...heights)}..${Math.max(...heights)}`);
  assert.ok(Math.max(...heights) < 0);
});

test('ground below sea level that the ground set calls land is land at its true height, not sea', async () => {
  const out = await bakeCloseup(
    { name: 'Dry Basin', lat: LAT, lon: LON, km: KM }, { getPiece: groundServer({ basin: true, hydro: false }) }, OPTS,
  );
  const heights = await heightsOf(out);
  const want = (-200 * 1.5) / ((KM * 1000) / 4800); // -200 m to scale, not a sea bed at half depth
  assert.ok(heights.every((h) => Math.abs(h - want) < 0.5), `ground at ${Math.min(...heights)}..${Math.max(...heights)}, want ${want}`);
  const masks = decodePlanes(await gunzip(out.files['masks.u8z']), 128, 4);
  for (let i = 1; i < masks.length; i += 4) assert.equal(masks[i], 32, 'the lake mask marks it not sea (INLAND_MASK)');
});

test('the sea keeps its whole depth at half scale', async () => {
  // The ground set: land on the west half, sea on the east; the depth set: -2000 m everywhere
  const out = await bakeCloseup({ name: 'Deep', lat: LAT, lon: LON, km: KM }, { getPiece: groundServer({ west: true, depth: -2000 }) }, OPTS);
  const h = await heightsOf(out);
  const unitsPerM = 1.5 / ((KM * 1000) / 4800);
  assert.ok(Math.abs(Math.min(...h) - -2000 * unitsPerM * 0.5) < 2.0, `the sea floor at ${Math.min(...h)}`); // refinement and relaxation move it a little
  assert.ok(Math.max(...h) > 0, 'and land on the west');
  assert.equal(out.meta.closeup.seaMetresPerUnit, Math.round((2 / unitsPerM) * 1000) / 1000);
});

test('relief past the height file is refused before any file is made', async () => {
  // Depth -11000 m beside land at 6000 m in an 8 km window
  const steps = [];
  await assert.rejects(
    bakeCloseup({ name: 'Cliff', lat: LAT, lon: LON, km: 8 }, {
      getPiece: groundServer({ west: true, landM: 6000, depth: -11000, km: 8 }), onProgress: (step) => steps.push(step),
    }, OPTS),
    /^Error: the sea here is too deep for a close-up this small: try a larger one$/,
  );
  assert.ok(!steps.includes('packing'), steps.join(', '));
});

test('checkRelief says which: deep sea, or ground', () => {
  const carved = { data: new Float32Array([-1500, 600]), ny: 1, nx: 2 };
  assert.throws(() => checkRelief(carved, { data: new Uint8Array([0, 1]), ny: 1, nx: 2 }),
    /^Error: the sea here is too deep for a close-up this small: try a larger one$/);
  assert.throws(() => checkRelief(carved, { data: new Uint8Array([1, 0]), ny: 1, nx: 2 }),
    /^Error: relief too great for the packed heights$/);
  assert.equal(checkRelief({ data: new Float32Array([-3.5, 600]), ny: 1, nx: 2 }, { data: new Uint8Array([0, 1]), ny: 1, nx: 2 }).heightOffset, -12);
});

test('a window over the download limit is refused before any chunk is fetched', async () => {
  const asked = [];
  const big = groundServer({ bytesPerChunk: 2e6, km: 100 }); // entries claim 2 MB a chunk
  const getPiece = async (p) => { asked.push(p); return big(p); };
  await assert.rejects(
    bakeCloseup({ name: 'Big', lat: LAT, lon: LON, km: 100 }, { getPiece }, OPTS),
    /^Error: there is too much ground data to fetch for a close-up this big \(\d+\.\d MB, over 25 MB\): try a smaller one$/,
  );
  assert.ok(asked.some((p) => p.startsWith('ground90/.entries/')), 'the entries are read');
  const chunks = asked.filter((p) => /^ground(30|90)\/[^.][^/]*\/\d+_\d+\.binz$/.test(p) || /^depth\/\d+_\d+\.binz$/.test(p));
  assert.deepEqual(chunks, []);
});

test('an index of version 6 is refused', async () => {
  const v6 = withIndex(groundServer(), (index) => ({ ...index, version: 6 }));
  await assert.rejects(bakeCloseup({ name: 'Old', lat: LAT, lon: LON, km: KM }, { getPiece: v6 }, OPTS), { message: OUT_OF_DATE });
});

test('an index without the ground or the depth is refused', async () => {
  for (const drop of ['ground', 'depth']) {
    const old = withIndex(groundServer(), (index) => ({ ...index, [drop]: undefined }));
    await assert.rejects(bakeCloseup({ name: 'Old', lat: LAT, lon: LON, km: KM }, { getPiece: old }, OPTS), { message: OUT_OF_DATE }, drop);
  }
});

test('an index7 ground set without cog is refused', async () => {
  const old = withIndex(groundServer(), (index) => ({
    ...index, ground: { 30: { ...index.ground[30], cog: undefined }, 90: { ...index.ground[90], cog: undefined } },
  }));
  await assert.rejects(bakeCloseup({ name: 'Old', lat: LAT, lon: LON, km: KM }, { getPiece: old }, OPTS), /cog/);
});

/** A synthetic BedMachine region over the test window: north polar stereographic, 2 km cells, one
 * chunk, grounded ice with a 3000 m surface everywhere. */
async function iceRegion() {
  const proj = { lat0: 90, latTs: 70, lon0: -45 };
  const p = polarStereographic(proj);
  const xy = [[LON - 1, LAT - 1], [LON + 1, LAT - 1], [LON - 1, LAT + 1], [LON + 1, LAT + 1]].map(([lo, la]) => p.forward(lo, la));
  const dx = 2000, x0 = Math.min(...xy.map(([x]) => x)) - 10 * dx, y0 = Math.max(...xy.map(([, y]) => y)) + 10 * dx;
  const cols = Math.ceil((Math.max(...xy.map(([x]) => x)) + 10 * dx - x0) / dx), rows = Math.ceil((y0 - Math.min(...xy.map(([, y]) => y)) + 10 * dx) / dx);
  const n = rows * cols, raw = new Uint8Array(5 * n);
  raw.fill(2, 0, n); // grounded ice
  const half = 0x69dc; // 3000 as an IEEE half
  raw.fill(half & 0xff, n, 2 * n); raw.fill(half >> 8, 2 * n, 3 * n);
  raw.fill(half & 0xff, 3 * n, 4 * n); raw.fill(half >> 8, 4 * n, 5 * n);
  const gz = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const region = { path: 'ice/test', proj, x0, y0, dx, dy: -dx, rows, cols, chunk: Math.max(rows, cols), chunks: [0] };
  return { region, gz };
}

test('a window on the ice reads its chunks: the ground is the ice surface, and the climate says ice', async () => {
  const { region, gz } = await iceRegion();
  const plain = withIndex(groundServer({ ice: true }), (index) => ({ ...index, ice: { test: region } }));
  const fetched = [];
  const getPiece = async (path) => {
    if (path.startsWith('ice/')) fetched.push(path);
    return path === 'ice/test/0_0.icez' ? gz : plain(path);
  };
  const out = await bakeCloseup({ name: 'Ice', lat: LAT, lon: LON, km: KM }, { getPiece }, OPTS);
  assert.deepEqual(fetched, ['ice/test/0_0.icez']);
  const heights = await heightsOf(out);
  const want = 3000 * 1.5 / ((KM * 1000) / 4800); // the ice surface in world units
  const onIce = heights.filter((h) => Math.abs(h - want) < 1).length / heights.length;
  assert.ok(onIce > 0.75 && Math.max(...heights) < want + 1, `${onIce} of the ground at the ice surface ${want}`); // the rest carved by rivers
  const clim = decodePlanes(await gunzip(out.files['climate.u8z']), 512, 4);
  for (let i = 3; i < clim.length; i += 4) assert.equal(clim[i], 0, 'alpha 0: all ice'); // 254 - 254 * 1
});

test('ice land over sea in the ground set is land; BedMachine ocean over land in it is sea', async () => {
  const { region, gz } = await iceRegion();
  // Grounded ice over a ground set that is all sea: land, at the ice surface
  const onSea = withIndex(groundServer({ sea: true, ice: true, hydro: false }), (index) => ({ ...index, ice: { test: region } }));
  const iced = await bakeCloseup({ name: 'Ice', lat: LAT, lon: LON, km: KM }, { getPiece: async (p) => (p === 'ice/test/0_0.icez' ? gz : onSea(p)) }, OPTS);
  assert.ok(Math.min(...(await heightsOf(iced))) > 0, 'all land');
  // BedMachine ocean (mask 0) over the ground set's land: sea at the bed's depth (at most -OCEAN_MIN_DEPTH_M), not land
  const raw = await gunzip(gz);
  const n = raw.length / 5;
  raw.fill(0, 0, n);
  const ocean = bytes(gzipSync(raw));
  const onLand = withIndex(groundServer({ basin: true, ice: true, hydro: false }), (index) => ({ ...index, ice: { test: region } }));
  const sunk = await bakeCloseup({ name: 'Ice', lat: LAT, lon: LON, km: KM }, { getPiece: async (p) => (p === 'ice/test/0_0.icez' ? ocean : onLand(p)) }, OPTS);
  const masks = decodePlanes(await gunzip(sunk.files['masks.u8z']), 128, 4);
  for (let i = 1; i < masks.length; i += 4) assert.equal(masks[i], 0, 'not marked inland: the ocean overrules the ground set');
});

test('tiles marked for ice that no grid reaches bake as without ice, fetching no chunk', async () => {
  const { region } = await iceRegion();
  const far = { ...region, x0: region.x0 + 5e6 };
  const plain = withIndex(groundServer({ ice: true }), (index) => ({ ...index, ice: { test: far } }));
  const asked = [];
  const getPiece = async (path) => {
    asked.push(path);
    return plain(path);
  };
  const withIce = await bakeCloseup({ name: 'Ice', lat: LAT, lon: LON, km: KM }, { getPiece }, OPTS);
  const without = await bakeCloseup({ name: 'Ice', lat: LAT, lon: LON, km: KM }, { getPiece: groundServer() }, OPTS);
  assert.ok(!asked.some((p) => p.startsWith('ice/')));
  for (const k of Object.keys(without.files)) assert.deepEqual(withIce.files[k], without.files[k], k);
});

test('an index of another version (no climate grid) is refused', async () => {
  const v4 = withIndex(groundServer(), (index) => ({ ...index, version: 4, climateGrid: undefined }));
  await assert.rejects(bakeCloseup({ name: 'Old', lat: LAT, lon: LON, km: KM }, { getPiece: v4 }, OPTS), { message: OUT_OF_DATE });
});

test('an index that marks ice but holds no ice data is refused', async () => {
  const noIce = withIndex(groundServer({ ice: true }), (index) => ({ ...index, ice: undefined }));
  await assert.rejects(
    bakeCloseup({ name: 'Ice', lat: LAT, lon: LON, km: KM }, { getPiece: noIce }, OPTS),
    { message: 'the close-up data index has no ice sheet data' },
  );
});

test('the bake keeps at most 16 piece fetches in flight', async () => {
  const plain = groundServer({ km: 100 });
  let inFlight = 0, most = 0, calls = 0;
  const getPiece = async (path) => {
    calls++;
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 2));
    inFlight--;
    return plain(path);
  };
  await bakeCloseup({ name: 'Busy', lat: LAT, lon: LON, km: 100 }, { getPiece }, OPTS);
  assert.ok(calls > 16, `${calls} fetches: too few to test the cap`);
  assert.equal(most, 16);
});

test('cancelling mid-bake rejects with an AbortError and goes quiet', async () => {
  const ctl = new AbortController();
  const steps = [];
  await assert.rejects(
    bakeCloseup({ name: 'Cancel', lat: LAT, lon: LON, km: KM }, {
      getPiece: groundServer(), signal: ctl.signal,
      onProgress: (step) => { steps.push(step); if (step === 'lakes') ctl.abort(); },
    }, OPTS),
    (err) => err.name === 'AbortError',
  );
  assert.deepEqual(steps, ['pieces', 'elevation', 'climate', 'lakes']);
});

test('a ground chunk that cannot be fetched is a fetch failure', async () => {
  const plain = groundServer();
  const down = async (path) => (/^ground90\/[^.].*\.binz$/.test(path) ? null : plain(path));
  await assert.rejects(
    bakeCloseup({ name: 'Down', lat: LAT, lon: LON, km: KM }, { getPiece: down }, OPTS),
    /the ground data for this place could not be fetched/,
  );
});

test('the worker handler posts progress, then done with transferable buffers; cancel and errors', async () => {
  const posted = [];
  const handle = createHandler((m, transfer) => posted.push([m, transfer]), { getPiece: groundServer(), opts: OPTS });
  await handle({ type: 'bake', req: { name: 'Worker', lat: LAT, lon: LON, km: KM } });
  assert.ok(posted.slice(0, -1).every(([m]) => m.type === 'progress' && typeof m.step === 'string'));
  const [done, transfer] = posted.at(-1);
  assert.equal(done.type, 'done');
  assert.equal(done.id, 'earth_closeup_local_worker');
  assert.equal(transfer.length, 6);
  assert.ok(transfer.every((b) => b instanceof ArrayBuffer));

  posted.length = 0;
  await handle({ type: 'bake', req: { name: '', lat: LAT, lon: LON, km: KM } });
  assert.deepEqual(posted.map(([m]) => m), [{ type: 'error', message: 'the close-up needs a name with letters or digits in it', cancelled: false }]);

  posted.length = 0;
  const running = handle({ type: 'bake', req: { name: 'Stopped', lat: LAT, lon: LON, km: KM } });
  await handle({ type: 'cancel' });
  await running;
  assert.equal(posted.at(-1)[0].type, 'error');
  assert.equal(posted.at(-1)[0].cancelled, true);
});
