// What the quest game keeps between pages and visits, its quests, and what each difficulty shows.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LEVELS, LEVEL_TITLES, settingsFor } from '../difficulty.js';
import { gameFor } from '../gameOptions.js';
import { QUESTS, REGIONS, questsIn } from '../quests.js';
import { STORE_KEY, browserStorage, chooseFocus, chooseQuest, digsOf, forgetDigs, loadState, markDigs, markFound, saveState } from '../state.js';

const DEFAULTS = { questId: null, level: 'medium', focus: null, found: [], digs: {} };

const standInStorage = (text) => {
  const kept = new Map(text === undefined ? [] : [[STORE_KEY, text]]);
  return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, String(value)) };
};
const refuse = () => {
  throw new Error('storage is not allowed');
};

test('a first visit has no quest, medium difficulty and nothing found', () => {
  assert.equal(STORE_KEY, 'terragrok-quest');
  assert.deepEqual(loadState(standInStorage()), DEFAULTS);
});

test('a chosen quest is there on the next page', () => {
  const storage = standInStorage();
  const before = loadState(storage);
  saveState(chooseQuest(before, 'agulhas', 'hard'), storage);
  assert.deepEqual(loadState(storage), { questId: 'agulhas', level: 'hard', focus: null, found: [], digs: {} });
  assert.deepEqual(before, DEFAULTS); // changed nothing it was given
});

test('a quest found twice is listed once, and choosing another keeps it', () => {
  const once = markFound(DEFAULTS, 'angara');
  assert.deepEqual(once.found, ['angara']);
  assert.deepEqual(markFound(once, 'angara').found, ['angara']);
  assert.deepEqual(chooseQuest(once, 'agulhas', 'easy').found, ['angara']);
  assert.deepEqual(DEFAULTS.found, []);
});

test('stored text that makes no sense is left out', () => {
  assert.deepEqual(loadState(standInStorage('{not json')), DEFAULTS);
  assert.deepEqual(
    loadState(standInStorage('{"questId":"gone","level":"brutal","found":["gone","agulhas"]}')),
    { questId: null, level: 'medium', focus: null, found: ['agulhas'], digs: {} }
  );
  for (const text of ['null', '7', '[]', '{"found":"agulhas"}', '{"found":null}']) {
    assert.deepEqual(loadState(standInStorage(text)), DEFAULTS, text);
  }
  assert.deepEqual(loadState(standInStorage('{"found":["agulhas","agulhas"]}')).found, ['agulhas']);
});

test('a browser that refuses storage reads as a first visit, and saving to it does no harm', () => {
  assert.deepEqual(loadState({ getItem: refuse }), DEFAULTS);
  assert.deepEqual(loadState(null), DEFAULTS);
  assert.doesNotThrow(() => saveState(DEFAULTS, { setItem: refuse }));
  assert.doesNotThrow(() => saveState(DEFAULTS, null));
});

test("the browser's storage is null where even naming it is refused", (t) => {
  t.after(() => delete globalThis.window);
  const storage = standInStorage();
  globalThis.window = { localStorage: storage };
  assert.equal(browserStorage(), storage);
  globalThis.window = { get localStorage() { return refuse(); } };
  assert.equal(browserStorage(), null);
});

test('the harder the level, the less the map says', () => {
  assert.deepEqual(LEVELS, ['easy', 'medium', 'hard']);
  assert.deepEqual(LEVELS.map((level) => LEVEL_TITLES[level]), ['Easy', 'Medium', 'Hard']);
  const medium = { names: { countries: true, cities: true, water: false }, latLon: true };
  assert.deepEqual(settingsFor('easy'), { names: { countries: true, cities: true, water: true }, latLon: true });
  assert.deepEqual(settingsFor('medium'), medium);
  assert.deepEqual(settingsFor('hard'), { names: { countries: false, cities: false, water: false }, latLon: false });
  for (const unknown of ['x', 'constructor', undefined]) assert.deepEqual(settingsFor(unknown), medium, `${unknown}`);
});

