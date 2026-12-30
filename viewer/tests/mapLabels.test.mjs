import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import {
  FINE_RANK,
  FINE_WATER_KM,
  LABEL_LAYERS,
  LAYER_FILES,
  LAYER_STYLE,
  MINIMAP_LABELS,
  buildLabelIndex,
  labelBox,
  labelOrder,
  loadLabelSettings,
  nearbyLabels,
  placeLabels,
  rankLimit,
  saveLabelSettings,
  showsAt,
  styleKey,
  toggleAll,
  unpackLabels,
  waterBoost,
  zoomTextScale,
} from '../src/mapLabels.js';

const file = (layer) => new URL(`../public/labels/${layer}.json`, import.meta.url);
const load = (layer) => unpackLabels(layer, JSON.parse(fs.readFileSync(file(layer), 'utf8')));

test('unpackLabels: one entry per point, capitals marked, junk skipped', () => {
  const out = unpackLabels('cities', { v: 1, labels: [['Paris', -100, [2.33, 48.87]], ['Lyon', 3, [4.83, 45.77]], ['bad'], ['NaN', 1, [NaN, 2]]] });
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { id: 'cities:0:Paris:0', layer: 'cities', name: 'Paris', rank: 0, capital: true, main: true, lon: 2.33, lat: 48.87 });
  assert.equal(out[1].capital, false);
  const c = unpackLabels('countries', { labels: [['France', 2, [2.5, 46.7, 1.9, 50.6]]] });
  assert.deepEqual(c.map((l) => [l.id, l.main]), [['countries:0:France:0', true], ['countries:0:France:1', false]]);
  assert.deepEqual(unpackLabels('water', null), []);
  // Two lakes of one name are two labels; a second file of the layer keeps its own ids; "s" is a sea
  const w = unpackLabels('water', { labels: [['Long Lake', 11, [1, 2]], ['Long Lake', 11, [3, 4]], ['Black Sea', 1, [34, 43], 's']] }, 'water_fine');
  assert.deepEqual(w.map((l) => l.id), ['water_fine:0:Long Lake:0', 'water_fine:1:Long Lake:0', 'water_fine:2:Black Sea:0']);
  assert.deepEqual(w.map((l) => [l.layer, l.kind]), [['water', undefined], ['water', undefined], ['water', 'sea']]);
});

test('nearbyLabels finds what is around a place, across 180 degrees too', () => {
  const labels = unpackLabels('cities', {
    labels: [['Paris', -100, [2.33, 48.87]], ['Tokyo', -100, [139.75, 35.69]], ['Suva', -100, [178.44, -18.13]], ['Apia', -100, [-171.74, -13.84]]],
  });
  const index = buildLabelIndex(labels);
  assert.deepEqual(nearbyLabels(index, 48.5, 3, 1).map((l) => l.name), ['Paris']);
  assert.deepEqual(nearbyLabels(index, -16, 179.9, 2).map((l) => l.name).sort(), ['Apia', 'Suva']);
  assert.deepEqual(nearbyLabels(index, 0, 0, 2), []);
});

test('nearbyLabels near a pole finds names all the way round, not just at your longitude', () => {
  const labels = unpackLabels('water', {
    labels: [
      ['Lincoln Sea', 4, [-55, 84.5], 's'],
      ['Arctic Ocean', 0, [120, 87], 's'],
      ['Kara Sea', 2, [70, 76], 's'],
      ['Ross Ice Shelf', 3, [175, -84], 's'],
      ['Weddell Sea', 2, [-45, -73], 's'],
    ],
  });
  const index = buildLabelIndex(labels);
  const names = (lat, lon, reach = 2) => nearbyLabels(index, lat, lon, reach).map((l) => l.name).sort();
  // At the North Pole on the polar map, at longitude 0: names at 55W and 120E, not the Kara Sea far south
  assert.deepEqual(names(89.9, 0), ['Arctic Ocean', 'Lincoln Sea']);
  assert.deepEqual(names(84, -120), ['Arctic Ocean', 'Lincoln Sea']);
  assert.deepEqual(names(-86, 10), ['Ross Ice Shelf']);
  // Equatorward of 80 it is the usual few tiles round the place
  assert.deepEqual(names(79, 0), []);
  assert.deepEqual(names(76, 70, 1), ['Kara Sea']);
  // No name twice
  const all = nearbyLabels(index, 88, 0, 3).map((l) => l.id);
  assert.equal(new Set(all).size, all.length);
});

