// Names on the Earth map: countries, major cities, and water (seas, lakes and rivers), each a
// layer that can be turned on. The names are Natural Earth's (public domain) and, for lakes,
// HydroLAKES's (CC BY 4.0), cut down by experiments/build_map_labels.py to small files in
// public/labels/ that are fetched when a layer is first turned on. Each file is
//   { v: 1, labels: [[name, rank, [lon, lat, lon, lat, ...], kind?], ...] }
// rank is Natural Earth's (0 the most important; a capital city carries 100 less); kind "s"
// marks a sea, "a" a state or province; "r" a river and "g" a lake named from GeoNames (CC BY 4.0), which are
// drawn as any other water: those two marks are the build script's, to rebuild them alone. The United States and Canada are named by their
// states and provinces inside, and by their own name only near their borders and coasts (the
// build script's STATE_COUNTRIES decides which countries; nothing here needs to know). A big country, sea, lake or river has many points, one in every map cell it
// covers, so that one of them is on screen wherever you look; only one of a name's points is
// shown at a time. Water is two files: the small lakes and rivers (rank 10 and worse) are in
// water_fine.json, fetched only once the view is close enough to show them.
//
// This file is the part without a screen: reading the files, finding the names near a place,
// and choosing which of them fit. main.js projects and draws them. Pure: runs under node.

import { EARTH_GRID, lonLatToMerc } from './earthGrid.js';

export const LABEL_LAYERS = ['countries', 'cities', 'water'];
export const LAYER_TITLES = { countries: 'Countries', cities: 'Cities', water: 'Seas, lakes & rivers' };
/** The files a layer is made of; a "fine" file is wanted only when viewKm is FINE_WATER_KM or less. */
export const LAYER_FILES = { countries: ['countries'], cities: ['cities'], water: ['water', 'water_fine'] };
export const FINE_FILES = new Set(['water_fine']);
export const FINE_WATER_KM = 110;
export const FINE_RANK = 10;
export const CAPITAL_BONUS = 100;

/** Type size (px) and how many of a kind fit on a 1280 x 720 screen. Seas are part of the water
 *  layer but have their own look and their own count: bigger and wider-spaced than a lake. */
export const LAYER_STYLE = {
  countries: { size: 15, tracking: 0.16, max: 5, order: 0 },
  // A state or province: part of the countries layer, a level below a country and above a city
  state: { size: 13, tracking: 0.1, max: 6, order: 0.5 },
  cities: { size: 12, tracking: 0, max: 12, order: 2 },
  sea: { size: 15.5, tracking: 0.14, max: 3, order: 1 },
  water: { size: 12.5, tracking: 0.03, max: 9, order: 4 },
};

/** Which LAYER_STYLE entry a label is drawn and counted by. */
export function styleKey(label) {
  return label.kind === 'sea' || label.kind === 'state' ? label.kind : label.layer;
}

/** A layer's file, unpacked: one entry per point. `main` marks a name's first point. `file`
 *  keeps ids apart when a layer has more than one file. */
export function unpackLabels(layer, data, file = layer) {
  const out = [];
  if (!data || !Array.isArray(data.labels)) return out;
  for (const [n, entry] of data.labels.entries()) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !Array.isArray(entry[2])) continue;
    const [name, rawRank, pts, kind] = entry;
    const capital = layer === 'cities' && rawRank < 0;
    const rank = capital ? rawRank + CAPITAL_BONUS : rawRank;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const lon = pts[i];
      const lat = pts[i + 1];
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      // The entry's number is in the id: several lakes share a name (six Long Lakes)
      const label = { id: `${file}:${n}:${name}:${i / 2}`, layer, name, rank, capital, main: i === 0, lon, lat };
      if (kind === 's') label.kind = 'sea';
      if (kind === 'a') label.kind = 'state';
      out.push(label);
    }
  }
  return out;
}

