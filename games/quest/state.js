/**
 * What the game remembers between its pages and between visits: the quest being played, the
 * difficulty, and the quests whose chest was found. `storage` is the browser's localStorage.
 */
import { LEVELS } from './difficulty.js';
import { QUESTS } from './quests.js';

export const STORE_KEY = 'terragrok-quest';

/** The browser's storage, or null where it is refused: even naming it can throw. */
export function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const isQuest = (id) => QUESTS.some((quest) => quest.id === id);

/**
 * What was stored, without anything this version of the game does not know.
 * @returns {{questId: string | null, level: 'easy' | 'medium' | 'hard', found: string[]}}
 */
export function loadState(storage) {
  let stored = null;
  try {
    stored = JSON.parse(storage.getItem(STORE_KEY));
  } catch {
    // no storage, or not ours: as on a first visit
  }
  const { questId, level, found } = stored ?? {};
  return {
    questId: isQuest(questId) ? questId : null,
    level: LEVELS.includes(level) ? level : 'medium',
    found: Array.isArray(found) ? [...new Set(found.filter(isQuest))] : [],
  };
}

export function saveState(state, storage) {
  try {
    storage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    // not kept: the next page will not know of it. Where there is no storage at all, the start page says so
  }
}

/** The state with this quest being played at this difficulty. */
export const chooseQuest = (state, questId, level) => ({ ...state, questId, level });

/** The state with this quest's chest found. */
export const markFound = (state, questId) => ({ ...state, found: [...new Set([...state.found, questId])] });
