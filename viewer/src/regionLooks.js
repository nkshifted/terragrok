// Which look a natural region has (docs/superpowers/specs/2026-12-25-natural-regions-design.md): a rule
// for each biome of RESOLVE Ecoregions 2017, then rules for the regions that their biome gets wrong.
// The maps show the world without people, so a region looks as nature had it. A region's code is its
// ECO_ID + 1; 0 is none and 1 is rock and ice. Pure: no three.js, no DOM.
import { LOOK, lookByClimate } from './climateLooks.js';
import { iceSummerC } from './iceShading.js';

const ROCK_AND_ICE = 1;
const TREE_LINE_C = 10; // the warmest month

// A rule is a look, or a function (climate, biome) that gives one
const ruled = (of, climate, biome) => (typeof of === 'function' ? of(climate, biome) : of);

const byClimate = (c) => lookByClimate(c.tempC, c.rainMm, c.season, c.absLat);
const tropicalDry = (c) => (c.rainMm >= 1100 ? LOOK.BROADLEAF : LOOK.SAVANNA);
const wetCoast = (c, biome) => (c.rainMm >= 1400 ? LOOK.RAIN_CONIFER : ruled(BIOME_RULES[biome] ?? byClimate, c, biome));

const BIOME_RULES = [
  byClimate,
  (c) => (c.tempC < 18 ? LOOK.BROADLEAF : LOOK.JUNGLE), // 1 tropical moist forests
  tropicalDry, // 2 tropical dry forests
  LOOK.BROADLEAF, // 3 tropical conifer forests
  LOOK.BROADLEAF, // 4 temperate broadleaf forests
  LOOK.CONIFER, // 5 temperate conifer forests
  LOOK.CONIFER, // 6 boreal forests
  (c) => (c.rainMm < 150 ? LOOK.DESERT : LOOK.SAVANNA), // 7 tropical grasslands and savannas
  LOOK.PRAIRIE, // 8 temperate grasslands
  LOOK.WETLAND, // 9 flooded grasslands
  LOOK.MOUNTAIN, // 10 montane grasslands
  LOOK.TUNDRA, // 11 tundra
  LOOK.MEDITERRANEAN, // 12 Mediterranean woodlands
  (c) => (c.tempC < 12.5 && c.season > 0.3 ? LOOK.COLD_DESERT : LOOK.DESERT), // 13 deserts
  LOOK.MANGROVE, // 14 mangroves
];

const REGION_RULES = new Array(848).fill(null); // by code
const rule = (of, codes) => codes.forEach((code) => (REGION_RULES[code] = of));

rule(LOOK.REDWOOD, [
  360, // Northern California coastal forests
]);

// Rainforests of cool coasts
rule(wetCoast, [
  350, // British Columbia coastal conifer forests
  352, // Central Pacific Northwest coastal forests
  353, // Central-Southern Cascades Forests: their wet west side
  359, // North Cascades conifer forests: the same
  361, // Northern Pacific Alaskan coastal forests
  365, // Puget lowland forests
  366, // Queen Charlotte Islands conifer forests
  709, // Scandinavian coastal conifer forests
  170, // Fiordland temperate forests
  171, // Nelson Coast temperate forests
  175, // Rakiura Island temperate forests
  181, // Westland temperate forests
  180, // Tasmanian temperate rain forests
  562, // Magellanic subpolar forests
  564, // Valdivian temperate forests
]);

rule(LOOK.TUNDRA, [
  712, // Iceland boreal birch forests and alpine tundra
]);

// Birch and spruce up to the tree line, though filed as tundra: the Norwegian fjords
rule(LOOK.CONIFER, [
  781, // Scandinavian Montane Birch forest and grasslands
]);

// Woods, though filed as grassland, or as the conifers of the north
rule(LOOK.BROADLEAF, [
  194, // Australian Alps montane grasslands: snow gums
  348, // Atlantic coastal pine barrens
  364, // Piney Woods
  394, // Mid-Atlantic US coastal savannas: longleaf pine
  400, // Southeast US conifer savannas: longleaf pine
  401, // Southeast US mixed woodlands and savannas
  237, // Jian Nan subtropical evergreen forests: 18 C runs through the middle, but it is no jungle
  441, // Araucaria moist forests: the same
]);

