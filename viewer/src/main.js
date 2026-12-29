import * as THREE from 'three';
import './style.css';
import './touchControls.css';
import { blankEdgeTexture, createSkyDome, createTerrainMaterial, createWaterMaterial, oneCellIceTexture, oneCellLookTexture, setSimpleGround, swellHeight } from './terrainShader.js';
import { buildLakeSystem, buildRiverSystem } from './rivers.js';
import { createGrassField } from './grass.js';
import { buildWorldProps, updatePropsTransform, trunksNear } from './props.js';
import { TRUNK_REACH, walkPast } from './trunks.js';
import { aimTrees, openWindow } from './treeKinds.js';
import { createCloseTrees } from './closeTrees.js';
import { canGrow, inAmericas, inNipaRange, inShallows, isWet, isYoung, LOW_SHORE_M } from './treeRules.js';
import { createVolcanoFx } from './volcanoFx.js';
import { buildTerrainClipmapGeometry } from './clipmap.js';
import { createTileStreamController, farTilesNow } from './tileStream.js';
import { buildWithin, decorSignature, nearestFirst, sameWindow } from './chartWork.js';
import { nextTask } from './nextTask.js';
import { iceCodeAt, isMountainIce, tileIce } from './iceLayer.js';
import { iceCoverFromAlpha } from './iceShading.js';
import { fbm3, lookCodeAt, LOOKS, lookShift, seasonOf, tileLook } from './landLooks.js';
import { createRegions, inTime } from './regionFiles.js';
import { loadTileRasters } from './tilePack.js';
import { isColdRock } from './snowLine.js';
import { createIceFrontClient, createWorkerRecord } from './iceFrontClient.js';
import { createIceScenery } from './iceScenery.js';
import { createFloePattern, createIceGrid, createSeaIceMap, ICE_TOP } from './seaIce.js';
import { createSeaIceGround } from './seaIceGround.js';
import { createSeaIceScenery, reachesSeaIce } from './seaIceScenery.js';
import { worldsUrl } from './worldsUrl.js';
import { LAKE_ZONE_MASK, coastBelow, coastSearchPoints, heightOverLake, isCoast, isSeaCell, isSnowy, landMetresPerUnit, landZone, onGlacier, seaMetresPerUnit, seaZone, wadingInSea } from './zones.js';
import { deleteLocal, getLocalFile, hasLocal, isLocalId, listLocal, mergeCloseupLists, saveLocal } from './localCloseups.js';
import { loadAppMode, parseAppMode, revealAllowed } from './appMode.js';
import { installHelpScreen } from './helpScreen.js';
import { installSuggestionBox } from './suggestionBox.js';
import { EARTH_WORLD_ID, startWorld, worldsForMode } from './explorerMode.js';
import { worldSubtitle, worldTitle } from './worldText.js';
import {
  EARTH_WORLD_SPAN,
  closeupAt,
  closeupLatLon,
  closeupXZ,
  earthTileAt,
  formatLatLonCopy,
  formatLatLonPrecise,
  lonLatToMerc,
  parseLatLon,
} from './earthGrid.js';
import { CHARACTER_PRESETS, createCharacter } from './character.js';
import { createVehicles } from './vehicles.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { aimAfterPress, boxViewDist } from './closeupAim.js';
import { ISO_DIST, globeUrl, isoFrom } from './globeTrip.js';
import { aroundPoints, installTouchControls, wantsTouch } from './touchControls.js';
import { createFingers, dragOverGround, readMove, steersByView } from './touchInput.js';
import { headingOf, loadHeading, saveHeading, yawFor } from './heading.js';
import { SURF_CELLS, surfRaster } from './surf.js';
import { LAKE_SWIM_DEPTH, NOT_SEA_MASK, VEHICLES, WALK_SPEED, decayCarry, footFloor, seaDepthMetres, seaSwell, underSea } from './vehiclePhysics.js';
import { createBergField } from './icebergs.js';
import { createBergRide } from './bergRide.js';
import { createCalving } from './iceCalving.js';
import { easeSight, seeOver, TOP } from './cameraSight.js';
import { clearSight, fallCarry, fallsOffIce, stopsAtWall, wallBetween, wallDepth } from './iceFront.js';
import {
  ATLAS_TILES,
  buildSeamAtlas,
  sampleAtlasClimate,
  sampleAtlasHeight,
  sampleAtlasIceCode,
  sampleAtlasLift,
  sampleAtlasLook,
  sampleAtlasMasks,
  sampleAtlasRock,
  seamOffsetAt,
  tileAt,
  tileKey,
  wallSideAt,
} from './seamAtlas.js';
import { readoutReliefFactor, reliefConstants } from './earthRelief.js';
import {
  FINE_FILES,
  FINE_WATER_KM,
  LABEL_LAYERS,
  LAYER_FILES,
  MINIMAP_LABELS,
  buildLabelIndex,
  loadLabelSettings,
  nearbyLabels,
  placeLabels,
  saveLabelSettings,
  showsAt,
  styleKey,
  toggleAll,
  zoomTextScale,
  unpackLabels,
  waterBoost,
} from './mapLabels.js';
import { MINIMAP_WIDTHS_M, clampZoom, createMinimap, loadMinimapSettings, saveMinimapSettings, zoomButtons } from './minimap.js';
import { earthTileFor, frameOf } from './earthFrame.js';
import { createPoleMarker, disposePoleMarker, poleMarkerPlacement } from './poleMarker.js';
import { atPole, carryAcross, carryAzimuth, startTileFor, switchManifestOf, switchTarget, trueNorthYaw } from './mapSwitch.js';
import { groundMetresPerUnit, loadScaleUnits, niceScale, saveScaleUnits } from './scaleBar.js';
import { createFrameMeter } from './frameMeter.js';
import { createSlowWatch, loadDetail, pixelRatioFor, saveDetail } from './groundDetail.js';
import { formatElevation, formatTemperature, loadChoice, saveChoice } from './units.js';

// ---------- Renderer & Scene ----------
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
// Smoke, glow and lava for the active volcanoes in view (see refreshVolcanoFx)
const volcanoFx = createVolcanoFx(scene);
// The trees and plants round the explorer
const closeTrees = createCloseTrees(scene, closeGround);
// The walls at the ice fronts (iceFront.js), when the atlas has any
const iceScenery = createIceScenery(scene);
// The ice on the polar seas (seaIce.js). The pattern and the cover are kept for the page, the grid is
// that of the sea on screen; null where there is no ice. See refreshSeaIce
const seaIceScenery = createSeaIceScenery(scene);
const seaIceMap = createSeaIceMap();
const seaIce = { pattern: null, cover: null, grid: null };
/** The ice file: 'none' asked for yet, 'asked' for (and perhaps here), or 'failed'. */
let seaIceFile = 'none';
// The same ice as ground: what one stands on is sampleHeight, what lies under it sampleBed
const seaIceGround = createSeaIceGround({ ice: seaIce, bed: sampleBed, lake: (x, z) => sampleMasks(x, z).lake, vScale: () => state.vScale });
const seaIceUnder = seaIceGround.under;
// The icebergs off them
const isOpenSea = (x, z) => underSea(groundTerrain, x, z);
const bergs = createBergField({ isSea: isOpenSea });
// The slabs that break off the walls, and the swell they send
const calving = createCalving();
if (import.meta.env.DEV) window.__calveNow = () => calving.breakSoon();
const camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.4, 20000);

// ---------- Streamed chart tiles ----------
// A world synthesized from the planet can grow: the Stage 2 server streams the tiles around the
// player and the explorer stitches the 3×3 window under them into one seam atlas. While `atlas`
// is set, terrain / water / grass / sampling all read it instead of the home tile's own rasters.
let tileStream = null;
/** @type {null | ReturnType<typeof buildSeamAtlas>} */
let atlas = null;
/** The window of tiles `atlas` was stitched from. The stream's own may have moved on since. */
let atlasWin = null;
let atlasDirty = false;
/** When to try again after an atlas could not be made: not every frame. */
let chartRetryAt = 0;
/**
 * Set while a worker raises the ice of the next atlas (restitchChart); `atlas` is the last one, or
 * the plain ground of showPlainChart, from `plainAt` on. stale: tiles have come since it was sent.
 * @type {null | {plainAt: number, plainShown: boolean, stale: boolean}}
 */
let chartLifting = null;
/** An atlas just stitched, {stitched, win, t0}, to put on screen in the next frame: each takes long enough. */
let chartReady = null;
/** Per-tile rivers, lakes and props in atlas mode: key -> { sig, propsSig, river, lake, props }. sig, of the
 *  river and lakes, and propsSig: see decorSignature; null until the tile's own are built. Until then
 *  it shows its far copy's lakes and props, if it had one. */
const tileDecor = new Map();
/**
 * Tiles outside the stitched 3×3, drawn from low-detail copies so explored terrain and the
 * ghosts ahead stay on screen: key -> { sig, mesh, mat, textures, lake, props, tile }. tile: the
 * copy its own lakes and trees are still to be built from (dressFarTiles), then null.
 */
const farDecor = new Map();
/** Is there tile decor still to build after a rebuildChart (rebuildTileDecor, some each frame)? */
let decorPending = false;
/** How long a frame may spend on it. One job, half a tile (its river and lakes, or its trees and
 *  rocks), takes 5 to 100 ms, and a move can need those of all nine tiles. */
const DECOR_MS = 8;
/** Are there far tiles still to build or dress after a rebuildChart (topUpFarTiles, a few a frame)? */
let farPending = false;
const FAR_TILES_PER_FRAME = 4;
let farGeo = null;
/** Has the far tiles' shader compiled while a world opens: see warmUpFarGround. */
let farWarmMat = null;
let homeMeanClimate = [128, 128, 128];
let subtitleBase = '';

// Lights (driving multi-tier trees, boulders & explorer character)
const hemiLight = new THREE.HemisphereLight('#b9dcff', '#4b5a40', 0.92);
scene.add(hemiLight);
const sunLight = new THREE.DirectionalLight('#fff3dc', 1.85);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.camera.near = 20;
sunLight.shadow.camera.far = 900;
sunLight.shadow.camera.left = -220;
sunLight.shadow.camera.right = 220;
sunLight.shadow.camera.top = 220;
sunLight.shadow.camera.bottom = -220;
sunLight.shadow.bias = -0.0005;
scene.add(sunLight);
scene.add(sunLight.target);

const skyDome = createSkyDome();
skyDome.frustumCulled = false;
skyDome.renderOrder = -10;
scene.add(skyDome);

// ---------- World State ----------
let catalog = [];
// The app's mode (app-config.json). Until it has loaded, the mode with the least server, so
// nothing server-bound can start early.
let appMode = parseAppMode('');
let earthCloseups = []; // the close-ups below, merged: single places baked far finer than the planet's tiles
let remoteCloseups = []; // earth_closeups.json
let localCloseups = []; // made in this browser (localCloseups.js)
let world = null; // { meta, heights: Float32Array, masks: Uint8Array, splines }
let terrainMesh = null;
let terrainMat = null;
let waterMesh = null;
let waterMat = null;
let riverObj = null;
let lakeObj = null;
let grassObj = null;
let propsGroup = null;
let heightFloatTex = null;
let surfTex = null;
let maskTex = null;
let climateTex = null;
// Bedrock weights for the terrain shader; null when the world has no rock map
let rockTex = null;
// The mapped ice (iceLayer.js); null when one code holds for all the ground
let iceTex = null;
// What grows on the land (landLooks.js); null as iceTex is
let lookTex = null;
// Where the atlas's ice walls stand; null when it has none
let edgeTex = null;

// ---------- Settings ----------
const state = {
  camMode: 'third', // 'third' | 'first' | 'diorama'
  autoWalk: false, // ` holds W down for you, on foot or aboard
  styleMode: 0, // 0 high-detail | 1 faceted diorama | 2 topo
  sunElevDeg: 28,
  sunAzimDeg: 48,
  vScale: 1.0,
  simple: false, // the simple ground (groundDetail.js); see setDetail
};

// ---------- What the world knows of the explorer ----------
// The world's functions name no player, camera rig, panel or page. They tell the explorer what happens
// through `host`, and read where it is looking from `view`. (earthBoundary.test.mjs checks it.)
const host = {
  /** A world is being opened (true), or is there (false). */
  onBusy() {},
  /** Something to tell the visitor. */
  say() {},
  /** A world's scene is there, and its tiles are about to stream. `swapped` is null for a world opened from
   *  scratch; after a map switch it is { baked }, the new map's baked tiles as a Set of "i,j". */
  onWorld() {},
  /** A newly stitched atlas is on screen. */
  onChart() {},
  /** The ground or the sea ice came or changed: whoever stands on it must be stood on it again. */
  onSettle() {},
  /** The map is switched: move to the same places on the new one, and write `view`.
   *  Returns the turn (radians) the view was carried by, 0 if none. */
  onMapSwitch() {
    return 0;
  },
  /** The ground at (x, z), outside the home tile, is about to be put there: go there, and write `view`. */
  onStartAt() {},
  /** ...and now it is there: stand on it. */
  onArrive() {},
};
/** focus: what the view is about, the middle of the isometric view, else the explorer. overhead: is it the
 *  isometric view? stand: where the explorer is, in any view. Written by the explorer (writeView). */
const view = { focusX: 0, focusZ: 0, overhead: false, standX: 0, standZ: 0 };
/** Where tiles may come from, besides Earth's static files: is there a planet server? */
const sources = { serverTiles: () => appMode.has('planets') };

// ---------- Explorer Character ----------
const explorer = new THREE.Group();
{
  const bodyMat = new THREE.MeshStandardMaterial({ color: '#2b73d9', roughness: 0.75 });
  const cloakMat = new THREE.MeshStandardMaterial({ color: '#d9483b', roughness: 0.8 });
  const skinMat = new THREE.MeshStandardMaterial({ color: '#f2c7a2', roughness: 0.7 });
  const packMat = new THREE.MeshStandardMaterial({ color: '#6b472b', roughness: 0.85 });

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.55, 1.05, 6, 12), bodyMat);
  torso.position.y = 1.25;
  torso.castShadow = true;
  explorer.add(torso);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.46, 14, 12), skinMat);
  head.position.y = 2.45;
  head.castShadow = true;
  explorer.add(head);

  const hat = new THREE.Mesh(new THREE.ConeGeometry(0.64, 0.88, 10), cloakMat);
  hat.position.set(0, 3.0, -0.04);
  hat.rotation.x = -0.18;
  hat.castShadow = true;
  explorer.add(hat);

  const cape = new THREE.Mesh(new THREE.BoxGeometry(0.84, 1.1, 0.16), cloakMat);
  cape.position.set(0, 1.6, 0.5);
  cape.rotation.x = 0.22;
  cape.name = 'cape';
  cape.castShadow = true;
  explorer.add(cape);

  const pack = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.78, 0.38), packMat);
  pack.position.set(0, 1.48, 0.62);
  pack.castShadow = true;
  explorer.add(pack);

  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(1.0, 20),
    new THREE.MeshBasicMaterial({ color: '#09121c', transparent: true, opacity: 0.35, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.08;
  explorer.add(shadow);
  shadow.name = 'blob-shadow';
}
scene.add(explorer);

// The figure above is the explorer "Pip", and the stand-in for the rigged characters: one of
// those replaces it once it has loaded, and if the assets are missing the figure simply stays.
const EXPLORER_HEIGHT = 3.3;
const character = createCharacter({
  parent: explorer,
  height: EXPLORER_HEIGHT,
  // Compile the new body's shaders (with this scene's lights) and upload its textures while
  // the old body is still shown: done on first draw instead, it froze the view for seconds
  prepare: async (root) => {
    await renderer.compileAsync(root, camera, scene);
    root.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) {
        for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) if (m[key]) renderer.initTexture(m[key]);
      }
    });
  },
  onReady: () => {
    const puppet = Boolean(CHARACTER_PRESETS[character.presetIndex]?.puppet);
    for (const part of explorer.children) {
      if (part !== character.holder && part.name !== 'blob-shadow') part.visible = puppet;
    }
  },
});
character.holder.rotation.y = Math.PI; // the group's front is -Z, the model's is +Z

// ---------- Vehicles ----------
// The ground as the vehicles and the explorer on foot feel it. The sea floor is drawn to a scale
// (sampleHeight is in world units, times the user's vertical exaggeration): wading and swimming
// go by its real depth, the one the readout shows.
const groundTerrain = {
  height: (x, z) => sampleHeight(x, z),
  lake: (x, z) => sampleMasks(x, z).lake,
  lakeLevel: (x, z) => lakeLevelAt(x, z),
  river: (x, z) => sampleMasks(x, z).river,
  move: (x, z, nx, nz) => resolveWalk(x, z, nx, nz),
  seaMetresPerUnit: () => seaMetresPerUnit(world?.meta) / (state.vScale || 1),
  ice: seaIceUnder,
  known: groundKnown,
  // By an ice wall: boats stay off its foot, no slope is read across it, and no rider steps over it.
  // Boats stay off the icebergs and the floes too
  obstacle: (x, z) => Math.max(wallDepth(atlas, x, z), bergs.obstacle(x, z), seaIceGround.depth(x, z)),
  wall: (x, z) => wallDepth(atlas, x, z),
  walled: (ax, az, bx, bz) => wallBetween(atlas, ax, az, bx, bz),
  footing: (x, z, fromX, fromZ) =>
    wallBetween(atlas, x, z, fromX, fromZ) ? sampleHeight(fromX, fromZ) : seaIceGround.footing(x, z, fromX, fromZ),
};
const swellAt = seaSwell(groundTerrain, calving.swellAt);
const vehicles = createVehicles({ scene, terrain: groundTerrain, swell: swellAt, bergs });

/** The height of the sea's surface as the icebergs float on it (SEA_GLSL in iceShaders.js). */
function seaLevelAt(x, z) {
  const { position, scale } = waterMesh;
  return swellHeight((x - position.x) / scale.x, (z - position.z) / scale.x, clock.elapsedTime) + calving.swellAt(x, z).y;
}
// The explorer standing on an iceberg
const bergRide = createBergRide({ field: bergs, waterAt: seaLevelAt, vScale: () => state.vScale });
if (import.meta.env.DEV) Object.assign(window, { __bergs: bergs, __bergRide: bergRide });


function setCharacter(index) {
  const n = CHARACTER_PRESETS.length;
  const i = ((index % n) + n) % n;
  try {
    localStorage.setItem('terragrok.character', CHARACTER_PRESETS[i].id);
  } catch {
    // private browsing: the choice just does not persist
  }
  document.querySelectorAll('[data-char]').forEach((b) => b.classList.toggle('active', Number(b.dataset.char) === i));
  character.setPreset(i).catch((err) => console.warn('[character] load failed', err.message));
}

// ---------- Isometric Explorer Pin & Cursor Reticle (visible ONLY in Mode 3 / Diorama) ----------
const explorerPin = new THREE.Group();
explorerPin.visible = false;
{
  // Ground beacon ring
  const baseRing = new THREE.Mesh(
    new THREE.RingGeometry(2.4, 3.6, 36),
    new THREE.MeshBasicMaterial({ color: 0xff6b4a, side: THREE.DoubleSide, transparent: true, opacity: 0.92, depthWrite: false })
  );
  baseRing.rotation.x = -Math.PI / 2;
  baseRing.position.y = 0.35;
  baseRing.name = 'pinBaseRing';
  explorerPin.add(baseRing);

  // Expanding pulse ring
  const pulseRing = new THREE.Mesh(
    new THREE.RingGeometry(3.2, 4.1, 36),
    new THREE.MeshBasicMaterial({ color: 0xffa07a, side: THREE.DoubleSide, transparent: true, opacity: 0.7, depthWrite: false })
  );
  pulseRing.rotation.x = -Math.PI / 2;
  pulseRing.position.y = 0.4;
  pulseRing.name = 'pinPulseRing';
  explorerPin.add(pulseRing);

  // Vertical beacon stem
  const stem = new THREE.Mesh(
    new THREE.CylinderGeometry(0.32, 0.2, 11.5, 10),
    new THREE.MeshBasicMaterial({ color: 0xfff0e6, transparent: true, opacity: 0.9 })
  );
  stem.position.y = 6.0;
  explorerPin.add(stem);

  // Floating map-pin teardrop head (high-contrast coral-red + white core)
  const pinHead = new THREE.Group();
  pinHead.position.y = 14.2;
  pinHead.name = 'pinHead';

  const tip = new THREE.Mesh(
    new THREE.ConeGeometry(2.35, 4.2, 18),
    new THREE.MeshBasicMaterial({ color: 0xff4d2e })
  );
  tip.rotation.x = Math.PI;
  tip.position.y = -2.4;
  pinHead.add(tip);

  const bulb = new THREE.Mesh(
    new THREE.SphereGeometry(2.65, 20, 16),
    new THREE.MeshBasicMaterial({ color: 0xff4d2e })
  );
  pinHead.add(bulb);

  const core = new THREE.Mesh(
    new THREE.SphereGeometry(1.15, 14, 12),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  core.position.z = 0;
  pinHead.add(core);

  const halo = new THREE.Mesh(
    new THREE.TorusGeometry(2.95, 0.22, 10, 28),
    new THREE.MeshBasicMaterial({ color: 0x0f172a })
  );
  pinHead.add(halo);

  explorerPin.add(pinHead);
}
scene.add(explorerPin);

// Cursor ground target reticle in Isometric mode (shows where 'T' / double-click will relocate explorer)
const cursorReticle = new THREE.Group();
cursorReticle.visible = false;
{
  const outer = new THREE.Mesh(
    new THREE.RingGeometry(2.5, 3.6, 32),
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
    })
  );
  outer.rotation.x = -Math.PI / 2;
  outer.position.y = 0.8;
  outer.renderOrder = 25;
  cursorReticle.add(outer);

  const dot = new THREE.Mesh(
    new THREE.CircleGeometry(0.95, 20),
    new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
    })
  );
  dot.rotation.x = -Math.PI / 2;
  dot.position.y = 0.9;
  dot.renderOrder = 26;
  cursorReticle.add(dot);
}
scene.add(cursorReticle);

const player = {
  pos: new THREE.Vector3(0, 20, 0),
  velY: 0,
  yaw: 0,
  grounded: true,
  // Forward speed kept from a glider let go of in mid-air, along carryHeading, dying away
  carry: 0,
  carryHeading: 0,
  // In a jump that left the sea, which does not count as height against an ice wall
  seaJump: false,
  // In a jump from any water, a wader's too, which does not carry one onto an iceberg
  waterJump: false,
  // Falling, having walked or jumped off the top of an ice wall
  offIce: false,
  // Sitting on the ground (X); `swimming` is last frame's, to refuse a sit in deep water
  sitting: false,
  swimming: false,
  activity: 'WALKING',
};

const camRig = {
  yaw: 0.55,
  pitch: 0.09,
  dist: 18,
  dioramaCenter: new THREE.Vector3(0, 0, 0),
  dioramaDist: 760,
  dioramaYaw: 0.0, // North-Up so Diorama aligns 1:1 with the Stage 1 globe target square!
};
/** Tell the world where the explorer is and what the view is about: each frame, and wherever either is
 *  moved, for tiles are asked for and put on screen between frames too. */
function writeView() {
  view.overhead = state.camMode === 'diorama';
  const focus = view.overhead ? camRig.dioramaCenter : player.pos;
  view.focusX = focus.x;
  view.focusZ = focus.z;
  view.standX = player.pos.x;
  view.standZ = player.pos.z;
}
// What the ground adds to the following camera's pitch and takes from its distance (cameraSight.js)
const sight = { lift: 0, cut: 0 };

// ---------- Input Handling ----------
const keys = new Set();
// What the touch controls ask for: amounts in -1..1 (touchControls.js)
const touchMove = { forward: 0, right: 0, sprint: false, jump: false, byView: false };
const forTouch = wantsTouch(window.location.search, window.matchMedia('(pointer: coarse)').matches);
let detail = loadDetail({ phone: forTouch }); // full or simple ground, and whether to watch the speed
state.simple = detail.simple;
document.body.classList.toggle('touch', forTouch); // at once, or the panels flash by
let touchControls = null;
const ISO_PITCH = 40; // degrees the isometric camera looks down
const pointerNdc = { x: 0, y: 0, inside: false };
const pickRaycaster = new THREE.Raycaster();
let dioramaCursorHit = null;
let pinDropFlash = 0;

// ---------- Drill-Down Zoom State & 3D Box Overlays ----------
// UI is hidden (index.html #section-drilldown[hidden]); keep helpers for possible future streaming LOD.
const DRILLDOWN_UI_ENABLED = false;
const drillState = {
  aiming: false,
  zoomFactor: 4,
  running: false,
  lastResult: null,
  cachedChildren: [],
};
let drillBoxGroup = null;
let drillChildrenGroup = null;

function disposeGroup(grp) {
  if (!grp) return;
  scene.remove(grp);
  grp.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) o.material.dispose();
  });
}

