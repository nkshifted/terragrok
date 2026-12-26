// The codes of the looks, and the look that a climate alone gives. In a file of their own because the
// regions' rules (regionLooks.js) and the table of looks (landLooks.js) both need them. Pure: no
// three.js, no DOM.
import { iceSummerC } from './iceShading.js';

/** The codes. They never change meaning; 0 is "not mapped". */
export const LOOK = {
  JUNGLE: 1,
  SAVANNA: 2,
  DESERT: 3,
  COLD_DESERT: 4,
  PRAIRIE: 5,
  MEDITERRANEAN: 6,
  BROADLEAF: 7,
  CONIFER: 8,
  RAIN_CONIFER: 9,
  TUNDRA: 10,
  MOUNTAIN: 11,
  WETLAND: 12,
  MANGROVE: 13,
  REDWOOD: 14,
  GUM_FOREST: 15,
  GUM_WOODLAND: 16,
  BAOBAB: 17,
  BAOBAB_MADAGASCAR: 18,
  PINE_SAVANNA: 19,
  PINE_MOUNTAIN: 20,
  CLOUD_FOREST: 21,
  MONSOON: 22,
};

// Above the tree line, land with mild winters is alpine nearer the equator than this, else tundra. No land
// on the map shows it as a line: the Andes end just short of it, and in the north it meets the sea and the regions
// that are tundra on both sides of it (regionLooks.js)
const ALPINE_TO = 56;

/** The look of a climate: yearly mean, yearly rain, season strength 0..1, latitude's size. */
export function lookByClimate(tempC, rainMm, season, absLat) {
  const warmest = iceSummerC(tempC, season);
  if (warmest < 10) return season < 0.3 && absLat < ALPINE_TO ? LOOK.MOUNTAIN : LOOK.TUNDRA;
  const need = 20 * tempC + (season > 0.55 ? 280 : 140);
  if (rainMm < need / 2) return tempC < 12.5 && season > 0.3 ? LOOK.COLD_DESERT : LOOK.DESERT;
  if (tempC >= 18 && season < 0.4) return rainMm >= 1630 ? LOOK.JUNGLE : LOOK.SAVANNA;
  if ((warmest < 12 && season < 0.6) || (tempC < 14 && season < 0.18 && absLat < 30)) return LOOK.MOUNTAIN;
  // Cool, foggy coasts
  if (tempC < 13.5 && season < 0.25 && rainMm >= 1000 && absLat > 34 && absLat < 46) return LOOK.RAIN_CONIFER;
  if (tempC >= 11.5 && season >= 0.25 && season < 0.5 && rainMm < 970 && absLat < 46) return LOOK.MEDITERRANEAN;
  if (rainMm < need || (season > 0.55 && tempC > 0 && rainMm < need + 120)) return LOOK.PRAIRIE;
  if (tempC < 13.5 && season < 0.45 && rainMm >= 1700) return LOOK.RAIN_CONIFER;
  return tempC < 3.8 ? LOOK.CONIFER : LOOK.BROADLEAF;
}
