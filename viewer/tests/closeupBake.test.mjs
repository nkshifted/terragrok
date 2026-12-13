import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import { bakeCloseup, checkRequest } from '../src/closeupBake/bake.js';
import { piecesFor } from '../src/closeupBake/pieces.js';
import { polarStereographic } from '../src/closeupBake/ice.js';
import { slug } from '../src/closeupBake/slug.js';
import { createHandler } from '../src/closeupBake/worker.js';
import { decodeHeights, decodePlanes, gunzip } from '../src/tilePack.js';
import { loadFixture } from './closeupFixtures.mjs';

// The Task 2 fixture pieces (lakes, rivers and CHELSA climate around 46 N, 8 E), served under the
// tile ids a close-up there asks for, and synthetic Terrarium tiles
const fx = loadFixture('sources');
const [LAT, LON, KM] = [46.0, 8.0, 20];
const OPTS = { tilePx: 128 };
// The synthetic CHELSA raster the sources fixture's climate pieces were cut from (closeup_fixtures.write_sources)
const SOURCES_GRID = { west: 7.5, north: 46.5, dLon: 0.02, dLat: 0.02, cols: 50, rows: 50 };
const bytes = (a) => a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength);
const gz = (a) => bytes(gzipSync(a));

// earth_ocean's dry-basin field (closeup_pieces.pack_dry): its cells over a lat/lon box at full
// weight, or none
const DRY_SIZE = 16384;
function dryPiece(box = null) {
  const cells = [];
  if (box) {
    const merc = (lat, lon) => [((lon + 180) / 360) * DRY_SIZE, (0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)) * DRY_SIZE];
    const [c0, r1] = merc(box.south, box.west), [c1, r0] = merc(box.north, box.east);
    for (let r = Math.floor(r0); r <= Math.ceil(r1); r++) for (let c = Math.floor(c0); c <= Math.ceil(c1); c++) cells.push([r, c]);
  }
  const raw = new Uint8Array(4 + 5 * cells.length);
  const view = new DataView(raw.buffer);
  view.setUint32(0, cells.length, true);
  cells.forEach(([r, c], i) => {
    view.setUint16(4 + 2 * i, r, true);
    view.setUint16(4 + 2 * cells.length + 2 * i, c, true);
    raw[4 + 4 * cells.length + i] = 255;
  });
  return gz(raw);
}

function piecesServer({ ice = false, hydro = true, km = KM, dry = null } = {}) {
  const ids = piecesFor(LAT, LON, km);
  const served = new Map();
  ids.climate.forEach((id, i) => served.set(`${id}.climate.binz`, gz(i % 2 ? fx.pieces.climate1 : fx.pieces.climate0)));
  const tiles = Object.fromEntries(ids.climate.map((id) => [id, { pieces: ['climate'], ice }]));
  if (hydro) {
    for (const id of ids.hydro) {
      served.set(`${id}.lakes.binz`, gz(fx.pieces.lakes));
      served.set(`${id}.rivers.binz`, gz(fx.pieces.rivers));
      tiles[id] = { pieces: [...(tiles[id]?.pieces ?? []), 'lakes', 'rivers'], ice: tiles[id]?.ice ?? false };
    }
  }
  served.set('dry.binz', dryPiece(dry));
  const index = { version: 6, tiles, climateGrid: SOURCES_GRID, defects: [], dry: { piece: 'dry.binz', size: DRY_SIZE, version: 6 } };
  served.set('index.json', new TextEncoder().encode(JSON.stringify(index)).buffer);
  return async (path) => served.get(path) ?? null;
}

