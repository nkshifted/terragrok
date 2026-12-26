import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LOOK, LOOKS, lookByClimate } from '../src/landLooks.js';
import { lookOfRegion } from '../src/regionLooks.js';

const places = JSON.parse(readFileSync(new URL('./fixtures/lookPlaces.json', import.meta.url)));
const climate = (tempC, rainMm, season, absLat = 40) => ({ tempC, rainMm, season, absLat });
const byClimate = (c) => lookByClimate(c.tempC, c.rainMm, c.season, c.absLat);
const PLAIN = 847; // a region without a rule of its own; its biome is given in each test

test('the places, by region', () => {
  for (const p of places) {
    const code = lookOfRegion(p.region, p.biome, climate(p.t, p.p, p.s, Math.abs(p.lat)));
    assert.equal(LOOKS[code].name, p.regionLook, p.place);
  }
  const look = Object.fromEntries(places.map((p) => [p.place, p.regionLook]));
  for (const place of ['Iowa', 'Pampas']) assert.equal(look[place], 'Grassland');
  for (const place of ['N Slope', 'Kangerlussuaq']) assert.equal(look[place], 'Tundra');
  for (const place of ['Muir Woods', 'Humboldt']) assert.equal(look[place], 'Redwood Forest');
  for (const place of ['BC coast', 'Olympic', 'Fiordland', 'Tasmania W']) assert.equal(look[place], 'Coastal Rainforest');
  for (const place of ['Everglades', 'Pantanal', 'Sudd']) assert.equal(look[place], 'Wetland');
  assert.equal(look.Sundarbans, 'Mangrove');
});

test('the tropic shows as a line inside no region that it runs through', () => {
  const cool = { [LOOK.CLOUD_FOREST]: [18, 19, 227, 250, 257, 284, 501, 505], [LOOK.BROADLEAF]: [269, 644] };
  for (const [look, codes] of Object.entries(cool)) {
    for (const code of codes) {
      for (const lat of [23.4, 23.6]) assert.equal(lookOfRegion(code, 1, climate(16, 1500, 0.3, lat)), +look, `${code} at ${lat}`);
    }
  }
});

test('no region, and rock and ice, go by the climate', () => {
  for (const p of places) {
    const c = climate(p.t, p.p, p.s, Math.abs(p.lat));
    assert.equal(lookOfRegion(0, 0, c), byClimate(c), p.place);
    assert.equal(lookOfRegion(1, 11, c), byClimate(c), p.place);
  }
});

test('the tree line beats the region', () => {
  // The warmest month is 9.9
  for (const [c, look] of [[climate(5.7, 1800, 0.2), LOOK.MOUNTAIN], [climate(-0.6, 1800, 0.5), LOOK.TUNDRA]]) {
    const want = (region, biome) => (region > 1 && biome === 11 ? LOOK.TUNDRA : look);
    for (const p of places) assert.equal(lookOfRegion(p.region, p.biome, c), want(p.region, p.biome), p.place);
    for (let biome = 1; biome <= 14; biome++) assert.equal(lookOfRegion(PLAIN, biome, c), want(PLAIN, biome));
  }
  assert.equal(lookOfRegion(PLAIN, 6, climate(-0.4, 800, 0.5)), LOOK.CONIFER); // 10.1
});

test('above the tree line no land turns from alpine to tundra along a parallel', () => {
  const at = (code, biome, lat) => lookOfRegion(code, biome, climate(4, 900, 0.2, lat));
  // The southern Andes, to their end at 55.9 S
  for (const [code, biome] of [[562, 4], [579, 8], [1, 11]]) {
    for (const lat of [49.9, 50.1, 55.9]) assert.equal(at(code, biome, lat), LOOK.MOUNTAIN, `${code} at ${lat}`);
  }
  // Kerguelen, the Aleutians, the Alaska Peninsula, and the Kuriles with the Commander Islands
  for (const [code, biome] of [[134, 11], [407, 11], [370, 6], [714, 6]]) {
    for (const lat of [49.4, 55.9, 56.1]) assert.equal(at(code, biome, lat), LOOK.TUNDRA, `${code} at ${lat}`);
  }
  assert.equal(at(712, 6, 64), LOOK.TUNDRA); // Iceland
});

test('each biome has its look', () => {
  const warm = climate(24, 1500, 0.2);
  const want = [
    LOOK.JUNGLE, LOOK.BROADLEAF, LOOK.PINE_MOUNTAIN, LOOK.BROADLEAF, LOOK.CONIFER, LOOK.CONIFER, LOOK.SAVANNA,
    LOOK.PRAIRIE, LOOK.WETLAND, LOOK.MOUNTAIN, LOOK.TUNDRA, LOOK.MEDITERRANEAN, LOOK.DESERT, LOOK.MANGROVE,
  ];
  want.forEach((look, i) => assert.equal(lookOfRegion(PLAIN, i + 1, warm), look, `biome ${i + 1}`));
  assert.equal(lookOfRegion(PLAIN, 0, warm), byClimate(warm));
  assert.equal(lookOfRegion(PLAIN, undefined, warm), byClimate(warm)); // a region newer than this page
});

