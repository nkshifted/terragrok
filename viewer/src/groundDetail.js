// Full or simple ground. The full ground's colours take a slow phone's graphics chip a second a frame
// (terragrok-n3a), so such a phone gets the simple one (SIMPLE_GROUND in terrainShader.js), fewer pixels
// and no shadow map. A phone found slow is changed over by itself; elsewhere, and after that, the visitor
// chooses in the panel. No DOM here: it runs under node.
import { loadChoice, saveChoice } from './units.js';

const KEY = 'terragrok.groundDetail';
// 'full' and 'simple' are the visitor's choice; 'slow' is a phone that was changed over
const KEPT = [null, 'full', 'simple', 'slow'];

const SLOW_MS = 150; // half the frames take longer than this...
const FOR_MS = 3000; // ...for so long
const LEAST_FRAMES = 5;
const AWAY_MS = 5000; // no frame takes this: the page was not on screen

/** Which ground to open with, and whether to watch for a phone too slow for the full one. */
export function loadDetail({ phone, storage = globalThis.localStorage }) {
  const kept = loadChoice(KEY, KEPT, storage);
  return { simple: kept === 'simple' || kept === 'slow', watch: phone && kept === null };
}

export function saveDetail(value, storage = globalThis.localStorage) {
  saveChoice(KEY, value, storage);
}

/** The drawing buffer's pixels to a CSS pixel. */
export function pixelRatioFor(simple, devicePixelRatio) {
  return Math.min(devicePixelRatio || 1, simple ? 1 : 2);
}

/** Tells from the times of its frames when a phone is too slow for what it draws. */
export function createSlowWatch() {
  let last = null;
  let frames = [];
  let said = false;
  const reset = () => {
    last = null;
    frames = [];
  };
  return {
    /** The page was off the screen: what came before says nothing. */
    reset,

    /** Call each frame with its time; true once, when frames have been slow for long enough. */
    frame(now) {
      if (said) return false;
      const ms = last === null ? null : now - last;
      last = now;
      if (ms === null) return false;
      if (ms > AWAY_MS) {
        frames = [];
        return false;
      }
      frames.push(ms);
      let sum = frames.reduce((a, b) => a + b, 0);
      while (frames.length > LEAST_FRAMES && sum - frames[0] >= FOR_MS) sum -= frames.shift();
      if (frames.length < LEAST_FRAMES || sum < FOR_MS) return false;
      const middle = [...frames].sort((a, b) => a - b)[frames.length >> 1];
      said = middle > SLOW_MS;
      return said;
    },
  };
}
