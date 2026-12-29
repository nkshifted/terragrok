import * as THREE from 'three';
import { blankEdgeTexture, createSkyDome, createTerrainMaterial, createWaterMaterial, oneCellIceTexture, oneCellLookTexture, setSimpleGround } from '../terrainShader.js';
import { buildLakeSystem, buildRiverSystem } from '../rivers.js';
import { createGrassField } from '../grass.js';
import { buildWorldProps, updatePropsTransform } from '../props.js';
import { createCloseTrees } from '../closeTrees.js';
import { canGrow, inAmericas, inNipaRange, inShallows, isWet, isYoung, LOW_SHORE_M } from '../treeRules.js';
import { createVolcanoFx } from '../volcanoFx.js';
import { buildTerrainClipmapGeometry } from '../clipmap.js';
import { createTileStreamController, farTilesNow } from '../tileStream.js';
import { buildWithin, decorSignature, nearestFirst, sameWindow } from '../chartWork.js';
import { nextTask } from '../nextTask.js';
import { iceCodeAt, isMountainIce, tileIce } from '../iceLayer.js';
import { iceCoverFromAlpha } from '../iceShading.js';
import { fbm3, lookCodeAt, LOOKS, lookShift, seasonOf, tileLook } from '../landLooks.js';
import { createRegions, GIVE_UP_MS, inTime } from '../regionFiles.js';
import { loadTileRasters } from '../tilePack.js';
import { isColdRock } from '../snowLine.js';
import { createIceFrontClient, createWorkerRecord } from '../iceFrontClient.js';
import { createIceScenery } from '../iceScenery.js';
import { createFloePattern, createIceGrid, createSeaIceMap } from '../seaIce.js';
import { createSeaIceGround } from '../seaIceGround.js';
import { createSeaIceScenery, reachesSeaIce } from '../seaIceScenery.js';
import { WORLDS_BASE } from '../worldsUrl.js';
import { isSeaCell, isSnowy, LAKE_ZONE_MASK, landMetresPerUnit, seaMetresPerUnit } from '../zones.js';
import { closeupLatLon, closeupXZ, mercToLonLat } from '../earthGrid.js';
import { SURF_CELLS, surfRaster } from '../surf.js';
import { footFloor, NOT_SEA_MASK, underSea } from '../vehiclePhysics.js';
import { createBergField } from '../icebergs.js';
import { createCalving } from '../iceCalving.js';
import { wallBetween, wallDepth } from '../iceFront.js';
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
} from '../seamAtlas.js';
import { frameOf } from '../earthFrame.js';
import { createPoleMarker, disposePoleMarker, poleMarkerPlacement } from '../poleMarker.js';
import { carryAzimuth, switchManifestOf, switchTarget } from '../mapSwitch.js';
import { makeFetchFile } from './fetchFile.js';
import { createFrameCalls } from './frameCalls.js';
import { distanceMetres } from './geo.js';
import { createPlaced } from './placed.js';

// The river mask above which a point is in the river, not on its bank: as for whoever walks there
const RIVER_WATER_MASK = 0.42;
/** The latitude at which the Mercator map ends, north and south. */
const MERCATOR_LIMIT_DEG = mercToLonLat(0, 0).lat;

/** What the Earth looks at until it is told (setFocus): the middle of the home tile, where its map has 0, 0. */
export function startFocus(_meta) {
  return { x: 0, z: 0 };
}

function makeRenderer(canvas) {
  try {
    return new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  } catch (cause) {
    throw new Error('This browser has no 3D graphics (WebGL)', { cause });
  }
}

