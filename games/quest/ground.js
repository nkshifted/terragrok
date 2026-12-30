// The ground page: the explorer, with the clue over it. The player digs for the chest; a dig near enough
// lights the beacon over it, and walking to the beacon finds it.
import { distanceMetres } from 'terragrok';
import { hostExplorer } from 'terragrok/kit';
import { createBeacon } from './beacon.js';
import { createChest } from './chest.js';
import { gameFor } from './gameOptions.js';
import { QUESTS } from './quests.js';
import { MAX_DIGS, createRound } from './round.js';
import { browserStorage, digsOf, loadState, markDigs, markFound, saveState } from './state.js';

const FOUND_TEXT = 'You found the chest!';
const LIT_TEXT = 'Scorching! You struck gold dust: a beacon of light now rises over the chest. Walk to it and the gold is yours!';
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
  $('quest-about').hidden = true; // it is open
}

async function play() {
  const bar = $('quest-bar');
  const text = $('quest-text');
  const digButton = $('quest-dig');
  const digsLeft = $('quest-digs');
  const lastWord = $('quest-last');
  $('quest-card-close').addEventListener('click', () => {
    $('quest-card').hidden = true;
    $('quest-about').hidden = false;
  });
  $('quest-about').addEventListener('click', showCard);

  // On a phone the bar is a strip, and its words show for a while when they change, or when Clue is tapped
  let closing = 0;
  const peek = (ms) => {
    bar.classList.add('open');
    clearTimeout(closing);
    closing = setTimeout(() => bar.classList.remove('open'), ms);
  };
  $('quest-clue').addEventListener('click', () => {
    clearTimeout(closing);
    bar.classList.toggle('open');
  });

  const foundBefore = found.includes(quest.id);
  text.textContent = quest.clue;
  peek(8000);

  try {
    const { earth, where, view } = await hostExplorer(gameFor(level));
    const round = createRound(quest, { distance: distanceMetres, found: foundBefore, ...digsOf(stored, quest.id) });
    const beacon = createBeacon();
    earth.place(beacon.group, quest);
    const chest = createChest();
    earth.place(chest.group, quest);

    let shown = '';
    let lastDig = ''; // how near the last dig was, in a word: it stays in the bar after the short message goes
    /** What the bar says and offers, from the round as it stands. Written only when it changes. */
    const show = (now) => {
      const onGround = view() === 'ground';
      const state = now.found ? 'found' : now.failed ? 'failed' : now.beacon ? 'lit' : onGround ? 'dig' : 'map';
      const key = `${state} ${now.digsLeft} ${lastDig}`;
      if (key === shown) return;
      // The words change when the beacon is lit, the chest found or the digs spent: not on going to the map and back
      const words = (k) => k.split(' ')[0].replace(/^(dig|map)$/, 'clue');
      if (shown && words(shown) !== words(key)) peek(5000);
      shown = key;
      bar.classList.toggle('found', now.found);
      bar.classList.toggle('failed', now.failed);
      text.textContent = { found: FOUND_TEXT, failed: FAILED_TEXT, lit: LIT_TEXT }[state] ?? quest.clue;
      digButton.hidden = state !== 'dig';
      $('quest-about').hidden = state !== 'found' || !$('quest-card').hidden;
      $('quest-star').hidden = state !== 'found';
      $('quest-again').hidden = state !== 'failed';
      digsLeft.hidden = state === 'found' || state === 'lit' || state === 'failed';
      // The word for the last dig stays beside a failed quest too: it is what the player takes to the next try
      lastWord.hidden = !lastDig || state === 'found' || state === 'lit';
      lastWord.textContent = `${lastDig}!`;
      lastWord.dataset.warmth = lastDig;
      digsLeft.dataset.short = `${now.digsLeft}/${MAX_DIGS}`;
      digsLeft.textContent = state === 'map' ? `${digsWords(now.digsLeft)} · leave the map view to dig` : digsWords(now.digsLeft);
    };

    digButton.addEventListener('click', () => {
      digButton.blur(); // the keys go back to walking
      if (view() !== 'ground') return;
      const dig = round.dig(where());
      if (!dig.dug) return;
      saveState(markDigs(loadState(storage), quest.id, dig), storage);
      lastDig = dig.warmth ?? '';
      // All that a dig tells is in the bar, and the bar flashes: there is one place to look
      bar.classList.remove('dug', 'struck');
      void bar.offsetWidth; // so that the flash runs again on a second dig
      bar.classList.add(dig.hit ? 'struck' : 'dug');
      if (!dig.hit) peek(5000); // the clue again, beside what the dig told
    });

    earth.onFrame(() => {
      const now = round.step(where(), view() === 'ground');
      beacon.show(now.beacon);
      // From over the map the light is looked down on, never stood in
      beacon.seenFrom(view() === 'ground' ? now.metres : null);
      chest.show(now.beacon);
      // Where the chest's place is water, it rides in a tube; until the ground there is known, it does not
      const under = earth.ground.at(chest.group.position.x, chest.group.position.z);
      if (under.loaded) chest.float(under.water !== null);
      show(now);
      if (!now.justFound) return;
      saveState(markFound(loadState(storage), quest.id), storage);
      showCard();
    });
  } catch (err) {
    console.error('[quest] the ground could not be shown', err);
    bar.classList.remove('found');
    text.textContent = err.message;
  }
}

if (quest) play();
else window.location.replace('/geoquest/');
