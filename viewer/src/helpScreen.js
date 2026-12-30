// The full help screen: ? opens it over the app, ? or Esc closes it. What it covers depends on
// the app mode (appMode.js) and the page: the explorer (index.html) or the landing page
// (planet.html). The small panel at the bottom right of the explorer stays as a reminder.

// Making a close-up: in earth mode the browser does it; the other modes ask the terrain server
const CREATE_CLOSEUP_HELP = {
  earth: 'Name it, pick a size, Show box, then Create: your browser makes it in about a minute and keeps it on this computer',
  server: 'Name it, pick a size, Show box, then Create (needs the terrain server: just dev)',
};

/** One section: rows of [keys, what they do, part?]; keys '' for a line of text alone. A section with
 *  `needs` (appMode.js) shows only in the modes that have it. A section's `part`, or a row's, is a part
 *  of the explorer that a game can hide (hiddenParts in kit/hosted.js): it is left out then. What a row
 *  does may be a function of `has(part)`, for words that depend on it; the row is left out if it gives null. */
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
      ['Teleport buttons', 'Jump to plains, a lake, a river, a peak or the coast', 'landmarks'],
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
      ['Go to box', 'Type a latitude and longitude, like 45.98, 7.66 or 33.9S 18.4E', 'goTo'],
      ['Coordinates', 'Where you stand (isometric: under the pointer); click to copy', 'latLon'],
      ['N / Names on the Map', 'Countries, major cities, and seas, lakes and rivers, on the isometric map and the minimap: turn each on with its button, or all with N. Zoom in for more', 'names'],
      ['← Earth', 'Back to the globe, to pick somewhere else'],
    ],
  },
  {
    title: 'Close-ups',
    part: 'closeups',
    rows: [
      ['', 'Some places are baked again at far finer detail.'],
      ['Enter close-up', 'Shown at the bottom while you stand in one'],
      ['← Back to the planet', 'Leaves a close-up at the same spot'],
      ['Create Close-up', CREATE_CLOSEUP_HELP.earth],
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
      ['M', 'Minimap and compass: the land around you from above, up the way you face; + and − zoom it. The isometric view shows the compass alone'],
      ['Sliders', 'Height of the sun; how tall the land is drawn'],
      ['Bottom left', 'What you are doing, elevation, slope, temperature, zone'],
      ['?', 'This help (? or Esc closes it)'],
    ],
  },
];