test('where a biome turns with the climate', () => {
  const at = (biome, ...c) => lookOfRegion(PLAIN, biome, climate(...c));
  assert.equal(at(1, 18, 1800, 0.1), LOOK.JUNGLE);
  assert.equal(at(1, 17.9, 1800, 0.1), LOOK.BROADLEAF);
  assert.equal(at(1, 17.9, 1800, 0.1, 23), LOOK.CLOUD_FOREST); // a mountain of the tropics
  assert.equal(at(1, 18, 1800, 0.1, 23), LOOK.JUNGLE);
  assert.equal(at(2, 25, 1100, 0.1), LOOK.BROADLEAF);
  assert.equal(at(2, 25, 1099, 0.1), LOOK.SAVANNA);
  assert.equal(at(7, 28, 150, 0.27), LOOK.SAVANNA);
  assert.equal(at(7, 28, 149, 0.27), LOOK.DESERT);
  assert.equal(at(13, 12.4, 200, 0.31), LOOK.COLD_DESERT);
  assert.equal(at(13, 12.5, 200, 0.31), LOOK.DESERT);
  assert.equal(at(13, 12.4, 200, 0.3), LOOK.DESERT);
});

test('tall dark firs where a cool coast is wet, else what the biome has', () => {
  for (const [code, biome, dry] of [[350, 5, LOOK.CONIFER], [180, 4, LOOK.GUM_FOREST], [564, 4, LOOK.BROADLEAF]]) {
    assert.equal(lookOfRegion(code, biome, climate(9, 1400, 0.2)), LOOK.RAIN_CONIFER);
    assert.equal(lookOfRegion(code, biome, climate(9, 1399, 0.2)), dry);
  }
});

test('a wet coast whose biome is not known goes by the climate where it is dry', () => {
  for (const c of [climate(9, 1000, 0.2), climate(9, 700, 0.6)]) {
    assert.equal(lookOfRegion(350, undefined, c), byClimate(c));
  }
  assert.equal(lookOfRegion(350, undefined, climate(9, 1400, 0.6)), LOOK.RAIN_CONIFER);
});

test('regions that their biome gets wrong', () => {
  for (const [name, code, biome, c, look] of [
    ['Iceland', 712, 6, climate(4, 1300, 0.31), LOOK.TUNDRA],
    ['Etosha Pan', 71, 9, climate(23, 381, 0.21), LOOK.DESERT],
    ['Southeast US conifer savannas', 400, 8, climate(18, 1376, 0.44), LOOK.PINE_SAVANNA],
    ['Uruguayan savanna', 575, 7, climate(18, 1391, 0.28), LOOK.PRAIRIE],
    ['Mitchell Grass Downs', 188, 7, climate(25, 400, 0.27), LOOK.PRAIRIE],
    ['Southeast US mixed woodlands and savannas', 401, 8, climate(18, 1300, 0.4), LOOK.BROADLEAF],
    ['Highveld', 82, 10, climate(16, 642, 0.29), LOOK.PRAIRIE],
    ['Kalahari', 98, 13, climate(21, 360, 0.31), LOOK.SAVANNA],
    ['Godavari-Krishna mangroves', 317, 13, climate(28, 1256, 0.16), LOOK.MANGROVE],
    ['Upper Gangetic Plains', 288, 1, climate(25, 800, 0.41), LOOK.MONSOON],
    ['Upper Gangetic Plains, dry', 288, 1, climate(25, 799, 0.41), LOOK.SAVANNA],
    ['East Deccan', 229, 1, climate(26, 1468, 0.25), LOOK.MONSOON],
    ['East Deccan, dry-evergreen', 294, 2, climate(28, 1100, 0.17), LOOK.MONSOON],
    ['Hainan, low', 269, 1, climate(24, 1611, 0.2, 18.5), LOOK.JUNGLE],
    ['South China-Vietnam, the scrap by Karachi', 269, 1, climate(26, 167, 0.2, 24.7), LOOK.DESERT],
    ['South China', 269, 1, climate(23.9, 1611, 0.2, 23), LOOK.BROADLEAF],
    ['Eastern Cordillera Real, high', 461, 1, climate(17.9, 1800, 0.02), LOOK.CLOUD_FOREST],
    ['Eastern Cordillera Real, low', 461, 1, climate(18, 1800, 0.02), LOOK.JUNGLE],
    ['Madagascar succulent woodlands', 101, 13, climate(25, 750, 0.15), LOOK.BAOBAB_MADAGASCAR],
    ['Southeast Australia temperate forests', 177, 4, climate(12, 950, 0.25), LOOK.GUM_FOREST],
    ['Queensland tropical rain forests', 151, 1, climate(23, 1700, 0.15), LOOK.JUNGLE],
    ['Angolan mopane, at the coast', 35, 7, climate(22, 149, 0.15), LOOK.DESERT],
    ['Angolan mopane', 35, 7, climate(22, 150, 0.15), LOOK.BAOBAB],
    ['Zambezian-Limpopo woodlands', 67, 7, climate(22, 550, 0.2), LOOK.BAOBAB],
    ['Bermuda', 326, 3, climate(22, 1450, 0.25), LOOK.PINE_SAVANNA],
    ['Eastern Australia mulga', 192, 8, climate(20, 400, 0.35), LOOK.SAVANNA],
    ['Norwegian fjords', 781, 11, climate(4.3, 1743, 0.45), LOOK.CONIFER],
  ]) assert.equal(lookOfRegion(code, biome, c), look, name);
});