function buildTerrainBoxMesh(cx, cz, boxSpan, colorHex, fillOpacity = 0.0, liftY = 3.5) {
  const grp = new THREE.Group();
  const half = boxSpan * 0.5;
  const segs = 28;
  const pts = [];
  const edges = [
    [-1, -1, 1, -1],
    [1, -1, 1, 1],
    [1, 1, -1, 1],
    [-1, 1, -1, -1],
  ];
  for (const [sx0, sz0, sx1, sz1] of edges) {
    for (let i = 0; i < segs; i++) {
      const f = i / segs;
      const x = cx + (sx0 + (sx1 - sx0) * f) * half;
      const z = cz + (sz0 + (sz1 - sz0) * f) * half;
      const y = Math.max(sampleHeight(x, z), 0) + liftY;
      pts.push(new THREE.Vector3(x, y, z));
    }
  }
  pts.push(pts[0].clone());
  grp.add(
    new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.95 })
    )
  );

  // Subtle corner ticks for crisp readability over noisy terrain
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const x = cx + sx * half;
    const z = cz + sz * half;
    const y = Math.max(sampleHeight(x, z), 0) + liftY;
    const post = new THREE.Mesh(
      new THREE.SphereGeometry(Math.max(boxSpan * 0.011, 2.5), 10, 8),
      new THREE.MeshBasicMaterial({ color: colorHex })
    );
    post.position.set(x, y + 1.5, z);
    grp.add(post);
  }

  if (fillOpacity > 0) {
    const gN = 10;
    const pos = [];
    const idx = [];
    for (let r = 0; r <= gN; r++) {
      const z = cz + (r / gN - 0.5) * boxSpan;
      for (let c = 0; c <= gN; c++) {
        const x = cx + (c / gN - 0.5) * boxSpan;
        const y = Math.max(sampleHeight(x, z), 0) + liftY * 0.6;
        pos.push(x, y, z);
      }
    }
    for (let r = 0; r < gN; r++) {
      for (let c = 0; c < gN; c++) {
        const a = r * (gN + 1) + c;
        const b = a + 1;
        const d = (r + 1) * (gN + 1) + c;
        const e = d + 1;
        idx.push(a, d, b, b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    grp.add(
      new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: fillOpacity,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      )
    );
  }

  return grp;
}

function getClampedDrillCenterUV() {
  if (!world) return { u: 0.5, v: 0.5, cx: 0, cz: 0, boxSpan: 1200 };
  const span = world.meta.worldSpan;
  const half = 0.5 / drillState.zoomFactor;
  const rawU = player.pos.x / span + 0.5;
  const rawV = player.pos.z / span + 0.5;
  const u = THREE.MathUtils.clamp(rawU, half, 1.0 - half);
  const v = THREE.MathUtils.clamp(rawV, half, 1.0 - half);
  return {
    u,
    v,
    cx: (u - 0.5) * span,
    cz: (v - 0.5) * span,
    boxSpan: span / drillState.zoomFactor,
  };
}

// ---- Create close-up (Earth): the square around the pin, baked as a world of its own and listed
// with the other close-ups from then on. In earth mode the bake runs in this browser (a Web
// Worker, closeupBake/) and the result is kept in IndexedDB (localCloseups.js); closeups and full
// mode ask the server (experiments/earth_closeup.py).
const closeupUi = { aiming: false, km: 45, busy: false };
let closeupBoxGroup = null;

/** The side of a `km` square in this tile's world units. */
function closeupSpanUnits(km) {
  const m = world.meta;
  const metresPerUnit = (m.earth.realMetresPerPx * (m.size - 1)) / m.worldSpan;
  return (km * 1000) / metresPerUnit;
}

/** The outline again, as wide on screen from any distance: yellow on black shows on any ground. */
function addOutline(group) {
  const line = group.children.find((o) => o.isLine);
  const path = Array.from(line.geometry.attributes.position.array);
  [['#14100a', 8], ['#ffd23c', 4]].forEach(([color, linewidth], i) => {
    const geometry = new LineGeometry();
    geometry.setPositions(path);
    const outline = new Line2(geometry, new LineMaterial({ color, linewidth, transparent: true, depthTest: false }));
    outline.renderOrder = 20 + i;
    group.add(outline);
  });
}

function rebuildCloseupBox() {
  disposeGroup(closeupBoxGroup);
  closeupBoxGroup = null;
  const shown = Boolean(world?.meta?.earth && closeupUi.aiming && state.camMode === 'diorama');
  const button = document.getElementById('btn-closeup-aim');
  button?.classList.toggle('active', shown);
  if (button) button.textContent = shown ? 'Hide box' : 'Show box';
  if (!shown) return;
  const liftY = Math.max(world.meta.worldSpan * 0.0022, 1.5);
  closeupBoxGroup = buildTerrainBoxMesh(player.pos.x, player.pos.z, closeupSpanUnits(closeupUi.km), '#ffb84a', 0.16, liftY);
  addOutline(closeupBoxGroup);
  scene.add(closeupBoxGroup);
}

/** Move the map so that the whole box is in view. */
function frameCloseupBox() {
  camRig.dioramaCenter.set(player.pos.x, getDioramaPlaneY(), player.pos.z);
  const dist = boxViewDist(closeupSpanUnits(closeupUi.km), { fov: camera.fov, aspect: camera.aspect, pitch: ISO_PITCH });
  camRig.dioramaDist = THREE.MathUtils.clamp(dist, ISO_DIST.min, ISO_DIST.max);
  writeView();
}

function syncCloseupSection() {
  const section = document.getElementById('section-closeup');
  if (!section) return;
  section.hidden = !world?.meta?.earth;
  if (section.hidden) closeupUi.aiming = false;
  rebuildCloseupBox();
}

const closeupHref = (id, at) => `/index.html?world=${encodeURIComponent(id)}&at=${at.lat.toFixed(5)},${at.lon.toFixed(5)}`;

/** Re-reads both lists and redraws what shows them. */
async function refreshCloseups() {
  remoteCloseups = await fetch(worldsUrl('earth_closeups.json'), { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : remoteCloseups))
    .catch(() => remoteCloseups);
  localCloseups = await listLocal().catch(() => []);
  earthCloseups = mergeCloseupLists(remoteCloseups, localCloseups);
  renderLocalCloseupList();
}

/** The close-ups made here, with a Delete each (the section under Create). */
function renderLocalCloseupList() {
  const box = document.getElementById('closeup-local-list');
  if (!box) return;
  box.replaceChildren(
    ...localCloseups.map((c) => {
      const row = document.createElement('div');
      row.className = 'closeup-local-row';
      const a = document.createElement('a');
      a.href = closeupHref(c.id, c);
      a.textContent = c.name;
      a.addEventListener('click', (e) => {
        e.preventDefault();
        openLocalCloseup(c.id, c);
      });
      const tag = document.createElement('span');
      tag.className = 'local-tag';
      tag.textContent = `on this ${forTouch ? 'device' : 'computer'}`;
      const del = document.createElement('button');
      del.className = 'mini local-delete';
      del.textContent = 'Delete';
      del.addEventListener('click', async () => {
        if (!confirm(`Delete the close-up “${c.name}” from this ${forTouch ? 'device' : 'computer'}?`)) return;
        await deleteLocal(c.id);
        document.querySelector(`#world-select option[value="${c.id}"]`)?.remove();
        await refreshCloseups();
      });
      row.append(a, tag, del);
      return row;
    })
  );
}

/** Opens a close-up made here without leaving the page: one the browser would not keep lives only in this page. */
async function openLocalCloseup(id, at) {
  const select = document.getElementById('world-select');
  if (select && ![...select.options].some((o) => o.value === id)) {
    const c = localCloseups.find((l) => l.id === id);
    select.append(new Option(`Close-up · ${c?.name ?? id}`, id));
  }
  await loadWorld(id);
  const c = world?.meta?.closeup;
  if (c) {
    const p = closeupXZ({ lat: c.latDeg, lon: c.lonDeg, km: c.km }, at.lat, at.lon);
    if (p.inside) relocateExplorerTo(p.x, p.z);
  }
  history.replaceState(null, '', `/index.html?world=${encodeURIComponent(id)}`);
}

let closeupWorker = null; // made when Create is first pressed; dropped after a Cancel

/**
 * Runs a bake in the worker. `cancel()` settles at once; the worker itself is told to stop, then
 * terminated after a short grace, and the next bake gets a fresh one.
 */
function bakeInWorker(req, onProgress) {
  closeupWorker ??= new Worker(new URL('./closeupBake/worker.js', import.meta.url), { type: 'module' });
  const w = closeupWorker;
  let settle;
  const result = new Promise((resolve) => {
    settle = resolve;
  });
  w.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') onProgress(m.step);
    else if (m.type === 'done') settle({ ok: true, id: m.id, meta: m.meta, files: m.files });
    else if (m.type === 'error') settle({ ok: false, cancelled: Boolean(m.cancelled), message: m.message });
  };
  w.onerror = (e) => {
    if (closeupWorker === w) closeupWorker = null;
    w.terminate();
    settle({ ok: false, message: e.message || 'the bake stopped unexpectedly' });
  };
  w.postMessage({ type: 'bake', req });
  const cancel = () => {
    w.onmessage = null;
    w.onerror = null;
    if (closeupWorker === w) closeupWorker = null;
    w.postMessage({ type: 'cancel' });
    setTimeout(() => w.terminate(), 300);
    settle({ ok: false, cancelled: true });
  };
  return { result, cancel };
}

async function createCloseupAtPin() {
  const status = document.getElementById('closeup-status');
  const button = document.getElementById('btn-closeup-create');
  const cancelButton = document.getElementById('btn-closeup-cancel');
  const name = document.getElementById('closeup-name').value.trim();
  const at = explorerLatLon();
  if (!at || !world?.meta?.earth || closeupUi.busy) return;
  if (!name) {
    status.textContent = 'Give it a name first.';
    return;
  }
  const inBrowser = appMode.mode === 'earth';
  let id = null;
  // Busy from the first await on, so a second click cannot start a second bake
  closeupUi.busy = true;
  button.disabled = true;
  try {
    if (inBrowser) {
      try {
        const { checkRequest } = await import('./closeupBake/bake.js');
        id = checkRequest({ name, lat: at.lat, lon: at.lon, km: closeupUi.km }).id;
      } catch (err) {
        status.textContent = `Could not make it: ${err.message}`;
        return;
      }
      if ((await hasLocal(id)) && !confirm(`You already have a close-up called “${name}”. Replace it?`)) return;
      const started = performance.now();
      const baking = `Baking ${closeupUi.km} km around the pin…`;
      status.textContent = baking;
      const { result, cancel } = bakeInWorker({ name, lat: at.lat, lon: at.lon, km: closeupUi.km }, (step) => {
        status.textContent = `${baking} ${step}`;
      });
      cancelButton.hidden = false;
      cancelButton.onclick = cancel;
      const out = await result;
      if (!out.ok) {
        status.textContent = out.cancelled ? 'Cancelled.' : `Could not make it: ${out.message}`;
        return;
      }
      const kept = await saveLocal(out.id, {
        name: out.meta.closeup.name,
        lat: at.lat,
        lon: at.lon,
        km: closeupUi.km,
        files: out.files,
      });
      await refreshCloseups();
      status.textContent = '';
      const link = document.createElement('a');
      link.href = closeupHref(out.id, at);
      link.textContent = `Open “${out.meta.closeup.name}” →`;
      link.addEventListener('click', (e) => {
        e.preventDefault();
        openLocalCloseup(out.id, at);
      });
      status.append(`Done in ${Math.round((performance.now() - started) / 1000)} s. `, link);
      if (kept === 'not-kept') status.append(' This browser won’t keep it, so it’s gone when you leave.');
      return;
    }
    const resp = await fetch('/api/earth/closeup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, lat: at.lat, lon: at.lon, km: closeupUi.km }),
    });
    const out = await resp.json().catch(() => null);
    if (!resp.ok || !out?.ok) {
      // No server answers with the dev server's own error page, not JSON
      status.textContent = out?.error ? `Could not make it: ${out.error}` : 'This needs the terrain server: start it with "just dev".';
      return;
    }
    await refreshCloseups();
    status.textContent = '';
    const link = document.createElement('a');
    link.href = closeupHref(out.id, at);
    link.textContent = `Open “${name}” →`;
    status.append('Done. ', link, ' It is on the Earth map’s Close-ups list too.');
  } catch {
    status.textContent = inBrowser ? 'Something went wrong making it.' : 'This needs the terrain server: start it with "just dev".';
  } finally {
    closeupUi.busy = false;
    button.disabled = false;
    cancelButton.hidden = true;
    cancelButton.onclick = null;
  }
}

function rebuildDrillBoxOverlay() {
  disposeGroup(drillBoxGroup);
  drillBoxGroup = null;
  if (!DRILLDOWN_UI_ENABLED || !world || !drillState.aiming || state.camMode !== 'diorama') return;
  const { cx, cz, boxSpan } = getClampedDrillCenterUV();
  const liftY = Math.max(world.meta.worldSpan * 0.0022, 1.5);
  drillBoxGroup = buildTerrainBoxMesh(cx, cz, boxSpan, '#38f2d8', 0.10, liftY);
  scene.add(drillBoxGroup);
}

function rebuildDrillChildrenOverlay() {
  disposeGroup(drillChildrenGroup);
  drillChildrenGroup = null;
  if (!DRILLDOWN_UI_ENABLED || !world) return;
  const children = catalog.filter((w) => w?.drillOrigin?.parentWorldId === world.meta.id);
  drillState.cachedChildren = children;

  const wrap = document.getElementById('drill-children');
  const list = document.getElementById('drill-children-list');
  if (wrap && list) {
    if (!children.length) {
      wrap.style.display = 'none';
      list.innerHTML = '';
    } else {
      wrap.style.display = 'block';
      list.innerHTML = '';
      children.forEach((ch) => {
        const d = ch.drillOrigin;
        const a = document.createElement('a');
        a.className = 'drill-chip';
        a.href = `/index.html?world=${encodeURIComponent(ch.id)}`;
        a.textContent = `★ ${d.zoomFactor}× (${d.pixelM.toFixed(1)}m/px) ⚡`;
        a.title = `Instant open cached ${d.zoomFactor}× sub-region (${ch.lakeCount ?? 0} lakes, ${ch.riverCount ?? 0} rivers)`;
        list.appendChild(a);
      });
    }
  }

  if (!children.length) return;
  const g = new THREE.Group();
  const span = world.meta.worldSpan;
  const liftY = Math.max(span * 0.0018, 1.2);
  children.forEach((ch) => {
    const d = ch.drillOrigin;
    const cx = (d.centerU - 0.5) * span;
    const cz = (d.centerV - 0.5) * span;
    const boxSpan = span / (d.zoomFactor || 4);
    g.add(buildTerrainBoxMesh(cx, cz, boxSpan, '#fbbf24', 0.08, liftY));
  });
  g.visible = state.camMode === 'diorama';
  drillChildrenGroup = g;
  scene.add(drillChildrenGroup);
}

async function refreshCatalogData() {
  if (!appMode.has('planets')) return;
  const { baseCatalog, synthCatalog } = await fetchCatalogs();
  catalog = worldsForMode(baseCatalog, synthCatalog, appMode);
  const select = document.getElementById('world-select');
  if (select) {
    const curVal = world?.meta?.id || select.value;
    select.replaceChildren(...catalog.map((w) => new Option(worldTitle(w), w.id)));
    if (curVal && catalog.some((w) => w.id === curVal)) select.value = curVal;
  }
}

async function runDrillDownAtPin() {
  if (!DRILLDOWN_UI_ENABLED || !appMode.has('planets') || !world || drillState.running) return;
  const btn = document.getElementById('btn-drill-run');
  const progWrap = document.getElementById('drill-progress-wrap');
  const progFill = document.getElementById('drill-progress-fill');
  const progText = document.getElementById('drill-status-text');
  const resBox = document.getElementById('drill-result');
  const resMetrics = document.getElementById('drill-result-metrics');
  const openBtn = document.getElementById('btn-open-drill');

  drillState.running = true;
  if (btn) {
    btn.disabled = true;
    btn.textContent = `Drilling ${drillState.zoomFactor}× Micro-Terrain…`;
  }
  if (resBox) resBox.style.display = 'none';
  if (progWrap) progWrap.style.display = 'block';
  if (progFill) progFill.style.width = '8%';
  if (progText) progText.textContent = 'Sending sub-region to Terrain Diffusion MPS…';

  const pollId = window.setInterval(async () => {
    try {
      const r = await fetch('/api/status', { cache: 'no-store' });
      if (!r.ok) return;
      const st = await r.json();
      if (st.message && progText) progText.textContent = st.message;
      if (typeof st.progress === 'number' && progFill) {
        progFill.style.width = `${Math.max(10, Math.round(st.progress * 100))}%`;
      }
    } catch {
      // ignore transient poll errors
    }
  }, 550);

  try {
    const { u, v } = getClampedDrillCenterUV();
    const resp = await fetch('/api/drilldown', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        parentWorldId: world.meta.id,
        centerU: u,
        centerV: v,
        zoomFactor: drillState.zoomFactor,
        quality: 'high',
        fidelity: 'exact',
      }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) {
      throw new Error(data.error || `Drill-down failed (${resp.status})`);
    }
    drillState.lastResult = data;
    if (progFill) progFill.style.width = '100%';
    if (progText) progText.textContent = `Done in ${data.totalSec}s (MPS ${data.mpsSec}s · Hydro ${data.hydroSec}s)`;
    if (resMetrics) {
      resMetrics.innerHTML =
        `<strong>✓ ${data.zoomFactor}× High-Res Ready!</strong> (${data.pixelM} m/px)<br/>` +
        `IoU <strong>${data.iouPct}%</strong> · <strong>${data.lakeCount}</strong> lakes · <strong>${data.riverCount}</strong> rivers`;
    }
    if (openBtn) openBtn.href = data.openUrl;
    if (resBox) resBox.style.display = 'block';

    await refreshCatalogData();
    rebuildDrillChildrenOverlay();
  } catch (err) {
    if (progFill) progFill.style.width = '100%';
    if (progText) {
      progText.innerHTML = `<span style="color:#fca5a5;">${err.message || 'Stage 2 server unreachable.'}</span>`;
    }
  } finally {
    window.clearInterval(pollId);
    drillState.running = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🔬 Drill Down at Pin (~12s)';
    }
  }
}

function getDioramaPlaneY() {
  return Math.max((world?.meta?.maxElev || 160) * state.vScale * 0.22, 20);
}

function pickTerrainAtNdc(ndcX, ndcY) {
  if (!world) return null;
  pickRaycaster.setFromCamera({ x: ndcX, y: ndcY }, camera);
  const o = pickRaycaster.ray.origin;
  const d = pickRaycaster.ray.direction;
  if (d.y >= -1e-4) return null;

  const bounds = worldBounds();
  const maxY = Math.max(Math.max(world.meta.maxElev, atlas ? 460 : 0) * state.vScale + 30, 60);
  const tStart = Math.max(1.0, (maxY - o.y) / d.y);
  const tEnd = Math.min(20000, (-60 - o.y) / d.y);
  if (tEnd <= tStart) return null;

  const steps = 96;
  const dt = (tEnd - tStart) / steps;
  let prevT = tStart;
  for (let i = 1; i <= steps; i++) {
    const t = tStart + dt * i;
    const x = o.x + d.x * t;
    const y = o.y + d.y * t;
    const z = o.z + d.z * t;
    const surfY = Math.max(sampleHeight(x, z), 0);
    if (y - surfY <= 0) {
      let lo = prevT;
      let hi = t;
      for (let b = 0; b < 10; b++) {
        const mid = (lo + hi) * 0.5;
        const mx = o.x + d.x * mid;
        const my = o.y + d.y * mid;
        const mz = o.z + d.z * mid;
        const mh = Math.max(sampleHeight(mx, mz), 0);
        if (my - mh <= 0) hi = mid;
        else lo = mid;
      }
      const fx = o.x + d.x * hi;
      const fz = o.z + d.z * hi;
      if (fx < bounds.minX || fx > bounds.maxX || fz < bounds.minZ || fz > bounds.maxZ) return null;
      const fy = Math.max(sampleHeight(fx, fz), 0);
      return new THREE.Vector3(fx, fy, fz);
    }
    prevT = t;
  }
  return null;
}

function relocateExplorerTo(x, z) {
  vehicles.release();
  if (!world) return false;
  // A pin dropped on a ghost / unsynthesized tile is ignored rather than snapped elsewhere
  if (atlas && !canWalk(x, z)) return false;
  const { x: cx, z: cz } = clampToWalkable(x, z);
  const cy = standHeight(cx, cz);
  player.pos.set(cx, cy, cz);
  writeView();
  player.velY = 0;
  player.grounded = true;
  explorer.position.copy(player.pos);
  pinDropFlash = 1.0;
  rebuildDrillBoxOverlay();
  rebuildCloseupBox();
  // Landed on a far tile: recentre the stitched window on it now, not at the next heartbeat
  if (atlas) tileStream.poke();
  return true;
}

function updatePointerNdc(e) {
  const rect = canvas.getBoundingClientRect();
  pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  pointerNdc.inside = true;
}

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  keys.add(k);
  if (k === '1') setCameraMode('third');
  if (k === '2') setCameraMode('first');
  if (k === '3') setCameraMode('diorama');
  if (k === 'v') setStyleMode((state.styleMode + 1) % 3);
  if (k === 'h') document.body.classList.toggle('hud-hidden');
  if (k === 'm' && !e.repeat) toggleMinimap();
  if (k === 'n' && !e.repeat && namesAvailable()) setLabelLayers(toggleAll(labelSettings), true);
  if (k === 'c') setCharacter(character.presetIndex + 1);
  if (k === 'e') toggleMount();
  if (k === 'x' && !e.repeat) toggleSit();
  if (k === '`') setAutoWalk(!state.autoWalk);
  if ((k === 's' || k === 'arrowdown') && state.autoWalk) setAutoWalk(false); // pulling back stops it
  for (const [kind, cfg] of Object.entries(VEHICLES)) {
    if (k === cfg.key) summonVehicle(kind);
  }
  if (k === 't' && state.camMode === 'diorama') {
    const hit = pointerNdc.inside ? pickTerrainAtNdc(pointerNdc.x, pointerNdc.y) : null;
    if (hit) {
      relocateExplorerTo(hit.x, hit.z);
    } else {
      // Fallback: place explorer at the center of the isometric view
      relocateExplorerTo(camRig.dioramaCenter.x, camRig.dioramaCenter.z);
    }
  }
  if (k === 'f' && state.camMode === 'diorama') {
    camRig.dioramaCenter.set(player.pos.x, getDioramaPlaneY(), player.pos.z);
    writeView();
  }
  if (e.code === 'Space') e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));

/** Bring the camera nearer (factor under 1) or take it further away. */
function zoomBy(factor) {
  if (state.camMode === 'diorama') {
    camRig.dioramaDist = THREE.MathUtils.clamp(camRig.dioramaDist * factor, ISO_DIST.min, ISO_DIST.max);
  } else if (state.camMode === 'third') {
    camRig.dist = THREE.MathUtils.clamp(camRig.dist * factor, 8, 120);
  }
}

/** Did a tap at (x, y) on the page land on what is being ridden, if that has more than one look? */
function tappedRide(x, y) {
  if (!vehicles.riding || vehicles.looks < 2 || !vehicles.group) return false;
  const { min, max } = new THREE.Box3().setFromObject(vehicles.group);
  const rect = canvas.getBoundingClientRect();
  const corners = [];
  for (let i = 0; i < 8; i++) {
    const p = new THREE.Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).project(camera);
    if (p.z > 1) return false; // behind the camera
    corners.push([rect.left + ((p.x + 1) / 2) * rect.width, rect.top + ((1 - p.y) / 2) * rect.height]);
  }
  return aroundPoints(corners, x, y, 16);
}

const fingers = createFingers({
  onDrag(dx, dy, touch) {
    if (state.camMode !== 'diorama') {
      camRig.yaw -= dx * 0.0055;
      camRig.pitch = THREE.MathUtils.clamp(camRig.pitch + dy * 0.0045, -0.55, 1.25);
    } else if (touch) {
      // Without keys to move over the map, one finger moves it; two turn it
      const view = { yaw: camRig.dioramaYaw, dist: camRig.dioramaDist, fov: camera.fov, pitch: ISO_PITCH, height: canvas.clientHeight };
      const by = dragOverGround(dx, dy, view);
      camRig.dioramaCenter.x += by.x; // updateMovement keeps it on the map
      camRig.dioramaCenter.z += by.z;
      writeView();
    } else {
      camRig.dioramaYaw -= dx * 0.006;
    }
  },
  onPinch(scale, turn) {
    zoomBy(1 / scale);
    if (state.camMode === 'diorama') camRig.dioramaYaw += turn;
  },
  onTap(x, y) {
    if (state.camMode === 'third' && tappedRide(x, y)) {
      summonVehicle(vehicles.kind); // aboard one already: its next look
      return;
    }
    if (state.camMode !== 'diorama') return;
    const hit = pickTerrainAtNdc(pointerNdc.x, pointerNdc.y);
    if (!hit || (atlas && !canWalk(hit.x, hit.z))) return; // not loaded: a rider keeps their ride
    const left = vehicles.riding ? VEHICLES[vehicles.kind].label.toLowerCase() : null;
    if (relocateExplorerTo(hit.x, hit.z) && left) showToast(`On foot here. The round menu brings back the ${left}`);
  },
});

canvas.addEventListener('pointerdown', (e) => {
  updatePointerNdc(e);
  canvas.setPointerCapture(e.pointerId);
  if (touchControls?.down(e)) return;
  fingers.down(e);
});
canvas.addEventListener('pointerup', (e) => {
  updatePointerNdc(e);
  if (!touchControls?.up(e)) fingers.up(e);
  if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
});
canvas.addEventListener('pointercancel', (e) => {
  if (!touchControls?.up(e)) fingers.cancel(e);
});
canvas.addEventListener('pointerleave', () => {
  pointerNdc.inside = false;
  dioramaCursorHit = null;
});
canvas.addEventListener('dblclick', (e) => {
  if (state.camMode !== 'diorama') return;
  updatePointerNdc(e);
  const hit = pickTerrainAtNdc(pointerNdc.x, pointerNdc.y);
  if (hit) relocateExplorerTo(hit.x, hit.z);
});
canvas.addEventListener('pointermove', (e) => {
  updatePointerNdc(e);
  if (!touchControls?.move(e)) fingers.move(e);
});
canvas.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    zoomBy(1 + e.deltaY * 0.001);
  },
  { passive: false }
);

