/**
 * The quests: a clue, the place it leads to, how far off the beacon there can be seen from, and how
 * near counts as finding the chest.
 */
export const QUESTS = [
  { id: 'volga-kama', clue: 'I have hidden a chest of gold where the Volga meets the Kama.', lat: 55.203, lon: 49.268, beaconMetres: 30000, foundMetres: 1500 },
  { id: 'two-niles', clue: 'The chest lies where the Blue Nile and the White Nile become one river.', lat: 15.602, lon: 32.51, beaconMetres: 30000, foundMetres: 1500 },
  { id: 'agulhas', clue: 'Go to the southern tip of Africa. Not the famous cape: the true one, where two oceans meet.', lat: -34.825, lon: 20.005, beaconMetres: 30000, foundMetres: 1500 },
  { id: 'angara', clue: 'Hundreds of rivers flow into Lake Baikal and only one flows out. The chest is where it leaves the lake.', lat: 51.863, lon: 104.858, beaconMetres: 30000, foundMetres: 1500 },
  { id: 'kilimanjaro', clue: 'Climb to the top of the highest mountain in Africa.', lat: -3.076, lon: 37.353, beaconMetres: 30000, foundMetres: 1500 },
];
