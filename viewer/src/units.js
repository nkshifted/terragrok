// Units the explorer's readouts can be shown in, and remembering which ones were chosen. Each
// readout (the scale bar, elevation, temperature) is switched on its own by clicking it.
// No DOM here: it runs under node.

export const FOOT_M = 0.3048;
export const MILE_M = 1609.344;

/** "1,904 m" ('metric') or "6,248 ft" ('imperial'). */
export function formatElevation(metres, units) {
  const n = Math.round(units === 'imperial' ? metres / FOOT_M : metres);
  return `${(n || 0).toLocaleString('en-US')} ${units === 'imperial' ? 'ft' : 'm'}`;
}

/** "13°C" ('C') or "56°F" ('F'). */
export function formatTemperature(celsius, units) {
  const n = Math.round(units === 'F' ? celsius * 1.8 + 32 : celsius);
  return `${n || 0}°${units === 'F' ? 'F' : 'C'}`;
}

/** The choice stored under `key` in this browser, if it is one of `allowed`; else `allowed[0]`. */
export function loadChoice(key, allowed, storage = globalThis.localStorage) {
  try {
    const v = storage?.getItem(key);
    return allowed.includes(v) ? v : allowed[0];
  } catch {
    return allowed[0];
  }
}

export function saveChoice(key, value, storage = globalThis.localStorage) {
  try {
    storage?.setItem(key, value);
  } catch {
    // Private mode or storage full: the choice just lasts this visit
  }
}