// On a touch screen (touchControls.js) there are no keys, and no panels but the "More" list
const TOUCH_SECTIONS = [
  {
    title: 'Moving',
    rows: [
      ['Left thumb', 'Walk: push the stick a little to stroll, past its ring to run'],
      ['Drag', 'Look around'],
      ['Pinch', 'Camera nearer or farther'],
      ['Button on the right', 'Jump; or what fits the moment'],
      ['Yellow button', 'Get on or off what you are beside'],
    ],
  },
  {
    title: 'With One hand',
    rows: [
      ['Stop / Walk / Run', 'You keep going at that pace by yourself'],
      ['Drag', 'Steer, on foot and on every ride'],
      ['Back', 'On a stopped ride: hold it to back up'],
      ['Slow / Cruise / Dive', 'The glider: float, fly level, or go down fast'],
    ],
  },
  {
    title: 'The round menu',
    rows: [
      ['Hold a right-hand button', 'Opens it: slide to a choice and let go, or let go and tap one'],
      ['View', 'Behind the explorer, through their eyes, or the isometric map'],
      ['Horse, Car, Boat, Canoe, Glider', 'Summon one'],
      ['Globe', 'Back to the Earth, to pick somewhere else'],
      ['Explorer', 'The next explorer'],
      ['One hand / Two thumbs', 'Change the controls: for one thumb, or for both. Sideways they are always for both'],
      ['Sit', 'Sit down; Stand gets you up'],
      [
        'More',
        (has) =>
          ['Minimap', 'full screen', 'how the land is drawn', has('names') && 'names', has('landmarks') && 'landmarks', has('closeups') && 'close-ups', 'the sun']
            .filter(Boolean)
            .join(', '),
      ],
    ],
  },
  {
    title: 'Riding and gliding',
    rows: [
      ['Push ahead', 'Go, turning to where you look'],
      ['Push sideways / back', 'Steer / slow down and back up'],
      ['Tap your boat, canoe or car', 'Its next look: sailboat, tall ship… inner tube… jeep, truck, van'],
      ['Hold Climb', 'The glider rises until you let go. Or tap it to keep rising, and Glide to stop'],
      ['Hold Let go', 'The round menu, while gliding'],
      ['Push hard ahead', 'The glider dives'],
    ],
  },
  {
    title: 'Isometric map',
    rows: [
      ['One finger', 'Move the map'],
      ['Two fingers', 'Pinch to zoom, twist to turn'],
      ['Tap', 'Move the explorer there, on foot'],
      ['Explore', 'Back to the ground at the pin'],
    ],
  },
  {
    title: 'Exploring Earth',
    rows: [
      ['', 'The ground is the real Earth, mountains drawn about three times their true height.'],
      ['Walk on', 'The land beyond loads as you near it: no edge to the world'],
      ['Coordinates', (has) => `Top left, where you stand: tap them to copy${has('goTo') ? ', or to go to others, like 45.98, 7.66 or 33.9S 18.4E' : ''}`, 'latLon'],
    ],
  },
  {
    title: 'Close-ups',
    part: 'closeups',
    rows: [
      ['', 'Some places are baked again at far finer detail.'],
      ['Enter close-up', 'Shown at the top while you stand in one'],
      ['Create Close-up', 'In More: name it, pick a size, then Create. Your browser makes it and keeps it on this device'],
    ],
  },
  {
    title: 'Without the address bar',
    rows: [
      [
        'iPhone',
        (has) =>
          `In Safari: Share, then Add to Home Screen. Opened from its icon, the whole screen is the world${has('closeups') ? '. Close-ups made in Safari stay in Safari' : ''}`,
      ],
      ['Other phones, tablets', 'More, then Full screen'],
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
      ['Places', 'Famous spots, one click away', 'places'],
      ['← Back to exploring', 'Return to where you were'],
    ],
  },
  {
    title: 'Close-ups',
    part: 'closeups',
    rows: [
      ['', 'Places baked at far finer detail, listed under the places.'],
      ['Click one', 'Open it straight away'],
      ['Amber pins', 'Where they are: point at one for its name, click to open it. White center: made by you'],
      ['Pins', 'Show or hide the pins'],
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

/** The landing page under fingers. */
const LANDING_TOUCH_SECTIONS = [
  {
    title: 'Picking a place',
    rows: [
      ['Globe / Flat map', 'Two ways to look at the Earth'],
      ['One finger', 'Turn the globe, or move the flat map'],
      ['Pinch', 'Nearer or farther'],
      ['Tap land', 'Explore it: the explorer opens there. The polar seas work too'],
      [
        'Places',
        (has) => {
          const closeups = 'lose-ups: places in far finer detail';
          if (!has('places')) return has('closeups') ? `C${closeups}` : null;
          return has('closeups') ? `Famous spots, and c${closeups}` : 'Famous spots';
        },
      ],
      ['Amber pins', 'Close-ups: tap one for its name, then the name to open it. White center: made by you', 'closeups'],
      ['Pin button', 'Show or hide the pins', 'closeups'],
      ['← Back to exploring', 'Return to where you were'],
    ],
  },
  ...LANDING_SECTIONS.filter((s) => s.needs),
];

/** Where Earth's ground, water, climate and ice come from, as each source asks to be credited
 *  (wording checked 2026-12-19 against the pages linked). Shown on both pages in every mode. */
const CREDITS = [
  {
    what: 'Elevation',
    text:
      'Copernicus DEM (GLO-30 and GLO-90): © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 ' +
      'provided under COPERNICUS by the European Union and ESA; all rights reserved.',
    url: 'https://registry.opendata.aws/copernicus-dem/',
  },
  {
    what: 'Sea floor',
    text:
      'GEBCO Bathymetric Compilation Group 2026 (2026). The GEBCO_2026 Grid - a continuous terrain model for oceans ' +
      'and land at 15 arc-second intervals. doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa',
    url: 'https://www.gebco.net/data-products/gridded-bathymetry-data',
  },
  {
    what: 'Rivers',
    text:
      'This product TerraGrok incorporates data from the HydroSHEDS version 1 database which is © World Wildlife Fund, ' +
      'Inc. (2006-2022) and has been used herein under license. WWF has not evaluated the data as altered and ' +
      'incorporated within TerraGrok, and therefore gives no warranty regarding its accuracy, completeness, currency or ' +
      'suitability for any particular purpose. Portions of the HydroSHEDS v1 database incorporate data which are the ' +
      'intellectual property rights of © USGS (2006-2008), NASA (2000-2005), ESRI (1992-1998), CIAT (2004-2006), ' +
      'UNEP-WCMC (1993), WWF (2004), Commonwealth of Australia (2007), and Her Royal Majesty and the British Crown and ' +
      'are used under license. HydroRIVERS: Lehner, B., Grill, G. (2013), Hydrological Processes 27(15): 2171–2186. ' +
      'HydroSHEDS: Lehner, B., Verdin, K., Jarvis, A. (2008), Eos 89(10): 93-94.',
    url: 'https://www.hydrosheds.org',
  },
  {
    what: 'Lakes',
    text:
      'HydroLAKES (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/): Messager, M.L., Lehner, B., Grill, G., ' +
      'Nedeva, I., Schmitt, O. (2016), Nature Communications 7: 13603. Changed here: lakes under 1 km² are left out; ' +
      'the outlines are simplified and rasterised, without thin strips, ponds on the ice shelves and parts in our sea; ' +
      'surface heights are scaled with the ground, and the lake beds are our own, from the average depths.',
    url: 'https://www.hydrosheds.org/products/hydrolakes',
  },
  {
    what: 'Climate',
    text:
      'CHELSA V2.1 climatologies 1981-2010 (CC0): Karger, D.N. et al. (2017), Climatologies at high resolution for ' +
      "the earth's land surface areas, Scientific Data 4: 170122; data: Karger, D.N. et al. (2021), EnviDat, " +
      'doi:10.16904/envidat.228.',
    url: 'https://chelsa-climate.org',
  },
  {
    what: 'Natural regions',
    text:
      'Dinerstein, E. et al. (2017), An Ecoregion-Based Approach to Protecting Half the Terrestrial Realm, ' +
      'BioScience 67. RESOLVE Ecoregions 2017 (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Changed ' +
      'here: drawn on a grid and carried to our coasts, with our own choice of trees and ground for each region.',
    url: 'https://ecoregions.appspot.com',
  },
  {
    what: 'Ice sheets',
    text:
      'Morlighem, M. et al. (2026), IceBridge BedMachine Greenland, Version 7, NASA NSIDC DAAC, ' +
      'doi:10.5067/7U2049INNRMP. Morlighem, M. (2026), MEaSUREs BedMachine Antarctica, Version 4, NASA NSIDC DAAC, ' +
      'doi:10.5067/POJQI54A45HX; Morlighem, M. et al. (2020), Nature Geoscience 13.',
    url: 'https://nsidc.org/data/idbmg4/versions/7',
  },
  {
    what: 'Glaciers',
    text:
      'RGI 7.0 Consortium, 2023. Randolph Glacier Inventory - A Dataset of Global Glacier Outlines, Version 7.0 ' +
      '(CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Boulder, Colorado USA. NSIDC: National Snow and Ice ' +
      'Data Center. doi:10.5067/f6jmovy5navz. Changed here: the outlines are rasterised and cut to our land and lakes, ' +
      'and give way to the ice sheet data where that covers the ground.',
    url: 'https://nsidc.org/data/nsidc-0770/versions/7',
  },
  {
    what: 'Sea ice',
    text:
      'Meier, W. N., Fetterer, F., Windnagel, A. K., Stewart, J. S. & Stafford, T. (2026), NOAA/NSIDC Climate Data ' +
      'Record of Passive Microwave Sea Ice Concentration (G02202, Version 6), Boulder, Colorado USA, National Snow and ' +
      'Ice Data Center, doi:10.7265/b18j-z797. Changed here: averaged over September (north) and February (south) of ' +
      '2017-2026, and floes drawn from it by our own pattern.',
    url: 'https://nsidc.org/data/g02202/versions/6',
  },
  {
    what: 'Place names',
    text:
      'Countries, states and provinces, cities, seas, lakes and rivers: made with Natural Earth, free vector and raster map data (public domain). ' +
      'Names of the lakes drawn from HydroLAKES are HydroLAKES\'s own (CC BY 4.0, credited above). ' +
      'Lakes they leave unnamed are named from GeoNames (geonames.org, CC BY 4.0, https://creativecommons.org/licenses/by/4.0/).',
    url: 'https://www.naturalearthdata.com',
  },
  {
    what: 'Explorers and rides',
    text: 'Models by Quaternius and Kenney (CC0). Drawn with three.js.',
    url: 'https://quaternius.com',
  },
];

/** The credits' one line, always shown: names every source, so they stay prominent while the full
 *  wording above is folded away (HydroSHEDS asks for its statement "in a reasonably prominent manner"). */
const CREDITS_SUMMARY =
  'Elevation: Copernicus DEM (DLR, Airbus, EU/ESA); sea floor: GEBCO; rivers and lakes: HydroSHEDS © WWF; ' +
  'climate: CHELSA; natural regions: RESOLVE Ecoregions 2017; ice: BedMachine (NASA NSIDC), ' +
  'Randolph Glacier Inventory; sea ice: NOAA/NSIDC; names: Natural Earth. ' +
  'Open for the full credits.';

const MODE_NAMES = {
  earth: 'the real Earth',
  closeups: 'the real Earth, and making close-ups of it',
  full: 'Earth, close-ups and generated planets',
};

/**
 * What the help screen shows for `appMode` (from appMode.js) on `page`: 'explorer' or 'landing'.
 * `touch`: the page has its touch controls. `hidden`: the parts a game has hidden, as a Set of names.
 * @returns {{title: string, subtitle: string, sections: {title: string, rows: string[][]}[],
 *   credits: {what: string, text: string, url: string}[], creditsSummary: string}}
 */
export function helpContent(appMode, page, touch = false, hidden = new Set()) {
  const has = (part) => !hidden.has(part);
  const all = page === 'landing' ? (touch ? LANDING_TOUCH_SECTIONS : LANDING_SECTIONS) : touch ? TOUCH_SECTIONS : EXPLORER_SECTIONS;
  return {
    title: page === 'landing' ? 'TerraGrok · choosing where to go' : 'TerraGrok · exploring',
    subtitle: `This copy of TerraGrok shows ${MODE_NAMES[appMode.mode] ?? MODE_NAMES.earth}.`,
    sections: all
      .filter((s) => (!s.needs || appMode.has(s.needs)) && has(s.part))
      .map(({ title, rows }) => ({
        title,
        rows: rows
          .filter((r) => has(r[2]))
          .map(([keys, what]) => [keys, typeof what === 'function' ? what(has) : what])
          .filter((r) => r[1] !== null)
          .map((r) => (r[1] === CREATE_CLOSEUP_HELP.earth && appMode.mode !== 'earth' ? [r[0], CREATE_CLOSEUP_HELP.server] : r)),
      })),
    credits: CREDITS,
    creditsSummary: CREDITS_SUMMARY,
  };
}

function build(content, touch) {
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
  // Folded by default: the summary line names every source; a click shows the full wording
  const credits = el('details', 'help-credits');
  const summary = el('summary');
  summary.append(el('h3', null, 'Credits'), el('span', 'help-credits-line', content.creditsSummary));
  credits.append(summary);
  for (const c of content.credits) {
    const p = el('p');
    const link = el('a', null, c.what);
    link.href = c.url;
    link.target = '_blank';
    link.rel = 'noopener';
    p.append(link, ` · ${c.text}`);
    credits.append(p);
  }
  card.append(head, grid, credits, el('p', 'help-foot', touch ? 'Tap × to close' : 'Press ? or Esc to close'));
  root.append(card);
  return { root, close };
}

/**
 * Put the help screen on the page. `?` toggles it; Esc closes it; any element marked
 * data-help-open opens it. While it is open, keys go to it and not to the app behind.
 */
export function installHelpScreen(appMode, page, touch = false, hidden = new Set()) {
  const { root, close } = build(helpContent(appMode, page, touch, hidden), touch);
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
