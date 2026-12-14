// The zone name for a sea cell. The shelf edge sits about 200 m down on an Earth tile, which is
// -10 world metres at the viewer's scale, so water shallower than that keeps the old name.
export const DEEP_OCEAN_BELOW = -10;

/** `elevWorld` is the cell's elevation in world metres. */
export function seaZone(elevWorld) {
  return elevWorld < DEEP_OCEAN_BELOW ? 'Deep Ocean' : 'Ocean Shallows';
}
