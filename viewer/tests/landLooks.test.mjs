import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  LOOK, LOOKS, LOOK_N, LOOK_GLSL, fbm3, lookByClimate, lookCodeAt, lookPaletteData, lookReader, lookShift, oneCellLook, PALETTE_CODES, seasonOf, tileLook, vnoise,
} from '../src/landLooks.js';
import { lookOfRegion } from '../src/regionLooks.js';
import { vectorFunctions } from './glslToJs.mjs';

const places = JSON.parse(readFileSync(new URL('./fixtures/lookPlaces.json', import.meta.url)));

test('the places, by climate alone', () => {
  for (const p of places) assert.equal(LOOKS[lookByClimate(p.t, p.p, p.s, Math.abs(p.lat))].name, p.look, p.place);
  assert.equal(places.length, 77);
});

test('codes never change meaning', () => {
  assert.deepEqual(LOOK, {
    JUNGLE: 1, SAVANNA: 2, DESERT: 3, COLD_DESERT: 4, PRAIRIE: 5, MEDITERRANEAN: 6,
    BROADLEAF: 7, CONIFER: 8, RAIN_CONIFER: 9, TUNDRA: 10, MOUNTAIN: 11,
    WETLAND: 12, MANGROVE: 13, REDWOOD: 14, GUM_FOREST: 15, GUM_WOODLAND: 16,
    BAOBAB: 17, BAOBAB_MADAGASCAR: 18, PINE_SAVANNA: 19, PINE_MOUNTAIN: 20, CLOUD_FOREST: 21, MONSOON: 22,
  });
  assert.equal(LOOKS[0], null);
  assert.equal(LOOKS.length, 23);
  assert.deepEqual(LOOKS.slice(12).map((l) => l.name), [
    'Wetland', 'Mangrove', 'Redwood Forest', 'Eucalypt Forest', 'Eucalypt Woodland', 'Baobab Savanna',
    'Baobab Savanna', 'Pine Savanna', 'Mountain Pine Forest', 'Cloud Forest', 'Monsoon Forest',
  ]);
  assert.ok(LOOKS.length <= PALETTE_CODES);
});

test('shares add up to 1, and a look without trees keeps none', () => {
  for (const look of LOOKS.slice(1)) {
    for (const list of [look.trees, look.plants, look.treesAmericas ?? []]) {
      if (!list.length) continue;
      const sum = list.reduce((s, [, share]) => s + share, 0);
      assert.ok(Math.abs(sum - 1) < 1e-9, `${look.name}: ${sum}`);
    }
    assert.equal(look.keep === 0, look.trees.length === 0, look.name);
  }
});

test('wetland, mangrove, redwood and the other cool rainforests have what grows there', () => {
  const [wet, mangrove, redwood, rain] = ['WETLAND', 'MANGROVE', 'REDWOOD', 'RAIN_CONIFER'].map((name) => LOOKS[LOOK[name]]);
  assert.deepEqual([wet.trees, wet.keep, wet.plants, wet.dense], [[['broadleaf', 1]], 0.03, [['reed', 1]], false]);
  assert.deepEqual([mangrove.trees, mangrove.plants, mangrove.keep, mangrove.dense], [[['mangroveTall', 1]], [['rootPegs', 1]], 0.9, true]);
  // Only it grows in the water
  assert.deepEqual(LOOKS.filter((l) => l?.tide), [mangrove]);
  assert.deepEqual(redwood.trees, [['giant', 0.55], ['spruce', 0.45]]);
  assert.deepEqual([rain.trees, rain.plants], [[['fir', 0.7], ['spruce', 0.3]], [['fern', 1]]]);
  // These two alone go down to the water
  assert.deepEqual(LOOKS.filter((l) => l?.shoreM !== undefined), [wet, mangrove]);
  assert.deepEqual([wet.shoreM, mangrove.shoreM], [0.5, 0.5]);
  // Mud: dark, and as green as it is brown
  for (const hex of mangrove.ground) assert.ok(parseInt(hex.slice(1, 3), 16) < 0x48 && parseInt(hex.slice(3, 5), 16) < 0x48, hex);
  assert.equal(lookPaletteData().length, PALETTE_CODES * 4 * 4);
});

