import { isMountainIce } from './iceLayer.js';
import { iceSummerC, SUMMER_GUESS_C } from './iceShading.js';
import { LOOKS } from './landLooks.js';
import { snowShare } from './snowLine.js';
import { NOT_SEA_MASK } from './vehiclePhysics.js';

// The zone name for a sea cell. The shelf edge sits about 200 m down on an Earth tile, which is
// -10 world metres at the viewer's scale, so water shallower than that keeps the old name.
export const DEEP_OCEAN_BELOW = -10;

/** `elevWorld` is the cell's elevation in world metres. */
export function seaZone(elevWorld) {
  return elevWorld < DEEP_OCEAN_BELOW ? 'Deep Ocean' : 'Ocean Shallows';
}

/**
 * Is this cell sea: ground under the sea's surface (0) that the lake mask does not cut off from
 * it. Height alone will not do on an Earth tile, where 0.5 world metres is 17 m of dry land.
 */
export function isSeaCell(elevWorld, lakeMask) {
  return elevWorld < 0 && lakeMask <= NOT_SEA_MASK;
}

/** On foot in the sea's shallows: the ground is under the surface, and it is sea. */
export function wadingInSea(groundY, lakeMask) {
  return isSeaCell(groundY, lakeMask);
}

// The lake mask above which a point reads as a lake
export const LAKE_ZONE_MASK = 0.4;

/**
 * Is this a mountain glacier: mapped ice, at least half a cell of it, on dry ground? `code` is the
 * ice layer's and `alpha` the climate's (iceLayer.js); an ice sheet is not one (BedMachine's alpha).
 */
export function onGlacier({ elev, lake, code, alpha }) {
  return !isSeaCell(elev, lake) && lake <= LAKE_ZONE_MASK && isMountainIce(code, alpha);
}

// The slope, in degrees, over which ground is a cliff
const CLIFF_DEG = 28;
// Where the terrain shader has half the snow: a slope (1 - the normal's y of 0.33), and a drawn
// height in world units at vertical scale 1
const SNOW_BELOW_DEG = 48;
const SNOW_ABOVE_UNITS = 2;

/**
 * Is snow drawn on the ground here? As the terrain shader has it, to the nearest yes or no.
 * `season`, `elevRealM`, `shiftC` and `macroNoise` are snowShare()'s. `iceCover` is BedMachine's,
 * or null where it does not answer.
 */
export function isSnowy({ tempC, season, elevRealM, shiftC, macroNoise, heightUnits, slopeDeg, iceCover }) {
  // Under BedMachine the ice sheets are white, and on its bare ground only drifts lie
  if (iceCover !== null) return iceCover >= 0.5;
  if (slopeDeg >= SNOW_BELOW_DEG || heightUnits <= SNOW_ABOVE_UNITS) return false;
  if (snowShare({ tempC, season, elevRealM, shiftC, macroNoise }) >= 0.5) return true;
  return iceSummerC(tempC, season) < SUMMER_GUESS_C;
}

/** The name of land that is not sea, glacier, basin, river or lake, on a world with climate. */
export function landZone({ snowy, slopeDeg, onCoast, coldRock, look }) {
  if (snowy) return 'Glacial Alpine';
  if (slopeDeg > CLIFF_DEG) return 'Mountain Cliff';
  // (a marsh and a mangrove have no sand)
  if (onCoast && LOOKS[look]?.shoreM === undefined) return 'Sandy Coast';
  if (coldRock) return 'Polar Desert';
  return LOOKS[look]?.name ?? 'Meadow Plains';
}

// From bake 15 an Earth map tile's sea floor is the real one, drawn at 5% of its depth
const TRUE_SEA_FLOOR_BAKE = 15;
const SEA_FLOOR_SCALE = 0.05;

/**
 * Real metres for one world metre of land height: a close-up records its own scale, an Earth map
 * tile was baked at earth.vScale world metres per real one, and a generated world is drawn 1:1.
 */
export function landMetresPerUnit(meta) {
  const closeupScale = meta?.closeup?.realMetresPerUnit;
  if (typeof closeupScale === 'number' && closeupScale > 0) return closeupScale;
  return meta?.earth?.vScale ? 1 / meta.earth.vScale : 1;
}

/**
 * Real metres for one world metre of sea depth. A close-up records its own scale; otherwise it is
 * 1 / SEA_FLOOR_SCALE on an Earth map from bake 15, and 1 where the floor is not drawn to a scale.
 */
export function seaMetresPerUnit(meta) {
  const closeupScale = meta?.closeup?.seaMetresPerUnit;
  if (typeof closeupScale === 'number' && closeupScale > 0) return closeupScale;
  return (meta?.earth?.bake ?? 0) >= TRUE_SEA_FLOOR_BAKE ? 1 / SEA_FLOOR_SCALE : 1;
}

/**
 * The height to show at a point on a lake: its water surface when the point is below it. A lake's
 * bed is cut to a drawn depth, not a measured one, so the bed's height would mean nothing.
 * `lakeTop` is null off a lake, or where the lake's level is not known.
 */
export function heightOverLake(height, lakeTop) {
  return lakeTop === null || lakeTop === undefined ? height : Math.max(height, lakeTop);
}

// A coast is low ground with the sea close by. Low is 8 world metres on a generated world; an
// Earth tile is drawn to a scale, where that would be 267 m, so there it is 30 real metres.
const COAST_BELOW_WORLD = 8;
const COAST_BELOW_REAL_M = 30;
/** How far, in world metres, the sea may be from a coast (about 5 km on an Earth tile). */
export const COAST_REACH = 60;

/** The height, in world metres, under which ground beside the sea is a coast. */
export function coastBelow(meta) {
  const vScale = meta?.earth?.vScale;
  return vScale ? COAST_BELOW_REAL_M * vScale : COAST_BELOW_WORLD;
}

/** The points around (x, z) to look for sea at: eight directions, three distances. */
export function coastSearchPoints(x, z) {
  const pts = [];
  for (let ring = 1; ring <= 3; ring++) {
    const r = (COAST_REACH * ring) / 3;
    for (let k = 0; k < 8; k++) pts.push([x + Math.cos((k * Math.PI) / 4) * r, z + Math.sin((k * Math.PI) / 4) * r]);
  }
  return pts;
}

export function isCoast(elevWorld, below, seaNear) {
  return elevWorld < below && seaNear;
}
