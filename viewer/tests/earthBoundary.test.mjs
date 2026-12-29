// The world's functions live in an Earth that games build on (src/earth/createEarth.js). They may not
// know of the explorer or the page: they reach them through `host` and `view`.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/(^|\s)\/\/.*$/gm, '$1').replace(/\/\*[\s\S]*?\*\//g, '');
const earthFile = new URL('../src/earth/createEarth.js', import.meta.url);
const moved = existsSync(earthFile);
const main = read('../src/main.js');

/** The world's functions: createEarth.js has them. */
export const WORLD_FUNCTIONS = [
  'worldBounds', 'notSea', 'standHeight', 'canWalk', 'clampToWalkable', 'resolveWalk', 'worldToGrid',
  'sampleHeight', 'groundKnown', 'sampleBed', 'makeAtlasTexture', 'makeIceTexture', 'makeLookTexture',
  'setLook', 'showSurf', 'replaceTextureData', 'isEarthIce', 'liftAt', 'stitchAtlas', 'newIceFrontClient',
  'canHaveFronts', 'chartWindow', 'chartFailed', 'restitchChart', 'showReadyChart', 'showPlainChart',
  'rebuildChart', 'layOnAtlas', 'showNewDecor', 'showIceFront', 'dropIceFront', 'seaSpan', 'refreshSeaIce',
  'askForSeaIce', 'loadSeaIce', 'refreshVolcanoFx', 'disposeProps', 'disposeDecor', 'disposeHomeDecor',
  'clearTileDecor', 'disposeFar', 'rebuildFarTiles', 'undressedFar', 'dressFarTiles', 'viewFocus',
  'topUpFarTiles', 'topUpTileDecor', 'farMats', 'rebuildTileDecor', 'allRivers', 'allLakes', 'allProps',
  'sceneryHolder', 'showProps', 'showGrass',
  'sizeNewProps', 'updatePropsTransformAll', 'sampleSlopeDeg', 'lakeIndexFor', 'lakeLevelAt', 'sampleMasks',
  'sampleIceCode', 'sampleLook', 'sampleClimate', 'groundInFull', 'groundAt', 'onYoungGround', 'snowyAt', 'coldRockAt', 'treeWetAt',
  'closeGround', 'disposeWorldScene', 'loadWorld', 'fetchWorldData', 'rockOf', 'installWorld',
  'warmUpFarGround', 'syncPoleMarker', 'updatePoleMarker', 'loadSwitchManifest', 'switchFocus',
  'checkMapSwitch', 'prepareSwap', 'startAwayFromHome', 'switchMap', 'swapWorld', 'fogDensityFor',
  'syncFogDensity', 'setFogDensity', 'applyStyle', 'updateSun', 'updateCalving', 'worldXZAt', 'placedXZAt',
  'meanClimateOf', 'latLonAt', 'applyVScale', 'applySimple', 'set', 'setFocus', 'setOverhead', 'workOnChart',
  'dispose', 'frame', 'afterMove', 'render', 'resize',
];

/** Names the Earth layer may not mention. */
export const FORBIDDEN = /(?<![\w.$])(player|camRig|keys|vehicles|character|explorer|explorerPin|cursorReticle|touchControls|touchMove|minimap|closeupUi|drillState|catalog|appMode|showToast|bergRide|document|window|localStorage|indexedDB|location)\b/;

/** A function's source, up to the brace that stands as far in as the function does. */
const source = (code, name) => code.match(new RegExp(`^( *)(async )?function ${name}\\([\\s\\S]*?^\\1}`, 'm'))?.[0];

test("the world's functions mention nothing of the explorer or the page", () => {
  const code = moved ? read('../src/earth/createEarth.js') : main;
  for (const name of WORLD_FUNCTIONS) {
    const body = source(code, name);
    assert.ok(body, `no function ${name}`);
    const hit = body.match(FORBIDDEN);
    assert.equal(hit, null, `${name} mentions ${hit?.[0]}`);
  }
});