test('the regional trees: many baobabs in Madagascar and few in Africa, and what grows in the rest', () => {
  const share = (code, kind) => LOOKS[code].trees.find(([k]) => k === kind)?.[1] ?? 0;
  assert.ok(share(LOOK.BAOBAB_MADAGASCAR, 'baobab') > 3 * share(LOOK.BAOBAB, 'baobab') && share(LOOK.BAOBAB, 'baobab') > 0);
  assert.ok(LOOKS[LOOK.GUM_FOREST].keep > 3 * LOOKS[LOOK.GUM_WOODLAND].keep);
  assert.ok(share(LOOK.PINE_SAVANNA, 'longleaf') === 1 && !LOOKS[LOOK.PINE_SAVANNA].dense);
  assert.ok(share(LOOK.CLOUD_FOREST, 'cloudTree') && share(LOOK.CLOUD_FOREST, 'treeFern'));
  assert.ok(share(LOOK.MONSOON, 'teak') && LOOKS[LOOK.MONSOON].plants.some(([k]) => k === 'bamboo'));
});

const TEMP = [-16, 32];
const RAIN = [0, 1800];
const byte = (v, [lo, hi]) => Math.round(((v - lo) / (hi - lo)) * 255);

/** A climate raster that is the same all over. */
function climateOf(tempC, rainMm, season, size = 8) {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data.set([byte(tempC, TEMP), byte(rainMm, RAIN), Math.round(season * 255), 255], i);
  }
  return data;
}
const metaOf = (more) => ({ size: 8, tempRange: TEMP, precipRange: RAIN, climateVersion: 2, ...more });
const codesOf = (look) => [...new Set(look.data)].sort((a, b) => a - b);

test('a tile reads its own latitude', () => {
  const climate = climateOf(0, 800, 0.2);
  const south = tileLook(metaOf({ earth: { gi: 10, gj: 30 } }), climate); // about 40 N
  assert.equal(south.n, LOOK_N);
  assert.equal(south.data.length, LOOK_N * LOOK_N);
  assert.deepEqual(codesOf(south), [LOOK.MOUNTAIN]);
  assert.deepEqual(codesOf(tileLook(metaOf({ earth: { gi: 10, gj: 20 } }), climate)), [LOOK.TUNDRA]); // about 66 N
});

test('a tile that spans 56 N holds both', () => {
  const look = tileLook(metaOf({ earth: { gi: 10, gj: 24 } }), climateOf(0, 800, 0.2));
  assert.deepEqual(codesOf(look), [LOOK.TUNDRA, LOOK.MOUNTAIN]);
  assert.equal(lookCodeAt(look, 0.5, 0), LOOK.TUNDRA);
  assert.equal(lookCodeAt(look, 0.5, 1), LOOK.MOUNTAIN);
});

test('a close-up reads its latitude, and a world not of the Earth is at 40', () => {
  const climate = climateOf(0, 800, 0.2);
  const closeup = (latDeg) => tileLook(metaOf({ closeup: { latDeg, lonDeg: 10, km: 20 } }), climate);
  assert.deepEqual(codesOf(closeup(66)), [LOOK.TUNDRA]);
  assert.deepEqual(codesOf(closeup(-40)), [LOOK.MOUNTAIN]);
  assert.deepEqual(codesOf(tileLook(metaOf({}), climate)), [LOOK.MOUNTAIN]);
});

test('a cell reads the climate under its middle, rows from the north', () => {
  // West half: jungle; east half: desert
  const climate = climateOf(25, 1800, 0);
  for (let r = 0; r < 8; r++) for (let c = 4; c < 8; c++) climate[(r * 8 + c) * 4 + 1] = 0;
  const look = tileLook(metaOf({ climateSize: 8, size: 999 }), climate);
  assert.equal(lookCodeAt(look, 0, 0.5), LOOK.JUNGLE);
  assert.equal(lookCodeAt(look, 1, 0.5), LOOK.DESERT);
  assert.equal(lookCodeAt({ data: Uint8Array.of(1, 2, 3, 4), n: 2 }, 0.9, 0.1), 2);
  assert.equal(lookCodeAt({ data: Uint8Array.of(1, 2, 3, 4), n: 2 }, 0.1, 0.9), 3);
});

