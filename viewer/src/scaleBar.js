// The isometric view's scale bar: how far a stretch of the screen is on the ground, as on a paper
// map. No three.js or DOM here (main.js measures the view and draws the bar): it runs under node.
import { EARTH_GRID, EARTH_WORLD_SPAN } from './earthGrid.js';

const EARTH_CIRCUMFERENCE_M = 40_075_017.0; // earth_grid.EARTH_CIRCUMFERENCE_M

/**
 * Real metres of ground across one world unit, at latitude `lat` (degrees; ignored off Earth).
 * An Earth close-up spans its `km` of true ground (earth_closeup.py), at any latitude; an Earth map
 * tile is a Mercator 80th of the world, so it covers less ground towards the poles; any other
 * world is drawn in world metres.
 */
export function groundMetresPerUnit(meta, lat) {
  const closeupKm = meta?.closeup?.km;
  if (typeof closeupKm === 'number' && closeupKm > 0) return (closeupKm * 1000) / EARTH_WORLD_SPAN;
  if (meta?.earth) {
    return (EARTH_CIRCUMFERENCE_M / (EARTH_GRID * EARTH_WORLD_SPAN)) * Math.cos(((lat ?? 0) * Math.PI) / 180);
  }
  return 1;
}

/** "500 m", "1 km", "20 km". */
export function formatDistance(metres) {
  return metres >= 1000 ? `${+(metres / 1000).toPrecision(3)} km` : `${+metres.toPrecision(3)} m`;
}

const FOOT_M = 0.3048;
const MILE_M = 1609.344;

/** The longest 1, 2 or 5 times a power of ten that is at most `most`. */
function niceStep(most) {
  const pow = 10 ** Math.floor(Math.log10(most));
  const step = [5, 2, 1].find((k) => k * pow <= most * (1 + 1e-12)) ?? 1;
  return +(step * pow).toPrecision(12);
}

/**
 * The bar for a view where one screen pixel is `metresPerPx` of ground: the longest 1, 2 or 5
 * times a power of ten that fits in `maxPx`, so it always fills 40-100% of its room. `units` is
 * 'metric' (m below a kilometre, then km) or 'imperial' (ft below a mile, then mi).
 * {metres, px, label}, or null when the scale cannot be measured.
 */
export function niceScale(metresPerPx, maxPx, units = 'metric') {
  if (!(metresPerPx > 0) || !Number.isFinite(metresPerPx)) return null;
  const most = metresPerPx * maxPx;
  let metres;
  let label;
  if (units === 'imperial') {
    const unit = most >= MILE_M ? MILE_M : FOOT_M;
    const n = niceStep(most / unit);
    metres = n * unit;
    label = `${n} ${unit === MILE_M ? 'mi' : 'ft'}`;
  } else {
    metres = niceStep(most);
    label = formatDistance(metres);
  }
  return { metres, px: metres / metresPerPx, label };
}

const UNITS_KEY = 'terragrok.scaleUnits';

/** The scale bar's units as last chosen in this browser: 'imperial' or 'metric' (the default). */
export function loadScaleUnits(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(UNITS_KEY) === 'imperial' ? 'imperial' : 'metric';
  } catch {
    return 'metric';
  }
}

export function saveScaleUnits(units, storage = globalThis.localStorage) {
  try {
    storage?.setItem(UNITS_KEY, units);
  } catch {
    // Private mode or storage full: the choice just lasts this visit
  }
}
