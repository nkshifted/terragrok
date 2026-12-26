// Which look a natural region has (docs/superpowers/specs/2026-12-25-natural-regions-design.md): a rule
// for each biome of RESOLVE Ecoregions 2017, then rules for the regions that their biome gets wrong.
// The maps show the world without people, so a region looks as nature had it. A region's code is its
// ECO_ID + 1; 0 is none and 1 is rock and ice. Pure: no three.js, no DOM.
import { LOOK, lookByClimate } from './climateLooks.js';
import { iceSummerC } from './iceShading.js';

const ROCK_AND_ICE = 1;
const TREE_LINE_C = 10; // the warmest month
const TUNDRA_BIOME = 11;
// Tundra above the trees, though filed as taiga: as all round them, or their winters are on the edge between
// alpine and tundra, which would mix the two cell by cell
const TUNDRA_ABOVE_TREES = [
  370, // Alaska Peninsula montane taiga
  714, // Kamchatka-Kurile meadows and sparse forests
];
const TROPIC = 23.5; // degrees: a cool moist forest nearer the equator is on a mountain, in cloud

// A rule is a look, or a function (climate, biome) that gives one
const ruled = (of, climate, biome) => (typeof of === 'function' ? of(climate, biome) : of);

const byClimate = (c) => lookByClimate(c.tempC, c.rainMm, c.season, c.absLat);
const tropicalDry = (c) => (c.rainMm >= 1100 ? LOOK.BROADLEAF : LOOK.SAVANNA);
const wetCoast = (c, biome) => (c.rainMm >= 1400 ? LOOK.RAIN_CONIFER : ruled(BIOME_RULES[biome] ?? byClimate, c, biome));

const cloudForest = (c) => (c.tempC < 18 ? LOOK.CLOUD_FOREST : LOOK.JUNGLE);
const monsoon = (c) => (c.rainMm >= 800 ? LOOK.MONSOON : LOOK.SAVANNA);

const BIOME_RULES = [
  byClimate,
  (c) => (c.tempC < 18 && c.absLat > TROPIC ? LOOK.BROADLEAF : cloudForest(c)), // 1 tropical moist forests
  tropicalDry, // 2 tropical dry forests
  LOOK.PINE_MOUNTAIN, // 3 tropical conifer forests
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
  348, // Atlantic coastal pine barrens
  401, // Southeast US mixed woodlands and savannas
  237, // Jian Nan subtropical evergreen forests: 18 C runs through the middle, but it is no jungle
  441, // Araucaria moist forests: the same
  644, // Yunnan Plateau subtropical evergreen forests: the tropic runs through it
]);

// The tropic runs through this one too, but it is jungle where it is hot: Hainan's lowlands.
// (A scrap of it lies in the desert by Karachi)
rule((c) => (c.rainMm < 800 ? byClimate(c) : c.tempC >= 24 ? LOOK.JUNGLE : LOOK.BROADLEAF), [
  269, // South China-Vietnam subtropical evergreen forests
]);

// Dry or leafless for part of the year, though filed as moist forest
rule(tropicalDry, [
  20, // Maputaland coastal forests and woodlands
  26, // Northern Swahili coastal forests
  29, // Southern Swahili coastal forests and woodlands
  137, // Banda Sea Islands moist deciduous forests
  444, // Bahia interior forests
  480, // Marañón dry forests
  482, // Mato Grosso tropical dry forests
]);