// Dry or leafless for part of the year, though filed as moist forest
rule(tropicalDry, [
  20, // Maputaland coastal forests and woodlands
  26, // Northern Swahili coastal forests
  29, // Southern Swahili coastal forests and woodlands
  137, // Banda Sea Islands moist deciduous forests
  226, // Chao Phraya lowland moist deciduous forests
  229, // East Deccan moist deciduous forests
  236, // Irrawaddy moist deciduous forests
  239, // Lower Gangetic Plains moist deciduous forests
  254, // North Western Ghats moist deciduous forests
  258, // Northern Khorat Plateau moist deciduous forests
  259, // Northern Thailand-Laos moist deciduous forests
  271, // South Western Ghats moist deciduous forests
  288, // Upper Gangetic Plains moist deciduous forests
  444, // Bahia interior forests
  480, // Marañón dry forests
  482, // Mato Grosso tropical dry forests
]);

// Thorn trees in grass, though filed as desert, cool grassland or, in Africa's highlands, alpine
rule(LOOK.SAVANNA, [
  98, // Kalahari xeric savanna
  100, // Madagascar spiny thickets
  101, // Madagascar succulent woodlands
  315, // Aravalli west thorn scrub forests
  316, // Deccan thorn scrub forests
  437, // Tamaulipan matorral
  438, // Tamaulipan mezquital
  603, // Guajira-Barranquilla xeric scrub
  604, // La Costa xeric shrublands
  192, // Eastern Australia mulga shrublands
  193, // Southeast Australia temperate savanna
  576, // Espinal
  78, // Angolan montane forest-grassland
  80, // Ethiopian montane grasslands and woodlands
  83, // Jos Plateau forest-grassland
  85, // Mulanje Montane forest-grassland
  86, // Nyanga-Chimanimani Montane forest-grassland
  88, // Southern Rift Montane forest-grassland
]);

// Open grass, though filed as savanna, alpine or forest
rule(LOOK.PRAIRIE, [
  42, // Drakensberg grasslands
  82, // Highveld grasslands
  188, // Mitchell Grass Downs
  385, // Western Gulf coastal grasslands
  575, // Uruguayan savanna
  653, // Central Anatolian steppe and woodlands
  696, // Elburz Range forest steppe
]);

rule(LOOK.MEDITERRANEAN, [
  689, // Zagros Mountains forest steppe: open oak woods
  702, // Mediterranean conifer and mixed forests
  759, // Mediterranean High Atlas juniper steppe
]);

rule(LOOK.WETLAND, [
  490, // Pantanos de Centla
]);

rule(LOOK.MANGROVE, [
  317, // Godavari-Krishna mangroves, filed as desert
]);

rule(LOOK.MOUNTAIN, [
  640, // Hawai'i tropical high shrublands
]);

// Salt pans among the flooded grasslands, and hot rock among the cool ones
rule(LOOK.DESERT, [
  70, // East African halophytics
  71, // Etosha Pan halophytics
  74, // Makgadikgadi halophytics
  313, // Rann of Kutch seasonal salt marsh
  746, // Saharan halophytics
  723, // Al-Hajar foothill xeric woodlands and shrublands
  724, // Al-Hajar montane woodlands and shrublands
]);

rule(LOOK.COLD_DESERT, [
  578, // Low Monte: creosote bush
  593, // High Monte: the same
  685, // Tarim Basin deciduous forests and steppe: 50 mm of rain
]);

// Dry steppe to desert, which the climate tells apart better than the biome
rule(byClimate, [
  740, // Syrian xeric grasslands and shrublands
  757, // Kopet Dag woodlands and forest steppe
  758, // Kuh Rud and Eastern Iran montane woodlands
  762, // Ordos Plateau steppe
  767, // Sulaiman Range alpine meadows
  798, // Mediterranean dry woodlands and steppe
]);

/**
 * The look of a place.
 * @param {number} code  its region
 * @param {number} biome  the region's, 1..14
 * @param {{tempC: number, rainMm: number, season: number, absLat: number}} climate  as lookByClimate takes it
 */
export function lookOfRegion(code, biome, climate) {
  if (code <= ROCK_AND_ICE || iceSummerC(climate.tempC, climate.season) < TREE_LINE_C) return byClimate(climate);
  return ruled(REGION_RULES[code] ?? BIOME_RULES[biome] ?? byClimate, climate, biome);
}
