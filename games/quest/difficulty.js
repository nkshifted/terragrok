/** The three difficulties: the harder, the less the map and the ground tell the player. */
export const LEVELS = ['easy', 'medium', 'hard'];

export const LEVEL_TITLES = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

/** Which names are on the map, and whether the latitude and longitude are shown. Medium's for an unknown level. */
export function settingsFor(level) {
  const easy = level === 'easy';
  const hard = level === 'hard';
  return { names: { countries: !hard, cities: !hard, water: easy }, latLon: !hard };
}
