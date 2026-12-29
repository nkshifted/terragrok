import { settingsFor } from './difficulty.js';

/** What the Kit is handed to run the explorer's pages as this game, at this difficulty. */
export function gameFor(level) {
  return {
    pages: { ground: '/quest/ground.html', map: '/quest/map.html' },
    off: ['goTo', 'closeups', 'places', 'worldList', 'suggestions'],
    ...settingsFor(level),
  };
}