test('far out only the big names are in the running; capitals always are', () => {
  assert.ok(rankLimit('cities', 500) < rankLimit('cities', 300));
  assert.ok(rankLimit('cities', 300) < rankLimit('cities', 50));
  assert.ok(rankLimit('water', 500) < rankLimit('water', 50));
  assert.equal(rankLimit('countries', 500), 99);
  const town = { layer: 'cities', rank: 6, capital: false };
  assert.equal(showsAt(town, 500), false);
  assert.equal(showsAt(town, 60), true);
  assert.equal(showsAt({ layer: 'cities', rank: 6, capital: true }, 500), true);
});

const L = (layer, name, rank, extra = {}) => ({ id: `${layer}:${name}:${extra.n || 0}`, layer, name, rank, capital: false, main: true, ...extra });

test('placeLabels: no overlaps, the more important name wins the spot', () => {
  const a = L('cities', 'Bigtown', 1);
  const b = L('cities', 'Smallville', 5);
  const c = L('cities', 'Faraway', 6);
  const placed = placeLabels(
    [
      { label: b, x: 404, y: 302 },
      { label: a, x: 400, y: 300 },
      { label: c, x: 700, y: 500 },
    ],
    { width: 1280, height: 720 }
  );
  assert.deepEqual(placed.map((p) => p.label.name), ['Bigtown', 'Faraway']);
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const p = placed[i];
      const q = placed[j];
      assert.ok(p.x1 < q.x0 || q.x1 < p.x0 || p.y1 < q.y0 || q.y1 < p.y0);
    }
  }
});

test('placeLabels: nothing off the screen, one point of a name at a time, a cap per layer', () => {
  const view = { width: 1280, height: 720 };
  assert.deepEqual(placeLabels([{ label: L('countries', 'Edgeland', 2), x: 10, y: 300 }], view), []);
  const repeats = [0, 1, 2].map((n) => ({ label: L('countries', 'France', 2, { n, main: n === 0 }), x: 300 + n * 120, y: 200 + n * 60 }));
  const one = placeLabels(repeats, view);
  assert.deepEqual(one.map((p) => p.label.id), ['countries:France:0']);
  const far = placeLabels([repeats[0], { label: L('countries', 'France', 2, { n: 5, main: false }), x: 1100, y: 600 }], view);
  assert.equal(far.length, 2);
  const many = Array.from({ length: 60 }, (_, i) => ({ label: L('cities', `City${i}`, 3), x: 80 + (i % 10) * 115, y: 60 + Math.floor(i / 10) * 110 }));
  assert.equal(placeLabels(many, view).length, 12);
  assert.ok(placeLabels(many, { width: 800, height: 600 }).length < 12);
});

test('placeLabels: a city whose usual side is taken moves its name round the dot', () => {
  const view = { width: 1280, height: 720 };
  const country = L('countries', 'Bermuda', 6);
  const city = L('cities', 'Hamilton', 3);
  // The country's name is centred just right of the city's dot: the city's name goes left
  const placed = placeLabels([{ label: country, x: 470, y: 300 }, { label: city, x: 400, y: 300 }], view);
  assert.deepEqual(placed.map((p) => [p.label.name, p.side]), [['Bermuda', 'centre'], ['Hamilton', 'left']]);
  // The capital's dot right under its country's name: the country's name steps up, clear of both
  const both = placeLabels([{ label: country, x: 400, y: 300 }, { label: city, x: 402, y: 301 }], view);
  assert.deepEqual(both.map((p) => p.label.name), ['Bermuda', 'Hamilton']);
  assert.ok(both[0].oy < 0 && both[0].y1 < 301 - 4, JSON.stringify(both[0]));
  assert.ok(both[0].y1 < both[1].y0 || both[0].x1 < both[1].x0 || both[1].x1 < both[0].x0);
  // A dot under another city's name is not drawn at all
  const other = L('cities', 'Wide City Name', 1);
  assert.deepEqual(placeLabels([{ label: other, x: 380, y: 300 }, { label: city, x: 420, y: 301 }], view).map((p) => p.label.name), ['Wide City Name']);
  // On its own it sits to the right, and stays on a side it already has
  assert.equal(placeLabels([{ label: city, x: 400, y: 300 }], view)[0].side, 'right');
  assert.equal(placeLabels([{ label: city, x: 400, y: 300 }], { ...view, kept: new Map([[city.id, 'below']]) })[0].side, 'below');
});

