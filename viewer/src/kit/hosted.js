/**
 * The game that runs the explorer's pages, if one does, and what it wants of them. The pages ask here:
 * opened the ordinary way there is no game, and nothing is off. Pure: runs under node.
 */
import { LABEL_LAYERS } from '../mapLabels.js';

/** The parts of the explorer a game can switch off. */
export const OFF = ['goTo', 'closeups', 'places', 'landmarks', 'worldList', 'suggestions'];

/**
 * A game's options with everything it left out filled in. Throws an Error naming what is wrong with them.
 * @param {object} game
 * @param {{ground: string, map: string}} game.pages  the addresses of the game's own two pages
 * @param {string[]} [game.off]  names from OFF
 * @param {{countries?: boolean, cities?: boolean, water?: boolean}} [game.names]  the names on the map;
 *        left out, they are as the player sets them
 * @param {boolean} [game.latLon]  whether the latitude and longitude are shown; true if left out
 */
export function normalizeGame(game) {
  const { pages, off = [], names = null, latLon = true } = game ?? {};
  for (const page of ['ground', 'map']) {
    if (!pages?.[page]) throw new Error(`a game must give pages.${page}, the address of its own ${page} page`);
  }
  for (const name of off) {
    if (!OFF.includes(name)) throw new Error(`a game cannot switch off "${name}": only ${OFF.join(', ')}`);
  }
  return {
    pages: { ground: pages.ground, map: pages.map },
    off: new Set(off),
    names: names && Object.fromEntries(LABEL_LAYERS.map((layer) => [layer, names[layer] === true])),
    latLon,
  };
}

let hosted = null;
let started;
let whenStarted;

/** Back to no game: for tests. */
export function clearGame() {
  hosted = null;
  whenStarted = new Promise((resolve) => {
    started = resolve;
  });
}
clearGame();

export function setGame(game) {
  hosted = normalizeGame(game);
}

/** The game's options (normalizeGame), or null when the page was opened the ordinary way. */
export const hostedGame = () => hosted;

/** Has the game switched off this part of the explorer (a name from OFF)? */
export const isOff = (name) => hosted?.off.has(name) ?? false;

/** The names of all that the help need not tell of: what is off, and `names` or `latLon` where the player
 *  can do nothing with them. */
export const hiddenParts = () =>
  new Set(hosted ? [...hosted.off, ...(hosted.names ? ['names'] : []), ...(hosted.latLon ? [] : ['latLon'])] : []);

/** The page is up: `api` is what the game gets to work with. */
export const ready = (api) => started(api);

/** Resolves to what `ready` is given. */
export const whenReady = () => whenStarted;
