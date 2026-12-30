/** How many times a player may dig for one chest. */
export const MAX_DIGS = 5;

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
     * @returns {{dug: boolean, hit: boolean, used: number, lit: boolean}}
     */
    dig(here) {
      if (!here || lit || left() === 0) return { dug: false, hit: false, used, lit };
      used += 1;
      lit = distance(here, quest) <= quest.digMetres;
      return { dug: true, hit: lit, used, lit };
    },
  };
}
