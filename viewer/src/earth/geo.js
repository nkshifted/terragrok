// Distances on the globe.

const EARTH_RADIUS_M = 6371008.8; // the mean radius

const rad = (deg) => (deg * Math.PI) / 180;

/** Metres along the great circle from `a` to `b`, each { lat, lon } in degrees. */
export function distanceMetres(a, b) {
  const sinLat = Math.sin(rad(b.lat - a.lat) / 2);
  const sinLon = Math.sin(rad(b.lon - a.lon) / 2);
  const h = sinLat * sinLat + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * sinLon * sinLon;
  // Rounding can take it a hair over 1 between opposite sides of the Earth
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(Math.min(1, h)));
}