test('no climate: one cell of 0', () => {
  const look = tileLook(metaOf({ earth: { gi: 10, gj: 27 } }), null);
  assert.deepEqual(look, { data: Uint8Array.of(0), n: 1 });
  assert.deepEqual(look, oneCellLook(0));
  assert.equal(lookCodeAt(look, 1, 1), 0);
});

test('a world off the Earth scale uses 0.4', () => {
  assert.equal(seasonOf({ climateVersion: 2 }), null);
  assert.equal(seasonOf({ climateVersion: 1 }), 0.4);
  assert.equal(seasonOf({}), 0.4);
  const meta = metaOf({ climateVersion: undefined });
  const still = tileLook(meta, climateOf(14, 700, 0));
  assert.deepEqual(still, tileLook(meta, climateOf(14, 700, 1)));
  assert.deepEqual(codesOf(still), [LOOK.MEDITERRANEAN]);
});

// Climates of all sorts, in no order
const mixedClimate = (size) => {
  let seed = 7;
  return Uint8Array.from({ length: size * size * 4 }, () => (seed = (seed * 48271) % 2147483647) >> 8);
};

test('without regions a tile is what it was before there were any', () => {
  const climate = mixedClimate(64);
  const meta = metaOf({ size: 64, earth: { gi: 10, gj: 30 } });
  const look = tileLook(meta, climate);
  assert.equal(createHash('sha1').update(look.data).digest('hex'), '076e5292b2151a2e36686858ccb4db89b02567a0');
  assert.deepEqual(tileLook(meta, climate, null), look);
  assert.deepEqual(tileLook(meta, null, { codes: 389, biomes: [] }), oneCellLook(0));
});

test('one region for the whole tile, or one for each cell', () => {
  const biomes = [];
  biomes[389] = 8; // Central Tallgrass prairie
  biomes[582] = 9; // Everglades
  const meta = metaOf({ earth: { gi: 10, gj: 30 } });
  const climate = climateOf(9, 896, 0.71); // Iowa's
  assert.deepEqual(codesOf(tileLook(meta, climate)), [LOOK.BROADLEAF]);
  assert.deepEqual(codesOf(tileLook(meta, climate, { codes: 389, biomes })), [LOOK.PRAIRIE]);
  // The north-west quarter prairie, the north-east wetland, the south in no region
  const codes = Uint16Array.from({ length: LOOK_N * LOOK_N }, (_, i) => {
    if (i >= (LOOK_N * LOOK_N) / 2) return 0;
    return i % LOOK_N < LOOK_N / 2 ? 389 : 582;
  });
  const look = tileLook(meta, climate, { codes, biomes });
  assert.equal(lookCodeAt(look, 0.499, 0.499), LOOK.PRAIRIE);
  assert.equal(lookCodeAt(look, 0.501, 0.499), LOOK.WETLAND);
  assert.equal(lookCodeAt(look, 0.499, 0.501), LOOK.BROADLEAF);
  assert.equal(lookCodeAt(look, 0.501, 0.501), LOOK.BROADLEAF);
});

test('a tile gives each cell the look of its region in its own climate', () => {
  const climate = mixedClimate(LOOK_N); // a pixel a cell
  const known = places.map((p) => p.region);
  const biomes = [];
  for (const p of places) biomes[p.region] = p.biome;
  const codes = Uint16Array.from({ length: LOOK_N * LOOK_N }, (_, i) => known[i % known.length]);
  const { data } = tileLook(metaOf({ size: LOOK_N }), climate, { codes, biomes });
  for (let i = 0; i < data.length; i += 97) {
    const [t, p, s] = climate.subarray(i * 4);
    const at = { tempC: -16 + (t / 255) * 48, rainMm: (p / 255) * 1800, season: s / 255, absLat: 40 };
    assert.equal(data[i], lookOfRegion(codes[i], biomes[codes[i]], at), `cell ${i}`);
  }
});