test('placeLabels: a name already on screen keeps its place over an equal newcomer', () => {
  const a = L('cities', 'Aaa', 4);
  const b = L('cities', 'Bbb', 4);
  const cands = [{ label: a, x: 400, y: 300 }, { label: b, x: 404, y: 302 }];
  const view = { width: 1280, height: 720 };
  assert.equal(placeLabels(cands, view)[0].label.name, 'Aaa');
  assert.equal(placeLabels(cands, { ...view, kept: new Set([b.id]) })[0].label.name, 'Bbb');
});

test('order: countries before cities before water; capitals and main points first', () => {
  assert.ok(labelOrder(L('countries', 'X', 6)) < labelOrder(L('cities', 'Y', 0)));
  assert.ok(labelOrder(L('cities', 'Y', 9)) < labelOrder(L('water', 'Z', 0)));
  assert.ok(labelOrder(L('cities', 'Cap', 3, { capital: true })) < labelOrder(L('cities', 'Big', 2)));
  assert.ok(labelOrder(L('countries', 'X', 2)) < labelOrder(L('countries', 'X', 2, { main: false })));
  assert.ok(labelBox(L('countries', 'Long name here', 2)).w > labelBox(L('countries', 'Short', 2)).w);
});

test('names grow as the isometric view zooms out, all three layers together', () => {
  assert.equal(zoomTextScale(160), 1);
  assert.equal(zoomTextScale(700), 1);
  assert.ok(zoomTextScale(2400) > 1.1 && zoomTextScale(2400) < 1.35);
  assert.ok(Math.abs(zoomTextScale(4200) - 1.4) < 1e-9);
  assert.equal(zoomTextScale(7400), zoomTextScale(4200));
  for (let d = 200; d < 7400; d += 300) assert.ok(zoomTextScale(d + 300) >= zoomTextScale(d));
  // Zoomed right out, a river's name is drawn larger than a country's is close in
  assert.ok(LAYER_STYLE.water.size * zoomTextScale(7400) >= 17);
  const river = L('water', 'Rhine', 4);
  const grown = labelBox(river, 'centre', 1.4);
  const plain = labelBox(river, 'centre', 1);
  assert.ok(grown.h > plain.h * 1.39 && grown.w > plain.w * 1.2);
  // Bigger names need more room: two that fit side by side at 1x collide at 1.4x
  const pair = [{ label: L('water', 'Mississippi', 1), x: 400, y: 300 }, { label: L('water', 'Missouri River', 2), x: 510, y: 300 }];
  assert.equal(placeLabels(pair, { width: 1280, height: 720 }).length, 2);
  assert.equal(placeLabels(pair, { width: 1280, height: 720, scale: 1.4 }).length, 1);
});

test('the minimap: a handful of small names, all inside its circle', () => {
  const view = { width: 142, height: 142, scale: MINIMAP_LABELS.scale, limits: MINIMAP_LABELS.limits, pad: MINIMAP_LABELS.pad, edge: MINIMAP_LABELS.edge, round: true };
  const cands = [];
  for (let i = 0; i < 30; i++) cands.push({ label: L('cities', `C${i}`, 3), x: 12 + (i % 6) * 24, y: 12 + Math.floor(i / 6) * 28 });
  for (let i = 0; i < 4; i++) cands.push({ label: L('countries', `Land${i}`, 2), x: 40 + i * 20, y: 30 + i * 28 });
  for (let i = 0; i < 4; i++) cands.push({ label: L('water', `Lake${i}`, 2), x: 100 - i * 18, y: 40 + i * 24 });
  const placed = placeLabels(cands, view);
  const per = (layer) => placed.filter((p) => p.label.layer === layer).length;
  assert.deepEqual([per('countries'), per('cities'), per('water')], [1, 2, 1]);
  for (const p of placed) {
    for (const [x, y] of [[p.x0, p.y0], [p.x1, p.y0], [p.x0, p.y1], [p.x1, p.y1]]) {
      assert.ok(Math.hypot(x - 71, y - 71) <= 71, `${p.label.name} leaves the circle`);
    }
  }
  // A name in the square's corner is outside the round map
  assert.deepEqual(placeLabels([{ label: L('cities', 'Nook', 1), x: 8, y: 10 }], view), []);
  // Two points of one name are not both shown, even in so small a map
  const twice = [0, 1].map((n) => ({ label: L('countries', 'Chad', 2, { n }), x: 50 + n * 40, y: 50 + n * 40 }));
  assert.equal(placeLabels(twice, { ...view, limits: { countries: 3 } }).length, 1);
});