/**
 * The Earth: its ground, sea, ice, trees and sky, the tiles that stream in, and what can be asked of
 * the ground. It knows nothing of who uses it: it is told where they look (setFocus, setOverhead), and
 * tells them what happens through `host`. Its user runs the frames: each one is setFocus, `frame`, the
 * user's own movement, setFocus again, `afterMove`, `render`.
 * @param {object} options
 * @param {HTMLCanvasElement} options.canvas
 * @param {THREE.PerspectiveCamera} options.camera  the caller's own
 * @param {boolean} [options.simple]  the simple ground (groundDetail.js)
 * @param {boolean} [options.trees]  false: no trees, bushes and rocks. This and the next two are settings too:
 *        `set` changes them later
 * @param {boolean} [options.grass]  false: no grass
 * @param {boolean} [options.volcanoes]  false: no smoke, glow and lava at the volcanoes
 * @param {string} [options.tiles]  the address of the folder its files are in
 * @param {object} [options.sources]  what does not come from there, all optional
 * @param {(worldId: string) => boolean} [options.sources.isLocal]  is it a world the caller has the files of?
 * @param {(worldId: string, suffix: string) => Promise<ArrayBuffer | null>} [options.sources.localFile]  one of them
 * @param {() => boolean} [options.sources.serverTiles]  is there a server that makes a generated planet's tiles?
 * @param {(body: {homeWorldId: string, x: number, z: number}) => Promise<Response>} [options.sources.streamTiles]
 *        asks it for the tiles round (x, z)
 * @param {object} [options.host]  callbacks, all optional: see `host` below
 * @throws {Error} if the browser has no 3D graphics
 */
