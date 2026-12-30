import * as THREE from 'three';
import './style.css';
import './touchControls.css';
import { swellHeight } from './terrainShader.js';
import { trunksNear } from './props.js';
import { TRUNK_REACH, walkPast } from './trunks.js';
import { aimTrees, openWindow } from './treeKinds.js';
import { ICE_TOP } from './seaIce.js';
import { worldsUrl } from './worldsUrl.js';
import { LAKE_ZONE_MASK, coastBelow, coastSearchPoints, heightOverLake, isCoast, isSeaCell, landMetresPerUnit, landZone, onGlacier, seaMetresPerUnit, seaZone, wadingInSea } from './zones.js';
import { deleteLocal, getLocalFile, hasLocal, isLocalId, listLocal, mergeCloseupLists, saveLocal } from './localCloseups.js';
import { loadAppMode, parseAppMode, revealAllowed } from './appMode.js';
import { installHelpScreen } from './helpScreen.js';
import { installSuggestionBox } from './suggestionBox.js';
import { EARTH_WORLD_ID, startWorld, worldsForMode } from './explorerMode.js';
import { worldSubtitle, worldTitle } from './worldText.js';
import {
  EARTH_WORLD_SPAN,
  closeupAt,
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
import { ISO_DIST, TILE_ID, globeUrl, isoFrom } from './globeTrip.js';
import { aroundPoints, installTouchControls, wantsTouch } from './touchControls.js';
import { createFingers, dragOverGround, readMove, steersByView } from './touchInput.js';
import { headingOf, loadHeading, saveHeading, yawFor } from './heading.js';
import { LAKE_SWIM_DEPTH, VEHICLES, WALK_SPEED, decayCarry, footFloor, seaDepthMetres, seaSwell } from './vehiclePhysics.js';
import { createBergRide } from './bergRide.js';
import { easeSight, seeOver, TOP } from './cameraSight.js';
import { clearSight, fallCarry, fallsOffIce, stopsAtWall } from './iceFront.js';
import {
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
import { createEarth } from './earth/index.js';
import { earthTileFor } from './earthFrame.js';
import { atPole, carryAcross, startTileFor, trueNorthYaw } from './mapSwitch.js';
import { groundMetresPerUnit, loadScaleUnits, niceScale, saveScaleUnits } from './scaleBar.js';
import { createFrameMeter } from './frameMeter.js';
import { createSlowWatch, loadDetail, pixelRatioFor, saveDetail } from './groundDetail.js';
import { formatElevation, formatTemperature, loadChoice, saveChoice } from './units.js';
import { pages } from './pages.js';
import { hiddenParts, hostedGame, isOff, ready } from './kit/hosted.js';

// ---------- Canvas & Camera ----------
const canvas = document.getElementById('scene');
const camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.4, 20000);

let subtitleBase = '';

// ---------- Worlds on offer ----------
let catalog = [];
// The app's mode (app-config.json). Until it has loaded, the mode with the least server, so
// nothing server-bound can start early.
let appMode = parseAppMode('');
let earthCloseups = []; // the close-ups below, merged: single places baked far finer than the planet's tiles
let remoteCloseups = []; // earth_closeups.json
let localCloseups = []; // made in this browser (localCloseups.js)

// ---------- Settings ----------
const state = {
  camMode: 'third', // 'third' | 'first' | 'diorama'
  autoWalk: false, // ` holds W down for you, on foot or aboard
};

// ---------- The Earth ----------
/** A message that stays on the loading screen, over the page, when there is nothing to show under it. */
function showOnLoadingScreen(loading, text) {
  loading.textContent = text;
  loading.style.visibility = 'visible'; // index.html hides it until the mode is known
  loading.classList.remove('hidden'); // and a load that has ended has put it away
}

/** An Earth that cannot be made leaves nothing to run: say why in place of an endless dark page. */
function openEarth(options) {
  try {
    return createEarth(options);
  } catch (err) {
    const loading = document.getElementById('loading');
    const noGraphics = err.message.includes('no 3D graphics');
    showOnLoadingScreen(loading, noGraphics ? `${err.message}. Try another browser, such as Firefox.` : err.message);
    throw err;
  }
}

// The world, its ground and its sky (earth/createEarth.js). It names nothing of the explorer or the
// page: it tells of what happens through `host`, and is told where the explorer is by writeView.
const earth = openEarth({
  canvas,
  camera,
  sources: {
    // A close-up made in this browser is read from IndexedDB (or this page's memory)
    isLocal: isLocalId,
    localFile: getLocalFile,
    // A generated planet's tiles are made by the planet server, if there is one
    serverTiles: () => appMode.has('planets'),
    streamTiles: (body) =>
      fetch('/api/tiles/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
  },
  host: {
    onBusy,
    say: showToast,
    onWorld,
    onSettle: settleOnGround,
    onMapSwitch: carryExplorer,
    onStartAt,
    onArrive: relocateExplorerTo,
  },
});
const { renderer, scene, skyDome, settings, bergs, calving, closeTrees } = earth;
const { allProps, fogDensityFor, syncFogDensity, setFogDensity } = earth;
const { load: loadWorld, startAwayFromHome, loadSwitchManifest, positionAt: worldXZAt } = earth;
const {
  height: sampleHeight,
  bed: sampleBed,
  masks: sampleMasks,
  climate: sampleClimate,
  slopeDeg: sampleSlopeDeg,
  lakeLevel: lakeLevelAt,
  iceCode: sampleIceCode,
  look: sampleLook,
  move: resolveWalk,
  canWalk,
  bounds: worldBounds,
  notSea,
  standHeight,
  clampToWalkable,
  lift: liftAt,
  snowy: snowyAt,
  coldRock: coldRockAt,
} = earth.ground;
const groundTerrain = earth.terrain;
const seaIceUnder = earth.seaIce.under;

if (import.meta.env.DEV) window.__calveNow = () => calving.breakSoon();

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
const swellAt = seaSwell(groundTerrain, calving.swellAt);
const vehicles = createVehicles({ scene, terrain: groundTerrain, swell: swellAt, bergs });

/** The height of the sea's surface as the icebergs float on it (SEA_GLSL in iceShaders.js). */
function seaLevelAt(x, z) {
  const { position, scale } = earth.waterMesh;
  return swellHeight((x - position.x) / scale.x, (z - position.z) / scale.x, clock.elapsedTime) + calving.swellAt(x, z).y;
}
// The explorer standing on an iceberg
const bergRide = createBergRide({ field: bergs, waterAt: seaLevelAt, vScale: () => settings.vScale });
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
  const overhead = state.camMode === 'diorama';
  const focus = overhead ? camRig.dioramaCenter : player.pos;
  earth.setOverhead(overhead);
  earth.setFocus(focus.x, focus.z, player.pos.x, player.pos.z, focus.y);
}
// What the ground adds to the following camera's pitch and takes from its distance (cameraSight.js)
const sight = { lift: 0, cut: 0 };

// ---------- Input Handling ----------
const keys = new Set();
// What the touch controls ask for: amounts in -1..1 (touchControls.js)
const touchMove = { forward: 0, right: 0, sprint: false, jump: false, byView: false };
const forTouch = wantsTouch(window.location.search, window.matchMedia('(pointer: coarse)').matches);
let detail = loadDetail({ phone: forTouch }); // full or simple ground, and whether to watch the speed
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
  if (!earth.world) return { u: 0.5, v: 0.5, cx: 0, cz: 0, boxSpan: 1200 };
  const span = earth.world.meta.worldSpan;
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
  const m = earth.world.meta;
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
  const shown = Boolean(earth.world?.meta?.earth && closeupUi.aiming && state.camMode === 'diorama');
  const button = document.getElementById('btn-closeup-aim');
  button?.classList.toggle('active', shown);
  if (button) button.textContent = shown ? 'Hide box' : 'Show box';
  if (!shown) return;
  const liftY = Math.max(earth.world.meta.worldSpan * 0.0022, 1.5);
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
  section.hidden = isOff('closeups') || !earth.world?.meta?.earth;
  if (section.hidden) closeupUi.aiming = false;
  rebuildCloseupBox();
}