/** The Earth tile (earthGrid.js) a place is in, as "gi,gj". */
function tileKey(lon, lat) {
  const { u, v } = lonLatToMerc(lon, lat);
  const gi = Math.min(EARTH_GRID - 1, Math.floor(u * EARTH_GRID));
  const gj = Math.min(EARTH_GRID - 1, Math.max(0, Math.floor(v * EARTH_GRID)));
  return { gi, gj };
}

/** Labels bucketed by Earth tile, for nearbyLabels. */
export function buildLabelIndex(labels) {
  const index = new Map();
  for (const l of labels) {
    const { gi, gj } = tileKey(l.lon, l.lat);
    const key = `${gi},${gj}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(l);
  }
  return index;
}

/** Poleward of this latitude, nearbyLabels looks all the way round (see there). */
export const POLAR_LABEL_LAT = 80;

/**
 * Every label within `reach` tiles of a place (the map joins up at 180 degrees). Poleward of
 * POLAR_LABEL_LAT a Mercator column is a sliver of longitude, and on a polar map a name a few
 * hundred km away can be at any longitude: there it takes every column, from `reach` rows
 * equatorward of the place up to the map's edge row (names past 85° sit in the edge row).
 */
export function nearbyLabels(index, lat, lon, reach = 2) {
  const { gi, gj } = tileKey(lon, lat);
  const out = [];
  const polar = Math.abs(lat) > POLAR_LABEL_LAT;
  const j0 = polar && lat > 0 ? 0 : gj - reach;
  const j1 = polar && lat < 0 ? EARTH_GRID - 1 : gj + reach;
  const span = polar ? EARTH_GRID : 2 * reach + 1;
  for (let j = Math.max(0, j0); j <= Math.min(EARTH_GRID - 1, j1); j++) {
    for (let k = 0; k < Math.min(span, EARTH_GRID); k++) {
      const i = polar ? k : (((gi - reach + k) % EARTH_GRID) + EARTH_GRID) % EARTH_GRID;
      const cell = index.get(`${i},${j}`);
      if (cell) for (const l of cell) out.push(l);
    }
  }
  return out;
}

/**
 * The least important rank a layer shows when the screen is `viewKm` kilometres across: far
 * out, only the big names; close in, all of them. Countries always show.
 */
export function rankLimit(layer, viewKm) {
  if (layer === 'cities') return viewKm > 420 ? 3 : viewKm > 220 ? 4 : viewKm > 110 ? 5 : 10;
  // Oceans and the big seas from far out; gulfs, bays and straits only closer in
  if (layer === 'sea') return viewKm > 420 ? 2 : viewKm > 220 ? 4 : viewKm > 110 ? 6 : 99;
  if (layer === 'water') return viewKm > 420 ? 4 : viewKm > 220 ? 6 : viewKm > FINE_WATER_KM ? FINE_RANK - 1 : 99;
  return 99;
}

/** Whether a label is in the running at this zoom (capitals always are). */
export function showsAt(label, viewKm) {
  return label.capital || label.rank <= rankLimit(styleKey(label), viewKm);
}

/** Close in there are more small waters to name and more room between them: half as many again. */
export function waterBoost(viewKm) {
  return viewKm <= 220 ? { water: 1.5 } : null;
}

/** Lower is placed first: countries, states and provinces, oceans and big seas, cities, lesser
 *  seas (gulfs, bays, straits), then lakes and rivers; within each by rank, with capitals ahead and a name's main
 *  point ahead of its repeats. */
export function labelOrder(label) {
  const key = styleKey(label);
  const order = key === 'sea' && label.rank > 2 ? 3 : LAYER_STYLE[key].order;
  return order * 1000 + label.rank * 10 - (label.capital ? 25 : 0) + (label.main ? 0 : 4);
}

/**
 * How much larger than LAYER_STYLE's sizes the isometric view draws its names, by how far out it
 * is zoomed (`dist` is the camera's distance, 160 nearest to 7400 farthest). Close in, the plain
 * size; far out the ground's own detail shrinks to nothing, and names 1.4 times the size read
 * as easily as they did close in. All three layers grow together, so they stay in proportion.
 */
export function zoomTextScale(dist) {
  const t = Math.min(1, Math.max(0, (dist - 700) / (4200 - 700)));
  return 1 + 0.4 * t * t * (3 - 2 * t);
}

/** The minimap is small: little type, and only a handful of names. */
export const MINIMAP_LABELS = { scale: 0.78, limits: { countries: 1, cities: 2, water: 1 }, pad: 3, edge: 2, statesFirst: true };

/** Where a city's name may sit round its dot, best first. Other names are centred on their point. */
export const CITY_SIDES = ['right', 'left', 'below', 'above'];

/** Roughly the box a name is drawn in, relative to its point, in px: good enough to keep labels
 *  off each other. `side` is one of CITY_SIDES (cities only); `scale` multiplies the type size. */
export function labelBox(label, side = 'right', scale = 1) {
  const style = LAYER_STYLE[styleKey(label)];
  // Capitals and the largest cities are drawn a little bigger; so are the oceans
  const bigger = (label.layer === 'cities' && (label.capital || label.rank <= 1)) || (label.kind === 'sea' && label.rank === 0);
  const size = (bigger ? style.size + 1.5 : style.size) * scale;
  const w = label.name.length * size * (0.56 + style.tracking) + 8;
  const h = size * 1.35;
  if (label.layer !== 'cities') return { dx: -w / 2, dy: -h / 2, w, h };
  if (side === 'left') return { dx: -7 - w, dy: -h / 2, w, h };
  if (side === 'below') return { dx: -w / 2, dy: 6, w, h };
  if (side === 'above') return { dx: -w / 2, dy: -6 - h, w, h };
  return { dx: 7, dy: -h / 2, w, h };
}

/**
 * Choose which labels to draw. `cands` are labels with a screen position: { label, x, y }.
 * Greedy, most important first: a label is dropped if it would leave the screen, touch one
 * already placed, come too near another point of the same name, or exceed its layer's count.
 * `kept` (ids on screen now, a Set, or a Map of id -> side) go first among equals and keep their
 * side, so names do not flicker as the map moves. Each result carries its box, its `side`, and
 * `oy` when the name is drawn that many px above or below its point (a country over its capital).
 * `scale` is the type's size (zoomTextScale); `limits` replaces the per-kind counts (seas count
 * as water, and states as countries, when it gives none for them); `statesFirst` places a state
 * ahead of a country (the minimap's one place for either goes to the state you are in); `boost`
 * multiplies the counts ({ water: 1.5 }); `round` keeps names inside the circle that fits the
 * box (the minimap).
 */
export function placeLabels(cands, { width, height, kept = new Set(), pad = 6, edge = 4, scale = 1, limits = null, statesFirst = false, boost = null, round = false }) {
  const area = Math.min(1.6, Math.max(0.5, (width * height) / (1280 * 720)));
  const groupOf = (label) => {
    const key = styleKey(label);
    if (limits && limits[key] === undefined) return key === 'sea' ? 'water' : key === 'state' ? 'countries' : key;
    return key;
  };
  const limit = (group) => (limits ? limits[group] ?? 0 : Math.max(2, Math.round(LAYER_STYLE[group].max * area * (boost?.[group] ?? 1))));
  // Two points of one name are kept nearly a screen's height apart: a name seen twice at a glance
  // reads as clutter ("UNITED STATES OF AMERICA" all over)
  const sameNameGap = Math.max(260 * Math.min(1, width / 800), Math.min(width, height) * 0.9);
  const radius = Math.min(width, height) / 2 - edge;
  const outside = (x, y) => Math.hypot(x - width / 2, y - height / 2) > radius;
  const sorted = cands
    .map((c) => ({ ...c, order: labelOrder(c.label) - (kept.has(c.label.id) ? 6 : 0) - (statesFirst && c.label.kind === 'state' ? 1000 : 0) }))
    .sort((a, b) => a.order - b.order || (a.label.id < b.label.id ? -1 : 1));
  const placed = [];
  const count = {};
  for (const c of sorted) {
    const layer = c.label.layer;
    const group = groupOf(c.label);
    if ((count[group] || 0) >= limit(group)) continue;
    // Another point of the same name close by: one is enough
    if (placed.some((p) => p.label.name === c.label.name && p.label.layer === layer && Math.hypot(p.x - c.x, p.y - c.y) < sameNameGap)) continue;
    // A city's dot must be clear, and its name takes the first side of the dot that is free
    const under = layer === 'cities' ? placed.find((p) => c.x > p.x0 - 4 && c.x < p.x1 + 4 && c.y > p.y0 - 4 && c.y < p.y1 + 4) : null;
    if (under) {
      // Under a country's name (a capital in a small country: Hamilton, Bermuda), the country's
      // name steps up or down out of the way if there is room; any other name stays and wins
      if (under.label.layer !== 'countries' || under.oy) continue;
      const h = under.y1 - under.y0;
      const moved = [c.y - 9 - h, c.y + 9]
        .map((y0) => ({ y0, y1: y0 + h }))
        .find((m) => m.y0 >= edge && m.y1 <= height - edge && !placed.some((p) => p !== under && under.x0 < p.x1 + pad && under.x1 > p.x0 - pad && m.y0 < p.y1 + pad && m.y1 > p.y0 - pad));
      if (!moved) continue;
      under.oy = moved.y0 - under.y0;
      under.y0 = moved.y0;
      under.y1 = moved.y1;
    }
    let fit = null;
    for (const side of layer === 'cities' ? CITY_SIDES : ['centre']) {
      const box = labelBox(c.label, side, scale);
      const x0 = c.x + box.dx;
      const y0 = c.y + box.dy;
      const x1 = x0 + box.w;
      const y1 = y0 + box.h;
      if (x0 < edge || y0 < edge || x1 > width - edge || y1 > height - edge) continue;
      if (round && (outside(x0, y0) || outside(x1, y0) || outside(x0, y1) || outside(x1, y1) || outside(c.x, c.y))) continue;
      if (placed.some((p) => x0 < p.x1 + pad && x1 > p.x0 - pad && y0 < p.y1 + pad && y1 > p.y0 - pad)) continue;
      // A name on screen stays on the side it has, unless that side is no longer free
      if (!fit || kept.get?.(c.label.id) === side) fit = { side, x0, y0, x1, y1 };
      if (!kept.get?.(c.label.id) || kept.get(c.label.id) === side) break;
    }
    if (!fit) continue;
    placed.push({ label: c.label, x: c.x, y: c.y, ...fit });
    count[group] = (count[group] || 0) + 1;
  }
  return placed;
}

const STORE_KEY = 'terragrok.mapNames';

/** Which layers are on: { countries, cities, water }, all off the first time. */
export function loadLabelSettings(storage = globalThis.localStorage) {
  const off = { countries: false, cities: false, water: false };
  try {
    const s = JSON.parse(storage?.getItem(STORE_KEY) || '{}');
    for (const layer of LABEL_LAYERS) off[layer] = s?.[layer] === true;
  } catch {
    // unreadable: all off
  }
  return off;
}

export function saveLabelSettings(settings, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(LABEL_LAYERS.map((l) => [l, settings[l] === true]))));
  } catch {
    // Private mode or storage full: the setting just lasts this visit
  }
}

/** N: all layers off if any is on, else all on. */
export function toggleAll(settings) {
  const any = LABEL_LAYERS.some((l) => settings[l]);
  return Object.fromEntries(LABEL_LAYERS.map((l) => [l, !any]));
}
