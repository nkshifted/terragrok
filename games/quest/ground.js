// The ground page: the explorer, with the clue over it. The player digs for the chest; a dig near enough
// lights the beacon over it, and walking to the beacon finds it.
import { distanceMetres } from 'terragrok';
import { hostExplorer } from 'terragrok/kit';
import { createBeacon } from './beacon.js';
import { gameFor } from './gameOptions.js';
import { QUESTS } from './quests.js';
import { MAX_DIGS, createRound } from './round.js';
import { browserStorage, digsOf, loadState, markDigs, markFound, saveState } from './state.js';

const FOUND_TEXT = 'You found the chest!';
const LIT_TEXT = 'You are close! A beacon marks the chest: walk to it.';
const FAILED_TEXT = 'No digs left: the chest stays hidden.';

const storage = browserStorage();
const stored = loadState(storage);
const { questId, level, found } = stored;
const quest = QUESTS.find(({ id }) => id === questId);
const $ = (id) => document.getElementById(id);

const digsWords = (left) => `${left} of ${MAX_DIGS} digs left`;

function showCard() {
  $('quest-card-title').textContent = quest.card.title;
  $('quest-card-text').textContent = quest.card.text;
  $('quest-card').hidden = false;
}

async function play() {
  const bar = $('quest-bar');
  const text = $('quest-text');
  const digButton = $('quest-dig');
  const digsLeft = $('quest-digs');
  $('quest-card-close').addEventListener('click', () => {
    $('quest-card').hidden = true;
  });
  $('quest-about').addEventListener('click', showCard);

  const foundBefore = found.includes(quest.id);
  text.textContent = quest.clue;

  try {
    const { earth, where, view, say } = await hostExplorer(gameFor(level));
    const round = createRound(quest, { distance: distanceMetres, found: foundBefore, ...digsOf(stored, quest.id) });
    const beacon = createBeacon();
    earth.place(beacon.group, quest);

    let shown = '';
    let lastDig = ''; // how near the last dig was, in a word: it stays in the bar after the short message goes
    /** What the bar says and offers, from the round as it stands. Written only when it changes. */
    const show = (now) => {
      const onGround = view() === 'ground';
      const state = now.found ? 'found' : now.failed ? 'failed' : now.beacon ? 'lit' : onGround ? 'dig' : 'map';
      const key = `${state} ${now.digsLeft} ${lastDig}`;
      if (key === shown) return;
      shown = key;
      bar.classList.toggle('found', now.found);
      bar.classList.toggle('failed', now.failed);
      text.textContent = { found: FOUND_TEXT, failed: FAILED_TEXT, lit: LIT_TEXT }[state] ?? quest.clue;
      digButton.hidden = state !== 'dig';
      $('quest-about').hidden = state !== 'found';
      $('quest-again').hidden = state !== 'failed';
      digsLeft.hidden = state === 'found' || state === 'lit' || state === 'failed';
      const last = lastDig ? `Last dig: ${lastDig} · ` : '';
      digsLeft.textContent = state === 'map' ? `${last}${digsWords(now.digsLeft)} · leave the map view to dig` : `${last}${digsWords(now.digsLeft)}`;
    };

    digButton.addEventListener('click', () => {
      digButton.blur(); // the keys go back to walking
      if (view() !== 'ground') return;
      const dig = round.dig(where());
      if (!dig.dug) return;
      saveState(markDigs(loadState(storage), quest.id, dig), storage);
      const left = MAX_DIGS - dig.used;
      lastDig = dig.warmth ?? '';
      say(dig.hit ? LIT_TEXT : left ? `${dig.warmth}! Nothing here. ${digsWords(left)}.` : `${dig.warmth}! ${FAILED_TEXT}`);
    });

    earth.onFrame(() => {
      const now = round.step(where(), view() === 'ground');
      beacon.show(now.beacon);
      show(now);
      if (!now.justFound) return;
      saveState(markFound(loadState(storage), quest.id), storage);
      say(FOUND_TEXT);
      showCard();
    });
  } catch (err) {
    console.error('[quest] the ground could not be shown', err);
    bar.classList.remove('found');
    text.textContent = err.message;
  }
}

if (quest) play();
else window.location.replace('/quest/');
