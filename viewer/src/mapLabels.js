// Names on the Earth map: countries, major cities, lakes and rivers, each a layer that can be
// turned on. The names are Natural Earth's (public domain), cut down by
// experiments/build_map_labels.py to three small files in public/labels/ that are fetched when
// a layer is first turned on. Each file is
//   { v: 1, labels: [[name, rank, [lon, lat, lon, lat, ...]], ...] }
// rank is Natural Earth's (0 the most important; a capital city carries 100 less). A big
// country, lake or river has many points, one in every map cell it covers, so that one of them
// is on screen wherever you look; only one of a name's points is shown at a time.
//
// This file is the part without a screen: reading the files, finding the names near a place,
// and choosing which of them fit. main.js projects and draws them. Pure: runs under node.

import { EARTH_GRID, lonLatToMerc } from './earthGrid.js';

export const LABEL_LAYERS = ['countries', 'cities', 'water'];
export const LAYER_TITLES = { countries: 'Countries', cities: 'Cities', water: 'Lakes & rivers' };
export const CAPITAL_BONUS = 100;

/** Type size (px) and how many of a layer fit on a 1280 x 720 screen. */
export const LAYER_STYLE = {
  countries: { size: 15, tracking: 0.16, max: 5, order: 0 },
  cities: { size: 12, tracking: 0, max: 12, order: 1 },
  water: { size: 12.5, tracking: 0.03, max: 9, order: 2 },
};

/** A layer's file, unpacked: one entry per point. `main` marks a name's first point. */
export function unpackLabels(layer, data) {
  const out = [];
  if (!data || !Array.isArray(data.labels)) return out;
  for (const entry of data.labels) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !Array.isArray(entry[2])) continue;
    const [name, rawRank, pts] = entry;
    const capital = layer === 'cities' && rawRank < 0;
    const rank = capital ? rawRank + CAPITAL_BONUS : rawRank;
    for (let i = 0; i + 1 < pts.length; i += 2) {
      const lon = pts[i];
      const lat = pts[i + 1];
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      out.push({ id: `${layer}:${name}:${i / 2}`, layer, name, rank, capital, main: i === 0, lon, lat });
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

/** Every label within `reach` tiles of a place (the map joins up at 180 degrees). */
export function nearbyLabels(index, lat, lon, reach = 2) {
  const { gi, gj } = tileKey(lon, lat);
  const out = [];
  for (let dj = -reach; dj <= reach; dj++) {
    const j = gj + dj;
    if (j < 0 || j >= EARTH_GRID) continue;
    for (let di = -reach; di <= reach; di++) {
      const i = (((gi + di) % EARTH_GRID) + EARTH_GRID) % EARTH_GRID;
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
  if (layer === 'water') return viewKm > 420 ? 4 : viewKm > 220 ? 6 : viewKm > 110 ? 8 : 10;
  return 99;
}

/** Whether a label is in the running at this zoom (capitals always are). */
export function showsAt(label, viewKm) {
  return label.capital || label.rank <= rankLimit(label.layer, viewKm);
}

/** Lower is placed first: countries, then cities, then water; within a layer by rank, with
 *  capitals ahead and a name's main point ahead of its repeats. */
export function labelOrder(label) {
  const style = LAYER_STYLE[label.layer];
  return style.order * 1000 + label.rank * 10 - (label.capital ? 25 : 0) + (label.main ? 0 : 4);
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
export const MINIMAP_LABELS = { scale: 0.78, limits: { countries: 1, cities: 2, water: 1 }, pad: 3, edge: 2 };

/** Where a city's name may sit round its dot, best first. Other names are centred on their point. */
export const CITY_SIDES = ['right', 'left', 'below', 'above'];

/** Roughly the box a name is drawn in, relative to its point, in px: good enough to keep labels
 *  off each other. `side` is one of CITY_SIDES (cities only); `scale` multiplies the type size. */
export function labelBox(label, side = 'right', scale = 1) {
  const style = LAYER_STYLE[label.layer];
  const size = (label.layer === 'cities' && (label.capital || label.rank <= 1) ? style.size + 1.5 : style.size) * scale;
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
 * `scale` is the type's size (zoomTextScale); `limits` replaces the per-layer counts; `round`
 * keeps names inside the circle that fits the box (the minimap).
 */
export function placeLabels(cands, { width, height, kept = new Set(), pad = 6, edge = 4, scale = 1, limits = null, round = false }) {
  const area = Math.min(1.6, Math.max(0.5, (width * height) / (1280 * 720)));
  const limit = (layer) => (limits ? limits[layer] ?? 0 : Math.max(2, Math.round(LAYER_STYLE[layer].max * area)));
  const sameNameGap = Math.max(260 * Math.min(1, width / 800), Math.min(width, height) * 0.62);
  const radius = Math.min(width, height) / 2 - edge;
  const outside = (x, y) => Math.hypot(x - width / 2, y - height / 2) > radius;
  const sorted = cands
    .map((c) => ({ ...c, order: labelOrder(c.label) - (kept.has(c.label.id) ? 6 : 0) }))
    .sort((a, b) => a.order - b.order || (a.label.id < b.label.id ? -1 : 1));
  const placed = [];
  const count = {};
  for (const c of sorted) {
    const layer = c.label.layer;
    if ((count[layer] || 0) >= limit(layer)) continue;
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
    count[layer] = (count[layer] || 0) + 1;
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
