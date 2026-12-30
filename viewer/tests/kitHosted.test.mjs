// A game runs the explorer's own pages with its own options (src/kit/). main.js needs a page and a GPU,
// so its functions are lifted out by name and run on stand-ins, as in earthBoundary.test.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { parseAppMode } from '../src/appMode.js';
import { placeText } from '../src/earthPicker.js';
import { TILE_ID } from '../src/globeTrip.js';
import { landingView } from '../src/landingMode.js';
import { adoptPage, splitPage } from '../src/kit/adoptPage.js';
import { clearGame, hiddenParts, hostedGame, isOff, normalizeGame, OFF, ready, setGame, whenReady } from '../src/kit/hosted.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/(^|\s)\/\/.*$/gm, '$1').replace(/\/\*[\s\S]*?\*\//g, '');
const main = read('../src/main.js');
const planet = read('../src/planet.js');
const picker = read('../src/earthPicker.js');
const source = (name, code = main) => {
  const found = code.match(new RegExp(`^( *)(async )?function ${name}\\([\\s\\S]*?^\\1}`, 'm'))?.[0];
  assert.ok(found, `there is no function ${name}`);
  return found;
};
/** The function `name` of main.js (or of `code`), with `given` as everything it reaches outside itself. */
const lift = (name, given, code = main) =>
  new Function(...Object.keys(given), `${source(name, code)}; return ${name};`)(...Object.values(given));

const gamePages = { ground: '/quest/ground.html', map: '/quest/map.html' };
const host = (options = {}) => setGame({ pages: gamePages, ...options });

afterEach(clearGame);

// ---------- hosted.js ----------
test('a game that says little gets the whole explorer', () => {
  assert.deepEqual(normalizeGame({ pages: gamePages }), { pages: gamePages, off: new Set(), names: null, latLon: true });
});

test("a game's options are kept", () => {
  const game = normalizeGame({ pages: gamePages, off: OFF, names: { cities: true }, latLon: false });
  assert.deepEqual(game.off, new Set(['goTo', 'closeups', 'places', 'landmarks', 'worldList', 'suggestions']));
  assert.deepEqual(game.names, { countries: false, cities: true, water: false });
  assert.equal(game.latLon, false);
});

test('a game with a fault in its options is told which', () => {
  assert.throws(() => normalizeGame({ pages: gamePages, off: ['goTo', 'teleport'] }), /teleport/);
  assert.throws(() => normalizeGame({ pages: { ground: '/g.html' } }), /pages\.map/);
  assert.throws(() => normalizeGame({ pages: { map: '/m.html' } }), /pages\.ground/);
  assert.throws(() => normalizeGame({}), /pages\.ground/);
  assert.throws(() => normalizeGame(), /pages\.ground/);
});

test('nothing is off until a game says so', () => {
  assert.equal(hostedGame(), null);
  assert.equal(isOff('goTo'), false);
  host({ off: ['goTo'] });
  assert.equal(isOff('goTo'), true);
  assert.equal(isOff('closeups'), false);
  assert.deepEqual(hostedGame().pages, gamePages);
});

test('the help is told of all that a game hides, the names and the coordinates too', () => {
  assert.deepEqual(hiddenParts(), new Set());
  host();
  assert.deepEqual(hiddenParts(), new Set());
  host({ off: ['goTo', 'landmarks'], names: { cities: true }, latLon: false });
  assert.deepEqual(hiddenParts(), new Set(['goTo', 'landmarks', 'names', 'latLon']));
  assert.match(source('init'), /installHelpScreen\(appMode, 'explorer', forTouch, hiddenParts\(\)\);/);
});

test('whenReady gives what ready was given, whichever comes first', async () => {
  const early = {};
  const waiting = whenReady();
  ready(early);
  assert.equal(await waiting, early);
  clearGame();
  const late = {};
  ready(late);
  assert.equal(await whenReady(), late);
});