// ---------- Terrain Sampling / Walk Bounds ----------
/** Extent of everything drawn: the home tile, or the 3×3 seam atlas around the player. */
function worldBounds() {
  if (!world) return { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
  if (atlas) {
    const h = (tileStream.farRing + 0.5) * atlas.meta.worldSpan;
    const { centerX: cx, centerZ: cz } = atlas.meta;
    return { minX: cx - h, maxX: cx + h, minZ: cz - h, maxZ: cz + h };
  }
  const lim = world.meta.worldSpan * 0.5;
  return { minX: -lim, maxX: lim, minZ: -lim, maxZ: lim };
}

/** Dry ground below sea level (a desert basin, the Dead Sea's shore): the lake mask marks it,
 *  as it marks a lake, as somewhere the sea is not. See NOT_SEA_MASK in vehiclePhysics.js. */
function notSea(x, z) {
  return sampleMasks(x, z).lake > NOT_SEA_MASK;
}

/** Where feet rest at (x, z): on the ground, or just over the sea's surface where it is sea. */
function standHeight(x, z) {
  const h = sampleHeight(x, z);
  return h >= 0.2 || notSea(x, z) ? h : 0.2;
}

function canWalk(x, z) {
  if (!world) return false;
  if (atlas) return tileStream.isWalkable(x, z);
  const lim = world.meta.worldSpan * 0.5 - 1;
  return Math.abs(x) <= lim && Math.abs(z) <= lim;
}

/** Nearest walkable spot: (x, z) itself, else clamped into the tile the player stands on. */
function clampToWalkable(x, z) {
  if (!world) return { x, z };
  const span = world.meta.worldSpan;
  if (atlas) {
    if (canWalk(x, z)) return { x, z };
    const here = canWalk(view.standX, view.standZ) ? tileAt(span, view.standX, view.standZ) : { qi: 0, qj: 0 };
    const lim = span * 0.5 - 1;
    return {
      x: THREE.MathUtils.clamp(x, here.qi * span - lim, here.qi * span + lim),
      z: THREE.MathUtils.clamp(z, here.qj * span - lim, here.qj * span + lim),
    };
  }
  const lim = Math.max(0, span * 0.5 - 1);
  return { x: THREE.MathUtils.clamp(x, -lim, lim), z: THREE.MathUtils.clamp(z, -lim, lim) };
}

/** One walking step with wall-sliding against tiles that are not synthesized yet. */
function resolveWalk(x, z, nextX, nextZ) {
  if (!atlas) {
    const c = clampToWalkable(nextX, nextZ);
    return { x: c.x, z: c.z, blocked: c.x !== nextX || c.z !== nextZ };
  }
  if (canWalk(nextX, nextZ)) return { x: nextX, z: nextZ, blocked: false };
  if (canWalk(nextX, z)) return { x: nextX, z, blocked: true };
  if (canWalk(x, nextZ)) return { x, z: nextZ, blocked: true };
  return { x, z, blocked: true };
}

function worldToGrid(x, z) {
  const { size, worldSpan } = world.meta;
  const u = (x / worldSpan + 0.5) * (size - 1);
  const v = (z / worldSpan + 0.5) * (size - 1);
  return {
    u: THREE.MathUtils.clamp(u, 0, size - 1.001),
    v: THREE.MathUtils.clamp(v, 0, size - 1.001),
  };
}

/** The ground at (x, z) as one stands on it: the sea ice where there is some, else the bed. */
function sampleHeight(x, z) {
  return seaIceGround.height(x, z);
}

/** Is the ground at (x, z) loaded, and within reach of the sea ice's grid? Elsewhere sampleBed makes one up:
 *  in the isometric view the tiles follow the map, not the explorer or the vehicle. */
function groundKnown(x, z) {
  if (!world) return false;
  const t = tileAt(world.meta.worldSpan, x, z);
  if (!atlas) return t.qi === 0 && t.qj === 0;
  if (Math.max(Math.abs(t.qi - atlasWin.centerQi), Math.abs(t.qj - atlasWin.centerQj)) > tileStream.farRing) return false;
  return atlas.slots.has(`${t.qi},${t.qj}`) || tileStream.sampleFarHeight(x, z) !== null;
}

/** The ground itself, under any sea ice, times the vertical scale. */
function sampleBed(x, z) {
  if (!world) return 0;
  if (atlas) {
    // Stitched surface near the player; low-detail far copies beyond it; open sea elsewhere
    const t = tileAt(atlas.meta.worldSpan, x, z);
    let raw = atlas.slots.has(`${t.qi},${t.qj}`) ? sampleAtlasHeight(atlas, x, z) : null;
    if (raw == null) raw = tileStream.sampleFarHeight(x, z);
    return (raw == null ? -30 : raw) * state.vScale;
  }
  const { size } = world.meta;
  const { u, v } = worldToGrid(x, z);
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const x1 = Math.min(x0 + 1, size - 1);
  const y1 = Math.min(y0 + 1, size - 1);
  const tx = u - x0;
  const ty = v - y0;

  const h = world.heights;
  const a = h[y0 * size + x0] * (1 - tx) + h[y0 * size + x1] * tx;
  const b = h[y1 * size + x0] * (1 - tx) + h[y1 * size + x1] * tx;
  return (a * (1 - ty) + b * ty) * state.vScale;
}

// ---------- Seam atlas (streamed tiles) ----------
function makeAtlasTexture(data, size, format, type, linear) {
  const tex = new THREE.DataTexture(data, size, size, format, type);
  tex.flipY = true;
  tex.minFilter = linear ? THREE.LinearFilter : THREE.NearestFilter;
  tex.magFilter = linear ? THREE.LinearFilter : THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

/** The texture of a tile's ice layer, or null for one of a single cell: those are shared. */
function makeIceTexture({ data, n }) {
  return n > 1 ? makeAtlasTexture(data, n, THREE.RedFormat, THREE.UnsignedByteType, true) : null;
}

/** The same of a look layer. Its codes cannot be averaged. */
function makeLookTexture({ data, n }) {
  return n > 1 ? makeAtlasTexture(data, n, THREE.RedFormat, THREE.UnsignedByteType, false) : null;
}

/** Give ground or grass its looks, and the map's figures that they and the snow line go by. */
function setLook(uniforms, tex) {
  const { meta } = world;
  uniforms.uLook.value = tex;
  uniforms.uTileSpan.value = meta.worldSpan;
  uniforms.uMetresPerUnit.value = landMetresPerUnit(meta);
  uniforms.uSeasonFixed.value = seasonOf(meta) ?? -1;
}

/** Show surf where these rasters have wide open water; they cover `tiles` tiles each way. */
function showSurf(heights, masks, size, tiles) {
  const cells = SURF_CELLS * tiles;
  surfTex?.dispose();
  surfTex = makeAtlasTexture(surfRaster(heights, masks, size, cells), cells, THREE.RedFormat, THREE.UnsignedByteType, true);
  waterMat.uniforms.uSurf.value = surfTex;
}

function replaceTextureData(tex, data) {
  tex.image.data = data;
  tex.needsUpdate = true;
}

/** Earth and its close-ups: the climate alpha is the ice class (iceShading.js), not the ghost flag. */
function isEarthIce() {
  return Boolean(world?.meta.earth || world?.meta.closeup);
}

/** How far the ice was raised at world XZ, unscaled (iceFront.js): a height less this is the true one. */
function liftAt(x, z) {
  return sampleAtlasLift(atlas, x, z);
}

/**
 * Stitch a window of tiles into an atlas.
 * @param {object} win  tileStream.getWindow(), or one prepared ahead, with the map's `worldSpan`
 *        and the `fallbackClimate` for tiles that have none
 */
function stitchAtlas(win) {
  return buildSeamAtlas({
    centerQi: win.centerQi,
    centerQj: win.centerQj,
    tiles: win.tiles,
    tileN: tileStream.tileN,
    climN: tileStream.climN,
    worldSpan: win.worldSpan,
    fallbackClimate: win.fallbackClimate,
    keepClimateAlpha: canHaveFronts(world?.meta), // it is what the fronts are found by
  });
}

const iceWorkerRecord = createWorkerRecord();

function newIceFrontClient() {
  return createIceFrontClient({
    makeWorker: () => new Worker(new URL('./iceFront.worker.js', import.meta.url), { type: 'module' }),
    restitch: stitchAtlas,
    record: iceWorkerRecord,
  });
}
const chartIceFronts = newIceFrontClient();

/** Only Earth's own maps: a close-up draws one tile and has no atlas. */
function canHaveFronts(meta) {
  return Boolean(meta?.earth && !meta.closeup);
}

/** The window of tiles around the player, with what stitchAtlas needs. */
function chartWindow() {
  return { ...tileStream.getWindow(), worldSpan: world.meta.worldSpan, fallbackClimate: homeMeanClimate };
}

/** How long the ground may wait for its ice to be raised: see showPlainChart and prepareSwap. */
const PLAIN_AFTER_MS = 5000;

/** No atlas could be made, as on a phone short of memory: keep the ground there is, and try later. */
function chartFailed(err) {
  console.warn('[seam-atlas] failed, trying again shortly:', err.message);
  atlasDirty = true;
  chartRetryAt = performance.now() + 5000;
}

/**
 * Stitch the 3×3 window around the player and put it on screen: at once, or where there is ice,
 * when a worker has raised it behind its fronts. Until then the last atlas stays, or the home
 * tile's own ground if there is none yet; but see showPlainChart.
 */
function restitchChart() {
  atlasDirty = false;
  if (!world || !tileStream?.isLive() || !terrainMat) return;
  const t0 = performance.now();
  const win = chartWindow();
  if (atlas && (!atlas.plain || iceWorkerRecord.givenUp) && sameWindow(win, atlasWin)) {
    // Only tiles further off have come: the ground on screen is up to date
    farPending = true;
    host.onSettle();
    refreshVolcanoFx();
    return;
  }
  let stitched;
  try {
    stitched = stitchAtlas(win);
  } catch (err) {
    chartFailed(err);
    return;
  }
  if (!stitched.meta.hasIce || iceWorkerRecord.givenUp) {
    stitched.front = null;
    chartReady = { stitched, win, t0 };
    return;
  }
  const lift = { plainAt: t0 + PLAIN_AFTER_MS, plainShown: false, stale: false };
  chartLifting = lift;
  iceScenery.warmUp(terrainMat, renderer, camera);
  chartIceFronts
    .run(win, stitched)
    .finally(() => {
      chartLifting = null;
    })
    .then((lifted) => {
      if (!lifted) return; // another world was opened, or the map switched
      if (lift.stale) atlasDirty = true; // newer ground is on screen: raise that
      else rebuildChart(lifted, win);
    }, chartFailed);
}

/** Put on screen what restitchChart stitched a frame ago. */
function showReadyChart() {
  const { stitched, win, t0 } = chartReady;
  chartReady = null;
  rebuildChart(stitched, win, { t0 });
}

/**
 * Put the ground on screen as it is, its ice not raised, while a slow device is still at it. Only
 * where there are no walls yet that would vanish; then the ground is never held up for longer than
 * PLAIN_AFTER_MS, however long the worker takes.
 */
function showPlainChart() {
  const lift = chartLifting;
  lift.plainAt = performance.now() + PLAIN_AFTER_MS;
  lift.plainShown = true;
  if (atlasDirty) lift.stale = true;
  atlasDirty = false;
  const win = chartWindow();
  let plain;
  try {
    plain = stitchAtlas(win);
  } catch (err) {
    console.warn('[seam-atlas] no plain ground meanwhile:', err.message);
    return;
  }
  plain.front = null;
  plain.plain = true;
  rebuildChart(plain, win);
}

/**
 * Put a stitched atlas on screen. The decor it made out of date is rebuilt in the frames after
 * (rebuildTileDecor).
 * @param {object} stitched  the atlas. `plain`: its ice is still to be raised, so stitch it again
 * @param {object} win  the window it was stitched from
 * @param {number} [opts.farLimit]  build this many far tiles now. By default only those whose ground
 *        was on screen (farTilesNow): one new to it can take half a second, on top of the decor's
 *        time. The rest follow, a few a frame
 * @param {boolean} [opts.newMap]  the tiles on screen are another map's: none of their ground stays
 * @param {number} [opts.t0]  when the work began, for the log
 */
function rebuildChart(stitched, win, { farLimit = 0, newMap = false, t0 = performance.now() } = {}) {
  const span = world.meta.worldSpan;
  const entering = !atlas;
  if (newMap) clearTileDecor(); // the same keys are other places now
  atlas = stitched;
  const shown = newMap ? null : new Set(atlasWin?.tiles.keys());
  atlasWin = win;
  const { size: W, climateSize: CW, atlasSpan, centerX, centerZ } = atlas.meta;

  if (entering) {
    // Home-only rasters and decor give way to the atlas and per-tile decor
    disposeHomeDecor();
    heightFloatTex.dispose();
    maskTex.dispose();
    climateTex.dispose();
    const hasFloatLinear = renderer.extensions.has('OES_texture_float_linear');
    heightFloatTex = makeAtlasTexture(atlas.heights, W, THREE.RedFormat, THREE.FloatType, hasFloatLinear);
    maskTex = makeAtlasTexture(atlas.masks, W, THREE.RGBAFormat, THREE.UnsignedByteType, true);
    climateTex = makeAtlasTexture(atlas.climate, CW, THREE.RGBAFormat, THREE.UnsignedByteType, true);
    if (rockTex) rockTex.dispose();
    rockTex = makeAtlasTexture(atlas.rock, CW, THREE.RGBAFormat, THREE.UnsignedByteType, true);
    iceTex?.dispose(); // the home tile's
    iceTex = null;
    lookTex?.dispose();
    lookTex = null;
    terrainMesh.geometry.dispose();
    terrainMesh.geometry = buildTerrainClipmapGeometry(atlasSpan, W, 128);
  } else {
    replaceTextureData(heightFloatTex, atlas.heights);
    replaceTextureData(maskTex, atlas.masks);
    replaceTextureData(climateTex, atlas.climate);
    replaceTextureData(rockTex, atlas.rock);
  }
  // Only an atlas with a mapped tile in it has an ice layer
  if (!atlas.ice) {
    iceTex?.dispose();
    iceTex = null;
  } else if (iceTex) replaceTextureData(iceTex, atlas.ice);
  else iceTex = makeIceTexture({ data: atlas.ice, n: W });
  if (!atlas.look) {
    lookTex?.dispose();
    lookTex = null;
  } else if (lookTex) replaceTextureData(lookTex, atlas.look.data);
  else lookTex = makeLookTexture(atlas.look);

  const tu = terrainMat.uniforms;
  tu.uHeightTex.value = heightFloatTex;
  tu.uMasks.value = maskTex;
  tu.uClimate.value = climateTex;
  tu.uHasClimate.value = 1;
  tu.uRock.value = rockTex;
  tu.uHasRock.value = atlas.hasRock ? 1 : 0;
  tu.uIceLayer.value = iceTex ?? oneCellIceTexture();
  setLook(tu, lookTex ?? oneCellLookTexture());
  tu.uWorldSpan.value = atlasSpan;
  tu.uGridSize.value = W;
  tu.uCellReg.value = 1;
  tu.uTileOrigin.value.set(centerX, centerZ);

  const wu = waterMat.uniforms;
  wu.uHeightTex.value = heightFloatTex;
  wu.uMasks.value = maskTex;
  showSurf(atlas.heights, atlas.masks, W, ATLAS_TILES);
  wu.uWorldSpan.value = atlasSpan;
  wu.uGridSize.value = W;
  wu.uCellReg.value = 1;
  wu.uTexOrigin.value.set(centerX, centerZ);
  waterMesh.position.set(centerX, 0, centerZ);
  // One sea for everything on screen, far tiles included
  waterMesh.scale.setScalar(seaSpan() / (span * 1.6));
  waterMesh.scale.y = 1;
  showIceFront();
  refreshSeaIce();

  if (grassObj) {
    const gu = grassObj.material.uniforms;
    gu.uHeightTex.value = heightFloatTex;
    gu.uMasks.value = maskTex;
    gu.uClimate.value = climateTex;
    gu.uHasClimate.value = 1;
    gu.uRock.value = rockTex;
    gu.uIceLayer.value = tu.uIceLayer.value;
    setLook(gu, tu.uLook.value);
    gu.uWorldSpan.value = atlasSpan;
    gu.uTexOrigin.value.set(centerX, centerZ);
  }

  const farBuilt = rebuildFarTiles(farLimit, shown); // first: it hands over what the window's tiles had as far ones
  // The window's old decor, or what the far tiles handed over, does for a frame. (After a map switch
  // there is none, but that frame is long enough.) At first the nearest tile's is built now
  let built = 0;
  if (entering) built = rebuildTileDecor(win, 2); // its river and lakes, and its props
  else decorPending = true;
  for (const d of tileDecor.values()) if (d.lake) layOnAtlas(d.lake);
  applyStyle(state.styleMode);
  showNewDecor();
  closeTrees.refresh();
  host.onChart();
  console.info(
    `[seam-atlas] centre ${win.centerQi},${win.centerQj} · ${win.tiles.size} tiles · ` +
      `${built} decor jobs done · ${farDecor.size} far tiles (${farBuilt} new) · ${(performance.now() - t0).toFixed(0)} ms`
  );
}

/** Have a lake read its depth from the atlas that is on screen. */
function layOnAtlas(lake) {
  const { atlasSpan, centerX, centerZ } = atlas.meta;
  const lu = lake.material.uniforms;
  lu.uHeightTex.value = heightFloatTex;
  lu.uMasks.value = maskTex;
  lu.uWorldSpan.value = atlasSpan;
  lu.uTexOrigin.value.set(centerX, centerZ);
}

/** Give tiles and decor just built the looks of the rest: light, fog and style. */
function showNewDecor() {
  updateSun();
  syncFogDensity();
  for (const m of farMats()) m.uniforms.uStyleMode.value = state.styleMode;
  const shown = state.styleMode !== 2;
  for (const o of [...allRivers(), ...allLakes()]) {
    o.material.uniforms.uStyleMode.value = state.styleMode;
    o.mesh.visible = shown;
  }
  for (const g of allProps()) g.visible = shown;
}

/** Tiles or the sea ice came or changed: stand the explorer and vehicle on them. */
function settleOnGround() {
  // (not standHeight, which is over the sea: a swimmer would jump each time that far tiles come)
  if (player.grounded) player.pos.y = footFloor(groundTerrain, player.pos.x, player.pos.z);
  vehicles.reground();
}
host.onSettle = settleOnGround;

/** The atlas's ice walls: the wall itself, and where the ground stops at it and the sea begins. */
function showIceFront() {
  const { front, meta } = atlas;
  if (!front) {
    dropIceFront();
    return;
  }
  if (edgeTex) replaceTextureData(edgeTex, front.edge);
  else edgeTex = makeAtlasTexture(front.edge, meta.size, THREE.RGFormat, THREE.UnsignedByteType, true);
  for (const { uniforms } of [terrainMat, waterMat]) {
    uniforms.uEdge.value = edgeTex;
    uniforms.uHasEdge.value = 1;
  }
  iceScenery.setFront(front.wall, atlas, terrainMat);
  iceScenery.setLook({ sea: waterMesh });
  bergs.setStanding(front.bergs);
}

function dropIceFront() {
  iceScenery.setFront(null);
  bergs.setStanding([]);
  calving.clear();
  for (const { uniforms } of [terrainMat, waterMat]) {
    uniforms.uEdge.value = blankEdgeTexture();
    uniforms.uHasEdge.value = 0;
  }
  edgeTex?.dispose();
  edgeTex = null;
}

/** How wide the sea on screen is, far tiles included. */
function seaSpan() {
  return (2 * tileStream.farRing + 1.5) * world.meta.worldSpan;
}

const SEA_ICE_NODES = 385; // to a side of its grid: under 100 units apart

/** Lay the sea ice for the atlas on screen, whenever that changes and when the ice file comes; and stand
 *  everyone, and the pole's flag, on what there is now. */
function refreshSeaIce() {
  seaIce.grid = null;
  if (atlas && canHaveFronts(world?.meta)) {
    const { meta } = world;
    const { centerX, centerZ, atlasSpan } = atlas.meta;
    const span = seaSpan();
    askForSeaIce(meta, centerX, centerZ);
    if (seaIce.cover) {
      const fronts = atlas.front?.lines ?? [];
      seaIce.grid = createIceGrid({ cover: seaIce.cover, meta, centerX, centerZ, span, n: SEA_ICE_NODES, fronts });
    }
    seaIceScenery.setGround({ heightTex: heightFloatTex, maskTex, span: atlasSpan, centerX, centerZ });
  }
  seaIceScenery.setGrid(seaIce.grid);
  syncPoleMarker(world?.meta);
  host.onSettle();
  refreshVolcanoFx();
}

/** Have the ice's shader and file under way, if the sea round (centerX, centerZ) comes near the ice. */
function askForSeaIce(meta, centerX, centerZ) {
  if (!reachesSeaIce(meta, centerX, centerZ, seaSpan())) return;
  seaIceScenery.warmUp(renderer, camera);
  if (seaIceFile === 'none') loadSeaIce();
}

/** Ask for the ice file. Without it the sea stays open, and the next world opened asks again. */
async function loadSeaIce() {
  seaIceFile = 'asked';
  const cover = await seaIceMap.load();
  if (!cover) {
    seaIceFile = 'failed';
    return;
  }
  seaIce.pattern = createFloePattern(); // a third of a second, but once
  seaIceScenery.setPattern(seaIce.pattern);
  seaIce.cover = cover;
  refreshSeaIce();
}

/** Point the volcano effects at every active volcano on the tiles now loaded. */
function refreshVolcanoFx() {
  const list = [];
  const add = (meta, ox, oz) => {
    for (const v of meta?.volcanoes || []) {
      const x = v.x + ox;
      const z = v.z + oz;
      if (v.hotSpring) {
        // Steam off the pool, if this crater came to hold one
        if (v.springLevelM != null) list.push({ id: v.id, kind: v.kind, x, z, y: v.springLevelM, radiusM: v.radiusM, steam: true });
        continue;
      }
      // A crater that filled with rain (regions made before craters were kept dry) has gone quiet
      if (!v.active || lakeLevelAt(x, z) != null) continue;
      // The crater floor: the ground at the cone's centre (heights are stored unscaled)
      const ground = sampleBed(x, z) / state.vScale;
      list.push({ id: v.id, kind: v.kind, x, z, y: ground > 0.5 ? ground : v.summitM - 6, radiusM: v.radiusM });
    }
  };
  if (atlas) {
    const span = atlas.meta.worldSpan;
    for (const e of atlasWin.tiles.values()) if (!e.ghost) add(e.meta, e.qi * span, e.qj * span);
    for (const e of tileStream.getFarTiles(atlasWin)) if (!e.ghost) add(e.meta, e.qi * span, e.qj * span);
  } else if (world) {
    add(world.meta, 0, 0);
  }
  volcanoFx.set(list);
}

/** Frees a tile's instances of trees and rocks. Their shapes and materials are shared by all tiles. */
function disposeProps(group) {
  group.traverse((o) => {
    if (o.isInstancedMesh) o.dispose();
  });
}

function disposeDecor(d) {
  if (d.river) {
    scene.remove(d.river.mesh);
    d.river.mesh.geometry.dispose();
    d.river.material.dispose();
  }
  if (d.lake) {
    scene.remove(d.lake.mesh);
    d.lake.mesh.geometry.dispose();
    d.lake.material.dispose();
  }
  if (d.props) {
    scene.remove(d.props);
    disposeProps(d.props);
  }
}

function disposeHomeDecor() {
  disposeDecor({ river: riverObj, lake: lakeObj, props: propsGroup });
  riverObj = null;
  lakeObj = null;
  propsGroup = null;
}

function clearTileDecor() {
  for (const d of tileDecor.values()) disposeDecor(d);
  tileDecor.clear();
  for (const d of farDecor.values()) disposeFar(d);
  farDecor.clear();
}

function disposeFar(d) {
  scene.remove(d.mesh);
  d.mat.dispose();
  for (const t of d.textures) t.dispose();
  disposeDecor({ river: null, lake: d.lake, props: d.props });
}

/**
 * Low-detail stand-ins for every known tile outside the stitched window: the real terrain
 * shader over a 256² copy of the tile, its lakes, and a thinned-out scatter of trees and
 * rocks. No rivers (ribbons need the full-resolution bed) and no walking: stepping or
 * teleporting onto one recentres the window, which swaps in the full tile.
 * @param {number} limit  see farTilesNow
 * @param {Set<string>|null} [shown]  the tiles the last window showed; null if they were another map's
 */
function rebuildFarTiles(limit, shown = new Set()) {
  const span = world.meta.worldSpan;
  const hasFloatLinear = renderer.extensions.has('OES_texture_float_linear');
  const want = new Map(tileStream.getFarTiles(atlasWin).map((e) => [e.key, e]));
  const kept = new Map(); // lakes and trees of tiles loaded again: they stay until the new ones are built
  for (const [key, d] of farDecor) {
    if (want.get(key)?.version !== d.sig) {
      if (want.has(key)) {
        kept.set(key, { lake: d.lake, props: d.props });
        d.lake = null;
        d.props = null;
      } else if (atlasWin.tiles.has(key) && !tileDecor.has(key)) {
        // Now in the window: its lakes and trees stay until the full tile's own are built
        tileDecor.set(key, { sig: null, propsSig: null, river: null, lake: d.lake, props: d.props });
        d.lake = null;
        d.props = null;
      }
      disposeFar(d);
      farDecor.delete(key);
      shown?.add(key);
    }
  }
  if (!farGeo) farGeo = buildTerrainClipmapGeometry(span, 256, 64);
  const missing = [...want.values()].filter((e) => !farDecor.has(e.key));
  const now = farTilesNow(missing, atlasWin, limit, shown ?? undefined);
  let built = 0;
  for (const e of now) {
    const { key } = e;
    const ox = e.qi * span;
    const oz = e.qj * span;
    const n = e.size;
    const cn = e.climateSize;

    const hTex = makeAtlasTexture(e.heights, n, THREE.RedFormat, THREE.FloatType, hasFloatLinear);
    let masks = e.masks;
    if (!masks) {
      masks = new Uint8Array(n * n * 4);
      for (let i = 0; i < n * n; i++) {
        masks[i * 4 + 2] = 128;
        masks[i * 4 + 3] = 110;
      }
    }
    const mTex = makeAtlasTexture(masks, n, THREE.RGBAFormat, THREE.UnsignedByteType, true);
    const earthIce = isEarthIce();
    let climate = e.climate;
    if (!climate || e.ghost) {
      // Ghosts carry no climate: borrow the home's average and flag them (alpha 0) for the haze.
      // On Earth the alpha is the ice class: 255, not covered.
      climate = new Uint8Array(cn * cn * 4);
      for (let i = 0; i < cn * cn; i++) {
        climate[i * 4] = homeMeanClimate[0];
        climate[i * 4 + 1] = homeMeanClimate[1];
        climate[i * 4 + 2] = homeMeanClimate[2];
        climate[i * 4 + 3] = e.ghost && !earthIce ? 0 : 255;
      }
    } else if (!earthIce) {
      // The tile's own alpha only means something on Earth: elsewhere it is real terrain (255)
      climate = climate.slice();
      for (let i = 3; i < climate.length; i += 4) climate[i] = 255;
    }
    const cTex = makeAtlasTexture(climate, cn, THREE.RGBAFormat, THREE.UnsignedByteType, true);

    const mat = createTerrainMaterial(
      mTex,
      hTex,
      span,
      world.meta.maxElev,
      n,
      cTex,
      true,
      world.meta.tempRange || [-16.0, 32.0],
      world.meta.precipRange || [0.0, 1800.0]
    );
    setSimpleGround(mat, state.simple);
    const rTex = e.rock ? makeAtlasTexture(e.rock, cn, THREE.RGBAFormat, THREE.UnsignedByteType, true) : null;
    if (rTex) {
      mat.uniforms.uRock.value = rTex;
      mat.uniforms.uHasRock.value = 1;
    }
    const iTex = makeIceTexture(e.ice);
    mat.uniforms.uIceLayer.value = iTex ?? oneCellIceTexture(e.ice.data[0]);
    const lTex = makeLookTexture(e.look);
    setLook(mat.uniforms, lTex ?? oneCellLookTexture(e.look.data[0]));
    mat.uniforms.uCellReg.value = 1;
    mat.uniforms.uEarthIce.value = earthIce ? 1 : 0;
    mat.uniforms.uTileOrigin.value.set(ox, oz);
    // Until the first frame sets the focus (see the render loop): centred on its own tile
    mat.uniforms.uFocusPos.value.set(ox, 0, oz);
    mat.uniforms.uVScale.value = state.vScale;
    const mesh = new THREE.Mesh(farGeo, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);

    const d = { sig: e.version, mesh, mat, textures: [hTex, mTex, cTex, rTex, iTex, lTex].filter(Boolean), lake: null, props: null, tile: e.ghost ? null : { ...e, masks } };
    if (tileDecor.has(key) && !atlasWin.tiles.has(key)) {
      // Just out of the window: the full tile's lakes and trees stay until its own are built. Its entry
      // must go: were the window to move straight back, it would pass for a tile that has them
      const { river, lake, props } = tileDecor.get(key);
      disposeDecor({ river });
      tileDecor.delete(key);
      kept.set(key, { lake, props });
    }
    const had = kept.get(key);
    if (had?.lake) {
      const lu = had.lake.material.uniforms;
      lu.uHeightTex.value = hTex;
      lu.uMasks.value = mTex;
      lu.uWorldSpan.value = span;
      lu.uTexOrigin.value.set(ox, oz);
    }
    if (had) Object.assign(d, had);
    farDecor.set(key, d);
    built++;
  }
  farPending = missing.length > now.length || undressedFar().length > 0;
  return built;
}

/** The far tiles whose own lakes and trees are still to be built. */
function undressedFar() {
  return [...farDecor.values()].filter((d) => d.tile);
}

/**
 * Build the lakes and the thinned-out trees and rocks of far tiles that have only their ground,
 * nearest first, for DECOR_MS.
 * @returns {number} how many tiles were dressed
 */
function dressFarTiles() {
  const span = world.meta.worldSpan;
  const dress = ({ d }) => {
    const e = d.tile;
    const [hTex, mTex] = d.textures;
    const ox = e.qi * span;
    const oz = e.qj * span;
    d.tile = null;
    disposeDecor({ lake: d.lake, props: d.props });
    d.lake = null;
    if (e.lakes?.length) {
      d.lake = buildLakeSystem(e.lakes, e.meta.lakeGridSize || e.meta.size, span, hTex, mTex);
      d.lake.mesh.position.set(ox, 0, oz);
      d.lake.mesh.scale.y = state.vScale;
      d.lake.material.uniforms.uVScale.value = state.vScale;
      d.lake.material.uniforms.uTexOrigin.value.set(ox, oz);
      scene.add(d.lake.mesh);
    }
    d.props = buildWorldProps(
      {
        meta: { ...e.meta, size: e.size, climateSize: e.climateSize, hasClimate: Boolean(e.climate) },
        heights: e.heights,
        masks: e.masks,
        climate: e.climate,
        rock: e.rock,
        ice: e.ice,
        look: e.look,
      },
      state.vScale,
      { originX: ox, originZ: oz, seed: (4242 + e.qi * 7919 + e.qj * 104729) >>> 0, density: 0.3 }
    );
    sizeNewProps(d.props);
    scene.add(d.props);
  };
  const jobs = undressedFar().map((d) => ({ d, qi: d.tile.qi, qj: d.tile.qj }));
  return buildWithin(nearestFirst(jobs, viewFocus(), span), dress, DECOR_MS);
}

/** What the view is about: the middle of the isometric view, else the explorer. */
function viewFocus() {
  return { x: view.focusX, z: view.focusZ };
}

/** A few more of the far tiles a rebuildChart left out, with the looks rebuildChart gives. */
function topUpFarTiles() {
  if (!world || !atlas) {
    farPending = false;
    return;
  }
  // Ground first: a tile without its trees is better than a hole
  if (rebuildFarTiles(FAR_TILES_PER_FRAME) || dressFarTiles()) showNewDecor();
}

/** Some more of the tile decor a rebuildChart left out. */
function topUpTileDecor() {
  if (!world || !atlas) {
    decorPending = false;
    return;
  }
  if (rebuildTileDecor(atlasWin)) showNewDecor();
}

/** Terrain materials of the far tiles (the stitched terrain's own is `terrainMat`). */
function farMats() {
  const out = [];
  for (const d of farDecor.values()) out.push(d.mat);
  return out;
}

/**
 * Rivers, lakes and props for every real tile in the window, positioned on the stitched
 * surface. A tile is rebuilt only when it or a neighbour changed (neighbours move its seams): the
 * nearest first, for DECOR_MS a call. Each is two jobs, for both can be long: its river and lakes, then
 * its props. The others keep the decor they have until their turn.
 * @param {number} [least]  do this many jobs, however long they take
 * @returns {number} how many jobs were done
 */
function rebuildTileDecor(win, least = 1) {
  const span = world.meta.worldSpan;
  const surface = (x, z) => {
    const h = sampleAtlasHeight(atlas, x, z);
    return h == null ? 0 : h;
  };
  for (const [key, d] of tileDecor) {
    if (!win.tiles.has(key) || win.tiles.get(key).ghost) {
      disposeDecor(d);
      tileDecor.delete(key);
    }
  }
  const signature = (e) => decorSignature(win.tiles, e, Boolean(atlas.front));
  const buildWaters = (e, d) => {
    disposeDecor({ river: d.river, lake: d.lake });
    d.river = null;
    d.lake = null;
    const ox = e.qi * span;
    const oz = e.qj * span;

    // River points are tile-local; move them into the world and onto the stitched surface
    const rivers = (e.rivers || []).map((r) => {
      const pts = (Array.isArray(r) ? r : r.points).map((p) => {
        const x = p[0] + ox;
        const z = p[1] + oz;
        return [x, z, p[2] + seamOffsetAt(atlas, x, z) + liftAt(x, z), ...p.slice(3)];
      });
      return Array.isArray(r) ? pts : { ...r, points: pts };
    });
    if (rivers.length) {
      d.river = buildRiverSystem(rivers, surface, notSea);
      d.river.mesh.scale.y = state.vScale;
      scene.add(d.river.mesh);
    }

    const lakes = (e.lakes || []).map((l) => ({ ...l, level: l.level + seamOffsetAt(atlas, l.cx + ox, l.cz + oz) }));
    if (lakes.length) {
      d.lake = buildLakeSystem(lakes, e.meta.lakeGridSize || e.meta.size, span, heightFloatTex, maskTex);
      d.lake.mesh.position.set(ox, 0, oz);
      d.lake.mesh.scale.y = state.vScale;
      d.lake.material.uniforms.uVScale.value = state.vScale;
      layOnAtlas(d.lake);
      scene.add(d.lake.mesh);
    }
    d.sig = signature(e);
  };
  const buildProps = (e, d) => {
    disposeDecor({ props: d.props });
    d.props = null;
    const ox = e.qi * span;
    const oz = e.qj * span;
    d.props = buildWorldProps(
      {
        meta: { ...e.meta, size: tileStream.tileN, climateSize: tileStream.climN, hasClimate: Boolean(e.slot.climate) },
        heights: e.slot.grid,
        masks: e.slot.masks,
        climate: e.slot.climate,
        rock: e.slot.rock,
        ice: e.slot.ice,
        look: e.slot.look,
      },
      state.vScale,
      { originX: ox, originZ: oz, surfaceAt: surface, seed: (4242 + e.qi * 7919 + e.qj * 104729) >>> 0 }
    );
    sizeNewProps(d.props);
    scene.add(d.props);
    d.propsSig = signature(e);
  };
  const jobs = [];
  for (const e of nearestFirst([...win.tiles.values()].filter((t) => !t.ghost), viewFocus(), span)) {
    const had = tileDecor.get(e.key);
    if (had?.sig !== signature(e)) jobs.push({ e, build: buildWaters });
    if (had?.propsSig !== signature(e)) jobs.push({ e, build: buildProps });
  }
  const run = ({ e, build }) => {
    if (!tileDecor.has(e.key)) tileDecor.set(e.key, { sig: null, propsSig: null, river: null, lake: null, props: null });
    build(e, tileDecor.get(e.key));
  };
  const built = buildWithin(jobs, run, DECOR_MS, { least });
  decorPending = built < jobs.length;
  return built;
}

function allRivers() {
  const out = riverObj ? [riverObj] : [];
  for (const d of tileDecor.values()) if (d.river) out.push(d.river);
  return out;
}

function allLakes() {
  const out = lakeObj ? [lakeObj] : [];
  for (const d of tileDecor.values()) if (d.lake) out.push(d.lake);
  for (const d of farDecor.values()) if (d.lake) out.push(d.lake);
  return out;
}

function allProps() {
  const out = propsGroup ? [propsGroup] : [];
  for (const d of tileDecor.values()) if (d.props) out.push(d.props);
  for (const d of farDecor.values()) if (d.props) out.push(d.props);
  return out;
}

/** Trees and rocks are built as the walking views show them; the isometric view has them larger. */
function sizeNewProps(group) {
  if (view.overhead) updatePropsTransform(group, state.vScale, true);
}

function updatePropsTransformAll() {
  for (const g of allProps()) updatePropsTransform(g, state.vScale, view.overhead);
}

function sampleSlopeDeg(x, z) {
  if (seaIceUnder(x, z)) return 0;
  const eps = 3.5;
  const at = (px, pz) => groundTerrain.footing(px, pz, x, z);
  const hx = (at(x + eps, z) - at(x - eps, z)) / (2 * eps);
  const hz = (at(x, z + eps) - at(x, z - eps)) / (2 * eps);
  return THREE.MathUtils.radToDeg(Math.atan(Math.hypot(hx, hz)));
}

// Lake cells -> water level, built once per tile's lake list
const lakeIndexes = new WeakMap();
function lakeIndexFor(lakes, gridSize) {
  let index = lakeIndexes.get(lakes);
  if (!index) {
    index = new Map();
    for (const lake of lakes) {
      for (const [r, c] of lake.cells || []) index.set(r * gridSize + c, lake.level);
    }
    lakeIndexes.set(lakes, index);
  }
  return index;
}

/**
 * Height of the lake surface at (x, z), in the same units as sampleBed, or null when the
 * point is not on a lake. The lake MASK says where lakes are; only the lake list knows how high
 * each one's water stands above its bed.
 */
function lakeLevelAt(x, z) {
  if (!world) return null;
  let lakes = world.lakes;
  let meta = world.meta;
  let ox = 0;
  let oz = 0;
  let seam = 0;
  if (atlas) {
    const span = atlas.meta.worldSpan;
    const t = tileAt(span, x, z);
    const key = tileKey(t.qi, t.qj);
    const inWindow = atlasWin.tiles.get(key);
    const entry = inWindow || tileStream.getFarTiles(atlasWin).find((e) => e.key === key);
    if (!entry || !entry.lakes?.length) return null;
    lakes = entry.lakes;
    meta = entry.meta;
    ox = t.qi * span;
    oz = t.qj * span;
    // Window tiles are drawn on the seam-corrected surface, and so are their lakes
    if (inWindow && atlas.slots.has(key)) seam = seamOffsetAt(atlas, x, z);
  }
  if (!lakes?.length) return null;
  const g = meta.lakeGridSize || meta.size;
  const span = meta.worldSpan || world.meta.worldSpan;
  const index = lakeIndexFor(lakes, g);
  const c0 = Math.round(((x - ox) / span + 0.5) * (g - 1));
  const r0 = Math.round(((z - oz) / span + 0.5) * (g - 1));
  // The drawn sheet reaches two cells past the basin, where the shore tapers out
  for (let reach = 0; reach <= 2; reach++) {
    for (let dr = -reach; dr <= reach; dr++) {
      for (let dc = -reach; dc <= reach; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== reach) continue;
        const level = index.get((r0 + dr) * g + (c0 + dc));
        if (level !== undefined) return (level + seam) * state.vScale;
      }
    }
  }
  return null;
}

function sampleMasks(x, z) {
  if (!world) return { river: 0, lake: 0, curv: 0.5, moisture: 0.5 };
  if (atlas) {
    const m = sampleAtlasMasks(atlas, x, z) || [0, 0, 128, 128];
    return { river: m[0] / 255, lake: m[1] / 255, curv: m[2] / 255, moisture: m[3] / 255 };
  }
  const { size } = world.meta;
  const { u, v } = worldToGrid(x, z);
  const idx = (Math.round(v) * size + Math.round(u)) * 4;
  return {
    river: world.masks[idx] / 255,
    lake: world.masks[idx + 1] / 255,
    curv: world.masks[idx + 2] / 255,
    moisture: world.masks[idx + 3] / 255,
  };
}

/** The ice code (iceLayer.js) at world XZ: the stitched ground's, or the home tile's before it. */
function sampleIceCode(x, z) {
  if (!world) return 0;
  if (atlas) return sampleAtlasIceCode(atlas, x, z);
  const { size } = world.meta;
  const { u, v } = worldToGrid(x, z);
  return iceCodeAt(world.ice, u / (size - 1), v / (size - 1));
}

/** The look code (landLooks.js) at world XZ, the borders shifted: as sampleIceCode. */
function sampleLook(x, z) {
  if (!world) return 0;
  const [dx, dz] = lookShift(x, z, world.meta.worldSpan);
  if (atlas) return sampleAtlasLook(atlas, x + dx, z + dz);
  const { size } = world.meta;
  const { u, v } = worldToGrid(x + dx, z + dz);
  return lookCodeAt(world.look, u / (size - 1), v / (size - 1));
}

function sampleClimate(x, z) {
  if (!world || !world.meta.hasClimate || !world.climate) return null;
  const { size, tempRange, precipRange } = world.meta;
  let t;
  let p;
  let blue;
  let alpha = 255;
  if (atlas) {
    const c = sampleAtlasClimate(atlas, x, z);
    if (!c) return null;
    [t, p, blue] = c;
    alpha = c[3];
  } else {
    const climateSize = world.meta.climateSize || size;
    const { u, v } = worldToGrid(x, z);
    // Climate may be packed at a coarser grid (e.g. 512 on 2K/4K worlds)
    const cu = THREE.MathUtils.clamp((u / Math.max(size - 1, 1)) * (climateSize - 1), 0, climateSize - 1.001);
    const cv = THREE.MathUtils.clamp((v / Math.max(size - 1, 1)) * (climateSize - 1), 0, climateSize - 1.001);
    const idx = (Math.round(cv) * climateSize + Math.round(cu)) * 4;
    t = world.climate[idx];
    p = world.climate[idx + 1];
    blue = world.climate[idx + 2];
    alpha = world.climate[idx + 3];
  }
  const tempC = tempRange[0] + (t / 255) * (tempRange[1] - tempRange[0]);
  const precipMm = precipRange[0] + (p / 255) * (precipRange[1] - precipRange[0]);
  const rasterSeason = blue / 255;
  return { tempC, precipMm, alpha, season: seasonOf(world.meta) ?? rasterSeason, rasterSeason };
}

/** Is the ground at world XZ fresh lava, a salt flat or a hot spring's crust? As the scatter has it (props.js). */
function onYoungGround(x, z) {
  let rock = null;
  if (atlas) rock = sampleAtlasRock(atlas, x, z);
  else if (world.rock) {
    const { size } = world.meta;
    const n = world.meta.climateSize || size;
    const { u, v } = worldToGrid(x, z);
    const i = (Math.round((v / (size - 1)) * (n - 1)) * n + Math.round((u / (size - 1)) * (n - 1))) * 4;
    rock = [world.rock[i], world.rock[i + 1], world.rock[i + 2]];
  }
  return rock !== null && isYoung(rock[0], rock[1], rock[2]);
}

/** Is snow drawn at world XZ? The height is the ground's unscaled, and `clim` sampleClimate's there. */
function snowyAt(x, z, heightUnits, slopeDeg, clim) {
  return isSnowy({
    ...clim,
    elevRealM: heightUnits * landMetresPerUnit(world.meta),
    shiftC: terrainMat.uniforms.uSnowShiftC.value,
    macroNoise: fbm3(x * 0.008, z * 0.008),
    heightUnits,
    slopeDeg,
    iceCover: isEarthIce() ? iceCoverFromAlpha(clim.alpha) : null,
  });
}

/** Is this the bare rock of a polar desert (isColdRock)? `clim` is sampleClimate's. */
function coldRockAt(clim) {
  return isColdRock({ tempC: clim.tempC, season: clim.rasterSeason, iceCover: isEarthIce() ? iceCoverFromAlpha(clim.alpha) : null });
}

const wetHere = {}; // one object too

/** Is there water at world XZ, for the trees that stand by it and in it? */
function treeWetAt(x, z) {
  const masks = sampleMasks(x, z);
  wetHere.elevUnits = sampleBed(x, z) / state.vScale;
  wetHere.metresPerUnit = landMetresPerUnit(world.meta);
  wetHere.lake = masks.lake;
  wetHere.river = masks.river;
  return isWet(wetHere);
}

// What closeGround gives: one object, written again at each call, for it is asked thousands of times
const closeGroundHere = {};

/** The ground at world XZ for the close trees (cellItems), unscaled; null where nothing grows. */
function closeGround(x, z, isTree) {
  if (!world) return null;
  const { meta } = world;
  if (!atlas && Math.max(Math.abs(x), Math.abs(z)) > meta.worldSpan / 2) return null;
  const here = closeGroundHere;
  const masks = sampleMasks(x, z);
  here.elevUnits = sampleBed(x, z) / state.vScale;
  here.metresPerUnit = landMetresPerUnit(meta);
  here.lake = masks.lake;
  here.river = masks.river;
  here.young = false;
  here.ice = false;
  here.slopeDeg = 0;
  // Water first; the rest costs more. cellItems() has each look's own shore
  const wet = !canGrow(here, LOW_SHORE_M);
  if (wet && !(isTree && inShallows(here))) return null;
  here.look = sampleLook(x, z);
  const look = LOOKS[here.look];
  if (wet && !look?.tide) return null;
  if (!look || !(look.trees.length || look.plants.length)) return null;
  if (onYoungGround(x, z)) return null;
  const clim = sampleClimate(x, z);
  if (!clim || isMountainIce(sampleIceCode(x, z), clim.alpha)) return null;
  here.slopeDeg = THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(sampleSlopeDeg(x, z))) / state.vScale));
  here.snowy = snowyAt(x, z, here.elevUnits, here.slopeDeg, clim);
  here.coldRock = coldRockAt(clim);
  here.inAmericas = Boolean(look.treesAmericas) && inAmericas(meta, x);
  here.wetAt = look.tide ? treeWetAt : null;
  here.nipa = Boolean(look.tide) && inNipaRange(meta, x, z);
  here.moisture = masks.moisture;
  here.hNorm = here.elevUnits / Math.max(meta.maxElev, 1);
  return here;
}