const closeupHref = (id, at) => `${pages.ground}?world=${encodeURIComponent(id)}&at=${at.lat.toFixed(5)},${at.lon.toFixed(5)}`;

/** Re-reads both lists and redraws what shows them. */
async function refreshCloseups() {
  if (isOff('closeups')) return;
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
  const c = earth.world?.meta?.closeup;
  if (c) {
    const p = closeupXZ({ lat: c.latDeg, lon: c.lonDeg, km: c.km }, at.lat, at.lon);
    if (p.inside) relocateExplorerTo(p.x, p.z);
  }
  history.replaceState(null, '', `${pages.ground}?world=${encodeURIComponent(id)}`);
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
  if (isOff('closeups')) return;
  const status = document.getElementById('closeup-status');
  const button = document.getElementById('btn-closeup-create');
  const cancelButton = document.getElementById('btn-closeup-cancel');
  const name = document.getElementById('closeup-name').value.trim();
  const at = explorerLatLon();
  if (!at || !earth.world?.meta?.earth || closeupUi.busy) return;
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
  if (!DRILLDOWN_UI_ENABLED || !earth.world || !drillState.aiming || state.camMode !== 'diorama') return;
  const { cx, cz, boxSpan } = getClampedDrillCenterUV();
  const liftY = Math.max(earth.world.meta.worldSpan * 0.0022, 1.5);
  drillBoxGroup = buildTerrainBoxMesh(cx, cz, boxSpan, '#38f2d8', 0.10, liftY);
  scene.add(drillBoxGroup);
}