// Thorn trees in grass, though filed as desert, cool grassland or, in Africa's highlands, alpine
rule(LOOK.SAVANNA, [
  98, // Kalahari xeric savanna
  315, // Aravalli west thorn scrub forests
  316, // Deccan thorn scrub forests
  437, // Tamaulipan matorral
  438, // Tamaulipan mezquital
  603, // Guajira-Barranquilla xeric scrub
  604, // La Costa xeric shrublands
  192, // Eastern Australia mulga shrublands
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

// Australia's trees are gums, whatever the biome
rule(LOOK.GUM_FOREST, [
  169, // Eastern Australian temperate forests
  177, // Southeast Australia temperate forests
  178, // Tasmanian Central Highland forests
  179, // Tasmanian temperate forests
  194, // Australian Alps montane grasslands
  203, // Jarrah-Karri forest and shrublands
]);

rule((c) => (c.rainMm >= 1400 ? LOOK.RAIN_CONIFER : LOOK.GUM_FOREST), [
  180, // Tasmanian temperate rain forests
]);

rule(LOOK.GUM_WOODLAND, [
  182, // Arnhem Land tropical savanna
  183, // Brigalow tropical savanna
  184, // Cape York Peninsula tropical savanna
  185, // Carpentaria tropical savanna
  186, // Einasleigh upland savanna
  187, // Kimberly tropical savanna
  189, // Trans Fly savanna and grasslands
  190, // Victoria Plains tropical savanna
  193, // Southeast Australia temperate savanna
  198, // Coolgardie woodlands
  199, // Esperance mallee
  200, // Eyre and York mallee
  201, // Flinders-Lofty montane woodlands
  202, // Hampton mallee and woodlands
  204, // Murray-Darling woodlands and mallee
  205, // Naracoorte woodlands
  206, // Southwest Australia savanna
  207, // Southwest Australia woodlands
]);

// Baobabs among the thorn trees of Africa's low hot savannas; and thick on Madagascar's dry side
rule((c) => (c.rainMm < 150 ? LOOK.DESERT : LOOK.BAOBAB), [
  35, // Angolan mopane woodlands
  44, // East Sudanian savanna
  49, // Limpopo lowveld
  63, // West Sudanian savanna
  66, // Zambezian mopane woodlands
  67, // Zambezian-Limpopo mixed woodlands
]);

rule(LOOK.BAOBAB_MADAGASCAR, [
  33, // Madagascar dry deciduous forests
  100, // Madagascar spiny thickets
  101, // Madagascar succulent woodlands
]);

// Longleaf pine and its kin, open to the sky over grass
rule(LOOK.PINE_SAVANNA, [
  326, // Bermuda subtropical conifer forests
  364, // Piney Woods
  394, // Mid-Atlantic US coastal savannas
  400, // Southeast US conifer savannas
  553, // Bahamian pineyards
  555, // Cuban pine forests
  565, // Belizian pine savannas
  574, // Miskito pine forests
]);

// Mountains whose upper slopes are in cloud
rule(cloudForest, [
  // The tropic runs through these six, and through 227 and 505 below: it must not show as a line
  18, // Madagascar humid forests
  19, // Madagascar subhumid forests
  250, // Mizoram-Manipur-Kachin rain forests
  257, // Northern Indochina subtropical forests
  284, // Taiwan subtropical evergreen forests
  501, // Serra do Mar coastal forests
  2, // Albertine Rift montane forests
  3, // Cameroon Highlands forests
  9, // East African montane forests
  10, // Eastern Arc forests
  13, // Ethiopian montane forests
  15, // Guinean montane forests
  22, // Mount Cameroon and Bioko montane forests
  140, // Central Range Papuan montane rain forests
  142, // Huon Peninsula montane rain forests
  146, // New Britain-New Ireland montane rain forests
  150, // Northern New Guinea montane rain forests
  158, // Sulawesi montane rain forests
  161, // Vogelkop montane rain forests
  221, // Borneo montane rain forests
  227, // Chin Hills-Arakan Yoma montane forests
  230, // Eastern Java-Bali montane rain forests
  238, // Kayah-Karen montane rain forests
  240, // Luang Prabang montane rain forests
  241, // Luzon montane rain forests
  247, // Mindanao montane rain forests
  255, // North Western Ghats montane rain forests
  264, // Peninsular Malaysian montane rain forests
  272, // South Western Ghats montane rain forests
  273, // Southern Annamites montane rain forests
  276, // Sri Lanka montane rain forests
  280, // Sumatran montane rain forests
  289, // Western Java montane rain forests
  445, // Bolivian Yungas
  449, // Cauca Valley montane forests
  452, // Central American montane forests
  453, // Chiapas montane forests
  454, // Chimalapas montane forests
  457, // Cordillera La Costa montane forests
  458, // Cordillera Oriental montane forests
  461, // Eastern Cordillera Real montane forests
  462, // Eastern Panamanian montane forests
  478, // Magdalena Valley montane forests
  487, // Northwest Andean montane forests
  488, // Oaxacan montane forests
  491, // Pantepui forests & shrublands
  494, // Peruvian Yungas
  500, // Santa Marta montane forests
  505, // Southern Andean Yungas
  507, // Talamancan montane forests
  514, // Venezuelan Andes montane forests
  516, // Veracruz montane forests
]);

// Leafless in the dry months: teak, sal and bamboo
rule(monsoon, [
  294, // East Deccan dry-evergreen forests
  226, // Chao Phraya lowland moist deciduous forests
  229, // East Deccan moist deciduous forests
  236, // Irrawaddy moist deciduous forests
  239, // Lower Gangetic Plains moist deciduous forests
  254, // North Western Ghats moist deciduous forests
  258, // Northern Khorat Plateau moist deciduous forests
  259, // Northern Thailand-Laos moist deciduous forests
  271, // South Western Ghats moist deciduous forests
  288, // Upper Gangetic Plains moist deciduous forests
  291, // Central Deccan Plateau dry deciduous forests
  292, // Central Indochina dry forests
  293, // Chhota-Nagpur dry deciduous forests
  295, // Irrawaddy dry forests
  296, // Khathiar-Gir dry deciduous forests
  297, // Narmada Valley dry deciduous forests
  298, // North Deccan dry deciduous forests
  299, // South Deccan Plateau dry deciduous forests
  300, // Southeast Indochina dry evergreen forests
  301, // Southern Vietnam lowland dry forests
]);

/**
 * The look of a place.
 * @param {number} code  its region
 * @param {number} biome  the region's, 1..14
 * @param {{tempC: number, rainMm: number, season: number, absLat: number}} climate  as lookByClimate takes it
 */
export function lookOfRegion(code, biome, climate) {
  if (code <= ROCK_AND_ICE) return byClimate(climate); // (though its biome is filed as tundra)
  if (iceSummerC(climate.tempC, climate.season) < TREE_LINE_C) {
    return biome === TUNDRA_BIOME || TUNDRA_ABOVE_TREES.includes(code) ? LOOK.TUNDRA : byClimate(climate);
  }
  return ruled(REGION_RULES[code] ?? BIOME_RULES[biome] ?? byClimate, climate, biome);
}
