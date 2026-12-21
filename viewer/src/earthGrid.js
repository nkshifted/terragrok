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

/** Within this many degrees of latitude (5 m) of a pole, there is no longitude to give. */
const AT_POLE_DEG = ((5 / (40075017.0 / (2 * Math.PI))) * 180) / Math.PI;

/** "90°N" / "90°S" when (lat) is at a pole, else null. */
function poleText(lat) {
  return 90 - Math.abs(lat) <= AT_POLE_DEG ? `90°${lat >= 0 ? 'N' : 'S'}` : null;
}

export function formatLatLon(lat, lon) {
  const pole = poleText(lat);
  if (pole) return pole;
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

// ---- Close-ups: single places baked far finer than the planet's tiles (earth_closeup.py).
// A close-up is a square of `km` real kilometres centred on (lat, lon), drawn across one
// EARTH_WORLD_SPAN like a tile. An entry of earth_closeups.json is { id, name, lat, lon, km }.

const EARTH_CIRCUMFERENCE_M = 40075017.0;

/** Half the close-up's width on the Mercator square (which stretches ground by 1 / cos(lat)). */
function closeupHalf(c) {
  return (0.5 * c.km * 1000.0) / (EARTH_CIRCUMFERENCE_M * Math.cos((c.lat * Math.PI) / 180));
}

/** Where (lat, lon) falls in a close-up's own world coordinates; `inside` when it is within it. */
export function closeupXZ(c, lat, lon) {
  const p = lonLatToMerc(lon, lat);
  const o = lonLatToMerc(c.lon, c.lat);
  const half = closeupHalf(c);
  const x = ((p.u - o.u) / (2 * half)) * EARTH_WORLD_SPAN;
  const z = ((p.v - o.v) / (2 * half)) * EARTH_WORLD_SPAN;
  const edge = EARTH_WORLD_SPAN * 0.5;
  return { x, z, inside: Math.abs(x) <= edge && Math.abs(z) <= edge };
}

/** The (lat, lon) of a point of a close-up's world. */
export function closeupLatLon(c, x, z) {
  const o = lonLatToMerc(c.lon, c.lat);
  const half = closeupHalf(c);
  return mercToLonLat(o.u + (x / EARTH_WORLD_SPAN) * 2 * half, o.v + (z / EARTH_WORLD_SPAN) * 2 * half);
}

/** The close-up that shows (lat, lon), keeping `margin` (0..0.5 of its width) clear of its
 *  edge so the explorer does not arrive with their back to the end of the world; the one
 *  whose centre is nearest if several do. */
export function closeupAt(list, lat, lon, margin = 0.06) {
  let best = null;
  let bestD = Infinity;
  const limit = EARTH_WORLD_SPAN * (0.5 - margin);
  for (const c of list || []) {
    const p = closeupXZ(c, lat, lon);
    const d = Math.max(Math.abs(p.x), Math.abs(p.z));
    if (d <= limit && d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

/** "45.9766°N 7.6585°E": four decimals is about ten metres. */
export function formatLatLonPrecise(lat, lon) {
  const pole = poleText(lat);
  if (pole) return pole;
  return `${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? 'E' : 'W'}`;
}

/** "64.123456, -22.123456": for the clipboard, in the form parseLatLon and map sites read. */
export function formatLatLonCopy(lat, lon) {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  const fix = (v) => {
    const t = v.toFixed(6);
    return Number(t) === 0 ? (0).toFixed(6) : t;
  };
  return `${fix(lat)}, ${fix(wrapped)}`;
}

/**
 * A place someone typed, as { lat, lon }, or null if it does not read as one. Latitude first:
 * "45.98, 7.66", "45.98 7.66", "45.98N 7.66E", "33.9° S, 18.4° E", "-33.9 18.4".
 */
export function parseLatLon(text) {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*°?\s*([NSns])?[\s,;]+(-?\d+(?:\.\d+)?)\s*°?\s*([EWew])?\s*$/.exec(String(text));
  if (!m) return null;
  let lat = Number(m[1]);
  let lon = Number(m[3]);
  if (m[2] && /s/i.test(m[2])) lat = -Math.abs(lat);
  if (m[4] && /w/i.test(m[4])) lon = -Math.abs(lon);
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return null;
  return { lat, lon };
}