function rebuildDrillChildrenOverlay() {
  disposeGroup(drillChildrenGroup);
  drillChildrenGroup = null;
  if (!DRILLDOWN_UI_ENABLED || !earth.world) return;
  const children = catalog.filter((w) => w?.drillOrigin?.parentWorldId === earth.world.meta.id);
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
        a.href = `${pages.ground}?world=${encodeURIComponent(ch.id)}`;
        a.textContent = `★ ${d.zoomFactor}× (${d.pixelM.toFixed(1)}m/px) ⚡`;
        a.title = `Instant open cached ${d.zoomFactor}× sub-region (${ch.lakeCount ?? 0} lakes, ${ch.riverCount ?? 0} rivers)`;
        list.appendChild(a);
      });
    }
  }

  if (!children.length) return;
  const g = new THREE.Group();
  const span = earth.world.meta.worldSpan;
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
    const curVal = earth.world?.meta?.id || select.value;
    select.replaceChildren(...catalog.map((w) => new Option(worldTitle(w), w.id)));
    if (curVal && catalog.some((w) => w.id === curVal)) select.value = curVal;
  }
}

async function runDrillDownAtPin() {
  if (!DRILLDOWN_UI_ENABLED || !appMode.has('planets') || !earth.world || drillState.running) return;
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
        parentWorldId: earth.world.meta.id,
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
  return Math.max((earth.world?.meta?.maxElev || 160) * settings.vScale * 0.22, 20);
}

