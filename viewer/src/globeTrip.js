/**
 * What goes to the globe with the explorer, and back: the place, the tile the map was opened on, and
 * in the isometric view that view and its zoom. All in the pages' addresses. Pure: runs under node.
 */

import { pages } from './pages.js';

/** How far out the isometric camera may stand. */
export const ISO_DIST = { min: 160, max: 7400 };

/** The id of a tile of the Earth, Mercator or polar. */
export const TILE_ID = /^earth_(?:[ns]_)?x\d\d_y\d\d$/;

const isoQuery = (iso) => (iso ? `&view=iso&dist=${Math.round(iso.dist)}` : '');

/** The globe page, for an explorer at a place: `iso` ({ dist }) if they were in the isometric view. */
export function globeUrl({ lat, lon, home, iso = null }) {
  return `${pages.map}?earth=${lat.toFixed(4)},${lon.toFixed(4)}&home=${encodeURIComponent(home)}${isoQuery(iso)}`;
}

/** The explorer page, at a place, on the map of tile `id`. */
export function explorerUrl(id, lat, lon, iso = null) {
  return `${pages.ground}?world=${id}&at=${lat.toFixed(4)},${lon.toFixed(4)}${isoQuery(iso)}`;
}

/** The isometric view an address asks for: null if it does not, `dist` null if it names no zoom. */
export function isoFrom(search) {
  const q = new URLSearchParams(search);
  if (q.get('view') !== 'iso') return null;
  const dist = Number(q.get('dist'));
  return { dist: dist > 0 ? Math.min(ISO_DIST.max, Math.max(ISO_DIST.min, dist)) : null };
}

/**
 * The way back from the globe page's own address to the explorer, or null if it names no place.
 * @param {(place: {lat: number, lon: number}) => string | null} startIdOf  the baked tile to open for
 *        a place. Open sea has none: the tile the explorer had open does instead
 */
export function returnUrl(search, startIdOf) {
  const q = new URLSearchParams(search);
  const [lat, lon] = (q.get('earth') ?? '').split(',').map(Number);
  if (!q.get('earth')?.includes(',') || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const home = q.get('home');
  const id = startIdOf({ lat, lon }) ?? (TILE_ID.test(home ?? '') ? home : null);
  if (!id) return null;
  const iso = isoFrom(search);
  return explorerUrl(id, lat, lon, iso && { dist: iso.dist ?? 760 });
}
