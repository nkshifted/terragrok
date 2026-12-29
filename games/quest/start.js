// The start page: pick a clue and a difficulty, then go to the map to choose where to land.
import { LEVELS, LEVEL_TITLES } from './difficulty.js';
import { gameFor } from './gameOptions.js';
import { QUESTS } from './quests.js';
import { browserStorage, chooseQuest, loadState, saveState } from './state.js';

const form = document.getElementById('start');

/** One choice of several: a radio button with its words. */
function choice(group, value, chosen, words) {
  const label = document.createElement('label');
  const input = Object.assign(document.createElement('input'), { type: 'radio', name: group, value, checked: value === chosen });
  const text = document.createElement('span');
  text.textContent = words;
  label.append(input, text);
  return label;
}

function render() {
  const storage = browserStorage();
  // The map page learns the choice from the storage alone: without one it could only send the player back here
  document.getElementById('no-storage').hidden = storage !== null;
  form.querySelector('button').disabled = storage === null;
  const { questId, level, found } = loadState(storage);
  // The quest being played; if it is done or there is none, the next one to find
  const next = QUESTS.find((quest) => !found.includes(quest.id)) ?? QUESTS[0];
  const chosen = questId && !found.includes(questId) ? questId : next.id;
  document.getElementById('quests').replaceChildren(
    ...QUESTS.map((quest) => {
      const label = choice('quest', quest.id, chosen, quest.clue);
      if (found.includes(quest.id)) {
        label.append(Object.assign(document.createElement('strong'), { className: 'found', textContent: 'Found' }));
      }
      return label;
    })
  );
  document.getElementById('levels').replaceChildren(...LEVELS.map((name) => choice('level', name, level, LEVEL_TITLES[name])));
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const picked = new FormData(form);
  const level = picked.get('level');
  const storage = browserStorage();
  saveState(chooseQuest(loadState(storage), picked.get('quest'), level), storage);
  window.location.href = gameFor(level).pages.map;
});

render();
// The Back button can bring this page back as it was left, before a chest was found
window.addEventListener('pageshow', (event) => {
  if (event.persisted) render();
});
