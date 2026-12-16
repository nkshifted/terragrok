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

// From bake 15 an Earth map tile's sea floor is the real one, drawn at 5% of its depth
const TRUE_SEA_FLOOR_BAKE = 15;
const SEA_FLOOR_SCALE = 0.05;

/** Real metres for one world metre of sea depth; 1 where the floor is not drawn to a scale. */
export function seaMetresPerUnit(meta) {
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