test('the quests can all be played', () => {
  assert.ok(QUESTS.length >= 35);
  assert.equal(new Set(QUESTS.map((q) => q.id)).size, QUESTS.length);
  for (const q of QUESTS) {
    assert.ok(q.clue.length > 0, q.id);
    assert.ok(Math.abs(q.lat) <= 90 && Math.abs(q.lon) <= 180, q.id);
    assert.ok(0 < q.foundMetres && q.foundMetres < q.digMetres, q.id);
  }
});

test('every part of the world has five quests or more, and every quest is in one', () => {
  assert.equal(new Set(REGIONS.map((r) => r.id)).size, REGIONS.length);
  for (const { id, title } of REGIONS) {
    assert.ok(title, id);
    assert.ok(questsIn(id).length >= 5, id);
    assert.ok(questsIn(id).every((q) => q.region === id), id);
  }
  assert.equal(REGIONS.reduce((sum, { id }) => sum + questsIn(id).length, 0), QUESTS.length);
  // the whole world, and a part that is not on the list
  for (const all of [null, undefined, '', 'atlantis']) assert.equal(questsIn(all), QUESTS, String(all));
  // a part's quests lie together in the list, as the start page puts a heading over each part
  const order = QUESTS.map((q) => q.region).filter((r, n, list) => r !== list[n - 1]);
  assert.deepEqual(order, REGIONS.map((r) => r.id));
});

test('the part of the world a player keeps to is remembered, and one that is not on the list is not', () => {
  const storage = standInStorage();
  saveState(chooseFocus(DEFAULTS, 'polar'), storage);
  assert.equal(loadState(storage).focus, 'polar');
  saveState(chooseFocus(loadState(storage), null), storage);
  assert.equal(loadState(storage).focus, null);
  assert.equal(loadState(standInStorage('{"focus":"atlantis"}')).focus, null);
  assert.equal(DEFAULTS.focus, null);
});

test('the Kit is told what a level leaves off', () => {
  assert.deepEqual(gameFor('hard'), {
    pages: { ground: '/geoquest/ground.html', map: '/geoquest/map.html' },
    off: ['goTo', 'closeups', 'places', 'landmarks', 'worldList', 'suggestions'],
    names: { countries: false, cities: false, water: false },
    latLon: false,
  });
  assert.equal(gameFor('easy').latLon, true);
});

test('the digs made for a chest are there on the next page, and can be forgotten', () => {
  const storage = standInStorage();
  assert.deepEqual(digsOf(DEFAULTS, 'angara'), { used: 0, lit: false });
  const dug = markDigs(DEFAULTS, 'angara', { dug: true, hit: false, used: 2, lit: false });
  saveState(dug, storage);
  assert.deepEqual(loadState(storage).digs, { angara: { used: 2, lit: false } });
  assert.deepEqual(forgetDigs(dug, 'angara').digs, {});
  assert.deepEqual(DEFAULTS.digs, {});
});

test('stored digs that make no sense are left out', () => {
  const text = JSON.stringify({ digs: { angara: { used: 'x' }, nowhere: { used: 1 }, agulhas: { used: 3, lit: 1 }, kilimanjaro: null } });
  assert.deepEqual(loadState(standInStorage(text)).digs, { agulhas: { used: 3, lit: false } });
  assert.deepEqual(loadState(standInStorage('{"digs":[1]}')).digs, {});
});

test('a quest played again is not found and has all its digs, and the others keep theirs', async () => {
  const { forgetQuest } = await import('../state.js');
  const played = { ...DEFAULTS, found: ['angara', 'agulhas'], digs: { angara: { used: 2, lit: true }, agulhas: { used: 1, lit: true } } };
  assert.deepEqual(forgetQuest(played, 'angara'), { ...DEFAULTS, found: ['agulhas'], digs: { agulhas: { used: 1, lit: true } } });
  assert.deepEqual(played.found, ['angara', 'agulhas']);
});