test('the world lives in createEarth.js and main.js no longer has it', () => {
  assert.ok(moved, 'src/earth/createEarth.js does not exist');
  for (const name of WORLD_FUNCTIONS) assert.equal(source(main, name), undefined, `main.js still has ${name}`);
});

test('createEarth.js keeps no state outside createEarth', () => {
  const code = read('../src/earth/createEarth.js');
  assert.equal(code.match(/^(let|var) /m), null, 'a top-level let or var');
  assert.equal(code.match(/^const \w+ = (new |\[|\{|create[A-Z])/m), null, 'a top-level object or instance');
});

test('nothing in createEarth.js, inside a function or out, names a global of the page', () => {
  const hit = read('../src/earth/createEarth.js').match(/(?<![\w.$])(document|window|localStorage|indexedDB|location)\b.*/);
  assert.equal(hit, null, `createEarth.js mentions ${hit?.[0]}`);
});

test('the Earth layer calls no server, keeps nothing in the browser, and fetches in one place', () => {
  const code = read('../src/earth/createEarth.js');
  const fetches = (c) => [...c.matchAll(/(?<![\w.])fetch\(/g)].length;
  assert.equal(code.match(/\/api\//), null);
  assert.equal(code.match(/localCloseups\.js|appMode\.js/), null);
  assert.equal(fetches(code), 0, 'createEarth.js fetches by itself');
  assert.equal(fetches(read('../src/earth/fetchFile.js')), 1, 'fetch( appears once, in fetchFile');
});

test('the simple option holds from the start: no shadows are cast', () => {
  assert.match(read('../src/earth/createEarth.js'), /sunLight\.castShadow = !simple;/);
});

test('the Earth draws and sizes itself, when its user says: main.js does neither', () => {
  assert.equal(main.match(/renderer\.(render|setSize|setPixelRatio)\(/), null);
  assert.equal(read('../src/earth/createEarth.js').match(/requestAnimationFrame/), null);
});

test("the explorer moves between the Earth's two parts of a frame, and draws after both", () => {
  const steps = [...source(main, 'animate').matchAll(/\b(writeView|updateMovement|earth\.frame|earth\.afterMove|aimTrees|closeTrees\.update|updateTelemetry|earth\.render|drawMinimap)\(/g)];
  assert.deepEqual(steps.map((m) => m[1]), [
    'writeView', 'earth.frame', 'updateMovement', 'writeView', 'earth.afterMove', 'aimTrees', 'closeTrees.update',
    'updateTelemetry', 'earth.render', 'drawMinimap',
  ]);
});

// The functions of the frame, lifted out and run on stand-ins that write down who was called
test("the Earth's own steps of a frame keep their order", () => {
  const code = read('../src/earth/createEarth.js');
  const said = [];
  const say = (name) => () => said.push(name);
  const mat = (name) => ({
    uniforms: {
      uTime: { set value(_) { said.push(name); } },
      uFocusPos: { value: { set() {} } },
      uPlayerPos: { value: { set() {} } },
    },
  });
  const sunAt = {};
  const vector = (name) => ({
    set(x, y, z) {
      sunAt[name] = [x, y, z];
      return this;
    },
    addScaledVector() {},
  });
  const given = {
    workOnChart: say('chart'), updateCalving: say('calving'), checkMapSwitch: say('switch'), updatePoleMarker: say('pole'),
    frameCalls: { run: say('calls') }, placed: { settle: say('placed') },
    bergs: { step: say('bergs'), list: say('list') },
    view: { focusX: 1, focusZ: 3, focusY: 2, standX: 4, standZ: 5 },
    standHeight: () => 7,
    sunLight: { userData: { dir: {} }, target: { position: vector('target') }, position: vector('sun') },
    terrainMat: mat('terrain'), waterMat: mat('water'), grassObj: { material: mat('grass') },
    farMats: () => [mat('far')],
    allRivers: () => [{ material: mat('river') }], allLakes: () => [{ material: mat('lake') }],
    volcanoFx: { update: say('volcano') }, iceScenery: { update: say('ice'), setBergs: say('setBergs') },
    skyDome: { position: { copy: say('sky') } },
    camera: {}, renderer: { domElement: {} }, state: { vScale: 1 },
  };
  const make = new Function(...Object.keys(given), `${source(code, 'frame')}; ${source(code, 'afterMove')}; return { frame, afterMove };`);
  const { frame, afterMove } = make(...Object.values(given));
  frame(0.016, 1);
  assert.deepEqual(said.splice(0), ['chart', 'bergs', 'calving']);
  afterMove(0.016, 1);
  assert.deepEqual(said, ['switch', 'pole', 'calls', 'placed', 'terrain', 'volcano', 'far', 'water', 'ice', 'list', 'setBergs', 'river', 'lake', 'grass', 'sky']);
  assert.deepEqual(sunAt, { target: [1, 2, 3], sun: [1, 2, 3] });
  given.view.focusY = null; // no height given: the ground's
  afterMove(0.016, 1);
  assert.deepEqual(sunAt.target, [1, 7, 3]);
});

test('a view from above hides the grass and brings its fog and its larger trees with it, once', () => {
  const said = [];
  const view = { overhead: false };
  const say = (name) => () => said.push(`${name} ${view.overhead}`);
  const setOverhead = new Function(
    'view', 'waterMat', 'iceScenery', 'showGrass', 'syncFogDensity', 'updatePropsTransformAll',
    `${source(read('../src/earth/createEarth.js'), 'setOverhead')}; return setOverhead;`
  )(view, null, { setLook() {} }, say('grass'), say('fog'), say('trees'));
  setOverhead(false);
  assert.deepEqual(said, []);
  setOverhead(true);
  setOverhead(true);
  assert.deepEqual(said, ['grass true', 'fog true', 'trees true']);
});

test('an opened world is looked at from its middle until host.onWorld or its user says otherwise', () => {
  const code = source(read('../src/earth/createEarth.js'), 'installWorld');
  const at = code.search(/const start = startFocus\(meta\);\s*setFocus\(start\.x, start\.z\);/);
  assert.ok(at > 0 && at < code.indexOf('host.onWorld('));
});

test('createEarth passes on where its files come from', () => {
  const code = read('../src/earth/createEarth.js');
  assert.match(code, /const fetchFile = makeFetchFile\(\{ tiles, sources \}\);/);
  const [stream] = code.match(/createTileStreamController\(\{[\s\S]*?getPlayerPos/);
  assert.match(stream, /^\s*fetchFile,$/m);
  assert.match(stream, /\bpostStream: sources\.streamTiles \?\? null,/);
  assert.match(code, /const fetchExtra = \(name\) => fetchFile\(name, \{ giveUpMs: GIVE_UP_MS \}\);/);
  assert.match(code, /createRegions\(\{ file: fetchExtra \}\)/);
  assert.match(code, /createSeaIceMap\(\{ file: fetchExtra \}\)/);
});

// createEarth needs a GPU, so its loadWorld is lifted out and run on stand-ins
test('a load that fails says so through host, ends the loading screen and rejects', async () => {
  const code = source(read('../src/earth/createEarth.js'), 'loadWorld');
  const run = async (fetchWorldData) => {
    const told = [];
    const host = { onBusy: (busy) => told.push(busy), say: (message) => told.push(message) };
    const loadWorld = new Function('host', 'fetchWorldData', 'installWorld', `${code}; return loadWorld;`)(host, fetchWorldData, () => told.push('installed'));
    const err = await loadWorld('earth_x01_y02').then(() => null, (e) => e);
    return { told, err };
  };
  const failed = await run(async () => { throw new Error('/worlds/earth_x01_y02.json: HTTP 404'); });
  assert.deepEqual(failed.told.slice(0, 2), [true, false]);
  assert.match(failed.told[2], /earth_x01_y02\.json/);
  assert.equal(failed.told.length, 3);
  assert.match(failed.err.message, /HTTP 404/);
  assert.deepEqual(await run(async () => ({})), { told: [true, 'installed', false], err: null });
});

test("the entry file gives what the Earth's users import", async () => {
  const earth = await import('../src/earth/index.js');
  assert.deepEqual(Object.keys(earth).sort(), ['EARTH_VERSION', 'TILE_GENERATION', 'createEarth', 'distanceMetres']);
});

test('the parts a game uses know nothing of the explorer or the page', () => {
  for (const name of ['geo.js', 'placed.js', 'frameCalls.js']) {
    const hit = read(`../src/earth/${name}`).match(FORBIDDEN);
    assert.equal(hit, null, `${name} mentions ${hit?.[0]}`);
  }
  for (const name of ['placed.js', 'frameCalls.js']) {
    assert.equal(read(`../src/earth/${name}`).match(/\bimport\b/), null, `${name} imports something`);
  }
});

test('main.js imports the Earth only through its entry file', () => {
  assert.match(main, /from '\.\/earth\/index\.js'/);
  assert.equal(main.match(/from '\.\/earth\/(?!index\.js)/), null);
});

test('the Earth imports nothing of the Kit, which is built on it', () => {
  const files = readdirSync(new URL('../src/earth/', import.meta.url), { recursive: true }).filter((f) => f.endsWith('.js'));
  assert.ok(files.includes('createEarth.js'));
  for (const f of files) assert.equal(read(`../src/earth/${f}`).match(/(from|import)\s*\(?\s*['"][^'"]*\bkit\//), null, `${f} imports from the Kit`);
});

test('the demo page uses the Earth\'s entry file and nothing of the explorer', () => {
  const demo = read('../src/earthDemo.js');
  const imports = [...demo.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(imports.sort(), ['./earth/index.js', 'three']);
  const html = readFileSync(new URL('../earth-demo.html', import.meta.url), 'utf8');
  assert.equal(html.match(/hud-left|style\.css|main\.js/), null);
  assert.ok(demo.split('\n').length <= 60, 'the demo stays small');
  const [onMapSwitch] = demo.match(/const onMapSwitch = [\s\S]*?(?=earth = createEarth)/);
  assert.match(onMapSwitch, /earth\.setFocus\(/, 'the demo moves the focus to the new map');
});

test('resize sets the pixel ratio only when it changes, as setting it resizes the buffer too', () => {
  const said = [];
  let ratio = 1;
  const renderer = {
    getPixelRatio: () => ratio,
    setPixelRatio: (r) => {
      ratio = r;
      said.push('ratio');
    },
    setSize: () => said.push('size'),
  };
  const resize = new Function('renderer', `${source(read('../src/earth/createEarth.js'), 'resize')}; return resize;`)(renderer);
  resize(10, 10, 2);
  resize(20, 20, 2);
  assert.deepEqual(said, ['ratio', 'size', 'size']);
});

test('only a browser without 3D graphics is told to try another', () => {
  const shownFor = (message) => {
    const loading = { style: {}, classList: { remove() {} } };
    const code = `${source(main, 'showOnLoadingScreen')}; ${source(main, 'openEarth')}; return openEarth;`;
    const open = new Function('createEarth', 'document', code)(
      () => {
        throw new Error(message);
      },
      { getElementById: () => loading }
    );
    assert.throws(() => open({}));
    return loading.textContent;
  };
  assert.match(shownFor('This browser has no 3D graphics (WebGL)'), /Firefox/);
  assert.equal(shownFor('something else broke'), 'something else broke');
});

test('a message on the loading screen is seen, even after the screen was put away', () => {
  const classes = new Set(['hidden']);
  const loading = { style: {}, classList: { remove: (name) => classes.delete(name) } };
  const show = new Function(`${source(main, 'showOnLoadingScreen')}; return showOnLoadingScreen;`)();
  show(loading, 'why');
  assert.equal(loading.textContent, 'why');
  assert.equal(loading.style.visibility, 'visible');
  assert.deepEqual([...classes], []);
});

test('a first world that cannot be opened is explained, logged, and no frame is run', () => {
  assert.match(
    source(main, 'init'),
    /try \{\s*await loadWorld\(startId\);\s*\} catch \(err\) \{\s*console\.error\([^;]*err\);\s*showOnLoadingScreen\([^;]*could not be opened[^;]*\$\{pages\.map\}[^;]*\);\s*return;\s*\}/
  );
});