// ---------- Dispose Helper ----------
function disposeWorldScene() {
  closeTrees.clear();
  if (poleMarker) {
    scene.remove(poleMarker);
    disposePoleMarker(poleMarker);
    poleMarker = null;
    poleMarkerAt = null;
  }
  volcanoFx.dispose();
  if (tileStream) tileStream.stop();
  chartReady = null;
  chartIceFronts.cancel();
  atlas = null;
  atlasWin = null;
  atlasDirty = false;
  chartRetryAt = 0;
  clearTileDecor();
  iceScenery.dispose();
  seaIce.grid = null;
  seaIceScenery.dispose();
  bergs.setStanding([]);
  bergs.clear();
  calving.clear();
  edgeTex?.dispose();
  edgeTex = null;
  if (terrainMesh) {
    scene.remove(terrainMesh);
    terrainMesh.geometry.dispose();
    terrainMat.dispose();
    terrainMesh = null;
  }
  farWarmMat?.dispose();
  farWarmMat = null;
  if (waterMesh) {
    scene.remove(waterMesh);
    waterMesh.geometry.dispose();
    waterMat.dispose();
    waterMesh = null;
  }
  if (riverObj) {
    scene.remove(riverObj.mesh);
    riverObj.mesh.geometry.dispose();
    riverObj.material.dispose();
    riverObj = null;
  }
  if (lakeObj) {
    scene.remove(lakeObj.mesh);
    lakeObj.mesh.geometry.dispose();
    lakeObj.material.dispose();
    lakeObj = null;
  }
  if (grassObj) {
    scene.remove(grassObj.mesh);
    grassObj.mesh.geometry.dispose();
    grassObj.material.dispose();
    grassObj = null;
  }
  if (propsGroup) {
    scene.remove(propsGroup);
    disposeProps(propsGroup);
    propsGroup = null;
  }
  if (heightFloatTex) {
    heightFloatTex.dispose();
    heightFloatTex = null;
  }
  if (maskTex) {
    maskTex.dispose();
    maskTex = null;
  }
  surfTex?.dispose();
  surfTex = null;
  if (climateTex) {
    climateTex.dispose();
    climateTex = null;
  }
  if (rockTex) {
    rockTex.dispose();
    rockTex = null;
  }
  if (iceTex) {
    iceTex.dispose();
    iceTex = null;
  }
  lookTex?.dispose();
  lookTex = null;
}

// ---------- Load World ----------
async function loadWorld(worldId) {
  host.onBusy(true);
  installWorld(worldId, await fetchWorldData(worldId));
  host.onBusy(false);
}

const regions = createRegions(); // one for the page: they share its index

/** A world's home tile: its meta and rasters, ice and look layers, rivers and lakes. */
async function fetchWorldData(worldId) {
  // A close-up made in this browser is read from IndexedDB (or this page's memory), the rest from /worlds
  const local = isLocalId(worldId);
  const getLocal = async (suffix) => {
    const buf = await getLocalFile(worldId, suffix);
    if (!buf) throw new Error(`${worldId}.${suffix}: not on this computer`);
    return buf;
  };
  const readJson = (suffix) =>
    local
      ? getLocal(suffix).then((b) => JSON.parse(new TextDecoder().decode(b)))
      : // no-cache: after a new bake the browser's copy, good for an hour, would hide a tile's new files
        fetch(worldsUrl(`${worldId}.${suffix}`), { cache: 'no-cache' }).then((r) => r.json());
  const meta = await readJson('json');
  const getBuffer = (url) =>
    local
      ? getLocal(url.slice(worldId.length + 1))
      : fetch(url, { cache: 'no-cache' }).then((r) => {
          if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
          return r.arrayBuffer();
        });
  const regionsComing = meta.closeup ? regions.forCloseup(meta) : regions.forTile(meta, worldId);
  const fetches = [
    loadTileRasters(local ? worldId : worldsUrl(worldId), meta, getBuffer),
    readJson('rivers.json'),
    readJson('lakes.json'),
  ];
  if (meta.hasRock) {
    fetches.push(fetch(worldsUrl(`${worldId}.rock.u8`), { cache: 'no-cache' }).then((r) => (r.ok ? r.arrayBuffer() : null)));
  }
  const [{ heights, masks, climate, ice }, splines, lakes, rockBuf] = await Promise.all(fetches);
  return { meta, heights, masks, climate, ice: tileIce(meta, ice), look: tileLook(meta, climate, await inTime(regionsComing)), splines, lakes, rockBuf };
}

/** The rock raster that came with a world's files, if it is the right size. */
function rockOf(meta, rockBuf) {
  const rockN = meta.climateSize || meta.size;
  return rockBuf && rockBuf.byteLength === rockN * rockN * 4 ? new Uint8Array(rockBuf) : null;
}