function pickTerrainAtNdc(ndcX, ndcY) {
  if (!earth.world) return null;
  pickRaycaster.setFromCamera({ x: ndcX, y: ndcY }, camera);
  const o = pickRaycaster.ray.origin;
  const d = pickRaycaster.ray.direction;
  if (d.y >= -1e-4) return null;

  const bounds = worldBounds();
  const maxY = Math.max(Math.max(earth.world.meta.maxElev, earth.atlas ? 460 : 0) * settings.vScale + 30, 60);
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
  if (!earth.world) return false;
  // A pin dropped on a ghost / unsynthesized tile is ignored rather than snapped elsewhere
  if (earth.atlas && !canWalk(x, z)) return false;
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
  if (earth.atlas) earth.tileStream.poke();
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
  if (k === 'v') setStyleMode((settings.styleMode + 1) % 3);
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
    if (!hit || (earth.atlas && !canWalk(hit.x, hit.z))) return; // not loaded: a rider keeps their ride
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

// ---------- What the Earth tells of (the `host` it was given) ----------
/** Tiles or the sea ice came or changed: stand the explorer and vehicle on them. */
function settleOnGround() {
  // (not standHeight, which is over the sea: a swimmer would jump each time that far tiles come)
  if (player.grounded) player.pos.y = footFloor(groundTerrain, player.pos.x, player.pos.z);
  vehicles.reground();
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

function onBusy(busy) {
  if (busy) vehicles.release();
  document.getElementById('loading').classList.toggle('hidden', !busy);
}

/** Give a world its place in the page. One opened from scratch also puts the explorer at its plains. */
function onWorld(worldId, data, swapped) {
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
      planetLink.href = `${pages.map}?earth=1`;
      planetLink.textContent = appMode.has('planets') ? '← Earth Map' : '← Earth';
      planetLink.onclick = () => {
        const map = state.camMode === 'diorama';
        const { lat, lon } = map ? explorerLatLon(camRig.dioramaCenter.x, camRig.dioramaCenter.z) : explorerLatLon();
        planetLink.href = globeUrl({ lat, lon, home: earth.world.meta.id, iso: map ? { dist: camRig.dioramaDist } : null });
      };
    } else if (meta.closeup) {
      // A close-up of a place on Earth: back to the Earth map, pinned there
      planetLink.href = `${pages.map}?earth=${meta.closeup.latDeg.toFixed(4)},${meta.closeup.lonDeg.toFixed(4)}`;
      planetLink.textContent = appMode.has('planets') ? '← Earth Map' : '← Earth';
    } else if (meta.planetOrigin) {
      const { seed, archetype, geoTimeMyr } = meta.planetOrigin;
      // Back to the same moment of the planet's history this world was cut from
      const time = Number(geoTimeMyr) ? `&time=${encodeURIComponent(Math.round(geoTimeMyr))}` : '';
      planetLink.href = `${pages.map}?seed=${encodeURIComponent(seed)}&archetype=${encodeURIComponent(archetype || 'earth')}${time}`;
      planetLink.textContent = `← Planet #${seed}`;
    } else {
      planetLink.href = pages.map;
      planetLink.textContent = appMode.has('planets') ? 'Spherical Planet Mode →' : '← Earth';
    }
  }
  const parentLink = document.getElementById('link-parent');
  if (parentLink) {
    if (meta.drillOrigin?.parentWorldId) {
      parentLink.href = `${pages.ground}?world=${encodeURIComponent(meta.drillOrigin.parentWorldId)}`;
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

/** The ground at (x, z) is about to be put there: go there. */
function onStartAt(x, z) {
  player.pos.x = x;
  player.pos.z = z;
  camRig.dioramaCenter.x = x;
  camRig.dioramaCenter.z = z;
  writeView();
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

// ---------- Teleport & Modes ----------
function teleportTo(landmarkKey) {
  vehicles.release();
  if (!earth.world) return;
  closeTrees.clear();
  const pt = earth.world.meta.landmarks[landmarkKey] || [0.5, 0.5];
  const rawX = (pt[0] - 0.5) * earth.world.meta.worldSpan;
  const rawZ = (pt[1] - 0.5) * earth.world.meta.worldSpan;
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
  const peak = earth.world.meta.landmarks.peak || [0.5, 0.5];
  const px = (peak[0] - 0.5) * earth.world.meta.worldSpan;
  const pz = (peak[1] - 0.5) * earth.world.meta.worldSpan;
  if (landmarkKey !== 'peak') {
    const dx = px - x;
    const dz = pz - z;
    camRig.yaw = Math.atan2(dx, dz) + Math.PI;
    player.yaw = Math.atan2(dx, dz);
  }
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
  if (mode !== 'diorama') setCameraNear(CAMERA_NEAR);
  document.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('active', b.dataset.cam === mode));

  // Back from a map panned far from the pin: the tiles around the pin are no longer loaded, so
  // land where the map was looking instead
  if (mode !== 'diorama' && earth.world?.meta?.earth && earth.atlas && !aboard && !canWalk(player.pos.x, player.pos.z)) {
    if (canWalk(camRig.dioramaCenter.x, camRig.dioramaCenter.z)) relocateExplorerTo(camRig.dioramaCenter.x, camRig.dioramaCenter.z);
  }
  // Diorama pin can sit on the visual rim; snap inward before walking so the AABB clamp isn't an "invisible wall"
  if (mode !== 'diorama' && earth.world && !aboard) {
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
  if (drillChildrenGroup) drillChildrenGroup.visible = mode === 'diorama';
  rebuildDrillBoxOverlay();
  rebuildCloseupBox();
  syncMinimapUi();
}

function setStyleMode(styleIdx) {
  earth.set('styleMode', styleIdx);
  showStyle();
}

/** The button of the style that is on. */
function showStyle() {
  document.querySelectorAll('[data-style]').forEach((b) => b.classList.toggle('active', Number(b.dataset.style) === settings.styleMode));
}

// ---------- Full or simple ground (groundDetail.js) ----------
/** The Earth fills the window, with as many pixels as the ground's detail allows. */
function fillWindow() {
  earth.resize(window.innerWidth, window.innerHeight, pixelRatioFor(detail.simple, window.devicePixelRatio));
}

function showDetail() {
  fillWindow();
  earth.set('simple', detail.simple);
  document.querySelectorAll('[data-detail]').forEach((b) => b.classList.toggle('active', (b.dataset.detail === 'simple') === detail.simple));
}

/** `kept` is what to remember: the visitor's choice, or 'slow'. */
function setDetail(kept) {
  detail = { simple: kept !== 'full', watch: false };
  saveDetail(kept);
  showDetail();
}

const slowWatch = createSlowWatch();
document.addEventListener('visibilitychange', slowWatch.reset);

/** Each frame: a phone too slow for the full ground gets the simple one. */
function watchSpeed(now) {
  if (!detail.watch || !earth.world || !slowWatch.frame(now)) return;
  setDetail('slow');
  showToast('Simple ground is on, for speed. To change it: menu, More, Ground Detail', 6000);
}

/** The sun's height beside its slider. */
function showSunHeight() {
  document.getElementById('sun-val').textContent = `${Math.round(settings.sunElevDeg)}°`;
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
  b.addEventListener('click', () => {
    if (isOff('landmarks')) return;
    teleportTo(b.dataset.tp);
  })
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
  earth.set('sunElevDeg', Number(e.target.value));
  showSunHeight();
});
document.getElementById('vscale-slider').addEventListener('input', (e) => {
  earth.set('vScale', Number(e.target.value));
  document.getElementById('vscale-val').textContent = `${settings.vScale.toFixed(2)}×`;
  if (earth.world) player.pos.y = standHeight(player.pos.x, player.pos.z);
  vehicles.reground();
  rebuildDrillBoxOverlay();
  rebuildCloseupBox();
  rebuildDrillChildrenOverlay();
});
document.getElementById('world-select').addEventListener('change', (e) => loadWorld(e.target.value));

function syncWorldCacheActions() {
  const wrap = document.getElementById('world-cache-actions');
  const bmBtn = document.getElementById('btn-bookmark-world');
  if (!wrap || !earth.world) return;
  const isSynth = appMode.has('planets') && Boolean(earth.world.meta?.planetOrigin || earth.world.meta?.drillOrigin);
  wrap.style.display = isSynth ? 'flex' : 'none';
  if (bmBtn) {
    bmBtn.textContent = earth.world.meta?.bookmarked ? '★ Bookmarked' : '☆ Bookmark';
  }
}

document.getElementById('btn-bookmark-world')?.addEventListener('click', async () => {
  if (!appMode.has('planets') || !earth.world?.meta?.id) return;
  try {
    const next = !earth.world.meta.bookmarked;
    const resp = await fetch(`/api/worlds/${encodeURIComponent(earth.world.meta.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookmarked: next }),
    });
    const data = await resp.json();
    if (!resp.ok || !data.ok) throw new Error(data.error || 'Bookmark failed');
    earth.world.meta.bookmarked = !!data.world?.bookmarked;
    const catEntry = catalog.find((w) => w.id === earth.world.meta.id);
    if (catEntry) catEntry.bookmarked = earth.world.meta.bookmarked;
    syncWorldCacheActions();
  } catch (err) {
    window.alert(err.message || 'Bookmark failed (is Stage 2 server running?)');
  }
});

document.getElementById('btn-delete-world')?.addEventListener('click', async () => {
  if (!appMode.has('planets') || !earth.world?.meta?.id) return;
  if (!earth.world.meta.planetOrigin && !earth.world.meta.drillOrigin) {
    window.alert('Only synthesized / drilled worlds can be deleted from here.');
    return;
  }
  if (!window.confirm(`Delete "${earth.world.meta.title || earth.world.meta.id}" from disk?`)) return;
  try {
    const resp = await fetch(`/api/worlds/${encodeURIComponent(earth.world.meta.id)}?cascade=1`, { method: 'DELETE' });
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
    if (earth.world) {
      camRig.dioramaCenter.set(player.pos.x, getDioramaPlaneY(), player.pos.z);
      camRig.dioramaDist = Math.max(camRig.dioramaDist, Math.min(earth.world.meta.worldSpan * 0.55, 2400));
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
  if (isOff('goTo')) return;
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
  fillWindow();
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
    if (earth.world) updateTelemetry();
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
  if (!earth.world) return;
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
      earth.atlas,
      target.x,
      target.y,
      target.z,
      camRig.yaw,
      camRig.pitch,
      Math.max(camRig.dist, vehicles.viewDistance),
      vehicles.cameraFloor,
      settings.vScale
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
  if ((!player.grounded && !player.waterJump) || wallSideAt(earth.atlas, x, z) === 'ice') return false;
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
  if (!settings.trees) return trunks; // none are drawn
  closeTrees.trunksNear(x, z, TRUNK_REACH, y, settings.vScale, trunks);
  for (const g of allProps()) if (g.visible) trunksNear(g, x, z, TRUNK_REACH, y, settings.vScale, trunks);
  return trunks;
}

/** One step on foot: resolveWalk, but round the trunks of trees, and from the water not up an ice wall
 *  nor into an iceberg; along it if one can. */
function footStep(toX, toZ) {
  const { x, z } = player.pos;
  const { x: nextX, z: nextZ } = walkPast(x, z, toX, toZ, trunksHere());
  for (const [tx, tz] of [[nextX, nextZ], [nextX, z], [x, nextZ]]) {
    if (stopsAtBerg(x, z, tx, tz)) continue;
    if (!stopsAtWall(earth.atlas, x, z, tx, tz, player.pos.y, settings.vScale, player.seaJump)) return resolveWalk(x, z, tx, tz);
  }
  return { x, z, blocked: false };
}

function updateOnFoot(dt, forwardInput, rightInput, sprint, jump) {
  if (player.grounded) {
    player.seaJump = false;
    player.waterJump = false;
    player.offIce = false;
  }
  const fromSide = wallSideAt(earth.atlas, player.pos.x, player.pos.z);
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
    toSide: wallSideAt(earth.atlas, player.pos.x, player.pos.z),
    y: player.pos.y / settings.vScale,
    floorY: Math.max(floorY, 0) / settings.vScale,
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
    const fall = fallCarry(earth.atlas, x, z, player.carryHeading, player.pos.y - floorY, player.velY, player.carry);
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
  else if (hitMapEdge && moving) player.activity = earth.atlas ? 'TERRAIN LOADING' : 'MAP EDGE';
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
  if (!earth.world || state.camMode === 'diorama') {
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
  if (!earth.world || vehicles.riding || state.camMode === 'diorama' || !player.grounded) return;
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
  if (v.blocked === 'edge') player.activity = earth.atlas ? 'TERRAIN LOADING' : 'MAP EDGE';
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
  if (!earth.world) return;
  const pt =
    state.camMode === 'diorama'
      ? dioramaCursorHit || camRig.dioramaCenter
      : player.pos;
  const ground = sampleHeight(pt.x, pt.z);
  const lift = liftAt(pt.x, pt.z) * settings.vScale;
  const onSeaIce = seaIceUnder(pt.x, pt.z);
  // Ice behind a wall is drawn higher than it is, and that on the sea is at the sea's level
  const elev = onSeaIce ? 0 : ground - lift;
  const slope = sampleSlopeDeg(pt.x, pt.z);
  const m = sampleMasks(pt.x, pt.z);
  const clim = sampleClimate(pt.x, pt.z);
  const hNorm = elev / Math.max(earth.world.meta.maxElev * settings.vScale, 1);

  // The explorer's own height, not the ground's below: in a glider that is the altitude, and in
  // a boat the water's surface rather than the sea bed. The map view reads the ground it points at.
  // On a lake both read its surface: the bed under it is cut to a drawn depth, not a real one
  const lakeTop = m.lake > 0.4 ? lakeLevelAt(pt.x, pt.z) : null;
  const over = heightOverLake(state.camMode === 'diorama' ? ground : player.pos.y, lakeTop);
  const drawn = onSeaIce ? Math.max(0, over - ICE_TOP * settings.vScale) : over;
  // Real places are drawn to a scale: show the real height, not world units. The sea floor has a
  // scale of its own, and only where it is the true floor (seaMetresPerUnit)
  const scaleMeta = earth.world?.meta;
  const metresPerUnit = landMetresPerUnit(scaleMeta);
  // Dry land below sea level reads in real metres too (-130 m in the Qattara Depression)
  const onLand = drawn > 0 || notSea(pt.x, pt.z);
  const shown = onLand ? drawn - lift : drawn;
  let shownM = onLand ? (shown / (settings.vScale || 1)) * metresPerUnit : (shown / (settings.vScale || 1)) * seaMetresPerUnit(scaleMeta);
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
    coastBelow(earth.world.meta),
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
    const snowy = snowyAt(pt.x, pt.z, elev / (settings.vScale || 1), slope, clim);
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
  const north = trueNorthYaw(earth.world.meta, pt.x, pt.z);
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
  const stream = earth.tileStream?.describe() || '';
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
  earth.frame(dt, t);
  updateMovement(dt);
  writeView();
  earth.afterMove(dt, t);

  explorerMiddle.set(player.pos.x, player.pos.y + (vehicles.riding ? 2.5 : 1.65), player.pos.z);
  const aloft = vehicles.riding ? VEHICLES[vehicles.kind].medium === 'air' : !player.grounded;
  const up = aloft ? Math.max(0, player.pos.y - sampleHeight(player.pos.x, player.pos.z)) : 0;
  aimTrees({
    on: state.camMode === 'third',
    eye: camera.position,
    me: explorerMiddle,
    riding: vehicles.riding,
  });
  if (earth.world) closeTrees.update({
    x: player.pos.x,
    z: player.pos.z,
    vScale: settings.vScale,
    isometric: state.camMode === 'diorama',
    topographic: settings.styleMode === 2,
    height: up,
  });

  updateTelemetry();
  earth.render();
  if (earth.world && minimapShowing()) drawMinimap();
  if (earth.world) updateMapLabels();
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
      const grassWas = earth.grassObj?.mesh.visible;
      const closeTreesWere = closeTrees.group.visible;
      const explorerWas = explorer.visible;
      const skyWas = skyDome.visible;
      if (earth.grassObj) earth.grassObj.mesh.visible = false;
      closeTrees.group.visible = false;
      explorer.visible = false;
      skyDome.visible = false;
      setFogDensity(fogDensityFor(true));
      openWindow(false);
      try {
        draw();
      } finally {
        openWindow(true);
        if (earth.grassObj) earth.grassObj.mesh.visible = grassWas;
        closeTrees.group.visible = closeTreesWere;
        explorer.visible = explorerWas;
        skyDome.visible = skyWas;
        syncFogDensity();
      }
    }
  );
}

// ---------- Names on the map (mapLabels.js): countries, cities, lakes and rivers ----------
const labelSettings = hostedGame()?.names ?? loadLabelSettings();
const labelData = {}; // file (LAYER_FILES) -> the fetch's promise, then its index
const elMapLabels = document.getElementById('map-labels');
let labelLoads = 0; // counts layers arriving, so the views choose again at once
const labelXZ = new Map(); // label id -> where it is in this world, or null
let labelXZWorld = null;
const labelVec = new THREE.Vector3();
const LABEL_PICK_MS = 140;

/** Names are for the real Earth: its tiles and its close-ups. */
function namesAvailable() {
  return Boolean(earth.world?.meta?.earth || earth.world?.meta?.closeup);
}

function syncNamesSection() {
  // A game that says which names are shown leaves the player no switch for them
  const canSwitch = namesAvailable() && !hostedGame()?.names;
  const section = document.getElementById('section-names');
  if (section) section.hidden = !canSwitch;
  // The mini-help's "N Names" too: on a generated world there are no names to turn on
  const hint = document.getElementById('help-names-hint');
  if (hint) hint.hidden = !canSwitch;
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
  if (hostedGame()?.names) return; // the game's, not the player's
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
  return groundMetresPerUnit(earth.world?.meta, lat) / 1000;
}

/** Where a name is in this world, standing on the ground (the sea's surface over water), or null
 *  when it is outside it. */
function labelGround(label) {
  if (labelXZWorld !== earth.world) {
    labelXZ.clear();
    labelXZWorld = earth.world;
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
        reach: earth.world.meta.closeup ? 1 : Math.min(3, Math.ceil(viewUnits / EARTH_WORLD_SPAN) + 1),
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
  if (earth.world && state.camMode === 'diorama') {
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
      if (px > 0) bar = niceScale((len * groundMetresPerUnit(earth.world.meta, where?.lat)) / px, SCALE_BAR_MAX_PX, scaleUnits);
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

/** May a page that a game runs open this world? Only tiles of the Earth: no close-up, no other planet. */
function hostedMayOpen(worldId) {
  return TILE_ID.test(worldId ?? '');
}

/** Hide what a game has switched off and no world brings back. */
function hideWhatIsOff() {
  if (isOff('worldList')) document.getElementById('section-world').hidden = true;
  if (isOff('landmarks')) document.getElementById('section-landmarks').hidden = true;
  if (isOff('suggestions')) for (const b of document.querySelectorAll('[data-suggest-open]')) b.hidden = true;
}

async function init() {
  if (hostedGame() && !hostedMayOpen(new URLSearchParams(window.location.search).get('world'))) {
    window.location.replace(pages.map);
    return;
  }
  // A game sees the Earth only, whatever this site offers
  appMode = hostedGame() ? parseAppMode('{"mode":"earth"}') : await loadAppMode();
  // Without a planet generator a bare /index.html has nothing to show: go straight to Earth
  if (!appMode.has('planets') && !new URLSearchParams(window.location.search).get('world')) {
    window.location.replace(pages.map);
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
    window.location.replace(pages.map);
    return;
  }
  const startId = start.worldId;

  const select = document.getElementById('world-select');
  select.replaceChildren(...catalog.map((w) => new Option(worldTitle(w), w.id)));
  select.value = startId;

  revealAllowed(document, appMode);
  installHelpScreen(appMode, 'explorer', forTouch, hiddenParts());
  hideWhatIsOff();
  if (!isOff('suggestions')) {
    installSuggestionBox({
      // Where the visitor is, kept with the note: it is often what the note is about
      getPlace: () => {
        const at = explorerLatLon();
        return [earth.world?.meta?.id || '', at ? formatLatLonPrecise(at.lat, at.lon) : '', state.camMode].filter(Boolean).join(' · ');
      },
      onSent: showToast,
    });
  }
  if (forTouch) startTouchControls();
  // The close-up section also depends on the world (Earth only): keep it hidden until loadWorld decides
  syncCloseupSection();
  if (!appMode.has('planets')) {
    const planetLink = document.getElementById('link-planet');
    planetLink.href = pages.map;
    planetLink.textContent = '← Earth';
  }

  try {
    await loadWorld(startId);
  } catch (err) {
    // With no world there is nothing to draw, and the Earth's own word of it is soon gone
    console.error('[start] could not open', startId, err);
    showOnLoadingScreen(document.getElementById('loading'), `This world could not be opened. Reload the page to try again, or go back to the Earth map at ${pages.map}.`);
    return;
  }
  // An Earth link can name the place inside the tile to start at: &at=lat,lon
  const at = (new URLSearchParams(window.location.search).get('at') || '').split(',').map(Number);
  if (earth.world?.meta?.earth && at.length === 2 && at.every(Number.isFinite)) {
    // On whichever map this tile is (a Mercator tile reaches past the polar switch)
    const p = worldXZAt(at[0], at[1]);
    const half = EARTH_WORLD_SPAN / 2;
    if (p && Math.abs(p.x) <= half && Math.abs(p.z) <= half) relocateExplorerTo(p.x, p.z);
    else if (p) {
      await startAwayFromHome(p).catch((err) => console.warn('[start] could not start at', at.join(','), err.message));
    }
  } else if (earth.world?.meta?.closeup && at.length === 2 && at.every(Number.isFinite)) {
    const c = earth.world.meta.closeup;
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
  document.getElementById('sun-slider').value = '26';
  earth.set('sunElevDeg', 26);
  showSunHeight();
  animate(performance.now());
  touchControls?.hint();
  vehicles.preload(); // once the world is up, so as not to hold up its files
  if (hostedGame()) ready({ earth, where: () => explorerLatLon(), view: () => (state.camMode === 'diorama' ? 'map' : 'ground'), say: showToast });
}

/** Face the way the page was left facing, as for the globe and back. Opening a world aims the view
 *  from its plains at its highest peak, which means nothing at the place a link names. */
function resumeHeading() {
  const heading = isRealPlace() ? loadHeading() : null;
  if (heading === null) return;
  camRig.yaw = yawFor(heading, trueNorthYaw(earth.world.meta, player.pos.x, player.pos.z));
  player.yaw = camRig.yaw + Math.PI;
}

window.addEventListener('pagehide', () => {
  if (!isRealPlace()) return;
  const map = state.camMode === 'diorama';
  const at = map ? camRig.dioramaCenter : player.pos;
  saveHeading(headingOf(map ? camRig.dioramaYaw : camRig.yaw, trueNorthYaw(earth.world.meta, at.x, at.z)));
});

/** Is the world on screen Earth, or a close-up of it: one with a true north? */
function isRealPlace() {
  return Boolean(earth.world?.meta?.earth || earth.world?.meta?.closeup);
}

/** The latitude and longitude of a point of the world (the explorer's, if none is given), or
 *  null on a world that is not Earth. Exact, not estimated: Earth's tiles and close-ups are
 *  cut from the Mercator or a polar map (earthFrame.js), so position in one is position on the globe. */
function explorerLatLon(x = player.pos.x, z = player.pos.z) {
  return earth.latLonAt(x, z);
}

function syncGeoPanel() {
  const panel = document.getElementById('geo');
  if (panel) panel.hidden = !(earth.world?.meta?.earth || earth.world?.meta?.closeup);
  const game = hostedGame();
  if (!game) return;
  const goTo = !isOff('goTo');
  document.getElementById('geo-form').hidden = !goTo;
  document.getElementById('geo-status').hidden = !goTo;
  document.getElementById('geo-here').hidden = !game.latLon;
  if (!goTo && !game.latLon) panel.hidden = true;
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
  window.location.href = `${pages.ground}?world=${id}&at=${lat.toFixed(5)},${lon.toFixed(5)}${view}`;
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
  if (isOff('closeups')) {
    el.hidden = true;
    return;
  }
  const at = explorerLatLon();
  let href = null;
  let text = '';
  let localId = null;
  if (at && earth.world.meta.earth) {
    const c = closeupAt(earthCloseups, at.lat, at.lon);
    if (c) {
      href = closeupHref(c.id, at);
      text = `Enter close-up · ${c.name}`;
      localId = c.local ? c.id : null;
    }
  } else if (at && earth.world.meta.closeup) {
    const m = lonLatToMerc(at.lon, at.lat);
    href = `${pages.ground}?world=${earthTileAt(m.u, m.v).id}&at=${at.lat.toFixed(5)},${at.lon.toFixed(5)}`;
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