test('settings: all off at first, kept between visits, N turns all on or all off', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.deepEqual(loadLabelSettings(storage), { countries: false, cities: false, water: false });
  saveLabelSettings({ countries: true, cities: false, water: true }, storage);
  assert.deepEqual(loadLabelSettings(storage), { countries: true, cities: false, water: true });
  assert.deepEqual(toggleAll({ countries: false, cities: false, water: false }), { countries: true, cities: true, water: true });
  assert.deepEqual(toggleAll({ countries: false, cities: true, water: false }), { countries: false, cities: false, water: false });
  assert.deepEqual(loadLabelSettings({ getItem: () => '{bad' }), { countries: false, cities: false, water: false });
});

test('seas: drawn bigger than lakes, big ones from far out, gulfs and straits only closer in', () => {
  const sea = (name, rank) => L('water', name, rank, { kind: 'sea' });
  const lake = L('water', 'Lake Van', 3);
  assert.equal(styleKey(sea('Black Sea', 1)), 'sea');
  assert.equal(styleKey(lake), 'water');
  assert.ok(LAYER_STYLE.sea.size > LAYER_STYLE.water.size + 2);
  assert.ok(labelBox(sea('Black Sea', 1), 'centre').h > labelBox(lake, 'centre').h);
  assert.ok(labelBox(sea('Indian Ocean', 0), 'centre').h > labelBox(sea('Black Sea', 1), 'centre').h);
  // Far out: oceans and big seas (Black, Caspian, Mediterranean are rank 1), not straits
  assert.equal(showsAt(sea('Black Sea', 1), 550), true);
  assert.equal(showsAt(sea('Adriatic Sea', 3), 550), false);
  assert.equal(showsAt(sea('Adriatic Sea', 3), 300), true);
  assert.equal(showsAt(sea('Strait of Gibraltar', 4), 300), true);
  assert.equal(showsAt(sea('Dardanelles', 7), 150), false);
  assert.equal(showsAt(sea('Dardanelles', 7), 80), true);
  // A big sea goes before the cities, a strait after them, any sea before a lake
  assert.ok(labelOrder(sea('Black Sea', 1)) < labelOrder(L('cities', 'Odesa', 2)));
  assert.ok(labelOrder(L('cities', 'Odesa', 6)) < labelOrder(sea('Dardanelles', 7)));
  assert.ok(labelOrder(sea('Dardanelles', 7)) < labelOrder(L('water', 'Lake Van', 0)));
  // Seas have their own count, so a screen of lakes does not crowd the sea's name out
  const view = { width: 1280, height: 720 };
  const lakes = Array.from({ length: 30 }, (_, i) => ({ label: L('water', `Lake ${i}`, 2), x: 90 + (i % 10) * 118, y: 80 + Math.floor(i / 10) * 90 }));
  const placed = placeLabels([...lakes, { label: sea('Black Sea', 1), x: 640, y: 600 }], view);
  assert.ok(placed.some((p) => p.label.name === 'Black Sea'));
  assert.equal(placed.filter((p) => !p.label.kind).length, 9);
  // ...and in the minimap a sea is the one water it has room for
  const mini = { width: 142, height: 142, scale: MINIMAP_LABELS.scale, limits: MINIMAP_LABELS.limits, round: true, edge: 2, pad: 3 };
  const two = placeLabels([{ label: sea('Red Sea', 1), x: 71, y: 50 }, { label: L('water', 'Nile', 1), x: 71, y: 100 }], mini);
  assert.deepEqual(two.map((p) => p.label.name), ['Red Sea']);
});

