// The map page: the explorer's own map, with the clue over it, to choose where to land.
import { hostMap } from 'terragrok/kit';
import { gameFor } from './gameOptions.js';
import { QUESTS } from './quests.js';
import { browserStorage, loadState } from './state.js';

const { questId, level } = loadState(browserStorage());
const quest = QUESTS.find(({ id }) => id === questId);

async function play() {
  const text = document.getElementById('quest-text');
  text.textContent = quest.clue;
  try {
    await hostMap(gameFor(level));
  } catch (err) {
    console.error('[quest] the map could not be shown', err);
    text.textContent = err.message;
  }
}

if (quest) play();
else window.location.replace('/geoquest/');