/** Put a fetched world on screen, from scratch: its scene, its place in the page, its stream. */
function installWorld(worldId, data) {
  const { meta, heights, masks, climate, ice, look, splines, lakes, rockBuf } = data;
  disposeWorldScene();

  const rockN = meta.climateSize || meta.size;
  const rock = rockOf(meta, rockBuf);
  world = { meta, heights, masks, climate, rock, ice, look, splines, lakes };

  const { size, worldSpan, maxElev } = meta;
  const climateSize = meta.climateSize || size;
  const lakeGridSize = meta.lakeGridSize || size;

  // Float32 height texture at full 1K/2K/4K resolution (clipmap samples this for native detail!)
  const hasFloatLinear = renderer.extensions.has('OES_texture_float_linear');
  heightFloatTex = new THREE.DataTexture(heights, size, size, THREE.RedFormat, THREE.FloatType);
  heightFloatTex.flipY = true;
  heightFloatTex.minFilter = hasFloatLinear ? THREE.LinearFilter : THREE.NearestFilter;
  heightFloatTex.magFilter = hasFloatLinear ? THREE.LinearFilter : THREE.NearestFilter;
  heightFloatTex.needsUpdate = true;

  // Masks texture: R=riverWet, G=lake, B=curvatureAO, A=moisture
  maskTex = new THREE.DataTexture(masks, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  maskTex.flipY = true;
  maskTex.minFilter = THREE.LinearFilter;
  maskTex.magFilter = THREE.LinearFilter;
  maskTex.needsUpdate = true;

  // Climate texture (may be compact 512x512 even on 2K/4K worlds)
  if (climate) {
    climateTex = new THREE.DataTexture(climate, climateSize, climateSize, THREE.RGBAFormat, THREE.UnsignedByteType);
  } else {
    climateTex = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  }
  climateTex.flipY = true;
  climateTex.minFilter = THREE.LinearFilter;
  climateTex.magFilter = THREE.LinearFilter;
  climateTex.needsUpdate = true;

  // 1. GPU Geometry Clipmap — native 1.17–4.69 m triangles around the walker, coarse on the horizon
  const geo = buildTerrainClipmapGeometry(worldSpan, size, size >= 2048 ? 160 : 128);
  terrainMat = createTerrainMaterial(
    maskTex,
    heightFloatTex,
    worldSpan,
    maxElev,
    size,
    climateTex,
    Boolean(meta.hasClimate),
    meta.tempRange || [-12.0, 28.0],
    meta.precipRange || [0.0, 1200.0]
  );
  if (rock) {
    rockTex = makeAtlasTexture(rock, rockN, THREE.RGBAFormat, THREE.UnsignedByteType, true);
    terrainMat.uniforms.uRock.value = rockTex;
    terrainMat.uniforms.uHasRock.value = 1;
  }
  iceTex = makeIceTexture(ice);
  terrainMat.uniforms.uIceLayer.value = iceTex ?? oneCellIceTexture(ice.data[0]);
  lookTex = makeLookTexture(look);
  setLook(terrainMat.uniforms, lookTex ?? oneCellLookTexture(look.data[0]));
  if (canHaveFronts(meta)) {
    terrainMat.defines.ICE_FRONT = 1;
    warmUpFarGround();
  }
  setSimpleGround(terrainMat, state.simple);
  terrainMat.uniforms.uVScale.value = state.vScale;
  terrainMat.uniforms.uFocusPos.value.set(0, 0, 0);
  terrainMesh = new THREE.Mesh(geo, terrainMat);
  // Clipmap displacement is done in the vertex shader via uVScale — do NOT scale the mesh Y
  terrainMesh.scale.set(1, 1, 1);
  terrainMesh.frustumCulled = false;
  scene.add(terrainMesh);
  syncFogDensity();

  // 2. Ocean Water Plane
  const waterGeo = new THREE.PlaneGeometry(worldSpan * 1.6, worldSpan * 1.6, 128, 128);
  waterGeo.rotateX(-Math.PI / 2);
  waterMat = createWaterMaterial(heightFloatTex, maskTex, worldSpan, size, canHaveFronts(meta) ? seaIceScenery.uniforms : null);
  showSurf(heights, masks, size, 1);
  if (canHaveFronts(meta)) waterMat.defines.ICE_FRONT = 1;
  waterMat.uniforms.uVScale.value = state.vScale;
  waterMat.uniforms.uLandCut.value = view.overhead ? 1 : 0;
  waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.y = 0.0;
  scene.add(waterMesh);

  // 3. Real 3D Flowing River Ribbons & Flat-Surfaced Alpine/Valley Lakes
  // Sample full-resolution heightfield (not a downsampled mesh) so ribbons hug 2K/4K riverbeds
  const sampleRenderedMeshHeight = (wx, wz) => sampleBed(wx, wz) / Math.max(state.vScale, 1e-6);
  riverObj = buildRiverSystem(splines, sampleRenderedMeshHeight, notSea);
  riverObj.mesh.scale.y = state.vScale;
  scene.add(riverObj.mesh);

  if (lakes.length > 0) {
    lakeObj = buildLakeSystem(lakes, lakeGridSize, worldSpan, heightFloatTex, maskTex);
    lakeObj.mesh.scale.y = state.vScale;
    lakeObj.material.uniforms.uVScale.value = state.vScale;
    scene.add(lakeObj.mesh);
  }
  const snowShiftC = meta.closeup ? 4.5 : 0.0;
  terrainMat.uniforms.uSnowShiftC.value = snowShiftC;
  const earthIce = meta.earth || meta.closeup ? 1 : 0;
  terrainMat.uniforms.uEarthIce.value = earthIce;
  terrainMat.uniforms.uRedRock.value = meta.closeup?.redRock ?? 0.0;
  syncFogDensity();

  // 4. GPU-Instanced 48,000-Blade Wind-Swaying 3D Grass Ring (follows the same climate as the ground)
  grassObj = createGrassField(heightFloatTex, maskTex, worldSpan, maxElev, 48000, 120.0, {
    tex: climateTex,
    has: Boolean(meta.hasClimate),
    tempRange: meta.tempRange || [-12.0, 28.0],
    precipRange: meta.precipRange || [0.0, 1200.0],
  });
  grassObj.material.uniforms.uVScale.value = state.vScale;
  grassObj.material.uniforms.uSnowShiftC.value = snowShiftC;
  grassObj.material.uniforms.uEarthIce.value = earthIce;
  if (rockTex) grassObj.material.uniforms.uRock.value = rockTex;
  grassObj.material.uniforms.uIceLayer.value = terrainMat.uniforms.uIceLayer.value;
  setLook(grassObj.material.uniforms, terrainMat.uniforms.uLook.value);
  scene.add(grassObj.mesh);

  // 5. Multi-Tier Conifers, Broadleaf Valley Trees & Craggy Cliff/River Boulders
  propsGroup = buildWorldProps(world, state.vScale);
  sizeNewProps(propsGroup);
  scene.add(propsGroup);
  refreshVolcanoFx();

  updateSun();
  applyStyle(state.styleMode);
  // Before the tiles start: they are asked for round where this puts the explorer
  host.onWorld(worldId, data, null);

  // Planet-synthesized worlds grow: stream the tiles around the player from the Stage 2 server.
  // (Demo worlds and drill-down children are not part of a planet chart; start() ignores them.)
  if (!tileStream) {
    tileStream = createTileStreamController({
      regions,
      // A generated planet's neighbours come from the server (/api/tiles/stream); Earth's are static files
      serverTiles: () => sources.serverTiles(),
      onChange: () => {
        atlasDirty = true;
      },
      // What the tiles gather around. On Earth, in the isometric view, that is the middle of
      // the view: panning the map loads the map. (The pin stays put, so following it left
      // the view to run off the loaded tiles.) Tiles of a generated planet are synthesized on
      // demand, half a minute each: those still follow the pin, or a glance around the map
      // would queue up minutes of work.
      getPlayerPos: () =>
        view.overhead && world?.meta?.earth ? { x: view.focusX, z: view.focusZ } : { x: view.standX, z: view.standZ },
    });
  }
  homeMeanClimate = meanClimateOf(climate);
  tileStream.start(meta, { heights, masks, climate, rock, ice, look, rivers: splines, lakes });
  if (seaIceFile === 'failed') seaIceFile = 'none';
  askForSeaIce(meta, 0, 0); // while the world still loads
  syncPoleMarker(meta);
}

/**
 * Where there can be ice fronts the ground's shader is not quite the far tiles' (ICE_FRONT). Have
 * the driver compile theirs while the world opens, not in the frame that the first of them comes.
 */
function warmUpFarGround() {
  farWarmMat = createTerrainMaterial(null, null, 1, 1, 1);
  setSimpleGround(farWarmMat, state.simple);
  renderer.compile(new THREE.Mesh(new THREE.BufferGeometry(), farWarmMat), camera, scene);
}

// ---------- The flags at the poles ----------
let poleMarker = null;
let poleMarkerAt = null;

/** (Re)place the pole's flag for a home tile: whenever the world, the home tile or the sea ice changes. */
function syncPoleMarker(meta) {
  const place = poleMarkerPlacement(meta);
  const pole = meta?.earth?.polar;
  // Too far off to know: as it was
  const known = place !== null && groundKnown(place.x, place.z);
  const onIce = known ? seaIceUnder(place.x, place.z) : poleMarker?.userData.pole === pole && Boolean(poleMarker?.userData.onIce);
  const at = poleMarkerPlacement(meta, { ice: onIce });
  if (poleMarker && (!at || poleMarker.userData.pole !== pole || poleMarker.userData.onIce !== onIce)) {
    scene.remove(poleMarker);
    disposePoleMarker(poleMarker);
    poleMarker = null;
  }
  poleMarkerAt = at;
  if (!at) return;
  if (!poleMarker) {
    poleMarker = createPoleMarker(pole, { onIce });
    poleMarker.userData.pole = pole;
    poleMarker.userData.onIce = onIce;
    scene.add(poleMarker);
  }
  poleMarker.position.x = at.x;
  poleMarker.position.z = at.z;
}

function updatePoleMarker(t) {
  if (!poleMarker || !poleMarkerAt) return;
  // The sea there is world height 0; the ground, or the ice, comes from whichever tiles are loaded
  const y = poleMarkerAt.onWater ? 0 : Math.max(sampleHeight(poleMarkerAt.x, poleMarkerAt.z), 0);
  poleMarker.userData.update(t, y);
}

/** The page's account of a world: its subtitle, the world list, the side panels. */
function syncWorldPanels(worldId, meta, splines, lakes) {
  subtitleBase = `${worldSubtitle(meta)} · ${lakes.length} lakes, ${splines.length} rivers`;
  document.getElementById('world-subtitle').textContent = subtitleBase;
  const sel = document.getElementById('world-select');
  if (sel) {
    // A map the switch moved to was never in the list (Earth tiles are listed as opened)
    if (meta.earth && ![...sel.options].some((o) => o.value === worldId)) sel.add(new Option(worldTitle(meta), worldId));
    sel.value = worldId;
  }
  syncWorldCacheActions();
  syncCloseupSection();
  syncGeoPanel();
  syncNamesSection();
}

host.say = showToast;
host.onBusy = (busy) => {
  if (busy) vehicles.release();
  document.getElementById('loading').classList.toggle('hidden', !busy);
};
/** Give a world its place in the page. One opened from scratch also puts the explorer at its plains. */
host.onWorld = (worldId, data, swapped) => {
  const { meta, splines, lakes } = data;
  syncWorldPanels(worldId, meta, splines, lakes);
  showSunHeight();
  if (!swapped) {
    showStyle();
    teleportTo('plains');
    // Scale default Diorama framing cleanly to worldSpan (4.8km vs 1.2km drilled sub-regions!)
    camRig.dioramaDist = THREE.MathUtils.clamp(meta.worldSpan * 0.45, 420, 2200);
  }
  syncWorldLinks(worldId, meta);
  if (swapped) linkToPlace(swapped.baked);
};

/** The average climate of a home tile, for tiles that carry none. */
function meanClimateOf(climate) {
  if (!climate) return [128, 128, 128];
  const sum = [0, 0, 0];
  const n = climate.length / 4;
  for (let i = 0; i < climate.length; i += 4) {
    sum[0] += climate[i];
    sum[1] += climate[i + 1];
    sum[2] += climate[i + 2];
  }
  return sum.map((v) => Math.round(v / n));
}

/** The URL, the links out of the world and its overlays. */
function syncWorldLinks(worldId, meta) {
  const { size, worldSpan } = meta;
  // Sync URL query so refreshing stays on this exact world
  const curUrl = new URL(window.location.href);
  curUrl.searchParams.set('world', worldId);
  window.history.replaceState(null, '', `${curUrl.pathname}?${curUrl.searchParams.toString()}`);

  // Update resolution badge & drill-down UI state
  const pixelM = worldSpan / size;
  const resBadge = document.getElementById('drill-res-badge');
  if (resBadge) resBadge.textContent = `${pixelM.toFixed(1)}m/px`;
  const drillResBox = document.getElementById('drill-result');
  if (drillResBox) drillResBox.style.display = 'none';
  const drillProg = document.getElementById('drill-progress-wrap');
  if (drillProg) drillProg.style.display = 'none';

  // Breadcrumbs: Planet origin + Parent world (if drilled down!)
  const planetLink = document.getElementById('link-planet');
  if (planetLink) {
    planetLink.onclick = null;
    if (meta.earth) {
      // Earth was picked from the globe page's map, so that is where "back" goes; the link is
      // filled in when clicked, with wherever the explorer has walked to since, or the middle of
      // the isometric view, which the pin does not follow
      planetLink.href = '/planet.html?earth=1';
      planetLink.textContent = appMode.has('planets') ? '← Earth Map' : '← Earth';
      planetLink.onclick = () => {
        const map = state.camMode === 'diorama';
        const { lat, lon } = map ? explorerLatLon(camRig.dioramaCenter.x, camRig.dioramaCenter.z) : explorerLatLon();
        planetLink.href = globeUrl({ lat, lon, home: world.meta.id, iso: map ? { dist: camRig.dioramaDist } : null });
      };
    } else if (meta.closeup) {
      // A close-up of a place on Earth: back to the Earth map, pinned there
      planetLink.href = `/planet.html?earth=${meta.closeup.latDeg.toFixed(4)},${meta.closeup.lonDeg.toFixed(4)}`;
      planetLink.textContent = appMode.has('planets') ? '← Earth Map' : '← Earth';
    } else if (meta.planetOrigin) {
      const { seed, archetype, geoTimeMyr } = meta.planetOrigin;
      // Back to the same moment of the planet's history this world was cut from
      const time = Number(geoTimeMyr) ? `&time=${encodeURIComponent(Math.round(geoTimeMyr))}` : '';
      planetLink.href = `/planet.html?seed=${encodeURIComponent(seed)}&archetype=${encodeURIComponent(archetype || 'earth')}${time}`;
      planetLink.textContent = `← Planet #${seed}`;
    } else {
      planetLink.href = '/planet.html';
      planetLink.textContent = appMode.has('planets') ? 'Spherical Planet Mode →' : '← Earth';
    }
  }
  const parentLink = document.getElementById('link-parent');
  if (parentLink) {
    if (meta.drillOrigin?.parentWorldId) {
      parentLink.href = `/index.html?world=${encodeURIComponent(meta.drillOrigin.parentWorldId)}`;
      parentLink.textContent = `↑ Back to Parent`;
      parentLink.title = meta.drillOrigin.parentTitle || meta.drillOrigin.parentWorldId;
      parentLink.style.display = 'inline-block';
    } else {
      parentLink.style.display = 'none';
    }
  }

  rebuildDrillChildrenOverlay();
  rebuildDrillBoxOverlay();
  rebuildCloseupBox();
}

/** After a map switch a page reload opens the place itself: the tile underfoot if it is baked (the home
 *  may be many tiles away, and a reload only finds `at` inside the tile it opens). */
function linkToPlace(baked) {
  const url = new URL(window.location.href);
  const at = explorerLatLon();
  const under = earthTileFor(at.lat, at.lon);
  if (baked.has(`${under.i},${under.j}`)) url.searchParams.set('world', under.id);
  url.searchParams.set('at', `${at.lat.toFixed(5)},${at.lon.toFixed(5)}`);
  window.history.replaceState(null, '', `${url.pathname}?${url.searchParams.toString()}`);
}

// ---------- The automatic switch between the Mercator map and a polar map ----------
let mapSwitchBusy = false;
let mapSwitchRetryAt = 0;
/** What the switch reads from the manifest (switchManifestOf): Mercator's baked tiles, as a
 *  switch down from a polar map needs a baked home, and the polar maps there are to switch to.
 *  Null until it has loaded; no switch runs before then. */
let switchManifest = null;
let switchManifestLoading = null; // the promise of it, while it loads

/** switchManifest, loaded if it is not here yet. Rejects if it cannot be; a later call tries again. */
function loadSwitchManifest() {
  if (switchManifest) return Promise.resolve(switchManifest);
  switchManifestLoading ??= fetch(worldsUrl('earth_manifest.json'), { cache: 'no-store' })
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((m) => (switchManifest = switchManifestOf(m)))
    .finally(() => {
      switchManifestLoading = null;
    });
  return switchManifestLoading;
}

/** What the switch follows: the explorer, or in the isometric view the middle of the view. */
function switchFocus() {
  return { x: view.focusX, z: view.focusZ };
}

/** Each frame: past the switch latitude, preload the other map around the explorer and swap. */
function checkMapSwitch() {
  if (mapSwitchBusy || !world?.meta?.earth || !atlas || performance.now() < mapSwitchRetryAt) return;
  if (!switchManifest) {
    if (switchManifestLoading) return;
    loadSwitchManifest().catch((err) => {
      // Offline, or a 404 page: try again in a while, not every frame
      console.warn('[map-switch] no manifest, trying again shortly:', err.message);
      mapSwitchRetryAt = performance.now() + 5000;
    });
    return;
  }
  const f = switchFocus();
  const target = switchTarget(world.meta, f.x, f.z, 0, switchManifest);
  if (!target) return;
  mapSwitchBusy = true;
  switchMap(target)
    .catch((err) => {
      console.warn('[map-switch] failed, trying again shortly:', err.message);
      mapSwitchRetryAt = performance.now() + 5000;
    })
    .finally(() => {
      mapSwitchBusy = false;
    });
}

/** What swapWorld needs, made off the frame it runs on: the tiles around (x, z) of a home
 *  tile's map, and their stitched atlas, its ice raised. */
async function prepareSwap(data, rock, { x, z }) {
  const { heights, masks, climate, ice, look } = data;
  const home = { heights, masks, climate, rock, ice, look, rivers: data.splines, lakes: data.lakes };
  const staged = await tileStream.prepare(data.meta, home, { x, z });
  await nextTask();
  const meanClimate = meanClimateOf(climate);
  const win = { ...staged.win, worldSpan: data.meta.worldSpan, fallbackClimate: meanClimate };
  let stitched = stitchAtlas(win);
  if (stitched.meta.hasIce && terrainMat) iceScenery.warmUp(terrainMat, renderer, camera);
  // A client of its own: the map still on screen may restitch meanwhile, and would overtake this
  const iceFronts = newIceFrontClient();
  let relift = false;
  let timer = 0;
  try {
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, PLAIN_AFTER_MS, null);
    });
    stitched = await Promise.race([iceFronts.run(win, stitched), late]);
  } finally {
    clearTimeout(timer);
    iceFronts.cancel(); // stops its worker
  }
  if (!stitched) {
    // Go there on plain ground, and have the ice raised after
    relift = true;
    stitched = stitchAtlas(win);
    stitched.front = null;
    stitched.plain = true;
  }
  await nextTask();
  return { rock, home, staged, win, stitched, relift, meanClimate };
}

/** On the world just opened, start at a place outside its home tile: open sea has no files of
 *  its own, so it is opened from a baked tile (mapSwitch.startTileFor). */
async function startAwayFromHome({ x, z }) {
  const data = world;
  const swap = await prepareSwap(data, data.rock, { x, z });
  if (world !== data) return; // another world was opened meanwhile
  swapWorld(data.meta.id, data, {
    ...swap,
    place: () => {
      host.onStartAt(x, z);
      return 0;
    },
  });
  host.onArrive(x, z); // now that its ground is there: the height to stand or float at
}
host.onStartAt = (x, z) => {
  player.pos.x = x;
  player.pos.z = z;
  camRig.dioramaCenter.x = x;
  camRig.dioramaCenter.z = z;
  writeView();
};
host.onArrive = relocateExplorerTo;

/**
 * Get everything ready off the frame the switch happens on: the new home tile, the tiles
 * around the explorer on the new map, and the stitched atlas. Then swap.
 */
async function switchMap(target) {
  const fromMeta = world.meta;
  const t0 = performance.now();
  const data = await fetchWorldData(target.worldId);
  const swap = await prepareSwap(data, rockOf(data.meta, data.rockBuf), target);
  // Another world was opened meanwhile, or the explorer turned back short of the line
  if (world?.meta !== fromMeta || !atlas) return;
  const f = switchFocus();
  if (!switchTarget(fromMeta, f.x, f.z, 0, switchManifest)) return;
  const t1 = performance.now();
  swapWorld(target.worldId, data, { ...swap, place: () => host.onMapSwitch(fromMeta, data.meta) });
  console.info(
    `[map-switch] ${fromMeta.id} -> ${target.worldId}: ready in ${(t1 - t0).toFixed(0)} ms, swapped in ${(performance.now() - t1).toFixed(0)} ms`
  );
}

/**
 * The switch itself, in one frame and without the loading screen: the scene stays (ground,
 * sea, grass and their textures are refilled in place from the prepared atlas, as when the
 * stream recentres), the explorer and vehicle move into the new map's coordinates, and the
 * far tiles are rebuilt a few a frame, nearest first.
 */
function swapWorld(worldId, data, swap) {
  const { meta, heights, masks, climate, ice, look, splines, lakes } = data;
  world = { meta, heights, masks, climate, rock: swap.rock, ice, look, splines, lakes };
  closeTrees.clear(); // their places are the old map's
  // The home tile's figures that the ground and grass were made with
  terrainMat.uniforms.uMaxElev.value = meta.maxElev;
  if (grassObj) grassObj.material.uniforms.uMaxElev.value = meta.maxElev;
  const turn = swap.place();
  // The sun is fixed in world axes: turn it with the explorer, or the light and shadows would
  // swing by the longitude at every switch (rebuildChart below sets it on the new far tiles)
  if (turn) {
    state.sunAzimDeg = carryAzimuth(state.sunAzimDeg, turn);
    updateSun();
  }
  host.onWorld(worldId, data, { baked: swap.staged.earth.have });
  homeMeanClimate = swap.meanClimate;
  chartReady = null;
  chartIceFronts.cancel(); // what it is raising is the old map
  bergs.clear(); // and so are the places of the calved bergs, and of what is breaking off
  calving.clear();
  atlasDirty = swap.relift; // before start, which may have a change to tell of at once
  chartRetryAt = 0;
  tileStream.start(meta, swap.home, swap.staged);
  rebuildChart(swap.stitched, swap.win, { farLimit: FAR_TILES_PER_FRAME, newMap: true });
}

/**
 * Move the explorer, camera and vehicle to the same places and true headings on the new map.
 * @returns {number} the turn (radians) the switch focus was carried by, 0 if none
 */
function carryExplorer(fromMeta, toMeta) {
  const carry = (p) => carryAcross(fromMeta, p.x, p.z, 0, toMeta);
  const c = carry(camRig.dioramaCenter);
  if (c) {
    camRig.dioramaCenter.x = c.x;
    camRig.dioramaCenter.z = c.z;
    camRig.dioramaYaw += c.turn;
  }
  // In the isometric view the pin may have been left on the other hemisphere: it comes along
  const p = carry(player.pos) || (c && { ...c });
  if (p) {
    player.pos.x = p.x;
    player.pos.z = p.z;
    player.yaw += p.turn;
    player.carryHeading += p.turn;
    camRig.yaw += p.turn;
    explorer.position.copy(player.pos);
  }
  const v = vehicles.state;
  if (v) {
    const q = carry(v);
    if (q) vehicles.moveTo(q.x, q.z, q.turn);
    else vehicles.release();
  }
  writeView();
  // The turn where the switch was decided: the view's middle in the isometric view
  const focus = state.camMode === 'diorama' ? c : p;
  return (focus || p || c)?.turn ?? 0;
}
host.onMapSwitch = carryExplorer;

// ---------- Teleport & Modes ----------
function teleportTo(landmarkKey) {
  vehicles.release();
  if (!world) return;
  closeTrees.clear();
  const pt = world.meta.landmarks[landmarkKey] || [0.5, 0.5];
  const rawX = (pt[0] - 0.5) * world.meta.worldSpan;
  const rawZ = (pt[1] - 0.5) * world.meta.worldSpan;
  const { x, z } = clampToWalkable(rawX, rawZ);
  const y = Math.max(sampleHeight(x, z), 0.5);
  player.pos.set(x, y, z);
  player.velY = 0;
  player.grounded = true;
  explorer.position.copy(player.pos);
  camRig.dioramaCenter.set(x, getDioramaPlaneY(), z);
  writeView();
  pinDropFlash = 1.0;
  rebuildDrillBoxOverlay();
  rebuildCloseupBox();

  // Frame toward highest mountain peak for dramatic horizon
  const peak = world.meta.landmarks.peak || [0.5, 0.5];
  const px = (peak[0] - 0.5) * world.meta.worldSpan;
  const pz = (peak[1] - 0.5) * world.meta.worldSpan;
  if (landmarkKey !== 'peak') {
    const dx = px - x;
    const dz = pz - z;
    camRig.yaw = Math.atan2(dx, dz) + Math.PI;
    player.yaw = Math.atan2(dx, dz);
  }
}

function fogDensityFor(overhead) {
  const span = world?.meta?.worldSpan || 2400;
  const spanFactor = Math.min(2400 / Math.max(span, 2400), 1.0);
  const baseFog = 0.00044 * (0.62 + 0.38 * spanFactor);
  return overhead ? baseFog * 0.24 : baseFog;
}

function syncFogDensity() {
  setFogDensity(fogDensityFor(view.overhead));
}

function setFogDensity(fogVal) {
  if (terrainMat) terrainMat.uniforms.uFogDensity.value = fogVal;
  for (const m of farMats()) m.uniforms.uFogDensity.value = fogVal;
  if (waterMat) waterMat.uniforms.uFogDensity.value = fogVal;
  iceScenery.setLook({ fogDensity: fogVal });
  seaIceScenery.setLook({ fogDensity: fogVal });
  for (const r of allRivers()) r.material.uniforms.uFogDensity.value = fogVal;
  for (const l of allLakes()) l.material.uniforms.uFogDensity.value = fogVal;
}

function setAutoWalk(on) {
  if (on && state.camMode === 'diorama') {
    showToast('Auto-walk works in the 1st and 3rd person views');
    return;
  }
  if (state.autoWalk === on) return;
  state.autoWalk = on;
  showToast(on ? 'Auto-walk on: ` or S stops' : 'Auto-walk off');
}

function setCameraMode(mode) {
  // The heading carries over both ways, so the compass does not jump between views
  if (state.camMode === 'diorama' && mode !== 'diorama') {
    camRig.yaw = camRig.dioramaYaw;
    player.yaw = camRig.dioramaYaw + Math.PI;
  } else if (state.camMode !== 'diorama' && mode === 'diorama') {
    camRig.dioramaYaw = camRig.yaw;
    setAutoWalk(false);
    vehicles.settle();
  }
  // A rider stays aboard while looking at the map: the vehicle waits where it is, and coming
  // back carries on from there. Moving the pin leaves it behind (relocateExplorerTo).
  const aboard = vehicles.riding;
  state.camMode = mode;
  writeView();
  if (waterMat) waterMat.uniforms.uLandCut.value = mode === 'diorama' ? 1 : 0;
  iceScenery.setLook({ landCut: mode === 'diorama' ? 1 : 0 });
  if (mode !== 'diorama') setCameraNear(CAMERA_NEAR);
  document.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('active', b.dataset.cam === mode));

  // Back from a map panned far from the pin: the tiles around the pin are no longer loaded, so
  // land where the map was looking instead
  if (mode !== 'diorama' && world?.meta?.earth && atlas && !aboard && !canWalk(player.pos.x, player.pos.z)) {
    if (canWalk(camRig.dioramaCenter.x, camRig.dioramaCenter.z)) relocateExplorerTo(camRig.dioramaCenter.x, camRig.dioramaCenter.z);
  }
  // Diorama pin can sit on the visual rim; snap inward before walking so the AABB clamp isn't an "invisible wall"
  if (mode !== 'diorama' && world && !aboard) {
    const { x, z } = clampToWalkable(player.pos.x, player.pos.z);
    player.pos.x = x;
    player.pos.z = z;
    player.pos.y = standHeight(x, z);
  }

  if (mode === 'diorama') {
    camera.fov = 24;
    camRig.dioramaCenter.set(player.pos.x, getDioramaPlaneY(), player.pos.z);
    explorer.visible = true;
    explorer.scale.setScalar(2.4);
    explorerPin.visible = true;
  } else if (mode === 'first') {
    camera.fov = 66;
    camRig.pitch = -0.05;
    explorer.visible = false;
    explorerPin.visible = false;
    cursorReticle.visible = false;
  } else {
    camera.fov = 56;
    camRig.pitch = 0.09;
    explorer.visible = true;
    explorer.scale.setScalar(1.0);
    explorerPin.visible = false;
    cursorReticle.visible = false;
  }
  camera.updateProjectionMatrix();
  writeView();
  syncFogDensity();
  if (grassObj) grassObj.mesh.visible = state.styleMode === 0 && mode !== 'diorama';
  if (drillChildrenGroup) drillChildrenGroup.visible = mode === 'diorama';
  rebuildDrillBoxOverlay();
  rebuildCloseupBox();
  updatePropsTransformAll();
  syncMinimapUi();
}

function setStyleMode(styleIdx) {
  state.styleMode = styleIdx;
  applyStyle(styleIdx);
  showStyle();
}

/** The button of the style that is on. */
function showStyle() {
  document.querySelectorAll('[data-style]').forEach((b) => b.classList.toggle('active', Number(b.dataset.style) === state.styleMode));
}

/** Draw everything there is in a style. */
function applyStyle(styleIdx) {
  if (terrainMat) terrainMat.uniforms.uStyleMode.value = styleIdx;
  for (const m of farMats()) m.uniforms.uStyleMode.value = styleIdx;
  if (waterMat) waterMat.uniforms.uStyleMode.value = styleIdx;
  iceScenery.setLook({ styleMode: styleIdx });
  seaIceScenery.setLook({ style: styleIdx });
  for (const r of allRivers()) {
    r.material.uniforms.uStyleMode.value = styleIdx;
    r.mesh.visible = styleIdx !== 2;
  }
  for (const l of allLakes()) {
    l.material.uniforms.uStyleMode.value = styleIdx;
    l.mesh.visible = styleIdx !== 2;
  }
  if (grassObj) grassObj.mesh.visible = styleIdx === 0 && !view.overhead;
  for (const g of allProps()) g.visible = styleIdx !== 2;
}