test('states and provinces: a level below countries, in the countries layer', () => {
  const state = (name, n = 0) => L('countries', name, 3, { kind: 'state', n });
  const usa = L('countries', 'United States of America', 2);
  assert.equal(styleKey(state('Kansas')), 'state');
  assert.ok(LAYER_STYLE.state.size < LAYER_STYLE.countries.size && LAYER_STYLE.state.size > LAYER_STYLE.cities.size);
  assert.equal(showsAt(state('Kansas'), 600), true);
  assert.ok(labelOrder(usa) < labelOrder(state('Kansas')));
  assert.ok(labelOrder(L('countries', 'Bermuda', 6)) < labelOrder(state('Kansas')));
  assert.ok(labelOrder(state('Kansas')) < labelOrder(L('cities', 'Wichita', 0)));
  assert.ok(labelOrder(state('Kansas')) < labelOrder(L('water', 'Gulf of Mexico', 1, { kind: 'sea' })));
  const unpacked = unpackLabels('countries', { labels: [['Georgia', 3, [-83.4, 32.7], 'a'], ['Georgia', 5, [43.7, 41.9]]] });
  assert.deepEqual(unpacked.map((l) => [l.layer, l.kind]), [['countries', 'state'], ['countries', undefined]]);
  // States have their own count beside the countries'
  const view = { width: 1280, height: 720 };
  const cands = Array.from({ length: 12 }, (_, i) => ({ label: state(`State ${i}`), x: 150 + (i % 4) * 300, y: 120 + Math.floor(i / 4) * 200 }));
  cands.push({ label: usa, x: 640, y: 660 }, { label: L('countries', 'Canada', 2), x: 640, y: 40 });
  const placed = placeLabels(cands, view);
  assert.equal(placed.filter((p) => p.label.kind === 'state').length, 6);
  assert.equal(placed.filter((p) => !p.label.kind).length, 2);
  // The minimap has one place for a country or a state: the state you are in takes it
  const mini = { width: 142, height: 142, scale: MINIMAP_LABELS.scale, limits: MINIMAP_LABELS.limits, statesFirst: MINIMAP_LABELS.statesFirst, round: true, edge: 2, pad: 3 };
  const one = placeLabels([{ label: L('countries', 'Canada', 2), x: 71, y: 40 }, { label: state('Montana'), x: 71, y: 95 }], mini);
  assert.deepEqual(one.map((p) => p.label.name), ['Montana']);
  assert.deepEqual(placeLabels([{ label: L('countries', 'Chad', 2), x: 71, y: 60 }], mini).map((p) => p.label.name), ['Chad']);
});

test('close in: the small waters join, and more of them fit', () => {
  const pond = L('water', 'Thunersee', 11);
  assert.equal(showsAt(pond, FINE_WATER_KM + 1), false);
  assert.equal(showsAt(pond, FINE_WATER_KM), true);
  assert.equal(showsAt(L('water', 'Zürichsee', FINE_RANK - 1), 200), true);
  assert.equal(waterBoost(500), null);
  const view = { width: 1280, height: 720 };
  const lakes = Array.from({ length: 30 }, (_, i) => ({ label: L('water', `Lake ${i}`, 11), x: 90 + (i % 10) * 118, y: 80 + Math.floor(i / 10) * 90 }));
  assert.equal(placeLabels(lakes, view).length, 9);
  assert.equal(placeLabels(lakes, { ...view, boost: waterBoost(100) }).length, 14);
});

