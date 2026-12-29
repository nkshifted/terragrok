// The world's functions are to move out of main.js into an Earth that games build on. Until they have,
// and after, they may not know of the explorer or the page: they reach them through `host` and `view`.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/(^|\s)\/\/.*$/gm, '$1').replace(/\/\*[\s\S]*?\*\//g, '');
const earthFile = new URL('../src/earth/createEarth.js', import.meta.url);
const moved = existsSync(earthFile);
const main = read('../src/main.js');

/** The world's functions: these move to createEarth.js. */
export const WORLD_FUNCTIONS = [
  'worldBounds', 'notSea', 'standHeight', 'canWalk', 'clampToWalkable', 'resolveWalk', 'worldToGrid',
  'sampleHeight', 'groundKnown', 'sampleBed', 'makeAtlasTexture', 'makeIceTexture', 'makeLookTexture',
  'setLook', 'showSurf', 'replaceTextureData', 'isEarthIce', 'liftAt', 'stitchAtlas', 'newIceFrontClient',
  'canHaveFronts', 'chartWindow', 'chartFailed', 'restitchChart', 'showReadyChart', 'showPlainChart',
  'rebuildChart', 'layOnAtlas', 'showNewDecor', 'showIceFront', 'dropIceFront', 'seaSpan', 'refreshSeaIce',
  'askForSeaIce', 'loadSeaIce', 'refreshVolcanoFx', 'disposeProps', 'disposeDecor', 'disposeHomeDecor',
  'clearTileDecor', 'disposeFar', 'rebuildFarTiles', 'undressedFar', 'dressFarTiles', 'viewFocus',
  'topUpFarTiles', 'topUpTileDecor', 'farMats', 'rebuildTileDecor', 'allRivers', 'allLakes', 'allProps',
  'sizeNewProps', 'updatePropsTransformAll', 'sampleSlopeDeg', 'lakeIndexFor', 'lakeLevelAt', 'sampleMasks',
  'sampleIceCode', 'sampleLook', 'sampleClimate', 'onYoungGround', 'snowyAt', 'coldRockAt', 'treeWetAt',
  'closeGround', 'disposeWorldScene', 'loadWorld', 'fetchWorldData', 'rockOf', 'installWorld',
  'warmUpFarGround', 'syncPoleMarker', 'updatePoleMarker', 'loadSwitchManifest', 'switchFocus',
  'checkMapSwitch', 'prepareSwap', 'startAwayFromHome', 'switchMap', 'swapWorld', 'fogDensityFor',
  'syncFogDensity', 'setFogDensity', 'applyStyle', 'updateSun', 'updateCalving', 'worldXZAt',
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