const SPAN = 4800;
const toEdge = (x) => {
  const t = (((x + SPAN / 2) % SPAN) + SPAN) % SPAN;
  return Math.min(t, SPAN - t);
};

/** n points over several tiles, every other one near an edge. */
function points(n) {
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const at = (nearEdge) => (nearEdge ? (Math.floor(random() * 4) - 1.5) * SPAN + (random() - 0.5) * 200 : (random() - 0.5) * 3 * SPAN);
  return Array.from({ length: n }, (_, i) => [at(i % 2 === 0), at(i % 4 === 0)]);
}

test('the shift never leaves the tile, and is 0 at its edges', () => {
  let most = 0;
  for (const [x, z] of points(5000)) {
    const [dx, dz] = lookShift(x, z, SPAN);
    const length = Math.hypot(dx, dz);
    assert.ok(length <= Math.min(toEdge(x), toEdge(z), 56) + 1e-9, `${x}, ${z}: ${length}`);
    most = Math.max(most, length);
  }
  assert.ok(most > 30, `${most}`);
  for (const [x, z] of [[2400, 100], [-2400, -7], [50, 7200], [-7200, 2400]]) {
    assert.deepEqual(lookShift(x, z, SPAN).map(Math.abs), [0, 0]);
  }
});

test('the shift belongs to the tile, not to where the home tile is', () => {
  for (const [x, z] of points(2000)) {
    const here = lookShift(x, z, SPAN);
    lookShift(x + 3 * SPAN, z - 5 * SPAN, SPAN).forEach((there, i) => assert.ok(Math.abs(there - here[i]) < 1e-3, `${x}, ${z}`));
  }
});

test('the shift in GLSL is the one in JavaScript', () => {
  const glsl = vectorFunctions(LOOK_GLSL, ['lookNoise', 'lookShift'], { vnoise: ([x, y]) => vnoise(x, y) });
  for (const [x, z] of points(200)) {
    const want = lookShift(x, z, SPAN);
    glsl.lookShift([x, z], SPAN).forEach((got, i) => assert.ok(Math.abs(got - want[i]) < 1e-6, `${x}, ${z}`));
  }
});

// The graphics card works in 32-bit floats, and this hash turns the last bit of them into another
// number altogether: the shader of grass.js, run that way, is what vnoise must give
const f = Math.fround;
const wide = (op) => (...args) => {
  const n = args.find(Array.isArray)?.length;
  const one = (i) => f(op(...args.map((a) => f(Array.isArray(a) ? a[i] : a))));
  return n ? Array.from({ length: n }, (_, i) => one(i)) : one(0);
};
const add = wide((a, b) => a + b);
const times = wide((a, b) => a * b);
const FLOAT32 = {
  '+': add,
  '-': wide((a, b) => a - b),
  '*': times,
  floor: wide(Math.floor),
  fract: wide((x) => x - Math.floor(x)),
  mix: (a, b, t) => add(times(a, wide((x) => 1 - x)(t)), times(b, t)),
  dot: (a, b) => add(times(a[0], b[0]), times(a[1], b[1])),
};

test('vnoise is the grass shader’s', () => {
  const grass = readFileSync(new URL('../src/grass.js', import.meta.url), 'utf8');
  const source = grass.slice(grass.indexOf('      float hash21'), grass.indexOf('      // As the terrain shader')).replace(/^ {6}/gm, '');
  const shader = vectorFunctions(`\n${source}`, ['hash21', 'vnoise'], FLOAT32);
  for (const [x, z] of points(500)) {
    const p = [f(x * 0.018), f(z * 0.018)];
    assert.equal(vnoise(...p), shader.vnoise(p), `${p}`);
  }
});

test('fbm3 is three octaves of vnoise, turned and halved', () => {
  for (const [x, z] of points(100)) {
    let [px, pz, sum, a] = [x * 0.008, z * 0.008, 0, 0.5];
    for (let i = 0; i < 3; i++) {
      sum += a * vnoise(px, pz);
      [px, pz] = [(0.8 * px - 0.6 * pz) * 2.04, (0.6 * px + 0.8 * pz) * 2.04];
      a *= 0.5;
    }
    // Not to the last bit: the shader's steps are 32-bit
    assert.ok(Math.abs(fbm3(x * 0.008, z * 0.008) - sum) < 0.02, `${x}, ${z}: ${fbm3(x * 0.008, z * 0.008)} ${sum}`);
  }
});