// ---------- Full or simple ground (groundDetail.js) ----------
function showDetail() {
  renderer.setPixelRatio(pixelRatioFor(detail.simple, window.devicePixelRatio));
  sunLight.castShadow = !detail.simple;
  for (const m of [terrainMat, farWarmMat, ...farMats()]) if (m) setSimpleGround(m, detail.simple);
  iceScenery.matchGround();
  document.querySelectorAll('[data-detail]').forEach((b) => b.classList.toggle('active', (b.dataset.detail === 'simple') === detail.simple));
}

/** `kept` is what to remember: the visitor's choice, or 'slow'. */
function setDetail(kept) {
  detail = { simple: kept !== 'full', watch: false };
  state.simple = detail.simple;
  saveDetail(kept);
  showDetail();
}

const slowWatch = createSlowWatch();
document.addEventListener('visibilitychange', slowWatch.reset);

/** Each frame: a phone too slow for the full ground gets the simple one. */
function watchSpeed(now) {
  if (!detail.watch || !world || !slowWatch.frame(now)) return;
  setDetail('slow');
  showToast('Simple ground is on, for speed. To change it: menu, More, Ground Detail', 6000);
}

/** The sun's height beside its slider. */
function showSunHeight() {
  document.getElementById('sun-val').textContent = `${Math.round(state.sunElevDeg)}°`;
}

function updateSun() {
  const elev = THREE.MathUtils.degToRad(state.sunElevDeg);
  const azim = THREE.MathUtils.degToRad(state.sunAzimDeg);
  const dir = new THREE.Vector3(
    Math.cos(elev) * Math.sin(azim),
    Math.sin(elev),
    Math.cos(elev) * Math.cos(azim)
  ).normalize();

  sunLight.userData.dir = dir;

  // Golden Hour -> Crisp Alpine Noon palette
  const t = THREE.MathUtils.smoothstep(state.sunElevDeg, 10, 46);
  const zenith = new THREE.Color('#234c88').lerp(new THREE.Color('#2872cc'), t);
  const horizon = new THREE.Color('#f2bc8a').lerp(new THREE.Color('#b6dcf5'), t);
  const fogCol = new THREE.Color('#e2bea0').lerp(new THREE.Color('#a8d0ea'), t);
  const mistCol = new THREE.Color('#f0d4ba').lerp(new THREE.Color('#d4e6f2'), t);

  sunLight.color.set('#ffbc80').lerp(new THREE.Color('#fff5e2'), t);

  skyDome.material.uniforms.uSunDir.value.copy(dir);
  skyDome.material.uniforms.uZenith.value.copy(zenith);
  skyDome.material.uniforms.uHorizon.value.copy(horizon);

  for (const m of terrainMat ? [terrainMat, ...farMats()] : []) {
    m.uniforms.uSunDir.value.copy(dir);
    m.uniforms.uFogColor.value.copy(fogCol);
    m.uniforms.uMistColor.value.copy(mistCol);
  }
  if (waterMat) {
    waterMat.uniforms.uSunDir.value.copy(dir);
    waterMat.uniforms.uFogColor.value.copy(fogCol);
  }
  iceScenery.setLook({ sunDir: dir, fogColor: fogCol, mistColor: mistCol });
  seaIceScenery.setLook({ sun: dir, fogColor: fogCol });
  for (const o of [...allRivers(), ...allLakes()]) {
    o.material.uniforms.uSunDir.value.copy(dir);
    o.material.uniforms.uFogColor.value.copy(fogCol);
  }
  if (grassObj) {
    grassObj.material.uniforms.uSunDir.value.copy(dir);
    grassObj.material.uniforms.uFogColor.value.copy(fogCol);
    grassObj.material.uniforms.uMistColor.value.copy(mistCol);
  }
}

// ---------- UI Wiring ----------
document.querySelectorAll('[data-cam]').forEach((b) =>
  b.addEventListener('click', () => setCameraMode(b.dataset.cam))
);
document.querySelectorAll('[data-style]').forEach((b) =>
  b.addEventListener('click', () => setStyleMode(Number(b.dataset.style)))
);
document.querySelectorAll('[data-detail]').forEach((b) =>
  b.addEventListener('click', () => setDetail(b.dataset.detail))
);
showDetail();
document.querySelectorAll('[data-tp]').forEach((b) =>
  b.addEventListener('click', () => teleportTo(b.dataset.tp))
);
document.querySelectorAll('[data-char]').forEach((b) =>
  b.addEventListener('click', () => setCharacter(Number(b.dataset.char)))
);
document.querySelectorAll('[data-vehicle]').forEach((b) =>
  b.addEventListener('click', () => summonVehicle(b.dataset.vehicle))
);
{
  // The explorer chosen last time
  let saved = null;
  try {
    saved = localStorage.getItem('terragrok.character');
  } catch {
    // private browsing: the first one
  }
  setCharacter(Math.max(0, CHARACTER_PRESETS.findIndex((c) => c.id === saved)));
}
document.getElementById('sun-slider').addEventListener('input', (e) => {
  state.sunElevDeg = Number(e.target.value);
  updateSun();
  showSunHeight();
});
document.getElementById('vscale-slider').addEventListener('input', (e) => {
  state.vScale = Number(e.target.value);
  document.getElementById('vscale-val').textContent = `${state.vScale.toFixed(2)}×`;
  // Clipmap height is displaced in-shader; mesh Y scale stays 1
  if (terrainMat) terrainMat.uniforms.uVScale.value = state.vScale;
  for (const m of farMats()) m.uniforms.uVScale.value = state.vScale;
  if (waterMat) waterMat.uniforms.uVScale.value = state.vScale;
  seaIceScenery.setLook({ vScale: state.vScale });
  iceScenery.setLook({ vScale: state.vScale });
  for (const r of allRivers()) r.mesh.scale.y = state.vScale;
  for (const l of allLakes()) {
    l.mesh.scale.y = state.vScale;
    l.material.uniforms.uVScale.value = state.vScale;
  }
  if (grassObj) grassObj.material.uniforms.uVScale.value = state.vScale;
  if (world) player.pos.y = standHeight(player.pos.x, player.pos.z);
  vehicles.reground();
  updatePropsTransformAll();
  rebuildDrillBoxOverlay();
  rebuildCloseupBox();
  rebuildDrillChildrenOverlay();
});
document.getElementById('world-select').addEventListener('change', (e) => loadWorld(e.target.value));

function syncWorldCacheActions() {
  const wrap = document.getElementById('world-cache-actions');
  const bmBtn = document.getElementById('btn-bookmark-world');
  if (!wrap || !world) return;
  const isSynth = appMode.has('planets') && Boolean(world.meta?.planetOrigin || world.meta?.drillOrigin);
  wrap.style.display = isSynth ? 'flex' : 'none';
  if (bmBtn) {
    bmBtn.textContent = world.meta?.bookmarked ? '★ Bookmarked' : '☆ Bookmark';
  }
}

