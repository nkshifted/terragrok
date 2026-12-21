// The Earth world's two kinds of map, as frames the explorer can read positions through: the
// Mercator square (earthGrid.js) and a polar stereographic map per pole. The polar arithmetic is
// experiments/earth_polar.py, which documents it; keep the two in step. Pure: runs under node.
//
// A frame works in the home tile's own world coordinates (x east, z south of the tile's centre on
// Mercator; x, z of the polar map, shifted to the tile's centre, on a polar map), as the explorer
// does.
import { EARTH_GRID, EARTH_WORLD_SPAN, earthTileAt, lonLatToMerc, mercToLonLat } from './earthGrid.js';

const EARTH_CIRCUMFERENCE_M = 40075017.0; // earth_grid.EARTH_CIRCUMFERENCE_M
const R_M = EARTH_CIRCUMFERENCE_M / (2 * Math.PI);
const RAD = Math.PI / 180;

export const POLAR_GRID = 35;
export const POLE_TILE = 17;
export const SWITCH_LAT_DEG = 83.0;
export const SWITCH_MARGIN_DEG = 0.05;

/** Mercator's true ground metres per world unit at latitude `lat` (degrees). */
function mercGroundMPerUnit(lat) {
  return (EARTH_CIRCUMFERENCE_M / (EARTH_GRID * EARTH_WORLD_SPAN)) * Math.cos((lat ?? 0) * RAD);
}

/** Projected metres per world unit on a polar map: ground scale equals Mercator's at the switch. */
export const PROJ_M_PER_UNIT = (mercGroundMPerUnit(SWITCH_LAT_DEG) * 2) / (1 + Math.sin(SWITCH_LAT_DEG * RAD));

function southSign(pole) {
  if (pole !== 'n' && pole !== 's') throw new Error(`pole must be 'n' or 's', not ${pole}`);
  return pole === 's' ? -1 : 1;
}

/** (lon, lat) degrees -> {x, z} world units from the pole. */
export function polarLonLatToXZ(pole, lon, lat) {
  const s = southSign(pole);
  const lam = lon * RAD;
  const phi = Math.abs(lat) * RAD;
  const r = (2 * R_M * Math.tan(Math.PI / 4 - phi / 2)) / PROJ_M_PER_UNIT;
  return { x: r * Math.sin(lam), z: s * r * Math.cos(lam) };
}

/** {x, z} world units from the pole -> {lon, lat} degrees. The pole itself gives lon 0. */
export function polarXZToLonLat(pole, x, z) {
  const s = southSign(pole);
  const r = Math.hypot(x, z);
  const lon = r === 0 ? 0 : Math.atan2(x, s * z) / RAD;
  const lat = (Math.PI / 2 - 2 * Math.atan((r * PROJ_M_PER_UNIT) / (2 * R_M))) / RAD;
  return { lon, lat: s * lat };
}

/** True ground metres per world unit on a polar map at this latitude (either hemisphere). */
function polarGroundMPerUnit(lat) {
  return (PROJ_M_PER_UNIT * (1 + Math.sin(Math.abs(lat ?? 90) * RAD))) / 2;
}

export function polarTileId(pole, i, j) {
  southSign(pole);
  const pad = (v) => String(v).padStart(2, '0');
  return `earth_${pole}_x${pad(i)}_y${pad(j)}`;
}

/** Radians from the polar map's -z axis to true north at (x, z) (pole-relative), toward +x. */
function polarNorthAngle(pole, x, z) {
  const s = southSign(pole);
  const r = Math.hypot(x, z);
  if (r === 0) return 0;
  const nx = (-s * x) / r;
  const nz = (-s * z) / r;
  return Math.atan2(nx, -nz);
}

/**
 * The tile that shows a place: a polar tile poleward of SWITCH_LAT_DEG, else Mercator.
 * {id, kind: 'merc' | 'n' | 's', i, j}.
 */
export function earthTileFor(lat, lon) {
  if (Math.abs(lat) > SWITCH_LAT_DEG) {
    const pole = lat > 0 ? 'n' : 's';
    const { x, z } = polarLonLatToXZ(pole, lon, lat);
    const i = Math.floor(x / EARTH_WORLD_SPAN + POLE_TILE + 0.5);
    const j = Math.floor(z / EARTH_WORLD_SPAN + POLE_TILE + 0.5);
    return { id: polarTileId(pole, i, j), kind: pole, i, j };
  }
  const m = lonLatToMerc(lon, lat);
  const t = earthTileAt(m.u, m.v);
  return { id: t.id, kind: 'merc', i: t.gi, j: t.gj };
}

function mercFrame(gi, gj) {
  return {
    kind: 'merc',
    toLatLon(x, z) {
      const u = (gi + 0.5 + x / EARTH_WORLD_SPAN) / EARTH_GRID;
      const v = Math.min(Math.max((gj + 0.5 + z / EARTH_WORLD_SPAN) / EARTH_GRID, 0), 1);
      return mercToLonLat(((u % 1) + 1) % 1, v);
    },
    toXZ(lat, lon) {
      const m = lonLatToMerc(lon, lat);
      // East of the home tile the short way round: the map joins up at 180 degrees
      const east = ((((m.u * EARTH_GRID - gi - 0.5 + EARTH_GRID / 2) % EARTH_GRID) + EARTH_GRID) % EARTH_GRID) - EARTH_GRID / 2;
      return { x: east * EARTH_WORLD_SPAN, z: (m.v * EARTH_GRID - gj - 0.5) * EARTH_WORLD_SPAN };
    },
    northAngle: () => 0,
    groundMPerUnit: mercGroundMPerUnit,
  };
}

function polarFrame(pole, pi, pj) {
  const s = southSign(pole);
  // The home tile's centre, from the pole
  const ox = (pi - POLE_TILE) * EARTH_WORLD_SPAN;
  const oz = (pj - POLE_TILE) * EARTH_WORLD_SPAN;
  return {
    kind: pole,
    toLatLon(x, z) {
      return polarXZToLonLat(pole, x + ox, z + oz);
    },
    /** null for a place in the other hemisphere: it is not on this map. */
    toXZ(lat, lon) {
      if (!(s * lat > 0)) return null;
      const p = polarLonLatToXZ(pole, lon, lat);
      return { x: p.x - ox, z: p.z - oz };
    },
    northAngle(x, z) {
      return polarNorthAngle(pole, x + ox, z + oz);
    },
    groundMPerUnit: polarGroundMPerUnit,
  };
}

/** The frame of an Earth tile's meta (`meta.earth`), or null for any other world. */
export function frameOf(meta) {
  const e = meta?.earth;
  if (!e) return null;
  if (e.polar) return polarFrame(e.polar, e.pi, e.pj);
  return mercFrame(e.gi, e.gj);
}
