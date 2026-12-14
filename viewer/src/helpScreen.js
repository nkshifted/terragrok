// The full help screen: ? opens it over the app, ? or Esc closes it. What it covers depends on
// the app mode (appMode.js) and the page: the explorer (index.html) or the landing page
// (planet.html). The small panel at the bottom right of the explorer stays as a reminder.

// Making a close-up: in earth mode the browser does it; the other modes ask the terrain server
const CREATE_CLOSEUP_HELP = {
  earth: 'Name it, pick a size, Show box, then Create: your browser makes it in about a minute and keeps it on this computer',
  server: 'Name it, pick a size, Show box, then Create (needs the terrain server: just dev)',
};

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
      ['N / Names on the Map', 'Countries, major cities, and seas, lakes and rivers, on the isometric map and the minimap: turn each on with its button, or all with N. Zoom in for more'],
      ['← Earth', 'Back to the globe, to pick somewhere else'],
    ],
  },
  {
    title: 'Close-ups',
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

/** Where Earth's ground, water, climate and ice come from, as each source asks to be credited
 *  (wording checked 2026-12-11 against the pages linked). Shown on both pages in every mode. */
const CREDITS = [
  {
    what: 'Elevation',
    text:
      'Terrain Tiles on AWS Open Data (Mapzen / Tilezen). United States 3DEP (formerly NED) and global GMTED2010 and SRTM ' +
      'terrain data courtesy of the U.S. Geological Survey. Global ETOPO1 terrain data U.S. National Oceanic and ' +
      'Atmospheric Administration. ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded ' +
      'under National Science Foundation awards 1043681, 1559691, and 1542736. Australia terrain data © Commonwealth of ' +
      'Australia (Geoscience Australia) 2017. Austria terrain data © offene Daten Österreichs – Digitales Geländemodell ' +
      '(DGM) Österreich. Canada terrain data contains information licensed under the Open Government Licence – Canada. ' +
      'Europe terrain data produced using Copernicus data and information funded by the European Union - EU-DEM layers. ' +
      'Mexico terrain data source: INEGI, Continental relief, 2016. New Zealand terrain data Copyright 2011 Crown ' +
      'copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved). Norway terrain ' +
      'data © Kartverket. United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All ' +
      'rights reserved.',
    url: 'https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
  },
  {
    what: 'Elevation near 180°',
    text:
      'Copernicus DEM: © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS ' +
      'by the European Union and ESA; all rights reserved.',
    url: 'https://registry.opendata.aws/copernicus-dem/',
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
      'HydroLAKES (CC BY 4.0): Messager, M.L., Lehner, B., Grill, G., Nedeva, I., Schmitt, O. (2016), Nature ' +
      'Communications 7: 13603.',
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
    what: 'Ice sheets',
    text:
      'Morlighem, M. et al. (2026), IceBridge BedMachine Greenland, Version 7, NASA NSIDC DAAC, ' +
      'doi:10.5067/7U2049INNRMP. Morlighem, M. (2026), MEaSUREs BedMachine Antarctica, Version 4, NASA NSIDC DAAC, ' +
      'doi:10.5067/POJQI54A45HX; Morlighem, M. et al. (2020), Nature Geoscience 13.',
    url: 'https://nsidc.org/data/idbmg4/versions/7',
  },
  {
    what: 'Place names',
    text:
      'Countries, states and provinces, cities, seas, lakes and rivers: made with Natural Earth, free vector and raster map data (public domain). ' +
      'Names of the lakes drawn from HydroLAKES are HydroLAKES\'s own (CC BY 4.0, credited above).',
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
  'Elevation: USGS, NOAA, Copernicus and national surveys (Terrain Tiles); rivers and lakes: HydroSHEDS © WWF; ' +
  'climate: CHELSA; ice: BedMachine (NASA NSIDC); names: Natural Earth. Open for the full credits.';

const MODE_NAMES = {
  earth: 'the real Earth',
  closeups: 'the real Earth, and making close-ups of it',
  full: 'Earth, close-ups and generated planets',
};

/**
 * What the help screen shows for `appMode` (from appMode.js) on `page`: 'explorer' or 'landing'.
 * @returns {{title: string, subtitle: string, sections: {title: string, rows: string[][]}[],
 *   credits: {what: string, text: string, url: string}[], creditsSummary: string}}
 */
export function helpContent(appMode, page) {
  const all = page === 'landing' ? LANDING_SECTIONS : EXPLORER_SECTIONS;
  return {
    title: page === 'landing' ? 'TerraGrok · choosing where to go' : 'TerraGrok · exploring',
    subtitle: `This copy of TerraGrok shows ${MODE_NAMES[appMode.mode] ?? MODE_NAMES.earth}.`,
    sections: all
      .filter((s) => !s.needs || appMode.has(s.needs))
      .map(({ title, rows }) => ({
        title,
        rows: rows
          .filter((r) => !r[2] || appMode.has(r[2]))
          .map((r) => (r[1] === CREATE_CLOSEUP_HELP.earth && appMode.mode !== 'earth' ? [r[0], CREATE_CLOSEUP_HELP.server] : r.slice(0, 2))),
      })),
    credits: CREDITS,
    creditsSummary: CREDITS_SUMMARY,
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
  card.append(head, grid, credits, el('p', 'help-foot', 'Press ? or Esc to close'));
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
