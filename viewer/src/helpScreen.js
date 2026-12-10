// The full help screen: ? opens it over the app, ? or Esc closes it. What it covers depends on
// the app mode (appMode.js) and the page: the explorer (index.html) or the landing page
// (planet.html). The small panel at the bottom right of the explorer stays as a reminder.

/** One section: rows of [keys, what they do, need?]; keys '' for a line of text alone. A section
 *  or a row with a need (appMode.js) shows only in the modes that have it. */
const EXPLORER_SECTIONS = [
  {
    title: 'Getting around',
    rows: [
      ['W A S D / arrows', 'Walk; in the isometric view, move the map'],
      ['Shift', 'Run (a horse gallops)'],
      ['Space', 'Jump'],
      ['`', 'Walk on by yourself; S stops'],
      ['X', 'Sit down, stand up'],
      ['Drag', 'Look around'],
      ['Scroll', 'Camera nearer or farther'],
    ],
  },
  {
    title: 'Views',
    rows: [
      ['1', 'Behind the explorer'],
      ['2', 'Through their eyes'],
      ['3', 'Isometric map: drag turns it, scroll zooms'],
      ['T / double-click', 'Isometric: move the explorer to the pointer'],
      ['F', 'Isometric: find the explorer again'],
      ['Teleport buttons', 'Jump to plains, a lake, a river, a peak or the coast'],
    ],
  },
  {
    title: 'Explorers',
    rows: [
      ['C', 'Next explorer: Rowan, Amara, Malik, Freya, Pip'],
      ['', 'Or click a name in the panel on the left.'],
    ],
  },
  {
    title: 'Rides',
    rows: [
      ['B', 'Boat, on the sea and lakes'],
      ['K', 'Canoe, also on rivers; carried over short stretches of land'],
      ['R', 'Horse'],
      ['J', 'Car'],
      ['G', 'Glider, launched from land'],
      ['Same key again', 'Next look: sailboat, tall ship… inner tube, air mattress… jeep, truck, van'],
      ['E', 'Get on or off'],
      ['W S / A D', 'Speed up, slow down / steer'],
      ['Space', 'Horse and car: jump'],
    ],
  },
  {
    title: 'Gliding',
    rows: [
      ['Space', 'Catch the wind and climb'],
      ['W', 'Dive: fast and steep'],
      ['S', 'Flare: slow and floaty'],
      ['', 'Wind rising up a slope you fly towards lifts you.'],
    ],
  },
  {
    title: 'Exploring Earth',
    rows: [
      ['', 'The ground is the real Earth, mountains drawn about three times their true height.'],
      ['Walk on', 'The land beyond loads as you near it: no edge to the world'],
      ['Go to box', 'Type a latitude and longitude, like 45.98, 7.66 or 33.9S 18.4E'],
      ['Coordinates', 'Where you stand (isometric: under the pointer); click to copy'],
      ['← Earth', 'Back to the globe, to pick somewhere else'],
    ],
  },
  {
    title: 'Close-ups',
    rows: [
      ['', 'Some places are baked again at far finer detail.'],
      ['Enter close-up', 'Shown at the bottom while you stand in one'],
      ['← Back to the planet', 'Leaves a close-up at the same spot'],
      ['Create Close-up', 'Name it, pick a size, Show box, then Create (needs the terrain server: just dev)', 'closeups'],
    ],
  },
  {
    title: 'Generated worlds',
    needs: 'planets',
    rows: [
      ['World list', 'Demo worlds and the ones synthesized from generated planets'],
      ['Spherical Planet Mode →', 'The planet generator'],
      ['Bookmark / Delete', 'Keep a synthesized world, or remove it'],
    ],
  },
  {
    title: 'On screen',
    rows: [
      ['V', 'Look: high detail, faceted, topographic map'],
      ['H', 'Hide or show the panels (not the minimap)'],
      ['M', 'Minimap: the land around you from above, up the way you face; + and − zoom it'],
      ['Sliders', 'Height of the sun; how tall the land is drawn'],
      ['Top right', 'Compass: the notch is where you are looking'],
      ['Bottom left', 'What you are doing, elevation, slope, temperature, zone'],
      ['?', 'This help (? or Esc closes it)'],
    ],
  },
];