test('the shipped files: small, well formed, and Bermuda is on the map', () => {
  let bytes = 0;
  const all = {};
  for (const layer of LABEL_LAYERS) {
    all[layer] = [];
    for (const f of LAYER_FILES[layer]) {
      bytes += fs.statSync(file(f)).size;
      const labels = unpackLabels(layer, JSON.parse(fs.readFileSync(file(f), 'utf8')), f);
      assert.ok(labels.length > 1000, f);
      for (const l of labels) assert.ok(Math.abs(l.lon) <= 180 && Math.abs(l.lat) <= 90 && l.name, `${f} ${l.id}`);
      all[layer].push(...labels);
    }
    assert.equal(new Set(all[layer].map((l) => l.id)).size, all[layer].length, `${layer}: ids repeat`);
  }
  // 540 KB until the rivers were given cells of their own, an eighth of a tile each way (terragrok-8wq)
  // ...and 800 KB until GeoNames's names for 20,000 lakes went into water_fine.json (terragrok-8lf), which
  // is fetched only close in
  assert.ok(bytes < 1700 * 1024, `${bytes} bytes`);
  // A river is named often enough to be on a close screen wherever it is followed, and by the name the
  // world knows it by
  const rivers = (name) => all.water.filter((l) => l.name === name);
  assert.ok(rivers('Volga').length >= 40, `${rivers('Volga').length} Volgas`);
  assert.ok(rivers('White Nile').length >= 10 && rivers('Blue Nile').length >= 10);
  assert.equal(rivers('El Bahr el Abyad').length + rivers('Abay').length, 0);
  const index = Object.fromEntries(LABEL_LAYERS.map((l) => [l, buildLabelIndex(all[l])]));
  const near = (layer, lat, lon, reach = 0) => nearbyLabels(index[layer], lat, lon, reach).map((l) => l.name);
  assert.ok(near('countries', 32.3, -64.78).includes('Bermuda'));
  assert.ok(near('cities', 32.3, -64.78).includes('Hamilton'));
  assert.ok(near('countries', 36.13, -5.35).includes('Gibraltar'));
  assert.ok(near('countries', -8.5, 179.2).includes('Tuvalu'));
  assert.ok(near('water', 46.4, 6.5).includes('Lake Geneva'));
  assert.ok(near('water', 30.0, 31.2).includes('Nile'));
  // A country far bigger than the view is named in every part of it
  assert.ok(near('countries', 61.0, 105.0).includes('Russia'));
  assert.ok(near('countries', -25.0, 134.0).includes('Australia'));

  // The United States and Canada: states and provinces inside, the country's name only near its
  // borders and coasts
  const names = (lat, lon, reach = 0) => nearbyLabels(index.countries, lat, lon, reach);
  const kinds = (lat, lon, reach = 0) => names(lat, lon, reach).map((l) => `${l.kind === 'state' ? 'state' : 'country'}:${l.name}`);
  for (const [lat, lon, state] of [[38.5, -98.5, 'Kansas'], [41.5, -99.8, 'Nebraska'], [43.0, -107.5, 'Wyoming'], [54.5, -105.5, 'Saskatchewan'], [65.0, -150.0, 'Alaska']]) {
    const here = kinds(lat, lon); // the tile it is in: wider than the widest view
    assert.ok(here.includes(`state:${state}`), `${state}: ${here}`);
    assert.ok(!here.some((k) => k === 'country:United States of America' || k === 'country:Canada'), `${state}: a country name this far inside: ${here}`);
  }
  // Hawaii's islands each read Hawaii
  for (const [lat, lon] of [[19.6, -155.5], [21.45, -158.0], [22.05, -159.5]]) assert.ok(kinds(lat, lon).includes('state:Hawaii'), `${lat}, ${lon}`);
  // Along the 49th parallel: both countries, and the state and the province
  const border = kinds(49.0, -110.0, 1);
  for (const want of ['country:United States of America', 'country:Canada', 'state:Montana', 'state:Alberta']) assert.ok(border.includes(want), `${want}: ${border}`);
  // On a coast and on the Mexican border the country is named
  assert.ok(kinds(34.0, -118.5, 1).includes('country:United States of America'));
  assert.ok(kinds(25.8, -80.3, 1).includes('country:United States of America'));
  assert.ok(kinds(31.5, -106.5, 1).includes('country:Mexico') && kinds(31.5, -106.5, 1).includes('state:Texas'));
  // Georgia is a state and a country: both, each in its place
  assert.ok(kinds(32.7, -83.4).includes('state:Georgia') && kinds(42.0, 43.5).includes('country:Georgia'));
  // Other big countries are still named throughout
  assert.ok(kinds(-10.0, -52.0).includes('country:Brazil'));

  // Seas: the user's three, each a sea, and each named near any of its shores
  const seas = all.water.filter((l) => l.kind === 'sea');
  for (const [name, lat, lon] of [['Black Sea', 41.3, 36.5], ['Black Sea', 45.5, 31.0], ['Caspian Sea', 38.5, 51.0], ['Caspian Sea', 45.0, 50.0],
    ['Mediterranean Sea', 33.5, 28.0], ['Mediterranean Sea', 38.0, 3.0], ['Mediterranean Sea', 33.0, 34.0]]) {
    assert.ok(nearbyLabels(buildLabelIndex(seas), lat, lon, 1).some((l) => l.name === name), `${name} at ${lat}, ${lon}`);
  }
  // The Caspian is a lake in HydroLAKES and a sea in Natural Earth: here it is a sea, and only that
  const caspian = new Set(all.water.filter((l) => l.name === 'Caspian Sea').map((l) => l.kind));
  assert.deepEqual([...caspian], ['sea']);
  assert.equal(new Set(all.water.filter((l) => l.name === 'Caspian Sea').map((l) => l.id.split(':')[1])).size, 1);
  assert.ok(seas.some((l) => l.name === 'Southern Ocean' && l.rank === 0), 'oceans are written in ordinary case');
  // The small waters are in the fine file, the rest are not
  assert.ok(all.water.filter((l) => l.id.startsWith('water_fine:')).every((l) => l.rank >= FINE_RANK && !l.kind));
  assert.ok(all.water.filter((l) => l.id.startsWith('water:')).every((l) => l.rank < FINE_RANK || l.kind));
  // Lakes the tiles draw, named from HydroLAKES where Natural Earth has none
  assert.ok(near('water', 46.7, 7.72).includes('Thunersee'));
});
