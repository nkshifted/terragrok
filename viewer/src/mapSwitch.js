// The explorer's automatic switch between the Mercator map and a polar map at SWITCH_LAT_DEG,
// with SWITCH_MARGIN_DEG of hysteresis either way so lingering at the line cannot flap. Both
// maps are conformal, so at any point they differ by a scale and a turn: the switch keeps the
// place and the true heading, and turns every yaw by the difference in where north points.
// Pure: runs under node.
import { POLE_TILE, SWITCH_LAT_DEG, SWITCH_MARGIN_DEG, earthTileFor, frameOf, polarTileId } from './earthFrame.js';
import { EARTH_GRID, earthTileId } from './earthGrid.js';

/** Within this many degrees of latitude (5 m) of a pole, there is no north to point at. */
const AT_POLE_DEG = ((5 / (40075017.0 / (2 * Math.PI))) * 180) / Math.PI;

export function atPole(lat) {
  return 90 - Math.abs(lat) <= AT_POLE_DEG;
}

/**
 * The camera yaw (the explorer's convention: the camera looks along (-sin yaw, -cos yaw)) that
 * faces true north at (x, z). 0 on Mercator, whose north is the map's -z.
 */
export function trueNorthYaw(meta, x, z) {
  const f = frameOf(meta);
  return f ? 0 - f.northAngle(x, z) : 0;
}

/** (x, z, yaw) on `fromMeta`'s map, as the same place and true heading on `toMeta`'s, or null. */
export function carryAcross(fromMeta, x, z, yaw, toMeta) {
  const { lat, lon } = frameOf(fromMeta).toLatLon(x, z);
  const p = frameOf(toMeta).toXZ(lat, lon);
  if (!p) return null;
  const turn = trueNorthYaw(toMeta, p.x, p.z) - trueNorthYaw(fromMeta, x, z);
  return { x: p.x, z: p.z, yaw: yaw + turn, turn };
}

/**
 * A world-fixed azimuth (degrees, a direction (sin az, cos az) in x, z: the sun's) carried by a
 * switch's `turn` (radians). Yaw and this azimuth turn the same way, so the sun keeps its bearing
 * from true north and the light does not swing when the map changes under it. In [0, 360).
 */
export function carryAzimuth(azimDeg, turn) {
  const a = azimDeg + (turn * 180) / Math.PI;
  return ((a % 360) + 360) % 360;
}

/**
 * What the switch reads from earth_manifest.json: Mercator's baked tiles ("gi,gj") and the polar
 * maps it lists (`polar[pole]`); a manifest without a `polar` key has none.
 */
export function switchManifestOf(m) {
  const tiles = Array.isArray(m?.tiles) ? m.tiles : [];
  const polar = m?.polar && typeof m.polar === 'object' ? m.polar : {};
  return { mercBaked: new Set(tiles.map(([i, j]) => `${i},${j}`)), polar };
}

function polarHomeMeta(pole) {
  return { id: polarTileId(pole, POLE_TILE, POLE_TILE), earth: { polar: pole, grid: 35, pi: POLE_TILE, pj: POLE_TILE } };
}

/** The baked Mercator tile nearest (gi, gj), the map wrapping east-west; (gi, gj) without a list. */
function nearestBaked(gi, gj, baked) {
  if (!baked || baked.size === 0 || baked.has(`${gi},${gj}`)) return { gi, gj };
  let best = null;
  for (const key of baked) {
    const [i, j] = key.split(',').map(Number);
    const di = ((((i - gi + EARTH_GRID / 2) % EARTH_GRID) + EARTH_GRID) % EARTH_GRID) - EARTH_GRID / 2;
    const dj = j - gj;
    const score = [Math.max(Math.abs(di), Math.abs(dj)), Math.hypot(di, dj)];
    if (!best || score[0] < best.score[0] || (score[0] === best.score[0] && score[1] < best.score[1])) best = { gi: i, gj: j, score };
  }
  return best;
}

/** Poleward of these, open water can be opened from the globe or by "Go to", not only land: as far
 *  from each pole as there is ice on the sea (seaIce.js). */
export const SEA_START_LAT_DEG = { north: 70, south: 63 };

/**
 * The id of the baked tile to open the explorer on for a place (`&at=` then names the place, which
 * may be outside that tile), or null where there is nowhere to start. `manifest` is
 * switchManifestOf's. A baked place opens its own tile. Open sea has no files, so near the poles
 * it opens from a baked home: the pole's tile on a polar map, the nearest baked one on Mercator.
 */
export function startTileFor(lat, lon, { mercBaked, polar }) {
  const t = earthTileFor(lat, lon);
  if (t.kind !== 'merc') {
    const list = polar[t.kind]?.tiles;
    if (!list) return null;
    return list.some(([i, j]) => i === t.i && j === t.j) ? t.id : polarTileId(t.kind, POLE_TILE, POLE_TILE);
  }
  if (mercBaked.has(`${t.i},${t.j}`)) return t.id;
  if (Math.abs(lat) < SEA_START_LAT_DEG[lat > 0 ? 'north' : 'south'] || mercBaked.size === 0) return null;
  const { gi, gj } = nearestBaked(t.i, t.j, mercBaked);
  return earthTileId(gi, gj);
}

/**
 * Where the switch takes the explorer standing at (x, z) facing `yaw` on `meta`'s map, or null
 * while it stays: Mercator -> polar poleward of 83.05°, polar -> Mercator equatorward of 82.95°.
 * The polar map's home is its pole tile (always baked); Mercator's is the tile underfoot, or
 * with `opts.mercBaked` (a Set of "gi,gj") the nearest baked tile, since a home must have files.
 * With `opts.polar` (the manifest's `polar` object), Mercator -> polar only to a map it lists.
 * @returns {null | {worldId: string, meta: object, x: number, z: number, yaw: number, turn: number}}
 */
export function switchTarget(meta, x, z, yaw, opts = {}) {
  const f = frameOf(meta);
  if (!f) return null;
  const { lat, lon } = f.toLatLon(x, z);
  let to;
  if (f.kind === 'merc') {
    if (!(Math.abs(lat) > SWITCH_LAT_DEG + SWITCH_MARGIN_DEG)) return null;
    const pole = lat > 0 ? 'n' : 's';
    if (opts.polar && !opts.polar[pole]) return null;
    to = polarHomeMeta(pole);
  } else {
    if (!(Math.abs(lat) < SWITCH_LAT_DEG - SWITCH_MARGIN_DEG)) return null;
    const under = earthTileFor(lat, lon);
    const { gi, gj } = nearestBaked(under.i, under.j, opts.mercBaked);
    to = { id: earthTileId(gi, gj), earth: { gi, gj, grid: EARTH_GRID } };
  }
  const p = carryAcross(meta, x, z, yaw, to);
  return { worldId: to.id, meta: to, ...p };
}
