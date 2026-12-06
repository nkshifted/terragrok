// The app's mode comes from one config file, /app-config.json.
// earth: Earth only. closeups: Earth plus the closeup places. full: everything.

const MODES = {
  earth: [],
  closeups: ['closeups'],
  full: ['closeups', 'planets'],
};

export function parseAppMode(text) {
  let mode = 'earth';
  try {
    const m = JSON.parse(text)?.mode;
    if (typeof m === 'string' && Object.hasOwn(MODES, m)) mode = m;
  } catch {
    // missing or malformed config: stay on earth
  }
  const needs = MODES[mode];
  return { mode, has: (need) => needs.includes(need) };
}

let cached = null;

export function loadAppMode() {
  cached ??= fetch('/app-config.json', { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : null))
    .catch(() => null)
    .then(parseAppMode);
  return cached;
}

export function isAllowed(needsAttr, appMode) {
  return needsAttr.split(/\s+/).filter(Boolean).every((n) => appMode.has(n));
}

export function revealAllowed(root, appMode) {
  for (const el of root.querySelectorAll('[data-needs]')) {
    if (isAllowed(el.dataset.needs, appMode)) el.hidden = false;
  }
  document.body.dataset.mode = appMode.mode;
}
