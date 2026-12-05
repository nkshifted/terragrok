// The Earth world's tile grid, for the pages that pick a place on it. The same arithmetic as
// experiments/earth_grid.py, which documents it; keep the two in step. Pure: runs under node.

export const EARTH_GRID = 80;
export const EARTH_WORLD_SPAN = 4800;

/** (lon, lat) in degrees -> position 0..1 on the Mercator square (u east, v south). */
export function lonLatToMerc(lonDeg, latDeg) {
  const maxLat = (Math.atan(Math.sinh(Math.PI)) * 180) / Math.PI;
  const lat = (Math.max(-maxLat, Math.min(maxLat, latDeg)) * Math.PI) / 180;
  const u = (((lonDeg + 180) / 360) % 1 + 1) % 1;
  const v = 0.5 - Math.log(Math.tan(Math.PI / 4 + lat / 2)) / (2 * Math.PI);
  return { u, v };
}

export function mercToLonLat(u, v) {
  return {
    lon: u * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI,
  };
}

export function earthTileId(gi, gj) {
  const wrapped = ((gi % EARTH_GRID) + EARTH_GRID) % EARTH_GRID;
  return `earth_x${String(wrapped).padStart(2, '0')}_y${String(gj).padStart(2, '0')}`;
}

/**
 * The tile holding a Mercator position, and where in it: x east and z south of the tile's
 * centre, in the explorer's world metres.
 */
export function earthTileAt(u, v) {
  const gi = Math.min(EARTH_GRID - 1, Math.max(0, Math.floor(u * EARTH_GRID)));
  const gj = Math.min(EARTH_GRID - 1, Math.max(0, Math.floor(v * EARTH_GRID)));
  return {
    gi,
    gj,
    id: earthTileId(gi, gj),
    x: (u * EARTH_GRID - gi - 0.5) * EARTH_WORLD_SPAN,
    z: (v * EARTH_GRID - gj - 0.5) * EARTH_WORLD_SPAN,
  };
}

export function formatLatLon(lat, lon) {
  return `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;
}

/** Places worth a first visit: [name, lat, lon]. */
export const EARTH_PLACES = [
  ['Matterhorn', 45.976, 7.658],
  ['Mount Everest', 27.988, 86.925],
  ['Grand Canyon', 36.1, -112.1],
  ['Nile Delta', 30.9, 31.1],
  ['Mississippi Delta', 29.5, -90.0],
  ['Mount Fuji', 35.36, 138.73],
  ['Kilimanjaro', -3.07, 37.35],
  ['Lake Baikal', 53.5, 108.0],
  ['Norwegian fjords', 61.2, 6.8],
  ['Patagonia', -49.3, -73.0],
];
