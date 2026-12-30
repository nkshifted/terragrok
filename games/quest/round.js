/** How many times a player may dig for one chest. */
export const MAX_DIGS = 5;

/** What a dig that lit no beacon tells the player, by how far from the chest it was: the first that fits. */
export const WARMTH = [
  [5000000, 'Freezing cold'],
  [1000000, 'Cold'],
  [500000, 'Cool'],
  [100000, 'Warm'],
  [50000, 'Hot'],
  [0, 'Very hot'],
];

/** The word for a dig this many metres from the chest. */
export const warmth = (metres) => WARMTH.find(([from]) => metres >= from)[1];

/**
 * One round of the quest. The player digs where they think the chest is: a dig near enough lights the
 * beacon over it, and walking to the beacon finds it. Pure: `distance(a, b)` gives the metres between
 * two places, each { lat, lon }.
 * @param {{lat: number, lon: number, digMetres: number, foundMetres: number}} quest
 * @param {{distance: Function, found?: boolean, used?: number, lit?: boolean}} options  `found`: the chest
 *        was found before; `used` and `lit`: the digs made before, and whether one of them lit the beacon
 */
export function createRound(quest, { distance, found = false, used = 0, lit = false }) {
  lit ||= found;
  const left = () => Math.max(0, MAX_DIGS - used);
  const now = (justFound, metres) => ({ beacon: lit, found, justFound, metres, digsLeft: left(), failed: !lit && left() === 0 });
  return {
    /**
     * @param {{lat: number, lon: number} | null} here  null while it is not known where the player is:
     *        the last answer stands
     * @param {boolean} onGround  the player stands on the ground: a chest is not found from over the map
     * @returns {{beacon: boolean, found: boolean, justFound: boolean, metres: number | null, digsLeft: number, failed: boolean}}
     *          `justFound` on the one step that found it; `failed` once the digs are spent with no beacon
     */
    step(here, onGround = true) {
      if (!here) return now(false, null);
      const metres = distance(here, quest);
      const justFound = lit && !found && onGround && metres <= quest.foundMetres;
      found ||= justFound;
      return now(justFound, metres);
    },
    /**
     * A dig where the player stands. Nothing is dug once the beacon is lit, or with no digs left, or while
     * it is not known where the player is.
     * @returns {{dug: boolean, hit: boolean, used: number, lit: boolean, warmth: string | null}}  `warmth`: for a
     *          dig that lit no beacon, how near it was, in a word
     */
    dig(here) {
      if (!here || lit || left() === 0) return { dug: false, hit: false, used, lit, warmth: null };
      used += 1;
      const metres = distance(here, quest);
      lit = metres <= quest.digMetres;
      return { dug: true, hit: lit, used, lit, warmth: lit ? null : warmth(metres) };
    },
  };
}

export const BEACON_BRIGHT = 0.8;
const BEACON_DIM = 0.1;
// Metres from the chest: inside the first the player and the camera are in the light, past the second they are out
const INSIDE = 450;
const OUTSIDE = 900;

/** How strong the beacon's light is for a player this far from the chest: dim inside it, so as not to wash the view out. */
export function beaconStrength(metres) {
  const t = Math.min(1, Math.max(0, (metres - INSIDE) / (OUTSIDE - INSIDE)));
  return BEACON_DIM + (BEACON_BRIGHT - BEACON_DIM) * t * t * (3 - 2 * t);
}