export function createEarth({ canvas, camera, tiles = WORLDS_BASE, simple = false, trees = true, grass = true, volcanoes = true, sources = {}, host: givenHost = {} }) {
  /** Every file of the worlds folder that the Earth reads comes through here. */
  const fetchFile = makeFetchFile({ tiles, sources });
  /** The same, for the files it can do without: regions and sea ice. */
  const fetchExtra = (name) => fetchFile(name, { giveUpMs: GIVE_UP_MS });

  const renderer = makeRenderer(canvas);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  // Smoke, glow and lava for the active volcanoes in view (see refreshVolcanoFx)
  const volcanoHolder = sceneryHolder(volcanoes);
  const volcanoFx = createVolcanoFx(volcanoHolder);
  // The trees and plants round the explorer
  const closeTreeHolder = sceneryHolder(trees);
  const closeTrees = createCloseTrees(closeTreeHolder, closeGround);
  // The walls at the ice fronts (iceFront.js), when the atlas has any
  const iceScenery = createIceScenery(scene);
  // The ice on the polar seas (seaIce.js). The pattern and the cover are kept for good, the grid is
  // that of the sea on screen; null where there is no ice. See refreshSeaIce
  const seaIceScenery = createSeaIceScenery(scene);
  const seaIceMap = createSeaIceMap({ file: fetchExtra });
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

  // Lights (driving multi-tier trees, boulders & explorer character)
  const hemiLight = new THREE.HemisphereLight('#b9dcff', '#4b5a40', 0.92);
  scene.add(hemiLight);
  const sunLight = new THREE.DirectionalLight('#fff3dc', 1.85);
  sunLight.castShadow = !simple;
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
  // `earth.settings`: read them there, and change them with `earth.set`, which also applies them.
  const state = {
    styleMode: 0, // 0 high-detail | 1 faceted diorama | 2 topo
    sunElevDeg: 28,
    sunAzimDeg: 48,
    vScale: 1.0,
    simple, // the simple ground (groundDetail.js)
    trees, // the trees, bushes and rocks of every tile, and the close trees
    grass,
    volcanoes, // their smoke, glow and lava
  };

  // ---------- What the world knows of its user ----------
  // The world's functions name no player, camera rig, panel or page. They tell their user what happens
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
    /** The map is switched: move to the same places on the new one, and call setFocus.
     *  Returns the turn (radians) the view was carried by, 0 if none. */
    onMapSwitch() {
      return 0;
    },
    /** The ground at (x, z), outside the home tile, is about to be put there: go there, and call setFocus. */
    onStartAt() {},
    /** ...and now it is there: stand on it. */
    onArrive() {},
    ...givenHost,
  };
  /** focus: what the view is about, the middle of the isometric view, else the explorer. overhead: is it the
   *  isometric view? stand: where the explorer is, in any view. See setFocus and setOverhead. */
  const view = { focusX: 0, focusZ: 0, focusY: null, overhead: false, standX: 0, standZ: 0 };

  // ---------- The ground as movement feels it ----------
  // The ground as vehicles and whoever is on foot feel it. The sea floor is drawn to a scale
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

  // ---------- What a game adds ----------
  /** The things it placed, each where feet would rest: on the ground, or in deep water just under the surface. */
  const placed = createPlaced({
    positionAt: placedXZAt,
    heightAt: (x, z) => footFloor(groundTerrain, x, z),
    add: (object) => scene.add(object),
    remove: (object) => scene.remove(object),
  });
  /** What it has run each frame. */
  const frameCalls = createFrameCalls();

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
      makeWorker: () => new Worker(new URL('../iceFront.worker.js', import.meta.url), { type: 'module' }),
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
    showProps();
  }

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

  /** Show the trees and rocks of all tiles, or hide them: the topographic style has none. */
  function showProps(styleIdx = state.styleMode) {
    for (const g of allProps()) g.visible = state.trees && styleIdx !== 2;
  }

  /** Show the grass, or hide it: only the high-detail style has any, and not from above. */
  function showGrass(styleIdx = state.styleMode) {
    if (grassObj) grassObj.mesh.visible = state.grass && styleIdx === 0 && !view.overhead;
  }

  /** Trees and rocks are built as the walking views show them; the isometric view has them larger. Those
   *  that arrive while there are to be none are hidden. */
  function sizeNewProps(group) {
    if (view.overhead) updatePropsTransform(group, state.vScale, true);
    group.visible = state.trees && state.styleMode !== 2;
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

  /** Is the ground at (x, z) there in full detail? The tiles farther out (groundKnown has them too) are heights
   *  alone: water and climate are made up on them. */
  function groundInFull(x, z) {
    if (!groundKnown(x, z)) return false;
    if (!atlas) return true;
    const t = tileAt(atlas.meta.worldSpan, x, z);
    return atlas.slots.has(`${t.qi},${t.qj}`);
  }

  /** What is at (x, z), all in one. `loaded`: is the ground there in full detail? Where it is not, the rest is
   *  made up, but for the height of a tile that is there in low detail. */
  function groundAt(x, z) {
    const height = sampleHeight(x, z);
    const masks = sampleMasks(x, z);
    let water = null;
    if (isSeaCell(height, masks.lake)) water = 'sea';
    else if (masks.lake >= LAKE_ZONE_MASK) water = 'lake';
    else if (masks.river > RIVER_WATER_MASK && !seaIceUnder(x, z)) water = 'river'; // sea ice may cover its mouth
    return { loaded: groundInFull(x, z), height, water, climate: sampleClimate(x, z), slopeDeg: sampleSlopeDeg(x, z) };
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

  // ---------- Optional scenery ----------
  /** A group in the scene for scenery that shows and hides, or builds anew, its own group: hidden, it hides
   *  that whatever it does. */
  function sceneryHolder(shown) {
    const holder = new THREE.Group();
    holder.visible = shown;
    scene.add(holder);
    return holder;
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
    try {
      installWorld(worldId, await fetchWorldData(worldId));
      host.onBusy(false);
    } catch (err) {
      host.onBusy(false);
      host.say(`Could not open this world (${err.message})`);
      throw err;
    }
  }

  const regions = createRegions({ file: fetchExtra }); // one for the Earth: they share its index

  /** A world's home tile: its meta and rasters, ice and look layers, rivers and lakes. */
  async function fetchWorldData(worldId) {
    const meta = await fetchFile(`${worldId}.json`, { json: true });
    const regionsComing = meta.closeup ? regions.forCloseup(meta) : regions.forTile(meta, worldId);
    const fetches = [
      loadTileRasters(worldId, meta, fetchFile),
      fetchFile(`${worldId}.rivers.json`, { json: true }),
      fetchFile(`${worldId}.lakes.json`, { json: true }),
    ];
    if (meta.hasRock) fetches.push(fetchFile(`${worldId}.rock.u8`, { optional: true }));
    const [{ heights, masks, climate, ice }, splines, lakes, rockBuf] = await Promise.all(fetches);
    return { meta, heights, masks, climate, ice: tileIce(meta, ice), look: tileLook(meta, climate, await inTime(regionsComing)), splines, lakes, rockBuf };
  }

  /** The rock raster that came with a world's files, if it is the right size. */
  function rockOf(meta, rockBuf) {
    const rockN = meta.climateSize || meta.size;
    return rockBuf && rockBuf.byteLength === rockN * rockN * 4 ? new Uint8Array(rockBuf) : null;
  }

  /** Put a fetched world on screen, from scratch: its scene and its stream. The explorer hears of it through `host`. */
  function installWorld(worldId, data) {
    const { meta, heights, masks, climate, ice, look, splines, lakes, rockBuf } = data;
    disposeWorldScene();

    const rockN = meta.climateSize || meta.size;
    const rock = rockOf(meta, rockBuf);
    world = { meta, heights, masks, climate, rock, ice, look, splines, lakes };
    const start = startFocus(meta);
    setFocus(start.x, start.z);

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
    showGrass();

    // 5. Multi-Tier Conifers, Broadleaf Valley Trees & Craggy Cliff/River Boulders
    propsGroup = buildWorldProps(world, state.vScale);
    sizeNewProps(propsGroup);
    scene.add(propsGroup);
    refreshVolcanoFx();

    updateSun();
    applyStyle(state.styleMode);
    // Before the tiles start: they are asked for round where this puts the explorer
    host.onWorld(worldId, data, null);

    // Planet-synthesized worlds grow: stream the tiles around `view` from the Stage 2 server.
    // (Demo worlds and drill-down children are not part of a planet chart; start() ignores them.)
    if (!tileStream) {
      tileStream = createTileStreamController({
        regions,
        fetchFile,
        // A generated planet's neighbours come from the caller's server; Earth's are static files
        serverTiles: () => sources.serverTiles?.() ?? false,
        postStream: sources.streamTiles ?? null,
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
    switchManifestLoading ??= fetchFile('earth_manifest.json', { json: true, cache: 'no-store' })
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

  // ---------- Fog, style and light ----------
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
    showGrass(styleIdx);
    showProps(styleIdx);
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

  // ---------- Calving ----------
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

  // ---------- Latitude and longitude ----------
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

  /** worldXZAt for placed things: null also for a place past the end of the Mercator map, which worldXZAt puts
   *  at the map's edge. */
  function placedXZAt(lat, lon) {
    if (frameOf(world?.meta)?.kind === 'merc' && Math.abs(lat) > MERCATOR_LIMIT_DEG) return null;
    return worldXZAt(lat, lon);
  }

  /** The latitude and longitude of a point of the world, or
   *  null on a world that is not Earth. Exact, not estimated: Earth's tiles and close-ups are
   *  cut from the Mercator or a polar map (earthFrame.js), so position in one is position on the globe. */
  function latLonAt(x, z) {
    const meta = world?.meta;
    if (meta?.earth) return frameOf(meta).toLatLon(x, z);
    if (meta?.closeup) {
      return closeupLatLon({ lat: meta.closeup.latDeg, lon: meta.closeup.lonDeg, km: meta.closeup.km }, x, z);
    }
    return null;
  }

  // ---------- What the user of the Earth changes ----------
  /** Show everything there is at the vertical scale. */
  function applyVScale() {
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
    updatePropsTransformAll();
  }

  /** Draw the full ground or the simple one. */
  function applySimple() {
    sunLight.castShadow = !state.simple;
    for (const m of [terrainMat, farWarmMat, ...farMats()]) if (m) setSimpleGround(m, state.simple);
    iceScenery.matchGround();
  }

  const applySetting = {
    vScale: applyVScale,
    styleMode: () => applyStyle(state.styleMode),
    sunElevDeg: updateSun,
    sunAzimDeg: updateSun,
    simple: applySimple,
    trees: () => {
      closeTreeHolder.visible = state.trees;
      showProps();
    },
    grass: () => showGrass(),
    volcanoes: () => {
      volcanoHolder.visible = state.volcanoes;
    },
  };

  /** Change one of the settings, and what is drawn with it. */
  function set(name, value) {
    if (!Object.hasOwn(applySetting, name)) throw new Error(`no setting ${name}`);
    state[name] = value;
    applySetting[name]();
  }

  /** What the view is about, and where the one who walks there stands, if that is elsewhere. `y` is the
   *  height of the first, which the shadows are cast round: the ground's, if not given. A world that is
   *  loaded sets it to its middle (startFocus), before host.onWorld. */
  function setFocus(x, z, standX = x, standZ = z, y = null) {
    view.focusX = x;
    view.focusZ = z;
    view.focusY = y;
    view.standX = standX;
    view.standZ = standZ;
  }

  /** Is it a view from above? The sea lies still there, there is no grass, the fog is thin and the trees are
   *  larger. */
  function setOverhead(overhead) {
    if (view.overhead === overhead) return;
    view.overhead = overhead;
    if (waterMat) waterMat.uniforms.uLandCut.value = overhead ? 1 : 0;
    iceScenery.setLook({ landCut: overhead ? 1 : 0 });
    showGrass();
    syncFogDensity();
    updatePropsTransformAll();
  }

  /** Each frame, before it is drawn: one step of the work on the chart. Tiles landed or the view
   *  crossed into a new tile: re-stitch before this frame draws. */
  function workOnChart() {
    if (chartReady) showReadyChart();
    else if (atlasDirty && !chartLifting && performance.now() >= chartRetryAt) restitchChart();
    else if (chartLifting && !atlas?.front && performance.now() >= chartLifting.plainAt && (atlasDirty || !chartLifting.plainShown)) showPlainChart();
    else if (decorPending) topUpTileDecor();
    else if (farPending) topUpFarTiles();
  }

  /** The first part of a frame, before its user moves anything: the ground and the icebergs they will move on.
   *  dt: seconds since the last frame; t: seconds on the clock that the sea and all else move by. */
  function frame(dt, t) {
    workOnChart();
    bergs.step(dt, t);
    updateCalving(dt, t);
  }

  /** The second part, once the focus and the camera are where this frame shows them. */
  function afterMove(dt, t) {
    checkMapSwitch();
    updatePoleMarker(t);
    // After the map switch, so that they see the new map; and what they move is settled in this same frame
    frameCalls.run(dt, t);
    placed.settle();

    // The shadows and the 48K GPU grass ring follow the focus
    const { focusX, focusZ, standX, standZ } = view;
    const sunDir = sunLight.userData.dir;
    if (sunDir) {
      const y = view.focusY ?? standHeight(focusX, focusZ);
      sunLight.target.position.set(focusX, y, focusZ);
      sunLight.position.set(focusX, y, focusZ).addScaledVector(sunDir, 360);
    }

    if (terrainMat) {
      terrainMat.uniforms.uTime.value = t;
      terrainMat.uniforms.uFocusPos.value.set(focusX, 0, focusZ);
    }
    if (sunDir) volcanoFx.update(t, camera, renderer.domElement.height, sunDir, state.vScale);
    for (const m of farMats()) {
      m.uniforms.uTime.value = t;
      // A far tile's finest rings follow the focus too, so what is drawn next to (or briefly
      // under) them is the same 256² surface that sampleFarHeight stands the explorer on
      m.uniforms.uFocusPos.value.set(focusX, 0, focusZ);
    }
    if (waterMat) waterMat.uniforms.uTime.value = t;
    iceScenery.update(t);
    iceScenery.setBergs(bergs.list(t), t);
    for (const r of allRivers()) r.material.uniforms.uTime.value = t;
    for (const l of allLakes()) l.material.uniforms.uTime.value = t;
    if (grassObj) {
      grassObj.material.uniforms.uTime.value = t;
      grassObj.material.uniforms.uFocusPos.value.set(focusX, 0, focusZ);
      grassObj.material.uniforms.uPlayerPos.value.set(standX, 0, standZ);
    }

    // The sky is a finite dome: keep it centred on the camera so walking (or flying the
    // isometric view) several tiles from home never leaves it and shows black space instead.
    skyDome.position.copy(camera.position);
  }

  /** Draw it all, through the caller's camera. */
  function render() {
    renderer.render(scene, camera);
  }

  /** The canvas's size in CSS pixels, and how many drawn pixels go to one. The camera's aspect is its owner's. */
  function resize(width, height, pixelRatio) {
    // setting the ratio resizes the drawing buffer by itself
    if (renderer.getPixelRatio() !== pixelRatio) renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height);
  }

  function dispose() {
    placed.clear();
    disposeWorldScene();
    renderer.dispose();
  }

  return {
    renderer,
    scene,
    sunLight,
    /** { meta, heights, masks, climate, rock, ice, look, splines, lakes }, or null before one is loaded. */
    get world() {
      return world;
    },
    settings: state,
    set,
    setFocus,
    setOverhead,
    load: loadWorld,
    frame,
    afterMove,
    render,
    resize,
    /** Questions about the ground, each (x, z, …). */
    ground: {
      /** What is at a point of the world, by its x and z (`place` takes a latitude and longitude; positionAt
       *  turns one into the other): { loaded, height, water, climate, slopeDeg }.
       *  loaded: is the ground there in full detail? Until it is, take the rest as made up.
       *  height: in world units, not metres, and with the vertical scale in it.
       *  water: 'sea' | 'lake' | 'river' | null. Sea is asked first: a river's bed below sea level is 'sea'.
       *  climate: may be null. */
      at: groundAt,
      height: sampleHeight,
      bed: sampleBed,
      masks: sampleMasks,
      climate: sampleClimate,
      slopeDeg: sampleSlopeDeg,
      lakeLevel: lakeLevelAt,
      known: groundKnown,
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
    },
    /** The ground as vehicles are handed it. */
    terrain: groundTerrain,
    bergs,
    calving,
    seaIce: seaIceGround,
    latLonAt,
    /** { x, z } of a latitude and longitude, or null if this map does not have it. The Mercator map ends at
     *  about 85.05 degrees: a place past that is given at the map's edge. */
    positionAt: worldXZAt,
    /** Metres between two { lat, lon }. */
    distanceMetres,
    /** Put a three.js object at { lat, lon } (not x and z), { lift } units over the ground: placed.js. Gives
     *  { object, moveTo, remove }. It is hidden while the map does not have its place, and stands at the height
     *  of the sea until its ground has loaded. All placed things are stood on the ground again each frame:
     *  this is for tens of them, or a few hundred. */
    place: placed.place,
    /** Run fn(dt, t) each frame, after the user's own movement. Gives the function that ends it. */
    onFrame: frameCalls.add,
    startAwayFromHome,
    loadSwitchManifest,
    dispose,

    // The parts that the explorer still reaches into: its minimap hides or thins some of them, it
    // tells the close trees of itself, and it moves among the tiles, the trunks and the waves
    skyDome,
    closeTrees,
    get atlas() {
      return atlas;
    },
    get tileStream() {
      return tileStream;
    },
    get waterMesh() {
      return waterMesh;
    },
    get grassObj() {
      return grassObj;
    },
    allProps,
    fogDensityFor,
    syncFogDensity,
    setFogDensity,
  };
}
