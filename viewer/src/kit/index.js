// The Kit: the explorer's own pages, for a game to run with its options. Import it from here only.
import { EXPLORER_PAGES, setPages } from '../pages.js';
import { adoptPage } from './adoptPage.js';
import { setGame, whenReady } from './hosted.js';

/**
 * Runs the explorer's ground page inside the page that is open.
 * @param {object} game  what the game wants of it: see normalizeGame in hosted.js
 * @returns {Promise<{earth: object, where: () => ({lat: number, lon: number} | null), view: () => ('map' | 'ground'), say: (text: string) => void}>}
 *          the Earth, where the player is, whether the player looks down on the map (the isometric view) or
 *          stands on the ground (first or third person), and a short message on the screen; once the first
 *          frame has run.
 *          It stays pending if the first world cannot be opened (the loading screen says so) or the page is
 *          sent to the map, as when its address names no tile of the Earth
 */
export async function hostExplorer(game) {
  setGame(game);
  setPages(game.pages);
  await adoptPage(EXPLORER_PAGES.ground, game.pages);
  // main.js reads the page's elements as it loads, so it can only be loaded now
  await import('../main.js');
  return whenReady();
}

/**
 * Runs the explorer's map page, where the player picks a place to land, inside the page that is open.
 * @param {object} game  what the game wants of it: see normalizeGame in hosted.js
 * @returns {Promise<void>}  once the map is on the screen
 */
export async function hostMap(game) {
  setGame(game);
  setPages(game.pages);
  // planet.html links to these styles, and adoptPage leaves links behind. First, as there: the page's
  // own styles come after them and win
  await import('../style.css');
  await adoptPage(EXPLORER_PAGES.map, game.pages);
  // planet.js reads the page's elements as it loads, so it can only be loaded now
  await import('../planet.js');
  await whenReady();
}