document.getElementById('btn-bookmark-world')?.addEventListener('click', async () => {
  if (!appMode.has('planets') || !world?.meta?.id) return;
  try {
    const next = !world.meta.bookmarked;
    const resp = await fetch(`/api/worlds/${encodeURIComponent(world.meta.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookmarked: next }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) throw new Error(data.error || 'Bookmark failed');
    world.meta.bookmarked = !!data.world?.bookmarked;
    const catEntry = catalog.find((w) => w.id === world.meta.id);
    if (catEntry) catEntry.bookmarked = world.meta.bookmarked;
    syncWorldCacheActions();
  } catch (err) {
    window.alert(err.message || 'Bookmark failed (is Stage 2 server running?)');
  }
});

document.getElementById('btn-delete-world')?.addEventListener('click', async () => {
  if (!appMode.has('planets') || !world?.meta?.id) return;
  if (!world.meta.planetOrigin && !world.meta.drillOrigin) {
    window.alert('Only synthesized / drilled worlds can be deleted from here.');
    return;
  }
  if (!window.confirm(`Delete "${world.meta.title || world.meta.id}" from disk?`)) return;
  try {
    const resp = await fetch(`/api/worlds/${encodeURIComponent(world.meta.id)}?cascade=1`, { method: 'DELETE' });
    const data = await resp.json();
    if (!resp.ok || !data.ok) throw new Error(data.error || 'Delete failed');
    catalog = catalog.filter((w) => !data.deletedIds.includes(w.id));
    const select = document.getElementById('world-select');
    if (select) {
      select.replaceChildren(...catalog.map((w) => new Option(worldTitle(w), w.id)));
    }
    const nextId = catalog[0]?.id;
    if (nextId) await loadWorld(nextId);
    else window.alert('World deleted. No remaining worlds in catalog.');
  } catch (err) {
    window.alert(err.message || 'Delete failed (is Stage 2 server running?)');
  }
});
document.getElementById('sel-drill-zoom')?.addEventListener('change', (e) => {
  drillState.zoomFactor = Number(e.target.value) || 4;
  rebuildDrillBoxOverlay();
  rebuildCloseupBox();
});
document.getElementById('btn-drill-aim')?.addEventListener('click', () => {
  drillState.aiming = !drillState.aiming;
  document.getElementById('btn-drill-aim')?.classList.toggle('active', drillState.aiming);
  if (drillState.aiming) {
    if (state.camMode !== 'diorama') setCameraMode('diorama');
    if (world) {
      camRig.dioramaCenter.set(player.pos.x, getDioramaPlaneY(), player.pos.z);
      camRig.dioramaDist = Math.max(camRig.dioramaDist, Math.min(world.meta.worldSpan * 0.55, 2400));
      writeView();
    }
  }
  rebuildDrillBoxOverlay();
  rebuildCloseupBox();
});
document.getElementById('btn-drill-run')?.addEventListener('click', () => {
  runDrillDownAtPin();
});

const CAMERA_NEAR = 0.4;
function setCameraNear(near) {
  if (Math.abs(camera.near - near) < 1e-3) return;
  camera.near = near;
  camera.updateProjectionMatrix();
}

document.getElementById('geo-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('geo-input');
  const place = parseLatLon(input.value);
  if (!place) {
    document.getElementById('geo-status').textContent = 'Type latitude then longitude, like 45.98, 7.66';
    return;
  }
  input.blur();
  goToLatLon(place.lat, place.lon).then(() => {
    if (!document.getElementById('geo-status').textContent) touchControls?.closeSheets();
  });
});
for (const type of ['keydown', 'keyup']) {
  document.getElementById('geo-input')?.addEventListener(type, (e) => e.stopPropagation());
}

document.getElementById('btn-closeup-aim')?.addEventListener('click', () => {
  closeupUi.aiming = aimAfterPress({ aiming: closeupUi.aiming, onMap: state.camMode === 'diorama' });
  if (closeupUi.aiming) {
    if (state.camMode !== 'diorama') setCameraMode('diorama');
    frameCloseupBox();
    showToast(`The box is ${closeupUi.km} km across, around the pin`);
  }
  syncCloseupSection();
});
document.getElementById('closeup-km')?.addEventListener('change', (e) => {
  closeupUi.km = Number(e.target.value) || 45;
  rebuildCloseupBox();
  if (closeupBoxGroup) frameCloseupBox();
});
document.getElementById('btn-closeup-create')?.addEventListener('click', createCloseupAtPin);
// Typing a name must not walk the explorer or switch views
for (const type of ['keydown', 'keyup']) {
  document.getElementById('closeup-name')?.addEventListener(type, (e) => e.stopPropagation());
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------- Main Loop ----------
const clock = new THREE.Clock();
const elActivity = document.getElementById('stat-activity');
const elElev = document.getElementById('stat-elev');
const elSlope = document.getElementById('stat-slope');
const elTemp = document.getElementById('stat-temp');
const elZone = document.getElementById('stat-zone');

// Elevation and Temp switch units when clicked; each choice is remembered in this browser
const readoutUnits = {
  elev: loadChoice('terragrok.elevUnits', ['metric', 'imperial']),
  temp: loadChoice('terragrok.tempUnits', ['C', 'F']),
};
function installUnitToggle(id, hint, flip) {
  const el = document.getElementById(id);
  if (!el) return;
  const showHint = () => (el.title = hint());
  showHint();
  el.addEventListener('click', () => {
    flip();
    showHint();
    if (world) updateTelemetry();
    el.blur(); // so Space keeps working as the view's key
  });
}
installUnitToggle(
  'toggle-elev',
  () => (readoutUnits.elev === 'imperial' ? 'Click to show metres' : 'Click to show feet'),
  () => {
    readoutUnits.elev = readoutUnits.elev === 'imperial' ? 'metric' : 'imperial';
    saveChoice('terragrok.elevUnits', readoutUnits.elev);
  }
);
installUnitToggle(
  'toggle-temp',
  () => (readoutUnits.temp === 'F' ? 'Click to show Celsius' : 'Click to show Fahrenheit'),
  () => {
    readoutUnits.temp = readoutUnits.temp === 'F' ? 'C' : 'F';
    saveChoice('terragrok.tempUnits', readoutUnits.temp);
  }
);
const elCompassRose = document.getElementById('compass-rose');
const elCompassHeading = document.getElementById('compass-heading');

const calvingView = new THREE.Vector3();
const calvingCtx = { player: { x: 0, z: 0 }, viewX: 0, viewZ: 0, lines: null, active: false, now: 0 };
const calvingLook = { lines: null, near: null, dt: 0 };

/** What breaks off the ice walls, and what it leaves. Only by a front, and none in the isometric view. */
function updateCalving(dt, t) {
  if (!atlas?.front) return;
  const { lines } = atlas.front;
  const ahead = camera.getWorldDirection(calvingView);
  const flat = Math.hypot(ahead.x, ahead.z) || 1;
  calvingCtx.player.x = view.standX;
  calvingCtx.player.z = view.standZ;
  calvingCtx.viewX = ahead.x / flat;
  calvingCtx.viewZ = ahead.z / flat;
  calvingCtx.lines = lines;
  calvingCtx.active = !view.overhead && state.styleMode !== 2;
  calvingCtx.now = t;
  for (const event of calving.step(dt, calvingCtx)) {
    // The pieces are strewn without looking: some would lie on a shore
    if (event.type === 'bergs') bergs.add(event.bergs.filter(({ x, z }) => isOpenSea(x, z)));
  }
  calvingLook.lines = lines;
  calvingLook.near = viewFocus();
  calvingLook.dt = dt;
  iceScenery.setCalving(calving, calvingLook);
}

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const swellAxis = new THREE.Vector3();
const swellTurn = new THREE.Quaternion();

/** Aboard a boat in a calving's swell the camera tilts with it, by half as much, and in first person
 *  rises with it too. Not for those who have asked their system for less motion. */
function swayCamera() {
  if (!vehicles.riding || VEHICLES[vehicles.kind].medium !== 'water' || reducedMotion.matches) return;
  const { y, tiltX, tiltZ } = swellAt(vehicles.state.x, vehicles.state.z);
  if (state.camMode === 'first') camera.position.y += y;
  const tilt = Math.hypot(tiltX, tiltZ);
  if (tilt > 0) camera.quaternion.premultiply(swellTurn.setFromAxisAngle(swellAxis.set(tiltX, 0, tiltZ).divideScalar(tilt), tilt / 2));
}

function updateMovement(dt) {
  if (!world) return;
  const bounds = worldBounds();

  if (vehicles.riding) bergRide.leave();
  else bergRide.carry(player);

  touchControls?.update();
  const { forward: forwardInput, right: rightInput, sprint, jump } = readMove(keys, touchMove, state.autoWalk);

  if (state.camMode === 'diorama') {
    const panSpeed = (sprint ? 260 : 140) * (camRig.dioramaDist / 700);
    const fwd = new THREE.Vector3(-Math.sin(camRig.dioramaYaw), 0, -Math.cos(camRig.dioramaYaw));
    const right = new THREE.Vector3(Math.cos(camRig.dioramaYaw), 0, -Math.sin(camRig.dioramaYaw));
    camRig.dioramaCenter.addScaledVector(fwd, forwardInput * panSpeed * dt);
    camRig.dioramaCenter.addScaledVector(right, rightInput * panSpeed * dt);
    camRig.dioramaCenter.x = THREE.MathUtils.clamp(camRig.dioramaCenter.x, bounds.minX, bounds.maxX);
    camRig.dioramaCenter.z = THREE.MathUtils.clamp(camRig.dioramaCenter.z, bounds.minZ, bounds.maxZ);
    // Keep camera glide strictly on a level aerial plane (zero jumping up/down over ridges!)
    camRig.dioramaCenter.y = getDioramaPlaneY();

    const pitch = THREE.MathUtils.degToRad(ISO_PITCH);
    const hDist = Math.cos(pitch) * camRig.dioramaDist;
    const vDist = Math.sin(pitch) * camRig.dioramaDist;
    const camX = camRig.dioramaCenter.x + Math.sin(camRig.dioramaYaw) * hDist;
    const camZ = camRig.dioramaCenter.z + Math.cos(camRig.dioramaYaw) * hDist;
    // Only prevent camera itself from ever dipping into a tall mountain when zoomed super tight
    const camY = Math.max(camRig.dioramaCenter.y + vDist, sampleHeight(camX, camZ) + 45);
    camera.position.set(camX, camY, camZ);
    camera.lookAt(camRig.dioramaCenter);
    // From this far the depth buffer cannot tell the sea from a bed just under it, and coasts
    // flicker. Nothing is ever close to this camera, so push the near plane out with the zoom.
    setCameraNear(THREE.MathUtils.clamp(camRig.dioramaDist * 0.06, CAMERA_NEAR, 30));

    // Keep explorer & high-contrast map pin synced to player.pos, scaled nicely for current zoom
    const iceAtPlayer = bergRide.on ? bergRide.topAt(player.pos.x, player.pos.z) : null;
    const groundAtPlayer = iceAtPlayer?.y ?? standHeight(player.pos.x, player.pos.z);
    player.pos.y = groundAtPlayer;
    explorer.position.copy(player.pos);
    // Aboard, the rider stays in the seat at life size; on foot the figure is enlarged to be seen
    explorer.scale.setScalar(vehicles.riding ? 1.0 : 2.4);
    explorer.visible = !vehicles.hideRider;
    if (vehicles.riding) vehicles.placeRider(explorer);

    const t = clock.elapsedTime;
    const pinScale = THREE.MathUtils.clamp(camRig.dioramaDist / 420, 0.85, 11.5);
    explorerPin.visible = true;
    explorerPin.position.set(player.pos.x, groundAtPlayer, player.pos.z);
    explorerPin.scale.setScalar(pinScale);

    const pinHead = explorerPin.getObjectByName('pinHead');
    if (pinHead) {
      const dropBounce = pinDropFlash > 0 ? Math.sin(pinDropFlash * Math.PI) * 5.0 : 0;
      pinHead.position.y = 14.2 + Math.sin(t * 3.0) * 0.85 + dropBounce;
      pinHead.rotation.y = camRig.dioramaYaw;
    }
    const pulseRing = explorerPin.getObjectByName('pinPulseRing');
    if (pulseRing) {
      const phase = (t * 0.75) % 1.0;
      const boost = pinDropFlash > 0 ? 1.0 + (1.0 - pinDropFlash) * 2.4 : 1.0 + phase * 1.45;
      pulseRing.scale.setScalar(boost);
      pulseRing.material.opacity = pinDropFlash > 0 ? pinDropFlash * 0.95 : (1.0 - phase) * 0.65;
    }
    if (pinDropFlash > 0) pinDropFlash = Math.max(0, pinDropFlash - dt * 2.4);

    // Update live terrain cursor reticle for 'T' / double-click relocation
    if (pointerNdc.inside && fingers.count === 0) {
      dioramaCursorHit = pickTerrainAtNdc(pointerNdc.x, pointerNdc.y);
    } else {
      dioramaCursorHit = null;
    }
    if (dioramaCursorHit) {
      cursorReticle.visible = true;
      cursorReticle.position.copy(dioramaCursorHit);
      cursorReticle.scale.setScalar(THREE.MathUtils.clamp(camRig.dioramaDist / 480, 0.75, 9.5));
    } else {
      cursorReticle.visible = false;
    }

    player.activity = 'DIORAMA VIEW';
    character.holder.position.y = 0;
    character.setMotion(vehicles.riding ? vehicles.riderMotion : 'idle');
    character.update(dt);
    bergRide.done(player);
    return;
  }

  if (vehicles.riding) updateRiding(dt, forwardInput, rightInput, sprint, jump);
  else {
    vehicles.update(dt, null, clock.elapsedTime);
    updateOnFoot(dt, forwardInput, rightInput, sprint, jump);
    bergRide.done(player);
  }

  if (state.camMode === 'first') {
    const eye = new THREE.Vector3(player.pos.x, player.pos.y + 4.2, player.pos.z);
    const lookDir = new THREE.Vector3(
      -Math.sin(camRig.yaw) * Math.cos(camRig.pitch),
      -Math.sin(camRig.pitch),
      -Math.cos(camRig.yaw) * Math.cos(camRig.pitch)
    ).normalize();
    const aheadH = sampleHeight(eye.x + lookDir.x * 8, eye.z + lookDir.z * 8);
    if (aheadH + 2.0 > eye.y) eye.y = aheadH + 2.0;
    camera.position.copy(eye);
    camera.lookAt(eye.clone().add(lookDir));
  } else {
    const target = new THREE.Vector3(player.pos.x, player.pos.y + 4.2, player.pos.z);
    // a ship needs more room than a person, and by an ice wall the camera comes in front of it
    const dist = clearSight(
      atlas,
      target.x,
      target.y,
      target.z,
      camRig.yaw,
      camRig.pitch,
      Math.max(camRig.dist, vehicles.viewDistance),
      vehicles.cameraFloor,
      state.vScale
    );
    // ...and it goes up, or nearer, where the ground would hide the explorer
    const seenY = player.pos.y + 0.9; // their legs too, with some to spare while the camera moves
    const over = seeOver(sampleHeight, target, seenY, { yaw: camRig.yaw, pitch: camRig.pitch, dist }, vehicles.cameraFloor);
    easeSight(sight, { lift: over.pitch - camRig.pitch, cut: dist - over.dist }, dt);
    const pitch = Math.min(TOP, camRig.pitch + sight.lift); // turned up by hand meanwhile, it would go over the top
    const near = Math.min(dist, Math.max(vehicles.cameraFloor, dist - sight.cut));
    const hDist = Math.cos(pitch) * near;
    const vDist = Math.sin(pitch) * near;
    const camPos = new THREE.Vector3(
      target.x + Math.sin(camRig.yaw) * hDist,
      target.y + vDist,
      target.z + Math.cos(camRig.yaw) * hDist
    );
    const camFloor = Math.max(sampleHeight(camPos.x, camPos.z), bergRide.topAt(camPos.x, camPos.z)?.y ?? -Infinity) + 2.5;
    if (camPos.y < camFloor) camPos.y = camFloor;
    camera.position.copy(camPos);
    camera.lookAt(target);
  }
  swayCamera();
}

const SWIM_ROOM = 1; // units that a swimmer's middle stays off an iceberg

const BERG_SHOVE = 3; // units a second that an iceberg moves a swimmer
const BERG_WALK = 13; // units a second on an iceberg, which is a few steps across
const BERG_RUN = 22;
const BERG_ROOMY = 7; // radius of an iceberg from which one walks at that pace; on a smaller one, slower
const BOARD_REACH = 10; // units from a boat's middle to the side of an iceberg one can step onto

const tooSmall = (berg) => !bergRide.carries(berg);

/** Would a step from the water go into an iceberg too small to climb, or further into one? Not in a
 *  fall from above: one may come down on such a berg, and then swims out. */
function stopsAtBerg(x, z, nx, nz) {
  if ((!player.grounded && !player.waterJump) || wallSideAt(atlas, x, z) === 'ice') return false;
  const depth = bergs.obstacle(nx, nz, SWIM_ROOM, tooSmall);
  return depth > 0 && depth > bergs.obstacle(x, z, SWIM_ROOM, tooSmall);
}

/** An iceberg that drifts against a swimmer moves them along, and waits if it cannot. One that they
 *  are swimming at, to climb it, does not. */
function meetBergs(dt, moving) {
  const { x, z } = player.pos;
  const hit = bergs.touching(x, z, SWIM_ROOM, moving ? tooSmall : undefined);
  if (!hit) return;
  const far = Math.min(hit.depth, BERG_SHOVE * dt);
  const step = footStep(x + hit.nx * far, z + hit.nz * far);
  if (step.x === x && step.z === z) bergs.hold(x, z, SWIM_ROOM);
  player.pos.x = step.x;
  player.pos.z = step.z;
}

/** The trunks about the explorer, of the trees that are drawn. */
function trunksHere() {
  const { x, y, z } = player.pos;
  const trunks = [];
  closeTrees.trunksNear(x, z, TRUNK_REACH, y, state.vScale, trunks);
  for (const g of allProps()) if (g.visible) trunksNear(g, x, z, TRUNK_REACH, y, state.vScale, trunks);
  return trunks;
}

/** One step on foot: resolveWalk, but round the trunks of trees, and from the water not up an ice wall
 *  nor into an iceberg; along it if one can. */
function footStep(toX, toZ) {
  const { x, z } = player.pos;
  const { x: nextX, z: nextZ } = walkPast(x, z, toX, toZ, trunksHere());
  for (const [tx, tz] of [[nextX, nextZ], [nextX, z], [x, nextZ]]) {
    if (stopsAtBerg(x, z, tx, tz)) continue;
    if (!stopsAtWall(atlas, x, z, tx, tz, player.pos.y, state.vScale, player.seaJump)) return resolveWalk(x, z, tx, tz);
  }
  return { x, z, blocked: false };
}

function updateOnFoot(dt, forwardInput, rightInput, sprint, jump) {
  if (player.grounded) {
    player.seaJump = false;
    player.waterJump = false;
    player.offIce = false;
  }
  const fromSide = wallSideAt(atlas, player.pos.x, player.pos.z);
  const slopeDeg = sampleSlopeDeg(player.pos.x, player.pos.z);
  const m = sampleMasks(player.pos.x, player.pos.z);
  const groundY = sampleHeight(player.pos.x, player.pos.z);
  const onIce = bergRide.on;
  const onFloe = seaIceUnder(player.pos.x, player.pos.z); // over a river's mouth too
  const inWater = !onIce && !onFloe && (wadingInSea(groundY, m.lake) || m.river > 0.42 || m.lake > 0.4);
  let climbing = slopeDeg > 28 && !inWater && groundY > 2.0;

  // Any walking key gets a sitter up, as X does; Space does nothing until they are up
  if (player.sitting && (forwardInput !== 0 || rightInput !== 0)) player.sitting = false;
  if (player.sitting) {
    forwardInput = 0;
    rightInput = 0;
  }

  let speed = sprint ? 60 : 28;
  if (onIce) {
    speed = sprint ? BERG_RUN : BERG_WALK;
    if (player.grounded) speed *= Math.min(1, bergRide.radius / BERG_ROOMY); // a jump goes as far as from any
  }
  else if (climbing) speed *= 0.46;
  else if (inWater) speed *= 0.62;
  const push = Math.min(1, Math.hypot(forwardInput, rightInput)); // under 1: a joystick pushed part of the way
  speed *= push;

  const move = new THREE.Vector3();
  let hitMapEdge = false;
  if (forwardInput !== 0 || rightInput !== 0) {
    const camFwd = new THREE.Vector3(-Math.sin(camRig.yaw), 0, -Math.cos(camRig.yaw));
    const camRight = new THREE.Vector3(Math.cos(camRig.yaw), 0, -Math.sin(camRig.yaw));
    move.addScaledVector(camFwd, forwardInput).addScaledVector(camRight, rightInput).normalize();
    const nextX = player.pos.x + move.x * speed * dt;
    const nextZ = player.pos.z + move.z * speed * dt;
    if (!bergRide.move(player, nextX, nextZ, dt)) {
      const step = footStep(nextX, nextZ);
      hitMapEdge = step.blocked;
      player.pos.x = step.x;
      player.pos.z = step.z;
    }
    player.yaw = Math.atan2(move.x, move.z);
  }

  // In water over waist depth the player floats: they are held just under the surface (the sea's
  // is 0, a lake's is its own level) and never sink to the bed, so the camera, the shadow and
  // the swim pose all stay at the water. There is no diving.
  const bedY = sampleHeight(player.pos.x, player.pos.z);
  const lakeTop = sampleMasks(player.pos.x, player.pos.z).lake > 0.4 ? lakeLevelAt(player.pos.x, player.pos.z) : null;
  const lakeDepth = lakeTop === null ? 0 : lakeTop - bedY;
  // Out of their depth the explorer is held just under the surface; wading, their feet are on the
  // bed. Depth is real metres in the sea (seaDepthMetres); dry ground below sea level is just ground
  const seaDeep = seaDepthMetres(groundTerrain, player.pos.x, player.pos.z) > LAKE_SWIM_DEPTH;
  const floorY = footFloor(groundTerrain, player.pos.x, player.pos.z);
  if (jump && player.grounded && !player.sitting) {
    player.velY = 22;
    player.grounded = false;
    player.seaJump = !onIce && (fromSide === 'sea' || seaDeep);
    player.waterJump = !onIce && (player.seaJump || inWater);
  }
  // Off the top of an ice wall: a fall, carried clear of the face drawn out to sea
  const drop = {
    fromSide,
    toSide: wallSideAt(atlas, player.pos.x, player.pos.z),
    y: player.pos.y / state.vScale,
    floorY: Math.max(floorY, 0) / state.vScale,
  };
  // (someone let go of a glider keeps the speed they came with, while it is more than a walk)
  if (player.carry < WALK_SPEED && fallsOffIce(drop)) {
    if (player.grounded) player.velY = 0;
    player.grounded = false;
    player.offIce = true;
    player.carry = WALK_SPEED;
    player.carryHeading = player.yaw;
  }
  // Seen to all the way down: the wall may come out where they are going
  if (player.offIce && drop.toSide === 'sea') {
    const { x, z } = player.pos;
    const fall = fallCarry(atlas, x, z, player.carryHeading, player.pos.y - floorY, player.velY, player.carry);
    player.carry = fall.carry;
    player.carryHeading = fall.heading;
  }
  // Let go of a glider in the air: still flying forward, slowing until the fall is straight down
  if (!player.grounded && player.carry > 0) {
    const next = decayCarry(player.carry, dt);
    const dist = ((player.carry + next) / 2) * dt;
    const step = footStep(
      player.pos.x + Math.sin(player.carryHeading) * dist,
      player.pos.z + Math.cos(player.carryHeading) * dist
    );
    player.carry = step.blocked ? 0 : next;
    player.pos.x = step.x;
    player.pos.z = step.z;
  }
  if (bergRide.on && player.grounded) bergRide.settle(player, dt);
  else {
    const fromY = player.pos.y;
    player.velY -= 58 * dt;
    player.pos.y += player.velY * dt;
    if (!player.grounded && bergRide.meet(player, fromY, dt)) player.carry = 0;
    else if (player.pos.y <= floorY) {
      player.pos.y = floorY;
      player.velY = 0;
      player.grounded = true;
      bergRide.leave();
    }
  }
  if (bergRide.on) climbing = bergRide.climbing;
  if (player.grounded) player.carry = 0;

  const t = clock.elapsedTime;
  const moving = move.lengthSq() > 0.01;
  explorer.position.copy(player.pos);
  explorer.rotation.set(climbing && moving ? 0.25 : 0, player.yaw + Math.PI, 0, 'YXZ');
  if (moving && player.grounded && !character.ready) {
    explorer.position.y += Math.abs(Math.sin(t * (sprint ? 13 : 9))) * (climbing ? 0.22 : 0.4);
  }
  if (player.sitting && !character.ready) explorer.position.y -= 0.9; // Pip has no legs to fold

  // Deep enough to float: the sea below the shoreline shallows, or a lake over waist depth
  // (a lake whose level is not known counts as one, with its surface guessed just above the bed)
  const inLake = lakeDepth > LAKE_SWIM_DEPTH || (lakeTop === null && m.lake > 0.4);
  // The sea floats the explorer past the depth a lake does, in real metres (8 m of map sea is
  // only 0.4 world units down, yet it is still 8 m of sea)
  const swimming = player.grounded && !bergRide.on && (inLake || seaDeep);
  player.swimming = swimming;
  if (swimming || (inWater && player.grounded && !bergRide.on)) meetBergs(dt, moving);
  if (swimming) {
    player.sitting = false; // the tide came in, or the iceberg melted
    explorer.position.y += swellAt(player.pos.x, player.pos.z).y;
  }
  if (!player.grounded) character.setMotion('jump');
  else if (player.sitting) character.setMotion('sitGround');
  else if (swimming) character.setMotion(moving ? 'swim' : 'tread', sprint ? 1.5 : 1.0);
  else if (!moving) character.setMotion('idle');
  else if (climbing) character.setMotion('walk', sprint ? 1.5 : 1.1);
  else if (inWater) character.setMotion('walk', 1.3);
  else if (push < 0.5) character.setMotion('walk', 0.5 + 1.5 * push);
  else character.setMotion(sprint ? 'sprint' : 'jog', (sprint ? 1.25 : 1.1) * push);
  // Swim clips are authored with the water surface at the model's origin, while the player
  // stands on the bed: lift the body to the surface (sea level is 0; a lake has its own level)
  // Measured from where the player stands, which is clamped and so not always the bed itself
  const surfaceY = lakeDepth > LAKE_SWIM_DEPTH ? lakeTop : inLake ? player.pos.y + 0.5 : 0;
  const lift = swimming ? surfaceY - player.pos.y : 0;
  character.holder.position.y += (lift - character.holder.position.y) * Math.min(1, dt * 6);
  character.update(dt);
  const cape = explorer.getObjectByName('cape');
  if (cape) cape.rotation.x = 0.2 + (moving ? 0.35 : 0.05) + Math.sin(t * 6) * 0.08;

  if (!player.grounded) player.activity = 'JUMPING';
  else if (player.sitting) player.activity = 'SITTING';
  else if (hitMapEdge && moving) player.activity = atlas ? 'TERRAIN LOADING' : 'MAP EDGE';
  else if (swimming) player.activity = 'SWIMMING';
  else if (inWater) player.activity = m.river > 0.42 ? 'CROSSING RIVER' : 'WADING';
  else if (climbing) player.activity = 'CLIMBING';
  else if (moving) player.activity = sprint ? 'SPRINTING' : 'WALKING';
  else player.activity = 'EXPLORING';
}

let toastTimer = 0;
function showToast(text, ms = 2600) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), ms);
}

/** @param {number} [heading] direction to face (atan2(dx, dz)); the player's by default */
function summonVehicle(kind, heading) {
  if (!world || state.camMode === 'diorama') {
    showToast('Leave the isometric view to summon a vehicle');
    return;
  }
  const res = vehicles.summon(kind, player.pos.x, player.pos.z, Number.isFinite(heading) ? heading : player.yaw);
  if (!res.ok) {
    showToast(res.reason);
    return;
  }
  if (res.swapped) {
    showToast(forTouch ? res.label : `${res.label} (${VEHICLES[kind].key.toUpperCase()} again for the next look)`);
    return;
  }
  player.velY = 0;
  player.grounded = true;
  camRig.yaw = vehicles.state.heading + Math.PI; // start out looking over the vehicle's tail
  const cfg = VEHICLES[kind];
  if (forTouch) {
    const go = touchControls?.oneHand ? 'tap Slow or Fast to go' : 'push the stick to go';
    const how = cfg.climb ? `${touchControls?.oneHand ? 'drag to steer' : 'the stick steers'}, hold Climb to go up. Hold Let go for the menu` : `${go}, drag to steer`;
    showToast(`${res.label}: ${how}${res.skins > 1 ? '. Tap it to change it' : ''}`, cfg.climb ? 5000 : undefined);
    return;
  }
  const extra =
    (cfg.jump ? ', Space jumps' : cfg.climb ? ', hold Space to catch the wind' : '') +
    (res.skins > 1 ? `, ${cfg.key.toUpperCase()} again changes ${cfg.label.toLowerCase()}` : '');
  showToast(`${res.label}: W/S speed, A/D steer${extra}, E to get off`);
}

/** @param {{inPlace?: boolean}} [opts] passed on to vehicles.dismount */
function leaveVehicle(opts) {
  const from = vehicles.state && { x: vehicles.state.x, z: vehicles.state.z };
  const fromBoat = VEHICLES[vehicles.kind]?.medium === 'water' && !opts?.inPlace;
  const out = vehicles.dismount(opts);
  if (!out) return;
  player.pos.set(out.x, out.y, out.z);
  player.yaw = out.heading;
  player.velY = out.vy;
  player.grounded = !out.airborne;
  // From a boat onto an iceberg beside it, if no shore is nearer
  const ice = fromBoat ? bergRide.landing(from.x, from.z, BOARD_REACH) : null;
  const toShore = Math.hypot(out.x - from.x, out.z - from.z);
  if (ice && (toShore === 0 || ice.distance < toShore)) {
    player.pos.x = ice.x;
    player.pos.z = ice.z;
    player.yaw = Math.atan2(ice.x - from.x, ice.z - from.z);
    bergRide.land(player, ice.top);
    bergRide.done(player);
  }
  player.seaJump = false;
  player.waterJump = false;
  player.offIce = false;
  player.carry = out.airborne ? out.speed || 0 : 0;
  player.carryHeading = out.heading;
  explorer.visible = state.camMode !== 'first';
  writeView();
}

/** X: sit down on the ground where you stand, or get up again. On foot only. */
function toggleSit() {
  if (player.sitting) {
    player.sitting = false;
    return;
  }
  if (!world || vehicles.riding || state.camMode === 'diorama' || !player.grounded) return;
  if (player.swimming) {
    showToast('Nowhere to sit in deep water');
    return;
  }
  if (state.autoWalk) setAutoWalk(false);
  player.sitting = true;
}

function toggleMount() {
  if (vehicles.riding) leaveVehicle();
  else if (state.camMode !== 'diorama' && !vehicles.mountNearby(player.pos.x, player.pos.z) && vehicles.kind) {
    showToast(`Walk up to the ${VEHICLES[vehicles.kind].label.toLowerCase()} to get on`);
  }
}

function updateRiding(dt, forwardInput, rightInput, sprint, jump) {
  player.sitting = false;
  // Steering, as on foot: hold W and turn the camera, and the vehicle comes round to face where
  // you look, as fast as it can turn. A/D still steer directly, and then the camera follows.
  // Not while stopped or reversing (you can look around freely); in the air, only with the touch
  // controls' One hand.
  const before = vehicles.state;
  const byCamera = steersByView(forwardInput, rightInput, VEHICLES[before.kind].medium, touchMove.byView);
  let steer = rightInput;
  if (byCamera) {
    let off = camRig.yaw - Math.PI - before.heading; // camera forward, as a heading
    off = Math.atan2(Math.sin(off), Math.cos(off));
    if (Math.abs(off) > 0.02) steer = THREE.MathUtils.clamp(-off * 3, -1, 1);
  }
  const res = vehicles.update(dt, { throttle: forwardInput, steer, steerKey: rightInput !== 0, boost: sprint, action: jump }, clock.elapsedTime);
  const v = vehicles.state;
  const cfg = VEHICLES[v.kind];
  // Steered with A/D (or carried round a river bend), the chase camera turns with the vehicle
  camRig.yaw += byCamera ? v.bent : res.turned;
  player.pos.set(v.x, v.y, v.z);
  player.yaw = v.heading;
  if (v.blocked === 'edge') player.activity = atlas ? 'TERRAIN LOADING' : 'MAP EDGE';
  else if (v.blocked === 'deep' && forwardInput !== 0) player.activity = 'TOO DEEP';
  else if (v.blocked && forwardInput !== 0) player.activity = cfg.medium === 'water' ? 'NO WATER AHEAD' : 'TOO STEEP';
  else if (v.lifting) player.activity = 'SOARING';
  else if (v.air && cfg.jump) player.activity = 'JUMPING';
  else player.activity = cfg.activity;
  vehicles.placeRider(explorer);
  explorer.visible = state.camMode !== 'first' && !vehicles.hideRider;
  character.holder.position.y = 0;
  // Lying face down on the swim pose: a glider pilot hangs still in it; on an air mattress the
  // arms paddle as fast as it moves
  const riderMotion = vehicles.riderMotion;
  const paddle = v.kind === 'canoe' ? Math.min(1, Math.abs(v.speed) / cfg.maxSpeed) : 0;
  const lying = riderMotion === 'swim' || riderMotion === 'paddleLie';
  character.setMotion(riderMotion, lying ? 0.02 + 1.2 * paddle : 1);
  character.update(dt);
  if (res.landed) leaveVehicle();
  else if (res.swamped) {
    // Driven or ridden into deep water: the rider swims, the vehicle is gone
    leaveVehicle({ inPlace: true });
    vehicles.release();
    showToast(`The ${cfg.label.toLowerCase()} is lost to the water. ${forTouch ? 'The round menu' : cfg.key.toUpperCase()} summons another on land`);
  }
}

// The place the lat/lon readout shows; clicking the readout copies it
let shownLatLon = null;
let copiedTimer = 0;

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No async clipboard (not a secure page, or refused): the old way
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

document.getElementById('geo-here')?.addEventListener('click', async (e) => {
  const el = e.currentTarget;
  el.blur(); // so Space, the jump key, cannot press it again
  if (!shownLatLon) return;
  const ok = await copyText(formatLatLonCopy(shownLatLon.lat, shownLatLon.lon));
  el.dataset.copied = ok ? 'Copied' : 'Copy failed';
  window.clearTimeout(copiedTimer);
  copiedTimer = window.setTimeout(() => delete el.dataset.copied, 1400);
});

function updateTelemetry() {
  if (!world) return;
  const pt =
    state.camMode === 'diorama'
      ? dioramaCursorHit || camRig.dioramaCenter
      : player.pos;
  const ground = sampleHeight(pt.x, pt.z);
  const lift = liftAt(pt.x, pt.z) * state.vScale;
  const onSeaIce = seaIceUnder(pt.x, pt.z);
  // Ice behind a wall is drawn higher than it is, and that on the sea is at the sea's level
  const elev = onSeaIce ? 0 : ground - lift;
  const slope = sampleSlopeDeg(pt.x, pt.z);
  const m = sampleMasks(pt.x, pt.z);
  const clim = sampleClimate(pt.x, pt.z);
  const hNorm = elev / Math.max(world.meta.maxElev * state.vScale, 1);

  // The explorer's own height, not the ground's below: in a glider that is the altitude, and in
  // a boat the water's surface rather than the sea bed. The map view reads the ground it points at.
  // On a lake both read its surface: the bed under it is cut to a drawn depth, not a real one
  const lakeTop = m.lake > 0.4 ? lakeLevelAt(pt.x, pt.z) : null;
  const over = heightOverLake(state.camMode === 'diorama' ? ground : player.pos.y, lakeTop);
  const drawn = onSeaIce ? Math.max(0, over - ICE_TOP * state.vScale) : over;
  // Real places are drawn to a scale: show the real height, not world units. The sea floor has a
  // scale of its own, and only where it is the true floor (seaMetresPerUnit)
  const scaleMeta = world?.meta;
  const metresPerUnit = landMetresPerUnit(scaleMeta);
  // Dry land below sea level reads in real metres too (-130 m in the Qattara Depression)
  const onLand = drawn > 0 || notSea(pt.x, pt.z);
  const shown = onLand ? drawn - lift : drawn;
  let shownM = onLand ? (shown / (state.vScale || 1)) * metresPerUnit : (shown / (state.vScale || 1)) * seaMetresPerUnit(scaleMeta);
  // Ice-sheet land was stretched by the bake (earth.relief): read it back as true metres. The
  // constants are planet-wide, and world.meta is the starting tile's (it stays as tiles stream,
  // and a tile marked rather than re-baked has no record), so any Earth tile takes the defaults
  const relief = reliefConstants(scaleMeta?.earth);
  if (onLand && relief) {
    // Only the ground under the point decides: the bake stretched land, never the sea, so a
    // glider's altitude over covered sea is not divided
    const groundIsLand = elev > 0 || notSea(pt.x, pt.z);
    const where = explorerLatLon(pt.x, pt.z);
    if (where) shownM /= readoutReliefFactor(where.lat, Boolean(clim && clim.alpha < 254.5), groundIsLand, relief);
  }
  elElev.textContent = formatElevation(shownM, readoutUnits.elev);
  updateCloseupLink();
  const where = explorerLatLon(pt.x, pt.z);
  const elHere = document.getElementById('geo-here');
  if (elHere && where) {
    shownLatLon = where;
    const text = formatLatLonPrecise(where.lat, where.lon);
    if (elHere.textContent !== text) elHere.textContent = text;
  }
  elSlope.textContent = `${Math.round(slope)}°`;
  if (elTemp) {
    elTemp.textContent = clim ? formatTemperature(clim.tempC, readoutUnits.temp) : '—';
  }
  elActivity.textContent = player.activity;
  elActivity.className = 'v badge';
  if (player.activity === 'CLIMBING') elActivity.classList.add('climbing');
  else if (player.activity.includes('RIVER') || player.activity === 'WADING' || player.activity === 'SWIMMING') elActivity.classList.add('wading');
  else if (player.activity.includes('DIORAMA')) elActivity.classList.add('diorama');

  // Low ground is a coast only with the sea close by: a lowland far inland is not a beach
  const onCoast = isCoast(
    elev,
    coastBelow(world.meta),
    coastSearchPoints(pt.x, pt.z).some(([x, z]) => {
      // A river's bed is cut below the sea's level far inland, out to the faint edge of its
      // mark: it is not the sea
      const near = sampleMasks(x, z);
      return near.river < 1 / 255 && isSeaCell(sampleBed(x, z), near.lake);
    })
  );
  let zone = 'Meadow Plains';
  if (onSeaIce) zone = 'Sea Ice';
  else if (isSeaCell(elev, m.lake)) zone = seaZone(elev);
  else if (onGlacier({ elev, lake: m.lake, code: sampleIceCode(pt.x, pt.z), alpha: clim?.alpha ?? 255 })) zone = 'Glacier';
  else if (elev < 0 && m.lake <= LAKE_ZONE_MASK) zone = 'Basin Below Sea Level';
  else if (m.river > 0.35) zone = 'River Valley';
  else if (m.lake > LAKE_ZONE_MASK) zone = 'Highland Lake';
  else if (clim) {
    const snowy = snowyAt(pt.x, pt.z, elev / (state.vScale || 1), slope, clim);
    zone = landZone({ snowy, slopeDeg: slope, onCoast, coldRock: coldRockAt(clim), look: sampleLook(pt.x, pt.z) });
  } else {
    if (hNorm > 0.65) zone = 'Alpine Summit';
    else if (slope > 28) zone = 'Mountain Cliff';
    else if (onCoast) zone = 'Sandy Coast';
    else if (m.moisture < 0.38) zone = 'Arid Steppe';
    else if (m.moisture > 0.64) zone = 'Woodland Valley';
  }
  if (bergRide.on && state.camMode !== 'diorama') zone = 'Iceberg';
  elZone.textContent = zone;

  // Compass: the rose turns so its N points at true north as seen from the camera. That is the
  // map's -Z on Mercator; on a polar map it turns with the longitude (mapSwitch.trueNorthYaw), so
  // the compass reads the same either side of the switch. At a pole there is no north to show.
  const yaw = state.camMode === 'diorama' ? camRig.dioramaYaw : camRig.yaw;
  const north = trueNorthYaw(world.meta, pt.x, pt.z);
  const heading = headingOf(yaw, north);
  if (elCompassRose) elCompassRose.style.transform = `rotate(${(-heading).toFixed(1)}deg)`;
  if (elCompassHeading) {
    const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const label =
      where && atPole(where.lat) ? '90°' : `${names[Math.round(heading / 45) % 8]} ${String(Math.round(heading) % 360).padStart(3, '0')}°`;
    if (elCompassHeading.textContent !== label) elCompassHeading.textContent = label;
  }
  // The minimap's pointer: which way you are going, against the way the camera (map up) faces
  if (minimapShowing() && elMinimapMe) {
    const turn = THREE.MathUtils.radToDeg(player.yaw - camRig.yaw - Math.PI);
    elMinimapMe.style.transform = `rotate(${(-turn).toFixed(1)}deg)`;
  }

  // Tile-stream progress rides along on the subtitle line
  const stream = tileStream?.describe() || '';
  const sub = stream ? `${subtitleBase} · ${stream}` : subtitleBase;
  const elSub = document.getElementById('world-subtitle');
  if (elSub && elSub.textContent !== sub) elSub.textContent = sub;
}

const explorerMiddle = new THREE.Vector3(); // which trees must not hide

// ?frames: after 20 s, say how long frames took (a phone has no console, hence the toast)
const frameMeter = new URLSearchParams(window.location.search).has('frames') ? createFrameMeter() : null;

function animate(now) {
  requestAnimationFrame(animate);
  const frames = frameMeter?.tick();
  if (frames) {
    const text = `Frame time: median ${frames.medianMs.toFixed(1)} ms, 95th percentile ${frames.p95Ms.toFixed(1)} ms (${frames.frames} frames)`;
    console.log(text);
    showToast(text, 60000);
  }
  watchSpeed(now);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  writeView();
  // Tiles landed or the player crossed into a new tile: re-stitch before this frame draws
  if (chartReady) showReadyChart();
  else if (atlasDirty && !chartLifting && performance.now() >= chartRetryAt) restitchChart();
  else if (chartLifting && !atlas?.front && performance.now() >= chartLifting.plainAt && (atlasDirty || !chartLifting.plainShown)) showPlainChart();
  else if (decorPending) topUpTileDecor();
  else if (farPending) topUpFarTiles();
  bergs.step(dt, t);
  updateCalving(dt, t);
  updateMovement(dt);
  writeView();
  checkMapSwitch();
  updatePoleMarker(t);

  // Follow player with directional shadow frustum & 48K GPU grass ring
  const focus = state.camMode === 'diorama' ? camRig.dioramaCenter : player.pos;
  if (sunLight.userData.dir) {
    sunLight.target.position.copy(focus);
    sunLight.position.copy(focus).addScaledVector(sunLight.userData.dir, 360);
  }

  if (terrainMat) {
    terrainMat.uniforms.uTime.value = t;
    terrainMat.uniforms.uFocusPos.value.copy(focus);
  }
  if (sunLight.userData.dir) volcanoFx.update(t, camera, renderer.domElement.height, sunLight.userData.dir, state.vScale);
  for (const m of farMats()) {
    m.uniforms.uTime.value = t;
    // A far tile's finest rings follow the player too, so what is drawn next to (or briefly
    // under) them is the same 256² surface that sampleFarHeight stands them on
    m.uniforms.uFocusPos.value.copy(focus);
  }
  if (waterMat) waterMat.uniforms.uTime.value = t;
  iceScenery.update(t);
  iceScenery.setBergs(bergs.list(t), t);
  for (const r of allRivers()) r.material.uniforms.uTime.value = t;
  for (const l of allLakes()) l.material.uniforms.uTime.value = t;
  if (grassObj) {
    grassObj.material.uniforms.uTime.value = t;
    grassObj.material.uniforms.uFocusPos.value.copy(focus);
    grassObj.material.uniforms.uPlayerPos.value.copy(player.pos);
  }

  // The sky is a finite dome: keep it centred on the camera so walking (or flying the
  // isometric view) several tiles from home never leaves it and shows black space instead.
  skyDome.position.copy(camera.position);

  explorerMiddle.set(player.pos.x, player.pos.y + (vehicles.riding ? 2.5 : 1.65), player.pos.z);
  const aloft = vehicles.riding ? VEHICLES[vehicles.kind].medium === 'air' : !player.grounded;
  const up = aloft ? Math.max(0, player.pos.y - sampleHeight(player.pos.x, player.pos.z)) : 0;
  aimTrees({
    on: state.camMode === 'third',
    eye: camera.position,
    me: explorerMiddle,
    riding: vehicles.riding,
  });
  if (world) closeTrees.update({
    x: player.pos.x,
    z: player.pos.z,
    vScale: state.vScale,
    isometric: state.camMode === 'diorama',
    topographic: state.styleMode === 2,
    height: up,
  });

  updateTelemetry();
  renderer.render(scene, camera);
  if (world && minimapShowing()) drawMinimap();
  if (world) updateMapLabels();
  updateScaleBar();
}

// ---------- Minimap (minimap.js) ----------
const minimapSettings = loadMinimapSettings();
const elCompass = document.getElementById('compass');
const elMinimapMe = document.getElementById('minimap-me');
const elMinimapIn = document.getElementById('minimap-in');
const elMinimapOut = document.getElementById('minimap-out');
const minimap = createMinimap(renderer, document.getElementById('minimap'));

/** Shown when it is on, except in the isometric view, which already is the map. */
function minimapShowing() {
  return minimapSettings.on && state.camMode !== 'diorama';
}

function syncMinimapUi() {
  const showing = minimapShowing();
  // The compass is the minimap's ring: it comes and goes with the map. The isometric view has no
  // minimap (it is the map), so there the compass stands alone; so it does on a touch screen, which
  // has no other sign of where north is
  const bareCompass = state.camMode === 'diorama' || (forTouch && !showing);
  if (elCompass) elCompass.hidden = !showing && !bareCompass;
  elCompass?.classList.toggle('map-on', showing);
  document.body.classList.toggle('minimap-on', showing);
  document.body.classList.toggle('compass-on', bareCompass && !showing);
  const can = zoomButtons(minimapSettings.zoom);
  if (elMinimapIn) elMinimapIn.disabled = !can.zoomIn;
  if (elMinimapOut) elMinimapOut.disabled = !can.zoomOut;
}

function toggleMinimap() {
  minimapSettings.on = !minimapSettings.on;
  saveMinimapSettings(minimapSettings);
  syncMinimapUi();
  if (state.camMode === 'diorama') showToast(minimapSettings.on ? 'Minimap on: it shows outside the isometric view' : 'Minimap off');
}

function zoomMinimap(step) {
  minimapSettings.zoom = clampZoom(minimapSettings.zoom + step);
  saveMinimapSettings(minimapSettings);
  syncMinimapUi();
}
for (const [el, step] of [[elMinimapIn, -1], [elMinimapOut, 1]]) {
  el?.addEventListener('click', () => {
    zoomMinimap(step);
    el.blur(); // so Space jumps rather than pressing the button again
  });
}
syncMinimapUi();

/** The map's look: the isometric view's, without the grass, the close trees, the sky or the explorer (a pointer marks you). */
function drawMinimap() {
  minimap.render(
    scene,
    { target: player.pos, yaw: camRig.yaw, widthM: MINIMAP_WIDTHS_M[minimapSettings.zoom] },
    (draw) => {
      const grassWas = grassObj?.mesh.visible;
      const closeTreesWere = closeTrees.group.visible;
      const explorerWas = explorer.visible;
      const skyWas = skyDome.visible;
      if (grassObj) grassObj.mesh.visible = false;
      closeTrees.group.visible = false;
      explorer.visible = false;
      skyDome.visible = false;
      setFogDensity(fogDensityFor(true));
      openWindow(false);
      try {
        draw();
      } finally {
        openWindow(true);
        if (grassObj) grassObj.mesh.visible = grassWas;
        closeTrees.group.visible = closeTreesWere;
        explorer.visible = explorerWas;
        skyDome.visible = skyWas;
        syncFogDensity();
      }
    }
  );
}

// ---------- Names on the map (mapLabels.js): countries, cities, lakes and rivers ----------
const labelSettings = loadLabelSettings();
const labelData = {}; // file (LAYER_FILES) -> the fetch's promise, then its index
const elMapLabels = document.getElementById('map-labels');
let labelLoads = 0; // counts layers arriving, so the views choose again at once
const labelXZ = new Map(); // label id -> where it is in this world, or null
let labelXZWorld = null;
const labelVec = new THREE.Vector3();
const LABEL_PICK_MS = 140;

/** Names are for the real Earth: its tiles and its close-ups. */
function namesAvailable() {
  return Boolean(world?.meta?.earth || world?.meta?.closeup);
}

function syncNamesSection() {
  const section = document.getElementById('section-names');
  if (section) section.hidden = !namesAvailable();
  // The mini-help's "N Names" too: on a generated world there are no names to turn on
  const hint = document.getElementById('help-names-hint');
  if (hint) hint.hidden = !namesAvailable();
  document.querySelectorAll('[data-names]').forEach((b) => b.classList.toggle('active', labelSettings[b.dataset.names] === true));
  for (const layer of LABEL_LAYERS) if (labelSettings[layer] && namesAvailable()) loadLabelFile(layer, LAYER_FILES[layer][0]);
}

/** Fetch one of a layer's files the first time it is wanted. */
function loadLabelFile(layer, file) {
  labelData[file] ??= fetch(`/labels/${file}.json`)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status}`))))
    .then((data) => {
      labelData[file] = { index: buildLabelIndex(unpackLabels(layer, data, file)) };
      labelLoads += 1;
    })
    .catch(() => {
      delete labelData[file]; // try again next time it is wanted
      showToast('The names could not be loaded');
    });
}