test('the palette: a column a code, with the ground, the grass and their numbers', () => {
  const data = lookPaletteData();
  assert.equal(data.length, PALETTE_CODES * 4 * 4);
  const at = (code, row) => [...data.subarray((row * PALETTE_CODES + code) * 4, (row * PALETTE_CODES + code) * 4 + 4)];
  const near = (got, want) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 1e-6, `${got}, not ${want}`));
  // As the shaders use them, not converted to linear
  near(at(LOOK.SAVANNA, 0), [0xa8 / 255, 0x80 / 255, 0x3f / 255, 0.85]);
  near(at(LOOK.SAVANNA, 1), [0xa3 / 255, 0x62 / 255, 0x3a / 255, 0]);
  near(at(LOOK.SAVANNA, 2), [0xa0 / 255, 0x7a / 255, 0x32 / 255, 2.4]);
  near(at(LOOK.SAVANNA, 3), [0xdc / 255, 0xb9 / 255, 0x5c / 255, 1]);
  const marks = { [LOOK.DESERT]: 1, [LOOK.WETLAND]: -1, [LOOK.MANGROVE]: -1 };
  for (let code = 0; code < PALETTE_CODES; code++) assert.equal(at(code, 1)[3], marks[code] ?? 0);
  for (const code of [0, LOOKS.length, PALETTE_CODES - 1]) for (let row = 0; row < 4; row++) assert.deepEqual(at(code, row), [0, 0, 0, 0]);
});

test('the shaders read the cell that lookCodeAt does, from a texture whose rows run from the south', () => {
  const n = 4;
  const layer = { data: Uint8Array.from({ length: n * n }, (_, i) => i % LOOKS.length), n };
  const glsl = vectorFunctions(LOOK_GLSL, ['lookNoise', 'lookShift', 'lookCell', 'lookCodeOf', 'lookUv'], {
    vnoise: ([x, y]) => vnoise(x, y),
    uLook: null,
    uTileSpan: SPAN,
    uWorldSpan: SPAN,
    textureSize: () => [n, n],
    texelFetch: (_, [c, r]) => [layer.data[(n - 1 - r) * n + c] / 255, 0, 0, 1],
  });
  for (const [x, z] of points(200)) {
    const [px, pz] = [x, z].map((v) => v - Math.round(v / SPAN) * SPAN);
    const [dx, dz] = lookShift(px, pz, SPAN);
    const uv = glsl.lookUv([px / SPAN + 0.5, 0.5 - pz / SPAN], [px, pz]);
    assert.equal(glsl.lookCodeOf(glsl.lookCell(uv)), lookCodeAt(layer, (px + dx) / SPAN + 0.5, (pz + dz) / SPAN + 0.5), `${x}, ${z}`);
  }
  assert.deepEqual(glsl.lookCell([1, -0.1]), [n - 1, 0]);
});

test('the reader for many places gives the code at the shifted place', () => {
  const n = 256;
  // Regions some 20 cells wide, a few single cells and a whole quiet half
  const data = Uint8Array.from({ length: n * n }, (_, i) => {
    const [r, c] = [Math.floor(i / n), i % n];
    if (c > n / 2) return 7;
    return i % 997 === 0 ? 10 : 1 + ((Math.floor(r / 20) + Math.floor(c / 23)) % 3);
  });
  const read = lookReader({ data, n }, 4800);
  for (let i = 0; i < 20000; i++) {
    const x = (((i * 0.754877) % 1) - 0.5) * 4800;
    const z = (((i * 0.569841) % 1) - 0.5) * 4800;
    const [dx, dz] = lookShift(x, z, 4800);
    assert.equal(read(x, z), lookCodeAt({ data, n }, (x + dx) / 4800 + 0.5, (z + dz) / 4800 + 0.5), `${x}, ${z}`);
  }
  assert.equal(lookReader(oneCellLook(4), 4800)(10, 20), 4);
});
