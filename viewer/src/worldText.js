// What the page says of a world by the text baked with it. Pure: no DOM.

const EARTH_TILE = /^earth_([ns]_)?x\d+_y\d+$/;

/** A world's title. An Earth tile's ends with the bake's own word for its climate, which often is not
 *  that of the zone shown (landLooks.js names it): it is left out. */
export function worldTitle({ id, title }) {
  return title && EARTH_TILE.test(id) ? title.replace(/ \([^()]*\)$/, '') : title || id;
}

/** A world's subtitle, without that word: "Tropical Rainforest (22°C, 1159mm) · ..." is the tile's
 *  average climate. */
export function worldSubtitle({ id, subtitle }) {
  if (!subtitle || !EARTH_TILE.test(id)) return subtitle || '';
  return subtitle.replace(/^[^()]* \((-?\d+°C), (\d+)mm\) · /, 'Average $1, $2 mm a year · ');
}