const LANDING_SECTIONS = [
  {
    title: 'Picking a place',
    rows: [
      ['Globe / Flat map', 'Two ways to look at the Earth'],
      ['Drag / scroll', 'Turn the globe / zoom in'],
      ['Click on land', 'Explore it: the explorer opens there'],
      ['Places', 'Famous spots, one click away'],
      ['← Back to exploring', 'Return to where you were'],
    ],
  },
  {
    title: 'Close-ups',
    rows: [
      ['', 'Places baked at far finer detail, listed under the places.'],
      ['Click one', 'Open it straight away'],
    ],
  },
  {
    title: 'Planet generator',
    needs: 'planets',
    rows: [
      ['Try Again / R', 'A new planet; or load one from its seed'],
      ['Drag / scroll', 'Turn the planet / zoom'],
      ['Click', 'Aim the box for AI terrain'],
      ['Double-click / O', 'Land and walk / back to orbit'],
      ['Synthesize', 'Make 30 m AI terrain in the box, then explore it'],
      ['Explore Earth / Esc', 'The real Earth, and back to your planet'],
    ],
  },
  {
    title: 'On screen',
    rows: [
      ['H', 'Hide or show the panel'],
      ['?', 'This help (? or Esc closes it)'],
    ],
  },
];

const MODE_NAMES = {
  earth: 'the real Earth',
  closeups: 'the real Earth, and making close-ups of it',
  full: 'Earth, close-ups and generated planets',
};

/**
 * What the help screen shows for `appMode` (from appMode.js) on `page`: 'explorer' or 'landing'.
 * @returns {{title: string, subtitle: string, sections: {title: string, rows: string[][]}[]}}
 */
export function helpContent(appMode, page) {
  const all = page === 'landing' ? LANDING_SECTIONS : EXPLORER_SECTIONS;
  return {
    title: page === 'landing' ? 'TerraGrok · choosing where to go' : 'TerraGrok · exploring',
    subtitle: `This copy of TerraGrok shows ${MODE_NAMES[appMode.mode] ?? MODE_NAMES.earth}.`,
    sections: all
      .filter((s) => !s.needs || appMode.has(s.needs))
      .map(({ title, rows }) => ({ title, rows: rows.filter((r) => !r[2] || appMode.has(r[2])).map((r) => r.slice(0, 2)) })),
  };
}

function build(content) {
  const el = (tag, cls, txt) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt) e.textContent = txt;
    return e;
  };
  const root = el('div', 'help-screen');
  root.id = 'help-screen';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'help-screen-title');
  const card = el('div', 'help-card panel');
  const head = el('div', 'help-head');
  const h = el('h2', null, content.title);
  h.id = 'help-screen-title';
  const close = el('button', 'help-close', '×');
  close.type = 'button';
  close.title = 'Close (Esc)';
  close.setAttribute('aria-label', 'Close help');
  head.append(h, el('p', null, content.subtitle), close);
  const grid = el('div', 'help-grid');
  for (const s of content.sections) {
    const sec = el('section', 'help-section');
    sec.append(el('h3', null, s.title));
    const dl = el('dl');
    for (const [keys, what] of s.rows) {
      if (!keys) {
        dl.append(el('dd', 'help-note', what));
        continue;
      }
      dl.append(el('dt', null, keys), el('dd', null, what));
    }
    sec.append(dl);
    grid.append(sec);
  }
  card.append(head, grid, el('p', 'help-foot', 'Press ? or Esc to close'));
  root.append(card);
  return { root, close };
}

/**
 * Put the help screen on the page. `?` toggles it; Esc closes it; any element marked
 * data-help-open opens it. While it is open, keys go to it and not to the app behind.
 */
export function installHelpScreen(appMode, page) {
  const { root, close } = build(helpContent(appMode, page));
  document.body.append(root);
  let lastFocus = null;
  const isOpen = () => !root.hidden;
  const open = () => {
    lastFocus = document.activeElement;
    root.hidden = false;
    document.body.classList.add('help-open');
    close.focus();
  };
  const shut = () => {
    root.hidden = true;
    document.body.classList.remove('help-open');
    if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
  };
  close.addEventListener('click', shut);
  root.addEventListener('click', (e) => {
    if (e.target === root) shut(); // a click outside the card
  });
  for (const b of document.querySelectorAll('[data-help-open]')) b.addEventListener('click', open);
  // Capture: runs before the app's own key handlers, so they never see keys meant for the help
  const typing = (t) => t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  for (const type of ['keydown', 'keyup']) {
    window.addEventListener(
      type,
      (e) => {
        if (!isOpen()) {
          if (type === 'keydown' && e.key === '?' && !typing(e.target)) {
            e.preventDefault();
            e.stopImmediatePropagation();
            open();
          }
          return;
        }
        if (type === 'keydown' && (e.key === '?' || e.key === 'Escape')) {
          e.preventDefault();
          shut();
        }
        if (e.key === 'Tab') return; // keep keyboard focus moving inside the dialog
        // Let key-ups through, so a key held when the help opened is not stuck down behind it
        if (type === 'keyup') return;
        e.stopImmediatePropagation();
      },
      true
    );
  }
  return { open, close: shut, isOpen };
}
