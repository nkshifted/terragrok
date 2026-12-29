/**
 * One round of the quest: whether the beacon is lit and whether the chest is found, from where the
 * player is. Pure: `distance(a, b)` gives the metres between two places, each { lat, lon }.
 * @param {{lat: number, lon: number, beaconMetres: number, foundMetres: number}} quest
 * @param {{distance: Function, found?: boolean}} options  `found`: the chest was found before
 */
export function createRound(quest, { distance, found = false }) {
  let beacon = found;
  return {
    /**
     * @param {{lat: number, lon: number} | null} here  null while it is not known where the player is:
     *        the last answer stands
     * @returns {{beacon: boolean, found: boolean, justFound: boolean, metres: number | null}}
     *          `justFound` on the one step that found it
     */
    step(here) {
      if (!here) return { beacon, found, justFound: false, metres: null };
      const metres = distance(here, quest);
      const justFound = !found && metres <= quest.foundMetres;
      found ||= justFound;
      beacon = found || metres <= quest.beaconMetres;
      return { beacon, found, justFound, metres };
    },
  };
}