// ---------- adoptPage.js ----------
const PAGE = `<!doctype html>
<html>
  <head>
    <title>A page</title>
    <style>body { margin: 0 }</style>
    <script type="module">import '/@vite/client';</script>
    <style media="all">#a > b { color: red }</style>
  </head>
  <body data-x="1" class="dark wide">
    <canvas id="scene"></canvas>
    <!-- <p id="in-a-comment"> -->
    <script type="module" src="/src/main.js"></script>
    <a href="/index.html">1</a><a href="/planet.html?earth=1">2</a><a href='/index.html#top'>3</a>
    <a href="/index.htmlx">4</a><a href="/other/index.html">5</a><a href="#">6</a><a data-href="/planet.html">7</a>
    <div id="toast"></div>
  </body>
</html>`;

test('a page is split into its styles, its body without scripts, and its body class', () => {
  const { styles, body, bodyClass } = splitPage(PAGE, gamePages);
  assert.deepEqual(styles, ['body { margin: 0 }', '#a > b { color: red }']);
  assert.equal(bodyClass, 'dark wide');
  assert.equal(body.match(/script|vite|main\.js/), null);
  assert.match(body, /^\s*<canvas id="scene">[\s\S]*<div id="toast"><\/div>\s*$/);
});

test('a body with no class has an empty one', () => {
  assert.equal(splitPage('<body><p class="x"></p></body>', gamePages).bodyClass, '');
});

test("links to the explorer's own pages lead to the game's, and no other link changes", () => {
  const hrefs = [...splitPage(PAGE, gamePages).body.matchAll(/<a (.*?)>/g)].map((m) => m[1]);
  assert.deepEqual(hrefs, [
    'href="/quest/ground.html"', 'href="/quest/map.html?earth=1"', "href='/quest/ground.html#top'",
    'href="/index.htmlx"', 'href="/other/index.html"', 'href="#"', 'data-href="/planet.html"',
  ]);
});

