// The ground page: the explorer, with the clue over it, and the beacon and the chest at the quest's place.
import { distanceMetres } from 'terragrok';
import { hostExplorer } from 'terragrok/kit';
import { createBeacon } from './beacon.js';
import { gameFor } from './gameOptions.js';
import { QUESTS } from './quests.js';
import { createRound } from './round.js';
import { browserStorage, loadState, markFound, saveState } from './state.js';

const FOUND_TEXT = 'You found the chest!';

const storage = browserStorage();
const { questId, level, found } = loadState(storage);
const quest = QUESTS.find(({ id }) => id === questId);

async function play() {
  const bar = document.getElementById('quest-bar');
  const text = document.getElementById('quest-text');
  const showFound = () => {
    bar.classList.add('found');
    text.textContent = FOUND_TEXT;
  };
  const foundBefore = found.includes(quest.id);
  if (foundBefore) showFound();
  else text.textContent = quest.clue;

  try {
    const { earth, where, say } = await hostExplorer(gameFor(level));
    const round = createRound(quest, { distance: distanceMetres, found: foundBefore });
    const beacon = createBeacon();
    earth.place(beacon.group, quest);
    earth.onFrame(() => {
      const now = round.step(where());
      beacon.show(now.beacon);
      if (!now.justFound) return;
      saveState(markFound(loadState(storage), quest.id), storage);
      say(FOUND_TEXT);
      showFound();
    });
  } catch (err) {
    console.error('[quest] the ground could not be shown', err);
    bar.classList.remove('found');
    text.textContent = err.message;
  }
}

if (quest) play();
else window.location.replace('/quest/');