function setLabelLayers(next, announce) {
  Object.assign(labelSettings, next);
  saveLabelSettings(labelSettings);
  syncNamesSection();
  if (announce) showToast(LABEL_LAYERS.some((l) => labelSettings[l]) ? 'Names on' : 'Names off');
}

document.querySelectorAll('[data-names]').forEach((b) =>
  b.addEventListener('click', () => {
    setLabelLayers({ [b.dataset.names]: !labelSettings[b.dataset.names] });
    b.blur(); // so Space jumps rather than pressing the button again
  })
);

/** Kilometres of real ground to one world unit, where the view is looking. */
function kmPerUnit(lat) {
  return groundMetresPerUnit(world?.meta, lat) / 1000;
}

/** Where a name is in this world, standing on the ground (the sea's surface over water), or null
 *  when it is outside it. */
function labelGround(label) {
  if (labelXZWorld !== world) {
    labelXZ.clear();
    labelXZWorld = world;
  }
  let at = labelXZ.get(label.id);
  if (at === undefined) {
    at = worldXZAt(label.lat, label.lon);
    labelXZ.set(label.id, at);
  }
  if (!at) return null;
  return labelVec.set(at.x, Math.max(sampleHeight(at.x, at.z), 0), at.z);
}

/**
 * One place names are drawn: the isometric view, or the minimap. `box` is the element they go
 * in. update(view) chooses the names (a few times a second) and moves the shown ones with the
 * view (every call); `view` is { cam, w, h, focus, viewUnits, reach, scale, place } with `place`
 * the extra options for placeLabels. clear() takes them all away.
 */
function createLabelView(box) {
  const shown = new Map(); // label id -> { el, label, side, oy }
  let pickedAt = 0;
  let pickedFor = '';
  const screen = (label, v) => {
    const at = labelGround(label);
    if (!at) return null;
    at.project(v.cam);
    if (at.z > 1 || at.z < -1) return null;
    return { x: (at.x * 0.5 + 0.5) * v.w, y: (-at.y * 0.5 + 0.5) * v.h };
  };
  const clear = () => {
    for (const { el } of shown.values()) el.remove();
    shown.clear();
    pickedAt = 0;
  };
  return {
    clear,
    names: () => [...shown.values()].map(({ label }) => `${label.layer}:${label.name}`),
    update(v) {
      const where = explorerLatLon(v.focus.x, v.focus.z);
      const viewKm = where ? v.viewUnits * kmPerUnit(where.lat) : Infinity;
      // The files in play: each layer that is on, and its small names once the view is close enough
      const on = [];
      for (const layer of LABEL_LAYERS) {
        if (!labelSettings[layer]) continue;
        for (const file of LAYER_FILES[layer]) {
          if (FINE_FILES.has(file) && !(viewKm <= FINE_WATER_KM)) continue;
          if (labelData[file]?.index) on.push(file);
          else loadLabelFile(layer, file);
        }
      }
      if (!on.length) {
        if (shown.size) clear();
        return;
      }
      box.style.setProperty('--label-scale', v.scale.toFixed(3));
      const now = performance.now();
      // Choose again at once when a layer is turned on or off, not at the next tick
      const key = `${on.join()}|${labelLoads}`;
      if (now - pickedAt >= LABEL_PICK_MS || key !== pickedFor) {
        pickedAt = now;
        pickedFor = key;
        const cands = [];
        if (where) {
          for (const file of on) {
            for (const label of nearbyLabels(labelData[file].index, where.lat, where.lon, v.reach)) {
              if (!showsAt(label, viewKm)) continue;
              const p = screen(label, v);
              if (p) cands.push({ label, x: p.x, y: p.y });
            }
          }
        }
        const placed = placeLabels(cands, {
          width: v.w,
          height: v.h,
          scale: v.scale,
          boost: waterBoost(viewKm),
          kept: new Map([...shown].map(([id, s]) => [id, s.side])),
          ...v.place,
        });
        const keep = new Set(placed.map((p) => p.label.id));
        for (const [id, s] of shown) {
          if (keep.has(id)) continue;
          s.el.remove();
          shown.delete(id);
        }
        for (const { label, side, oy = 0 } of placed) {
          const s = shown.get(label.id);
          if (s) {
            s.oy = oy;
            if (s.side !== side) {
              s.el.classList.replace(`side-${s.side}`, `side-${side}`);
              s.side = side;
            }
            continue;
          }
          const el = document.createElement('div');
          const big = label.kind === 'sea' ? label.rank === 0 : label.layer === 'cities' && label.rank <= 1;
          el.className = `map-label ${styleKey(label)} side-${side}${label.capital ? ' capital' : ''}${big ? ' big' : ''}`;
          const text = document.createElement('span');
          text.textContent = label.name;
          el.append(text);
          box.append(el);
          shown.set(label.id, { el, label, side, oy });
        }
      }
      for (const { el, label, oy } of shown.values()) {
        const p = screen(label, v);
        el.style.visibility = p ? '' : 'hidden';
        if (p) el.style.transform = `translate(${p.x.toFixed(1)}px, ${(p.y + oy).toFixed(1)}px)`;
      }
    },
  };
}

const mapLabelView = elMapLabels ? createLabelView(elMapLabels) : null;
const elMinimapLabels = document.getElementById('minimap-labels');
const minimapLabelView = elMinimapLabels ? createLabelView(elMinimapLabels) : null;

/**
 * Names belong to the map: they are drawn over the isometric view, and in the minimap while
 * exploring (never over the explorer's own view of the land). Call after the frame is drawn, so
 * the cameras are where this frame put them.
 */
function updateMapLabels() {
  const iso = state.camMode === 'diorama';
  if (mapLabelView) {
    if (iso && namesAvailable()) {
      // The isometric view's width at its centre
      const viewUnits = 2 * camRig.dioramaDist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect;
      mapLabelView.update({
        cam: camera,
        w: window.innerWidth,
        h: window.innerHeight,
        focus: camRig.dioramaCenter,
        viewUnits,
        // In a close-up one world is a few dozen kilometres: its names are all in the tiles next door
        reach: world.meta.closeup ? 1 : Math.min(3, Math.ceil(viewUnits / EARTH_WORLD_SPAN) + 1),
        scale: zoomTextScale(camRig.dioramaDist),
      });
    } else {
      mapLabelView.clear();
    }
  }
  if (minimapLabelView) {
    const rect = minimapShowing() && namesAvailable() ? elMinimapLabels.getBoundingClientRect() : null;
    if (rect && rect.width > 40) {
      minimapLabelView.update({
        cam: minimap.camera,
        w: rect.width,
        h: rect.height,
        focus: player.pos,
        viewUnits: MINIMAP_WIDTHS_M[minimapSettings.zoom],
        reach: 1,
        scale: MINIMAP_LABELS.scale,
        place: { limits: MINIMAP_LABELS.limits, pad: MINIMAP_LABELS.pad, edge: MINIMAP_LABELS.edge, statesFirst: MINIMAP_LABELS.statesFirst, round: true },
      });
    } else {
      minimapLabelView.clear();
    }
  }
}

// ---------- Scale bar (scaleBar.js): in the isometric view, how far a stretch of screen is ----------
const elScaleBar = document.getElementById('scale-bar');
const elScaleLine = elScaleBar?.querySelector('.scale-bar-line');
const elScaleLabel = elScaleBar?.querySelector('.scale-bar-label');
const SCALE_BAR_MAX_PX = 140;
const scaleA = new THREE.Vector3();
const scaleB = new THREE.Vector3();
const scaleRight = new THREE.Vector3();
let scaleShown = '';
let scaleUnits = loadScaleUnits();

function showScaleUnitsHint() {
  if (elScaleBar) elScaleBar.title = scaleUnits === 'imperial' ? 'Click to show kilometres' : 'Click to show miles';
}
showScaleUnitsHint();
elScaleBar?.addEventListener('click', () => {
  scaleUnits = scaleUnits === 'imperial' ? 'metric' : 'imperial';
  saveScaleUnits(scaleUnits);
  showScaleUnitsHint();
  elScaleBar.blur(); // so Space keeps working as the view's key
});

/** Measure the ground across the screen's middle, along the screen's horizontal (where the view
 *  is not foreshortened), and size the bar to it. Call after the frame is drawn. */
function updateScaleBar() {
  if (!elScaleBar) return;
  let bar = null;
  if (world && state.camMode === 'diorama') {
    scaleRight.setFromMatrixColumn(camera.matrixWorld, 0);
    scaleRight.y = 0;
    if (scaleRight.lengthSq() > 1e-9) {
      scaleRight.normalize();
      const c = camRig.dioramaCenter;
      const len = camRig.dioramaDist * 0.1;
      scaleA.copy(c).project(camera);
      scaleB.copy(c).addScaledVector(scaleRight, len).project(camera);
      const px = Math.hypot(((scaleB.x - scaleA.x) * window.innerWidth) / 2, ((scaleB.y - scaleA.y) * window.innerHeight) / 2);
      const where = explorerLatLon(c.x, c.z);
      if (px > 0) bar = niceScale((len * groundMetresPerUnit(world.meta, where?.lat)) / px, SCALE_BAR_MAX_PX, scaleUnits);
    }
  }
  const key = bar ? `${bar.label}|${Math.round(bar.px)}` : '';
  if (key === scaleShown) return;
  scaleShown = key;
  elScaleBar.hidden = !bar;
  if (bar) {
    elScaleLine.style.width = `${Math.round(bar.px)}px`;
    elScaleLabel.textContent = bar.label;
  }
}

// ---------- Boot ----------
/** The demo worlds and the locally synthesized ones, as listed on disk. */
async function fetchCatalogs() {
  const baseCatalog = await fetch(worldsUrl('catalog.json'), { cache: 'no-store' }).then((r) => r.json());
  let synthCatalog = [];
  try {
    const r = await fetch(worldsUrl('synthesized_catalog.json'), { cache: 'no-store' });
    if (r.ok) synthCatalog = await r.json();
  } catch {
    // No locally synthesized worlds yet
  }
  return { baseCatalog, synthCatalog };
}

const VIEWS = [['third', 'Behind the explorer'], ['first', 'Through their eyes'], ['diorama', 'Isometric map: pinch, twist, tap to move the pin']];

function startTouchControls() {
  document.getElementById('section-world').hidden = !appMode.has('planets');
  touchControls = installTouchControls({
    canvas,
    move: touchMove,
    toast: showToast,
    status: () => {
      const cfg = vehicles.riding ? VEHICLES[vehicles.kind] : null;
      return {
        view: state.camMode,
        riding: cfg ? vehicles.kind : null,
        medium: cfg?.medium ?? null,
        jumps: Boolean(cfg?.jump),
        near: vehicles.inReach(player.pos.x, player.pos.z) ? vehicles.kind : null,
        sitting: Boolean(player.sitting),
      };
    },
    act: {
      explore: () => setCameraMode('third'),
      mount: toggleMount,
      sit: toggleSit,
      minimap: toggleMinimap,
      globe: () => document.getElementById('link-planet').click(),
      view() {
        const [mode, name] = VIEWS[(VIEWS.findIndex(([m]) => m === state.camMode) + 1) % VIEWS.length];
        setCameraMode(mode);
        showToast(name);
      },
      explorer() {
        setCharacter(character.presetIndex + 1);
        showToast(CHARACTER_PRESETS[character.presetIndex].label);
      },
    },
    ride(kind) {
      if (state.camMode === 'diorama') setCameraMode('third');
      summonVehicle(kind);
    },
  });
}

async function init() {
  appMode = await loadAppMode();
  // Without a planet generator a bare /index.html has nothing to show: go straight to Earth
  if (!appMode.has('planets') && !new URLSearchParams(window.location.search).get('world')) {
    window.location.replace('/planet.html');
    return;
  }
  if (appMode.has('planets')) {
    const { baseCatalog, synthCatalog } = await fetchCatalogs();
    catalog = worldsForMode(baseCatalog, synthCatalog, appMode);
  } else {
    catalog = worldsForMode([], [], appMode);
  }

  await refreshCloseups();
  // Without the demo worlds, the list offers Earth's close-ups (plus the tile opened, below)
  if (!appMode.has('planets')) {
    for (const c of earthCloseups) catalog.push({ id: c.id, title: `Close-up · ${c.name}${c.local ? ' (on this computer)' : ''}` });
  }

  const reqWorld = new URLSearchParams(window.location.search).get('world');
  // Earth has thousands of tiles and any of them can be the starting point, so they are not
  // listed: the one asked for is added when it is opened
  // (A close-up of a place on Earth, from earth_closeup.py, is opened the same way.)
  if (reqWorld && EARTH_WORLD_ID.test(reqWorld) && !catalog.some((w) => w.id === reqWorld)) {
    const earthMeta = isLocalId(reqWorld)
      ? await getLocalFile(reqWorld, 'json')
          .then((b) => (b ? JSON.parse(new TextDecoder().decode(b)) : null))
          .catch(() => null)
      : await fetch(worldsUrl(`${reqWorld}.json`), { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
    if (earthMeta?.earth || earthMeta?.closeup) catalog.push(earthMeta);
  }

  const start = startWorld(reqWorld, catalog, appMode);
  if (start.landing) {
    // This mode doesn't offer that world (or none was asked for): Earth's landing page instead
    window.location.replace('/planet.html');
    return;
  }
  const startId = start.worldId;

  const select = document.getElementById('world-select');
  select.replaceChildren(...catalog.map((w) => new Option(worldTitle(w), w.id)));
  select.value = startId;

  revealAllowed(document, appMode);
  installHelpScreen(appMode, 'explorer', forTouch);
  installSuggestionBox({
    // Where the visitor is, kept with the note: it is often what the note is about
    getPlace: () => {
      const at = explorerLatLon();
      return [world?.meta?.id || '', at ? formatLatLonPrecise(at.lat, at.lon) : '', state.camMode].filter(Boolean).join(' · ');
    },
    onSent: showToast,
  });
  if (forTouch) startTouchControls();
  // The close-up section also depends on the world (Earth only): keep it hidden until loadWorld decides
  syncCloseupSection();
  if (!appMode.has('planets')) {
    const planetLink = document.getElementById('link-planet');
    planetLink.href = '/planet.html';
    planetLink.textContent = '← Earth';
  }

  await loadWorld(startId);
  // An Earth link can name the place inside the tile to start at: &at=lat,lon
  const at = (new URLSearchParams(window.location.search).get('at') || '').split(',').map(Number);
  if (world?.meta?.earth && at.length === 2 && at.every(Number.isFinite)) {
    // On whichever map this tile is (a Mercator tile reaches past the polar switch)
    const p = worldXZAt(at[0], at[1]);
    const half = EARTH_WORLD_SPAN / 2;
    if (p && Math.abs(p.x) <= half && Math.abs(p.z) <= half) relocateExplorerTo(p.x, p.z);
    else if (p) {
      await startAwayFromHome(p).catch((err) => console.warn('[start] could not start at', at.join(','), err.message));
    }
  } else if (world?.meta?.closeup && at.length === 2 && at.every(Number.isFinite)) {
    const c = world.meta.closeup;
    const p = closeupXZ({ lat: c.latDeg, lon: c.lonDeg, km: c.km }, at[0], at[1]);
    if (p.inside) relocateExplorerTo(p.x, p.z);
  }
  resumeHeading();
  // &view=iso: arrive in the isometric view ("Go to" from the map keeps you on the map)
  const iso = isoFrom(window.location.search);
  if (iso) {
    camRig.dioramaCenter.set(player.pos.x, getDioramaPlaneY(), player.pos.z);
    if (iso.dist) camRig.dioramaDist = iso.dist;
  }
  setCameraMode(iso ? 'diorama' : 'third');
  setStyleMode(0);
  state.sunElevDeg = 26;
  document.getElementById('sun-slider').value = '26';
  updateSun();
  showSunHeight();
  animate(performance.now());
  touchControls?.hint();
  vehicles.preload(); // once the world is up, so as not to hold up its files
}

/** Face the way the page was left facing, as for the globe and back. Opening a world aims the view
 *  from its plains at its highest peak, which means nothing at the place a link names. */
function resumeHeading() {
  const heading = isRealPlace() ? loadHeading() : null;
  if (heading === null) return;
  camRig.yaw = yawFor(heading, trueNorthYaw(world.meta, player.pos.x, player.pos.z));
  player.yaw = camRig.yaw + Math.PI;
}

window.addEventListener('pagehide', () => {
  if (!isRealPlace()) return;
  const map = state.camMode === 'diorama';
  const at = map ? camRig.dioramaCenter : player.pos;
  saveHeading(headingOf(map ? camRig.dioramaYaw : camRig.yaw, trueNorthYaw(world.meta, at.x, at.z)));
});

/** Is the world on screen Earth, or a close-up of it: one with a true north? */
function isRealPlace() {
  return Boolean(world?.meta?.earth || world?.meta?.closeup);
}

/** The latitude and longitude of a point of the world (the explorer's, if none is given), or
 *  null on a world that is not Earth. Exact, not estimated: Earth's tiles and close-ups are
 *  cut from the Mercator or a polar map (earthFrame.js), so position in one is position on the globe. */
function explorerLatLon(x = player.pos.x, z = player.pos.z) {
  const meta = world?.meta;
  if (meta?.earth) return frameOf(meta).toLatLon(x, z);
  if (meta?.closeup) {
    return closeupLatLon({ lat: meta.closeup.latDeg, lon: meta.closeup.lonDeg, km: meta.closeup.km }, x, z);
  }
  return null;
}

/** Where (lat, lon) is in this world's own coordinates, or null on a world that is not Earth. */
function worldXZAt(lat, lon) {
  const meta = world?.meta;
  // On Mercator, east of the home tile the short way round; on a polar map, null for the other hemisphere
  if (meta?.earth) return frameOf(meta).toXZ(lat, lon);
  if (meta?.closeup) {
    const p = closeupXZ({ lat: meta.closeup.latDeg, lon: meta.closeup.lonDeg, km: meta.closeup.km }, lat, lon);
    return p.inside ? { x: p.x, z: p.z } : null;
  }
  return null;
}

function syncGeoPanel() {
  const panel = document.getElementById('geo');
  if (panel) panel.hidden = !(world?.meta?.earth || world?.meta?.closeup);
}

/** Put the pin at a latitude and longitude: here if that ground is loaded, else by opening
 *  the Earth tile that holds it. */
async function goToLatLon(lat, lon) {
  const status = document.getElementById('geo-status');
  status.textContent = '';
  const here = worldXZAt(lat, lon);
  if (here && canWalk(here.x, here.z) && relocateExplorerTo(here.x, here.z) !== false) {
    if (state.camMode === 'diorama') camRig.dioramaCenter.set(player.pos.x, getDioramaPlaneY(), player.pos.z);
    writeView();
    return;
  }
  const tile = earthTileFor(lat, lon);
  const baked = await fetch(worldsUrl(`${tile.id}.json`), { method: 'HEAD', cache: 'no-store' })
    .then((r) => r.ok && (r.headers.get('content-type') || '').includes('json'))
    .catch(() => false);
  let id = baked ? tile.id : null;
  if (!id) {
    // Loaded here if need be: inside a close-up nothing else asks for it
    const manifest = await loadSwitchManifest().catch(() => null);
    if (!manifest) {
      status.textContent = 'The map of Earth could not be loaded. Try again in a moment.';
      return;
    }
    id = startTileFor(lat, lon, manifest);
  }
  if (!id) {
    status.textContent = 'That is open sea: there is no ground to stand on.';
    return;
  }
  const view = state.camMode === 'diorama' ? '&view=iso' : '';
  window.location.href = `/index.html?world=${id}&at=${lat.toFixed(5)},${lon.toFixed(5)}${view}`;
}

// On Earth, offer the close-up of where the explorer stands, if there is one; inside a
// close-up, offer the way back to the same spot on the planet.
document.getElementById('closeup-link')?.addEventListener('click', (e) => {
  const el = e.currentTarget;
  if (!el.dataset.localId) return;
  e.preventDefault();
  openLocalCloseup(el.dataset.localId, { lat: Number(el.dataset.atLat), lon: Number(el.dataset.atLon) });
});

function updateCloseupLink() {
  const el = document.getElementById('closeup-link');
  if (!el) return;
  const at = explorerLatLon();
  let href = null;
  let text = '';
  let localId = null;
  if (at && world.meta.earth) {
    const c = closeupAt(earthCloseups, at.lat, at.lon);
    if (c) {
      href = closeupHref(c.id, at);
      text = `Enter close-up · ${c.name}`;
      localId = c.local ? c.id : null;
    }
  } else if (at && world.meta.closeup) {
    const m = lonLatToMerc(at.lon, at.lat);
    href = `/index.html?world=${earthTileAt(m.u, m.v).id}&at=${at.lat.toFixed(5)},${at.lon.toFixed(5)}`;
    text = '← Back to the planet here';
  }
  if (!href) {
    el.hidden = true;
    return;
  }
  // A close-up made here opens in-page: a page load would lose one the browser would not keep
  el.dataset.localId = localId ?? '';
  el.dataset.atLat = at.lat;
  el.dataset.atLon = at.lon;
  if (el.getAttribute('href') !== href) el.setAttribute('href', href);
  if (el.textContent !== text) el.textContent = text;
  el.hidden = false;
}

window.__terragrok = {
  summonVehicle,
  toggleMount,
  getVehicle: () => (vehicles.state ? { ...vehicles.state, riding: vehicles.riding } : null),
  loadWorld,
  teleportTo,
  setCameraMode,
  setStyleMode,
  relocateExplorer: relocateExplorerTo,
  getPlayerPos: () => ({ x: player.pos.x, y: player.pos.y, z: player.pos.z }),
  // Names on the map: turn layers on or off, and read back what is drawn
  setLabelLayers: (next) => setLabelLayers(next),
  getShownLabels: () => mapLabelView?.names() ?? [],
  getMinimapLabels: () => minimapLabelView?.names() ?? [],
  getDioramaCenter: () => ({ x: camRig.dioramaCenter.x, y: camRig.dioramaCenter.y, z: camRig.dioramaCenter.z }),
  getCameraY: () => camera.position.y,
  isPinVisible: () => explorerPin.visible,
  setDrillAim(on, zoomFactor = null) {
    drillState.aiming = !!on;
    if (zoomFactor) {
      drillState.zoomFactor = zoomFactor;
      const sel = document.getElementById('sel-drill-zoom');
      if (sel) sel.value = String(zoomFactor);
    }
    document.getElementById('btn-drill-aim')?.classList.toggle('active', drillState.aiming);
    rebuildDrillBoxOverlay();
    rebuildCloseupBox();
  },
  runDrillDown: runDrillDownAtPin,
  getDrillResult: () => drillState.lastResult,
  focusDiorama(x, z, dist = 340) {
    setCameraMode('diorama');
    camRig.dioramaCenter.set(x, getDioramaPlaneY(), z);
    camRig.dioramaDist = dist;
    writeView();
  },
};

init();