test("the ground page's own skeleton comes over whole", () => {
  const { styles, body } = splitPage(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), gamePages);
  assert.equal(styles.length, 1);
  assert.match(styles[0], /body:not\(\[data-mode\]\)/);
  for (const id of ['scene', 'hud-left', 'geo', 'loading', 'toast', 'closeup-link']) assert.ok(body.includes(`id="${id}"`), id);
  assert.equal(body.match(/<script|"\/(index|planet)\.html/), null);
});

const standInDoc = () => {
  const said = [];
  return {
    said,
    createElement: (tag) => ({ tag, textContent: '' }),
    head: { append: (el) => said.push(['head', el.tag, el.textContent]) },
    body: {
      insertAdjacentHTML: (where, html) => said.push([where, html]),
      classList: { add: (...names) => said.push(['class', ...names]) },
    },
  };
};

const withFetch = async (fetchFn, run) => {
  const was = globalThis.fetch;
  globalThis.fetch = fetchFn;
  try {
    await run();
  } finally {
    globalThis.fetch = was;
  }
};

test('an adopted page goes ahead of what the game has on its own', () =>
  withFetch(async () => new Response(PAGE), async () => {
    const doc = standInDoc();
    await adoptPage('/index.html', gamePages, doc);
    const { styles, body } = splitPage(PAGE, gamePages);
    assert.deepEqual(doc.said, [
      ['head', 'style', styles[0]], ['head', 'style', styles[1]], ['class', 'dark', 'wide'], ['afterbegin', body],
    ]);
  }));

test('a page that cannot be fetched is named, and nothing is put on the page', async () => {
  const doc = standInDoc();
  await withFetch(async () => new Response('', { status: 404 }), () =>
    assert.rejects(adoptPage('/index.html', gamePages, doc), /\/index\.html.*404/));
  await withFetch(async () => { throw new TypeError('no network'); }, () =>
    assert.rejects(adoptPage('/index.html', gamePages, doc), /\/index\.html.*no network/));
  assert.deepEqual(doc.said, []);
});

// ---------- main.js ----------
test('a hosted page opens tiles of the Earth and nothing else', () => {
  const hostedMayOpen = lift('hostedMayOpen', { TILE_ID });
  for (const id of ['earth_x41_y28', 'earth_n_x00_y01']) assert.equal(hostedMayOpen(id), true, id);
  for (const id of ['earth_closeup_arvada', 'earth_closeup_local_abc', 'demo_island', '', null]) assert.equal(hostedMayOpen(id), false, `${id}`);
});

/** Runs init on stand-ins, up to where it reads the lists of close-ups. */
const startInit = async (search) => {
  const said = [];
  const stop = new Error('far enough');
  const page = new Function(
    'hostedGame', 'hostedMayOpen', 'parseAppMode', 'loadAppMode', 'window', 'pages', 'worldsForMode', 'fetchCatalogs', 'refreshCloseups',
    `let appMode = null; let catalog; ${source('init')}; return { init, mode: () => appMode?.mode };`
  )(
    hostedGame, lift('hostedMayOpen', { TILE_ID }), parseAppMode,
    async () => { said.push('app-config'); return parseAppMode('{"mode":"full"}'); },
    { location: { search, replace: (to) => said.push(to) } },
    gamePages, () => [], async () => { said.push('catalogs'); return {}; }, async () => { throw stop; }
  );
  await page.init().catch((err) => assert.equal(err, stop));
  return { said, mode: page.mode() };
};

test('a hosted page is in earth mode, without asking the site', async () => {
  host();
  assert.deepEqual(await startInit('?world=earth_x41_y28'), { said: [], mode: 'earth' });
});

test('a hosted page asked for anything but a tile goes to the map and opens nothing', async () => {
  host();
  for (const search of ['', '?world=demo_island', '?world=earth_closeup_arvada']) {
    assert.deepEqual((await startInit(search)).said, [gamePages.map], search);
  }
});

test('the ordinary explorer still asks the site for its mode', async () => {
  assert.deepEqual(await startInit('?world=demo_island'), { said: ['app-config', 'catalogs'], mode: 'full' });
});

/** A page whose elements are made when asked for, each shown. */
const standInPage = () => {
  const els = {};
  const all = [{ hidden: false }, { hidden: false }];
  return { els, all, getElementById: (id) => (els[id] ??= { hidden: false }), querySelectorAll: () => all };
};
const onEarth = { world: { meta: { earth: {} } } };

test('the panel of places shows what the game leaves on', () => {
  const shown = (options) => {
    clearGame();
    if (options) host(options);
    const document = standInPage();
    lift('syncGeoPanel', { document, earth: onEarth, hostedGame, isOff })();
    return ['geo', 'geo-form', 'geo-status', 'geo-here'].filter((id) => !document.getElementById(id).hidden);
  };
  assert.deepEqual(shown(null), ['geo', 'geo-form', 'geo-status', 'geo-here']);
  assert.deepEqual(shown({}), ['geo', 'geo-form', 'geo-status', 'geo-here']);
  assert.deepEqual(shown({ off: ['goTo'] }), ['geo', 'geo-here']);
  assert.deepEqual(shown({ latLon: false }), ['geo', 'geo-form', 'geo-status']);
  assert.ok(!shown({ off: ['goTo'], latLon: false }).includes('geo'));
});

test('a submitted place does nothing when going to places is off, not even a page load', () => {
  const [, handler] = main.match(/getElementById\('geo-form'\)\?\.addEventListener\('submit', (\(e\) => \{[\s\S]*?^\})\);/m);
  host({ off: ['goTo'] });
  let prevented = 0;
  // Anything past the check would reach for `document`, which is not given
  new Function('isOff', 'document', `return ${handler};`)(isOff, null)({ preventDefault: () => (prevented += 1) });
  assert.equal(prevented, 1);
});

test('with close-ups off their panel and link stay hidden, no list is fetched and none is made', async () => {
  const document = standInPage();
  const closeupUi = { aiming: true };
  const sync = lift('syncCloseupSection', { document, earth: onEarth, closeupUi, isOff, rebuildCloseupBox() {} });
  sync();
  assert.equal(document.els['section-closeup'].hidden, false);
  host({ off: ['closeups'] });
  sync();
  assert.equal(document.els['section-closeup'].hidden, true);
  // Each of these would throw on the first thing it reached for
  await lift('refreshCloseups', { isOff })();
  await lift('createCloseupAtPin', { isOff, document: null })();
  const link = { hidden: false };
  lift('updateCloseupLink', { isOff, document: { getElementById: () => link } })();
  assert.equal(link.hidden, true);
});

test("a game's names are shown as they are: not read, not saved, not changed", () => {
  const [, first] = main.match(/^const labelSettings = (.*);$/m);
  const settings = () => new Function('hostedGame', 'loadLabelSettings', `return ${first};`)(hostedGame, () => 'stored');
  assert.equal(settings(), 'stored');
  const said = [];
  const labelSettings = { countries: false, cities: true, water: false };
  const setLabelLayers = lift('setLabelLayers', {
    hostedGame, labelSettings, LABEL_LAYERS: ['countries', 'cities', 'water'],
    saveLabelSettings: () => said.push('saved'), syncNamesSection: () => said.push('synced'), showToast: () => said.push('told'),
  });
  host({ names: { cities: true } });
  assert.deepEqual(settings(), { countries: false, cities: true, water: false });
  setLabelLayers({ cities: false }, true); // the N key, the buttons and the console all come here
  assert.deepEqual(said, []);
  assert.equal(labelSettings.cities, true);
  clearGame();
  host(); // a game that leaves the names to the player
  assert.equal(settings(), 'stored');
  setLabelLayers({ cities: false }, true);
  assert.deepEqual(said, ['saved', 'synced', 'told']);
});

test('the switches for names are hidden when the game chose them, and the names still load', () => {
  const run = () => {
    const document = { ...standInPage(), querySelectorAll: () => [] };
    const loaded = [];
    lift('syncNamesSection', {
      document, hostedGame, namesAvailable: () => true, labelSettings: { cities: true },
      LABEL_LAYERS: ['countries', 'cities', 'water'], LAYER_FILES: { cities: ['cities'] }, loadLabelFile: (layer) => loaded.push(layer),
    })();
    return { hidden: [document.els['section-names'].hidden, document.els['help-names-hint'].hidden], loaded };
  };
  assert.deepEqual(run(), { hidden: [false, false], loaded: ['cities'] });
  host({ names: { cities: true } });
  assert.deepEqual(run(), { hidden: [true, true], loaded: ['cities'] });
});

test('the world list and the suggestion buttons go when the game says so', () => {
  const run = () => {
    const document = standInPage();
    lift('hideWhatIsOff', { document, isOff })();
    return [document.getElementById('section-world').hidden, ...document.all.map((b) => b.hidden)];
  };
  assert.deepEqual(run(), [false, false, false]);
  host({ off: ['worldList'] });
  assert.deepEqual(run(), [true, false, false]);
  host({ off: ['suggestions'] });
  assert.deepEqual(run(), [false, true, true]);
  assert.match(source('init'), /^ {2}hideWhatIsOff\(\);$/m);
});

test('the landmark buttons go when the game says so, from the side panel that is also the touch sheet', () => {
  const run = () => {
    const document = standInPage();
    lift('hideWhatIsOff', { document, isOff })();
    return document.getElementById('section-landmarks').hidden;
  };
  assert.equal(run(), false);
  host({ off: ['landmarks'] });
  assert.equal(run(), true);
  // The section has all of the buttons, and is in #hud-left, which "More" shows under fingers
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const [panel] = html.match(/<aside id="hud-left"[\s\S]*?<\/aside>/);
  const [section] = panel.match(/<div class="section" id="section-landmarks">[\s\S]*?<\/div>\s*<\/div>/);
  assert.equal(section.match(/data-tp=/g).length, 5);
  assert.equal(html.match(/data-tp=/g).length, 5);
  assert.match(readFileSync(new URL('../src/style.css', import.meta.url), 'utf8'), /\.section\[hidden\][^{}]*\{\s*display: none !important;/);
});

test('a landmark button takes nobody there when landmarks are off, and a world still opens at its plains', () => {
  const [, each] = main.match(/querySelectorAll\('\[data-tp\]'\)\.forEach\((\(b\) =>[\s\S]*?^)\);/m);
  const went = [];
  const click = () => {
    let handler;
    new Function('isOff', 'teleportTo', `return ${each};`)(isOff, (to) => went.push(to))({ dataset: { tp: 'peak' }, addEventListener: (_, fn) => { handler = fn; } });
    handler();
  };
  click();
  assert.deepEqual(went, ['peak']);
  host({ off: ['landmarks'] });
  click();
  assert.deepEqual(went, ['peak']);
  assert.doesNotMatch(source('teleportTo'), /isOff/); // onWorld calls it
});

test('the suggestion box is put up only where suggestions are not off', () => {
  assert.equal(main.match(/installSuggestionBox\(/g).length, 1);
  assert.match(source('init'), /if \(!isOff\('suggestions'\)\) \{\s*installSuggestionBox\(/);
});

test('a hosted explorer says it is ready last, once the first frame has run', () => {
  assert.match(
    source('init'),
    /animate\(performance\.now\(\)\);[\s\S]*if \(hostedGame\(\)\) ready\(\{ earth, where: \(\) => explorerLatLon\(\), view: \(\) => \(state\.camMode === 'diorama' \? 'map' : 'ground'\), say: showToast \}\);\s*\}$/
  );
});

test('what is hidden stays hidden: the styles give these a display of their own', () => {
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  for (const name of ['#geo-form', '#geo-status', '#geo-here', '.suggest-open-btn']) {
    assert.match(css, new RegExp(`${name}\\[hidden\\][^{}]*\\{\\s*display: none !important;`), name);
  }
});

test('the Kit loads main.js only once its page is there', () => {
  assert.match(main, /from '\.\/kit\/hosted\.js'/);
  const kit = read('../src/kit/index.js');
  assert.equal(kit.match(/(from|import) '[^']*main\.js'/), null);
  assert.match(kit, /setGame\([\s\S]*setPages\([\s\S]*await adoptPage\([\s\S]*await import\('\.\.\/main\.js'\)/);
});

test('the Kit gives a game only what it needs', async () => {
  assert.deepEqual(Object.keys(await import('../src/kit/index.js')).sort(), ['hostExplorer', 'hostMap']);
});

// ---------- planet.js and earthPicker.js ----------
test("the map page's own skeleton comes over whole", () => {
  const { body } = splitPage(readFileSync(new URL('../planet.html', import.meta.url), 'utf8'), gamePages);
  for (const id of ['scene', 'hud-left', 'earth-map', 'earth-readout', 'earth-closeups', 'earth-pins-toggle']) assert.ok(body.includes(`id="${id}"`), id);
  assert.equal(body.match(/<script|"\/(index|planet)\.html/), null);
});

test('the Kit loads planet.js only once its page is there, over the styles that page links to', () => {
  const hostMap = source('hostMap', read('../src/kit/index.js').replace(/^export /gm, ''));
  assert.match(
    hostMap,
    /setGame\([\s\S]*setPages\([\s\S]*await import\('\.\.\/style\.css'\)[\s\S]*await adoptPage\(EXPLORER_PAGES\.map,[\s\S]*await import\('\.\.\/planet\.js'\)/
  );
});

/** Runs the map page's boot on stand-ins: what it did, in order, and what it handed the picker. */
const bootMap = async (siteMode = 'full') => {
  const said = [];
  const note = (what) => () => { said.push(what); };
  const buttons = [{ hidden: false }];
  let handed;
  let help;
  const document = {
    title: '', body: { classList: { toggle() {} } },
    getElementById: () => ({}), querySelectorAll: () => buttons,
  };
  await lift('boot', {
    hostedGame, isOff, parseAppMode, landingView, document,
    ready: (...given) => { said.push('ready'); assert.deepEqual(given, []); },
    loadAppMode: async () => { said.push('app-config'); return parseAppMode(JSON.stringify({ mode: siteMode })); },
    window: { location: { search: '' }, matchMedia: () => ({ matches: false }), setInterval: note('poll') },
    wantsTouch: () => false,
    revealAllowed: (root, appMode) => said.push(appMode.mode),
    installHelpScreen: (...given) => { help = given; }, hiddenParts,
    installSuggestionBox: note('suggestions'),
    setupEarthView: (options) => { handed = options; return { show: note('earth') }; },
    buildExplorerAndBeacon() {}, generatePlanetFromState: note('planet'), genState: {},
    pollStage2Health: note('terrain server'), startAnimating: note('animate'),
  }, planet)();
  return { said, handed, buttons, help };
};

test('a hosted map shows the Earth only, asks the site nothing, and then says it is ready', async () => {
  host();
  const { said, handed } = await bootMap();
  assert.deepEqual(said, ['earth', 'suggestions', 'earth', 'ready']);
  assert.equal(handed.serverCloseups, false);
  assert.equal(handed.onBack, null);
});

test('the ordinary map page starts as before', async () => {
  const { said, buttons } = await bootMap();
  assert.deepEqual(said, ['app-config', 'full', 'suggestions', 'planet', 'terrain server', 'poll', 'animate']);
  assert.equal(buttons[0].hidden, false);
  assert.deepEqual((await bootMap('earth')).said, ['app-config', 'earth', 'suggestions', 'earth']);
});

test('the help of the map page is told what a game hides', async () => {
  assert.deepEqual((await bootMap()).help.slice(1), ['landing', false, new Set()]);
  host({ off: ['places'] });
  assert.deepEqual((await bootMap()).help.slice(1), ['landing', false, new Set(['places'])]);
});

test('the map page has no suggestion box or button when a game switches them off', async () => {
  host({ off: ['suggestions'] });
  const { said, buttons } = await bootMap();
  assert.deepEqual(said, ['earth', 'earth', 'ready']);
  assert.equal(buttons[0].hidden, true);
});

/** Runs the picker's loadEarth on stand-ins, as far as the pins: the files asked for, the places listed, and the pins set. */
const loadPicker = async () => {
  const said = [];
  const stop = new Error('far enough');
  await lift('loadEarth', {
    fetch: async (url) => {
      said.push(url);
      return { ok: true, json: async () => (url === 'earth_manifest.json' ? { tiles: [{}] } : []) };
    },
    worldsUrl: (name) => name, switchManifestOf: () => ({}), startTileFor: () => 'earth_x41_y28', startIdOf: null, syncMap() {},
    document: { getElementById: () => null, createElement: () => ({}) }, explorerUrl: (id) => id,
    places: { appendChild: (a) => said.push(`place ${a.textContent}`) }, returnUrl: () => null, window: { location: { search: '' } },
    flat: { addEventListener() {} }, EARTH_PLACES: [['Lake Baikal', 53.5, 108]], isOff, pages: gamePages, serverCloseups: false,
    listLocal: async () => { said.push('local'); return []; }, mergeCloseupLists: () => [],
    pins: { set: () => { said.push('pins'); throw stop; } },
  }, picker)().catch((err) => assert.equal(err, stop));
  return said;
};

test('with close-ups off the map neither fetches nor pins them', async () => {
  assert.deepEqual(await loadPicker(), ['earth_manifest.json', 'place Lake Baikal', 'earth_closeups.json', 'local', 'pins']);
  host({ off: ['closeups'] });
  assert.deepEqual(await loadPicker(), ['earth_manifest.json', 'place Lake Baikal']);
});

test('with places off the map lists none, and the close-ups are as they were', async () => {
  host({ off: ['places'] });
  assert.deepEqual(await loadPicker(), ['earth_manifest.json', 'earth_closeups.json', 'local', 'pins']);
  host({ off: ['places', 'closeups'] });
  assert.deepEqual(await loadPicker(), ['earth_manifest.json']);
});

test('the words under the map leave out where a place is when the game says so', () => {
  const place = { lat: 46, lon: 7.7 };
  const words = (land, touch) => placeText(place, land, touch);
  const where = words(true, false).replace(/click to explore$/, '');
  assert.match(where, /46.*7\.7.* · $/);
  assert.equal(words(false, false), `${where}open sea`);
  assert.equal(words(true, true), `${where}opening…`);
  host({ latLon: false });
  assert.deepEqual([words(true, false), words(false, false), words(true, true)], ['click to explore', 'open sea', 'opening…']);
  // The one other place that writes a latitude: where the player has just been
  assert.equal(picker.match(/formatLatLon\(/g).length, 2);
  assert.match(picker, /if \(showsLatLon\(\)\) idleText = `You were at \$\{formatLatLon\(lat, lon\)\}/);
});