// Hills (200 to 1300 m) at zoom 7 and over; a sheet of sea when `sea`
const TILE = 256;
const terrain = ({ sea = false } = {}) => async (z, x, y) => {
  const out = new Float32Array(TILE * TILE);
  for (let j = 0; j < TILE; j++) {
    for (let i = 0; i < TILE; i++) {
      const gx = (x * TILE + i) / 2 ** (z - 7), gy = (y * TILE + j) / 2 ** (z - 7);
      out[j * TILE + i] = sea ? -200 : 750 + 550 * Math.sin(gx / 9) * Math.cos(gy / 7);
    }
  }
  return out;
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
  assert.throws(() => checkRequest({ name: 'x', lat: 85.5, lon: 0, km: 45 }), /that is not a place on the map/);
  assert.throws(() => checkRequest({ name: 'x', lat: 0, lon: NaN, km: 45 }), /not a place on the map/);
  assert.throws(() => checkRequest({ name: 'x', lat: 0, lon: 0, km: 7 }), /a close-up shows between 8 and 400 km/);
  assert.throws(() => checkRequest({ name: 'x', lat: 0, lon: 0, km: 401 }), /between 8 and 400 km/);
});

test('checkRequest refuses the edge of the map, and takes the dateline strip (its size is checked against the index)', () => {
  assert.throws(() => checkRequest({ name: 'x', lat: 84.9, lon: 0, km: 45 }), /this close to the edge of the map can't be made yet/);
  assert.throws(() => checkRequest({ name: 'x', lat: -84.9, lon: 0, km: 45 }), /edge of the map/);
  for (const lon of [179.5, -180, 178.3]) assert.doesNotThrow(() => checkRequest({ name: 'x', lat: 0, lon, km: 45 }));
  assert.doesNotThrow(() => checkRequest({ name: 'x', lat: 0, lon: 170, km: 45 }));
});

test('bakeCloseup bakes the six files, and the heights decode', async () => {
  const steps = [];
  const out = await bakeCloseup({ name: 'Test Hills', lat: LAT, lon: LON, km: KM, redRock: 0.5 }, {
    getTile: terrain(), getPiece: piecesServer(), onProgress: (step, fraction) => steps.push([step, fraction]),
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
  assert.deepEqual(Object.keys(meta.closeup), ['name', 'latDeg', 'lonDeg', 'km', 'realMetresPerUnit', 'redRock']);
  assert.deepEqual([meta.closeup.name, meta.closeup.latDeg, meta.closeup.km, meta.closeup.redRock], ['Test Hills', LAT, KM, 0.5]);
  assert.equal(meta.closeup.realMetresPerUnit, Math.round((KM * 1000 / 4800 / 1.5) * 1000) / 1000);
  assert.equal(meta.riverCount, JSON.parse(new TextDecoder().decode(out.files['rivers.json'])).length);
  assert.equal(meta.lakeCount, JSON.parse(new TextDecoder().decode(out.files['lakes.json'])).length);

  const heights = decodeHeights(await gunzip(out.files['height.u16z']), 128, meta.packed.heightOffset, meta.packed.heightStep);
  const [lo, hi] = [Math.min(...heights), Math.max(...heights)];
  assert.ok(Math.abs(lo - meta.minElev) <= 0.05 && Math.abs(hi - meta.maxElev) <= 0.05, `${lo}..${hi} vs ${meta.minElev}..${meta.maxElev}`);
  assert.ok(hi - lo > 50, 'hills, not a plain');
  assert.equal(decodePlanes(await gunzip(out.files['masks.u8z']), 128, 4).length, 128 * 128 * 4);
  assert.equal(decodePlanes(await gunzip(out.files['climate.u8z']), 512, 4).length, 512 * 512 * 4);

  assert.deepEqual(steps.map(([s]) => s), ['pieces', 'elevation', 'climate', 'lakes', 'rivers', 'finishing', 'packing', 'done']);
  assert.ok(steps.every(([, p], i) => p >= 0 && p <= 1 && (i === 0 || p > steps[i - 1][1])), 'fractions only rise');
});

test('open sea: no rivers, no lakes, a flat sea', async () => {
  const out = await bakeCloseup({ name: 'Open Sea', lat: LAT, lon: LON, km: KM }, { getTile: terrain({ sea: true }), getPiece: piecesServer({ hydro: false }) }, OPTS);
  assert.equal(out.meta.riverCount, 0);
  assert.equal(out.meta.lakeCount, 0);
  const { heightOffset, heightStep } = out.meta.packed;
  const heights = decodeHeights(await gunzip(out.files['height.u16z']), 128, heightOffset, heightStep);
  assert.ok(Math.max(...heights) - Math.min(...heights) <= 2 * heightStep + 1e-9, `sea spans ${Math.min(...heights)}..${Math.max(...heights)}`);
  assert.ok(Math.max(...heights) < 0);
});

test('ground below sea level in a dry basin is land at its true height, not sea', async () => {
  const box = { south: LAT - 1, north: LAT + 1, west: LON - 1, east: LON + 1 };
  const out = await bakeCloseup(
    { name: 'Dry Basin', lat: LAT, lon: LON, km: KM }, { getTile: terrain({ sea: true }), getPiece: piecesServer({ hydro: false, dry: box }) }, OPTS,
  );
  const { heightOffset, heightStep } = out.meta.packed;
  const heights = decodeHeights(await gunzip(out.files['height.u16z']), 128, heightOffset, heightStep);
  const want = (-200 * 1.5) / ((KM * 1000) / 4800); // -200 m to scale, not a sea bed at half depth
  assert.ok(heights.every((h) => Math.abs(h - want) < 0.5), `ground at ${Math.min(...heights)}..${Math.max(...heights)}, want ${want}`);
  const masks = decodePlanes(await gunzip(out.files['masks.u8z']), 128, 4);
  for (let i = 1; i < masks.length; i += 4) assert.equal(masks[i], 32, 'the lake mask marks it not sea (INLAND_MASK)');
});

test('an index without the dry-basin data is refused', async () => {
  const plain = piecesServer();
  const old = async (path) => {
    if (path !== 'index.json') return plain(path);
    const index = JSON.parse(new TextDecoder().decode(await plain(path)));
    return new TextEncoder().encode(JSON.stringify({ ...index, dry: undefined })).buffer;
  };
  await assert.rejects(
    bakeCloseup({ name: 'Old', lat: LAT, lon: LON, km: KM }, { getTile: terrain(), getPiece: old }, OPTS),
    { message: 'the close-up data index is out of date: reload the page (if it persists, try again in a few minutes)' },
  );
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
  const plain = piecesServer({ ice: true });
  const fetched = [];
  const getPiece = async (path) => {
    if (path === 'index.json') {
      const index = JSON.parse(new TextDecoder().decode(await plain(path)));
      return new TextEncoder().encode(JSON.stringify({ ...index, ice: { test: region } })).buffer;
    }
    if (path.startsWith('ice/')) fetched.push(path);
    return path === 'ice/test/0_0.icez' ? gz : plain(path);
  };
  const out = await bakeCloseup({ name: 'Ice', lat: LAT, lon: LON, km: KM }, { getTile: terrain(), getPiece }, OPTS);
  assert.deepEqual(fetched, ['ice/test/0_0.icez']);
  const { heightOffset, heightStep } = out.meta.packed;
  const heights = decodeHeights(await gunzip(out.files['height.u16z']), 128, heightOffset, heightStep);
  const want = 3000 * 1.5 / ((KM * 1000) / 4800); // the ice surface in world units
  const onIce = heights.filter((h) => Math.abs(h - want) < 1).length / heights.length;
  assert.ok(onIce > 0.75 && Math.max(...heights) < want + 1, `${onIce} of the ground at the ice surface ${want}`); // the rest carved by rivers
  const clim = decodePlanes(await gunzip(out.files['climate.u8z']), 512, 4);
  for (let i = 3; i < clim.length; i += 4) assert.equal(clim[i], 0, 'alpha 0: all ice'); // 254 - 254 * 1
});

test('tiles marked for ice that no grid reaches bake as without ice, fetching no chunk', async () => {
  const { region } = await iceRegion();
  const far = { ...region, x0: region.x0 + 5e6 };
  const plain = piecesServer({ ice: true });
  const asked = [];
  const getPiece = async (path) => {
    asked.push(path);
    if (path !== 'index.json') return plain(path);
    const index = JSON.parse(new TextDecoder().decode(await plain(path)));
    return new TextEncoder().encode(JSON.stringify({ ...index, ice: { test: far } })).buffer;
  };
  const withIce = await bakeCloseup({ name: 'Ice', lat: LAT, lon: LON, km: KM }, { getTile: terrain(), getPiece }, OPTS);
  const without = await bakeCloseup({ name: 'Ice', lat: LAT, lon: LON, km: KM }, { getTile: terrain(), getPiece: piecesServer() }, OPTS);
  assert.ok(!asked.some((p) => p.startsWith('ice/')));
  for (const k of Object.keys(without.files)) assert.deepEqual(withIce.files[k], without.files[k], k);
});

test('an index of another version (no climate grid) is refused', async () => {
  const v6 = piecesServer();
  const v4 = async (path) => {
    if (path !== 'index.json') return v6(path);
    const index = JSON.parse(new TextDecoder().decode(await v6(path)));
    return new TextEncoder().encode(JSON.stringify({ ...index, version: 4 })).buffer;
  };
  await assert.rejects(
    bakeCloseup({ name: 'Old', lat: LAT, lon: LON, km: KM }, { getTile: terrain(), getPiece: v4 }, OPTS),
    { message: 'the close-up data index is out of date: reload the page (if it persists, try again in a few minutes)' },
  );
});

test('an index that marks ice but holds no ice data is refused', async () => {
  await assert.rejects(
    bakeCloseup({ name: 'Ice', lat: LAT, lon: LON, km: KM }, { getTile: terrain(), getPiece: piecesServer({ ice: true }) }, OPTS),
    { message: 'the close-up data index has no ice sheet data' },
  );
});

test('the bake keeps at most 16 piece fetches in flight', async () => {
  const plain = piecesServer({ km: 300 });
  let inFlight = 0, most = 0, calls = 0;
  const getPiece = async (path) => {
    calls++;
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 2));
    inFlight--;
    return plain(path);
  };
  await bakeCloseup({ name: 'Busy', lat: LAT, lon: LON, km: 300 }, { getTile: terrain(), getPiece }, OPTS);
  assert.ok(calls > 16, `${calls} fetches: too few to test the cap`);
  assert.equal(most, 16);
});

test('cancelling mid-bake rejects with an AbortError and goes quiet', async () => {
  const ctl = new AbortController();
  const steps = [];
  await assert.rejects(
    bakeCloseup({ name: 'Cancel', lat: LAT, lon: LON, km: KM }, {
      getTile: terrain(), getPiece: piecesServer(), signal: ctl.signal,
      onProgress: (step) => { steps.push(step); if (step === 'lakes') ctl.abort(); },
    }, OPTS),
    (err) => err.name === 'AbortError',
  );
  assert.deepEqual(steps, ['pieces', 'elevation', 'climate', 'lakes']);
});

test('a getTile that always throws is a fetch failure', async () => {
  await assert.rejects(
    bakeCloseup({ name: 'Down', lat: LAT, lon: LON, km: KM }, { getTile: async () => { throw new Error('offline'); }, getPiece: piecesServer() }, OPTS),
    /elevation tile \d+\/\d+\/\d+ could not be fetched/,
  );
});

test('the worker handler posts progress, then done with transferable buffers; cancel and errors', async () => {
  const posted = [];
  const handle = createHandler((m, transfer) => posted.push([m, transfer]), { getTile: terrain(), getPiece: piecesServer(), opts: OPTS });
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
