import { settingsFor } from './difficulty.js';

/** What the Kit is handed to run the explorer's pages as this game, at this difficulty. */
export function gameFor(level) {
  return {
    pages: { ground: '/geoquest/ground.html', map: '/geoquest/map.html' },
    off: ['goTo', 'closeups', 'places', 'landmarks', 'worldList', 'suggestions'],
    ...settingsFor(level),
  };
}
