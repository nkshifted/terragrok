/**
 * What the game remembers between its pages and between visits: the quest being played, the
 * difficulty, the part of the world the player keeps to, the quests whose chest was found, and the digs made for each chest. `storage` is the browser's localStorage.
 */
import { LEVELS } from './difficulty.js';
import { QUESTS, REGIONS } from './quests.js';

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
 * @returns {{questId: string | null, level: 'easy' | 'medium' | 'hard', focus: string | null, found: string[], digs: Object<string, {used: number, lit: boolean}>}}
 */
export function loadState(storage) {
  let stored = null;
  try {
    stored = JSON.parse(storage.getItem(STORE_KEY));
  } catch {
    // no storage, or not ours: as on a first visit
  }
  const { questId, level, focus, found, digs } = stored ?? {};
  const dug = Object.entries(digs && typeof digs === 'object' ? digs : {})
    .filter(([id, d]) => isQuest(id) && d && Number.isInteger(d.used) && d.used >= 0)
    .map(([id, d]) => [id, { used: d.used, lit: d.lit === true }]);
  return {
    questId: isQuest(questId) ? questId : null,
    level: LEVELS.includes(level) ? level : 'medium',
    focus: REGIONS.some(({ id }) => id === focus) ? focus : null, // null: the whole world
    found: Array.isArray(found) ? [...new Set(found.filter(isQuest))] : [],
    digs: Object.fromEntries(dug),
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

/** The state with the player keeping to this part of the world (a region's id), or to none of them (null). */
export const chooseFocus = (state, focus) => ({ ...state, focus });

/** The state with this quest's chest found. */
export const markFound = (state, questId) => ({ ...state, found: [...new Set([...state.found, questId])] });

/** The digs made for this quest's chest, and whether one of them lit the beacon. */
export const digsOf = (state, questId) => state.digs[questId] ?? { used: 0, lit: false };

/** The state with these digs made for this quest's chest. */
export const markDigs = (state, questId, { used, lit }) => ({ ...state, digs: { ...state.digs, [questId]: { used, lit } } });

/** The state with this quest's digs forgotten: the player starts it over. */
export function forgetDigs(state, questId) {
  const { [questId]: gone, ...digs } = state.digs;
  return { ...state, digs };
}

/** The state with this quest as if never played: not found, and no digs made. */
export const forgetQuest = (state, questId) => ({ ...forgetDigs(state, questId), found: state.found.filter((id) => id !== questId) });
