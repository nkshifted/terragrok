// The whole close-up bake, in the order of earth_closeup.bake_closeup, from a request to the
// files the viewer loads. No three.js or DOM here: this runs under node for the tests, and in the
// worker (worker.js) in the browser.
import { readElevation, fetchTerrariumTile } from './elevation.js';
import { MAX_COPERNICUS_BYTES, copernicusBytes, copernicusSource, touchesStrip, windowLonLat } from './dateline.js';
import { areaFetchBytes, quantisedSource, touchesArea } from './copernicus.js';
import { PIECE_EXT, limitConcurrency, loadPieces, piecesFor } from './pieces.js';
import { dryGround, dryWeight, parseDry } from './dry.js';
import { gunzip } from '../tilePack.js';
import { applyIce, iceAt, iceChunksFor, loadIceChunks } from './ice.js';
import { readClimate } from './climate.js';
import { realLakes } from './lakes.js';
import { enteringRivers } from './arriving.js';
import { relaxAngleOfRepose, biomeSurfaceRefinement, biomeHydrologyProfile } from './surface.js';
import { solveHydrologyMultires } from './hydrology.js';
import { dryLandlockedBasins, curvatureAo, packClimate, findLandmarks, packHeights, packPlanes } from './finish.js';
import { gaussianFilter, zoom1 } from './ndimage.js';
import { pyRound } from './riverTrace.js';
import { slug } from './slug.js';
import { pyMod1 } from './geo.js';
import { RAD, cos as detCos, mercV } from './detMath.js';
import {
  CLIMATE_PRECIP_RANGE, CLIMATE_TEMP_RANGE, CLIMATE_VERSION, DETAIL_SEED, FINE_BELOW_M, HEIGHT_STEP, INLAND_MASK, MAX_SLOPE_DEG,
  SEA_MIN_DEPTH,
} from './constants.js';

const f = Math.fround;
const TILE_PX = 2048;
const MARGIN_PX = 64; // earth_closeup.MARGIN_PX
const WORLD_SPAN_M = 4800.0; // earth_grid.WORLD_SPAN_M
const EARTH_CIRCUMFERENCE_M = 40_075_017.0;
const VERTICAL_EXAGGERATION = 1.5;
const LAPSE_C_PER_M = -0.0065;
const MIN_KM = 8.0, MAX_KM = 400.0;
const MAX_LAT_DEG = 85.0511287798066;
const CLIMATE_N = 512;
const HYDRO_N = 1024;
const INDEX_VERSION = 6; // closeup_pieces.INDEX_VERSION: gzipped .binz pieces, ice chunks, climateGrid, the bad boxes and the Copernicus sets

const abortError = () => new DOMException('The close-up bake was cancelled', 'AbortError');

/** Python's format(x, '.<d>f'): halves go to the even digit where javascript's toFixed rounds them up. */
function pyFixed(x, d) {
  const exact = Math.abs(x).toFixed(Math.min(100, d + 40));
  const [whole, frac = ''] = exact.split('.');
  if (/^50*$/.test(frac.slice(d))) {
    const kept = d > 0 ? `${whole}.${frac.slice(0, d)}` : whole;
    if (Number(kept.slice(-1)) % 2 === 0) return (x < 0 ? '-' : '') + kept;
  }
  return x.toFixed(d);
}

/** The Mercator half-width of the padded window, and its centre. */
function windowOf(lat, lon, km, tilePx) {
  const clamped = Math.max(-MAX_LAT_DEG, Math.min(MAX_LAT_DEG, lat));
  // earth_closeup.window_centre, operation for operation (det_math, not the C library's log and tan)
  const cu = pyMod1((lon + 180) / 360);
  const cv = mercV(clamped);
  // Mercator stretches the ground by 1 / cos(latitude): `km` is real ground
  const half = (0.5 * km * 1000.0) / (EARTH_CIRCUMFERENCE_M * detCos(lat * RAD));
  return { cu, cv, half, padded: (half * (tilePx - 1 + 2 * MARGIN_PX)) / (tilePx - 1) };
}

/** The padded window's Mercator columns u and rows v, as bake_closeup lays them out. */
function windowAxes(lat, lon, km, n) {
  const { cu, cv, half } = windowOf(lat, lon, km, n);
  const pad = n + 2 * MARGIN_PX;
  const u = new Float64Array(pad), v = new Float64Array(pad);
  for (let i = 0; i < pad; i++) {
    const k = (((i - MARGIN_PX) / (n - 1)) - 0.5) * 2.0 * half;
    u[i] = cu + k;
    v[i] = cv + k;
  }
  return { u, v };
}

/**
 * The bytes of Copernicus chunks a close-up fetches, from the sub-indexes alone: the north's and the
 * bad boxes' blend (set "30" where a pixel is under FINE_BELOW_M across, else "90") plus the 180
 * degree strip's (set "30"); a chunk both read is counted twice, as it is fetched twice. A set not
 * in `subs` counts nothing.
 * @param {{lat: number, lon: number, km: number}} req
 * @param {number} tilePx
 * @param {{boxes: Array<[number, number, number, number]>, subs: {30?: object, 90?: object}}} copernicus
 */
export function copernicusFetchBytes({ lat, lon, km }, tilePx, { boxes, subs }) {
  const { u, v } = windowAxes(lat, lon, km, tilePx);
  const { lonCols, latRows } = windowLonLat(u, v);
  const footprint = (km * 1000.0) / (tilePx - 1);
  const fine = footprint < FINE_BELOW_M;
  const area = subs[fine ? 30 : 90];
  let size = subs[30] ? copernicusBytes(lonCols, latRows, footprint, subs[30]) : 0;
  if (area) size += areaFetchBytes(lonCols, latRows, footprint, fine, boxes, quantisedSource(copernicusSource(area, () => null, fine ? '30' : '90')));
  return size;
}

/**
 * The Copernicus sets a close-up reads: "30" near the 180 degree strip (or its blend) and for the
 * north's and the bad boxes' blend where its pixels are under FINE_BELOW_M across, "90" for that
 * blend otherwise. None away from all of them.
 */
function copernicusSetsFor(lat, lon, km, tilePx, boxes) {
  const { u, v } = windowAxes(lat, lon, km, tilePx);
  const { lonCols, latRows } = windowLonLat(u, v);
  const strip = touchesStrip(lonCols[0], lonCols[lonCols.length - 1]);
  // As blend_copernicus tests its window: the columns' and rows' extremes
  const area = touchesArea(Math.min(...lonCols), Math.max(...lonCols), Math.min(...latRows), Math.max(...latRows), boxes);
  const fine = (km * 1000.0) / (tilePx - 1) < FINE_BELOW_M;
  const sets = new Set();
  if (strip || (area && fine)) sets.add('30');
  if (area && !fine) sets.add('90');
  return { strip, sets };
}

/**
 * earth_closeup.create_closeup's checks, plus the ones the browser bake adds: the edge of the map,
 * and, given the bad boxes and the Copernicus sub-indexes it reads, a close-up whose Copernicus
 * chunks (both sets together) come to more than MAX_COPERNICUS_BYTES.
 * @param {{name: string, lat: number, lon: number, km: number}} req
 * @param {number} [tilePx]
 * @param {Parameters<typeof copernicusFetchBytes>[2] | null} [copernicus]
 * @returns {{id: string, title: string}}
 */
export function checkRequest({ name, lat, lon, km }, tilePx = TILE_PX, copernicus = null) {
  const tail = slug(name);
  if (!tail) throw new Error('the close-up needs a name with letters or digits in it');
  if (!(lat >= -85.0 && lat <= 85.0 && lon >= -180.0 && lon <= 180.0)) throw new Error('that is not a place on the map');
  if (!(km >= MIN_KM && km <= MAX_KM)) throw new Error(`a close-up shows between ${MIN_KM.toFixed(0)} and ${MAX_KM.toFixed(0)} km`);
  const { cv, padded } = windowOf(lat, lon, km, tilePx);
  if (cv - padded < 0 || cv + padded > 1) throw new Error("close-ups this close to the edge of the map can't be made yet");
  if (copernicus) {
    const size = copernicusFetchBytes({ lat, lon, km }, tilePx, copernicus);
    if (size > MAX_COPERNICUS_BYTES) {
      const where = copernicusSetsFor(lat, lon, km, tilePx, copernicus.boxes).strip ? ' near 180°' : '';
      throw new Error(`there is too much ground data${where} to fetch for a close-up this big (${(size / 1e6).toFixed(1)} MB, over ${(MAX_COPERNICUS_BYTES / 1e6).toFixed(0)} MB): try a smaller one`);
    }
  }
  return { id: `earth_closeup_local_${tail}`, title: String(name).trim().slice(0, 60) };
}

const crop = (g, margin, n) => {
  const out = new g.data.constructor(n * n);
  for (let y = 0; y < n; y++) out.set(g.data.subarray((y + margin) * g.nx + margin, (y + margin) * g.nx + margin + n), y * n);
  return { data: out, ny: n, nx: n };
};

const minMax = (a) => {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < a.length; i++) {
    if (a[i] < lo) lo = a[i];
    if (a[i] > hi) hi = a[i];
  }
  return [lo, hi];
};

const json = (value, indent) => new TextEncoder().encode(JSON.stringify(value, null, indent));

/**
 * Bakes a close-up the way earth_closeup.bake_closeup does.
 * @param {{name: string, lat: number, lon: number, km: number, redRock?: number}} req
 * @param {object} deps
 * @param {(z: number, x: number, y: number) => Promise<Float32Array>} [deps.getTile] 256 x 256 metres, x wrapped
 * @param {(path: string) => Promise<ArrayBuffer | null>} deps.getPiece path under closeup_pieces/ (`index.json`, `<tile>.lakes.binz`, ...); at most 16 calls are in flight
 * @param {(step: string, fraction: number) => void} [deps.onProgress]
 * @param {AbortSignal} [deps.signal]
 * @param {{tilePx?: number}} [opts] tilePx under 2048 is for tests
 * @returns {Promise<{id: string, meta: object, files: Record<string, Uint8Array>}>}
 */
export async function bakeCloseup(req, deps, opts = {}) {
  const { onProgress, signal } = deps;
  const getPiece = limitConcurrency(deps.getPiece);
  const n = opts.tilePx ?? TILE_PX;
  const margin = MARGIN_PX;
  const { id, title } = checkRequest(req, n);
  const { lat, lon, km } = req;
  const redRock = req.redRock ?? 0.0;

  // Between steps: stop if asked to, tell the caller, and let queued messages (a cancel) in
  const tick = async (step, fraction) => {
    if (signal?.aborted) throw abortError();
    onProgress?.(step, fraction);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (signal?.aborted) throw abortError();
  };
  const getTile = async (z, x, y) => {
    if (signal?.aborted) throw abortError();
    try {
      return await (deps.getTile ?? fetchTerrariumTile)(z, x, y);
    } catch (err) {
      if (err?.name === 'AbortError' || /could not be fetched/.test(err?.message ?? '')) throw err;
      throw new Error(`elevation tile ${z}/${x}/${y} could not be fetched`, { cause: err });
    }
  };

  await tick('pieces', 0.0);
  const tiles = piecesFor(lat, lon, km);
  const indexBuf = await getPiece('index.json');
  if (!indexBuf) throw new Error('the close-up data index could not be fetched');
  const index = JSON.parse(new TextDecoder().decode(indexBuf));
  // Version 6 lists the bad boxes: without them the boxes' ground cannot be read as Python reads it
  if (index.version !== INDEX_VERSION || !index.climateGrid || !Array.isArray(index.defects)) {
    throw new Error('the close-up data index is out of date: reload the page (if it persists, try again in a few minutes)');
  }
  // North of 60 N, in the bad boxes and near 180 degrees, the Copernicus ground: only the sets the
  // window reads, refused before any chunk is fetched if it is too much
  const boxes = index.defects;
  const need = copernicusSetsFor(lat, lon, km, n, boxes);
  const subs = {}, folders = {};
  for (const set of need.sets) {
    const missing = set === '30' && need.strip ? 'the close-up data index has no ground data near 180°'
      : `the close-up data index has no Copernicus ground data here (GLO-${set})`;
    const ref = index.copernicus?.[set];
    if (!ref?.index) throw new Error(missing);
    const subBuf = await getPiece(ref.index);
    if (!subBuf) throw new Error(missing);
    subs[set] = JSON.parse(new TextDecoder().decode(subBuf));
    folders[set] = ref.index.replace(/[^/]*$/, ''); // copernicus/index.json -> copernicus/
  }
  if (need.sets.size) checkRequest(req, n, { boxes, subs });
  const source = (set) => (subs[set] ? copernicusSource(subs[set], (path) => getPiece(`${folders[set]}${path}`), set) : null);
  // The sea's fake-land rim reads GLO-90 even where the blend reads GLO-30: that set's sub-index is
  // loaded only if it does (copernicus.js areaSea)
  const load90 = async () => {
    const ref = index.copernicus?.['90'];
    const subBuf = ref?.index ? await getPiece(ref.index) : null;
    if (!subBuf) return null;
    subs['90'] = JSON.parse(new TextDecoder().decode(subBuf));
    folders['90'] = ref.index.replace(/[^/]*$/, '');
    return source('90');
  };
  const copernicus = { boxes, cop30: source('30'), cop90: source('90') ?? load90 };
  const sources = await loadPieces(tiles, getPiece, index.tiles);
  // The planet's dry basins: ground below sea level the sea cannot reach (earth_ocean.py)
  if (!index.dry) throw new Error('the close-up data index is out of date: reload the page (if it persists, try again in a few minutes)');
  const dryBuf = await getPiece(index.dry.piece ?? `dry.${PIECE_EXT}`);
  if (!dryBuf) throw new Error('the dry-basin data could not be fetched');
  const dryField = parseDry(await gunzip(dryBuf), index.dry.size);

  const realMPerPx = (km * 1000.0) / (n - 1);
  const realMPerUnit = (km * 1000.0) / WORLD_SPAN_M;
  const unitsPerM = VERTICAL_EXAGGERATION / realMPerUnit;
  const pad = n + 2 * margin;
  const { u, v } = windowAxes(lat, lon, km, n);

  // The ice sheets: the BedMachine chunks the window's points read, from the grid on the pin's side
  // of the equator (the index marks the tiles that may read one)
  const icePieces = [];
  if (tiles.climate.some((t) => index.tiles?.[t]?.ice)) {
    if (!index.ice) throw new Error('the close-up data index has no ice sheet data');
    for (const region of Object.values(index.ice)) {
      if ((region.proj.lat0 > 0) !== (lat > 0)) continue;
      const keys = iceChunksFor(u, v, region);
      if (keys.length) icePieces.push(await loadIceChunks(region, keys, getPiece));
    }
  }

  await tick('elevation', 0.05);
  const ice = icePieces.length ? iceAt(u, v, icePieces) : null;
  const elevM = applyIce(await readElevation(u, v, realMPerPx, getTile, copernicus), ice).elev;
  // Ground below sea level that the sea cannot reach (the Jordan valley, the Dead Sea, Death
  // Valley) is land at its true height, as in the planet's tiles
  const inlandPad = dryGround(elevM, dryWeight(u, v, dryField), realMPerPx);
  const upm32 = f(unitsPerM);
  const lo = f(-120.0), hi = f(-SEA_MIN_DEPTH);
  const scaled = new Float32Array(pad * pad);
  for (let i = 0; i < scaled.length; i++) {
    const e = elevM.data[i];
    const s = f(e * upm32);
    // Land to scale; the sea bed at half its real depth, always clear of the surface
    scaled[i] = e >= 0.0 || (inlandPad && inlandPad.data[i]) ? s : Math.min(Math.max(f(s * 0.5), lo), hi);
  }
  let elev = relaxAngleOfRepose({ data: scaled, ny: pad, nx: pad }, WORLD_SPAN_M / n, MAX_SLOPE_DEG, 6);

  await tick('climate', 0.35);
  const clim = readClimate(u, v, sources.climate, index.climateGrid);
  // The climate grid is about a kilometre: a summit and the valley under it share a cell.
  // Shift the temperature by each pixel's height above its cell's average ground.
  const coarse = gaussianFilter(elevM, 450.0 / realMPerPx);
  const lapse = f(LAPSE_C_PER_M);
  let tempC = new Float32Array(pad * pad);
  for (let i = 0; i < tempC.length; i++) tempC[i] = f(clim.temp.data[i] + f(lapse * f(elevM.data[i] - coarse.data[i])));
  const warm = new Float32Array(tempC.length);
  for (let i = 0; i < warm.length; i++) warm[i] = Math.max(tempC[i], f(-2.5));
  elev = biomeSurfaceRefinement(
    elev, { data: warm, ny: pad, nx: pad }, clim.precip, (WORLD_SPAN_M * pad) / n, DETAIL_SEED, { allowSmall: n < TILE_PX },
  );

  await tick('lakes', 0.5);
  const lakes = realLakes(elev, u, v, unitsPerM, sources.lakes);
  const cut = (g) => crop(g, margin, n);
  elev = cut(lakes.elev);
  const lakeSeed = { mask: cut(lakes.mask), level: cut(lakes.level) };
  const temp = cut({ data: tempC, ny: pad, nx: pad });
  const precip = cut(clim.precip), season = cut(clim.season);
  const inland = inlandPad === null ? null : cut(inlandPad);

  await tick('rivers', 0.6);
  const hydroProf = biomeHydrologyProfile(elev, temp, precip, (n / 512.0) ** 2);
  const arriving = enteringRivers(elev, u.subarray(margin, margin + n), v.subarray(margin, margin + n), realMPerUnit, sources.rivers);
  const solved = solveHydrologyMultires({
    elev, worldSpanM: WORLD_SPAN_M, hydroProf, minLakeDepthM: 0.55, lakeSeed, inflowPoints: arriving, hydroN: HYDRO_N, inland,
  });
  const { riverU8, lakes: lakesData, rivers: riversData } = solved;
  // Tells the explorer the sea is not here (INLAND_MASK in earth_bake.py)
  const lakeU8 = solved.lakeU8;
  if (inland) for (let i = 0; i < lakeU8.data.length; i++) if (inland.data[i] && lakeU8.data[i] < INLAND_MASK) lakeU8.data[i] = INLAND_MASK;

  await tick('finishing', 0.8);
  const carved = dryLandlockedBasins(solved.carved, lakeU8).elev;
  const curv = curvatureAo(zoom1(carved, HYDRO_N / n));
  const curvFit = zoom1({ data: Float32Array.from(curv.data), ny: curv.ny, nx: curv.nx }, n / curv.ny).data;
  const count = n * n;
  const wet = new Float32Array(count);
  let wetMax = 0;
  for (let i = 0; i < count; i++) {
    wet[i] = Math.min(Math.max(f(f(riverU8.data[i] + lakeU8.data[i]) / f(255)), 0), 1);
    if (wet[i] > wetMax) wetMax = wet[i];
  }
  let halo = null;
  if (wetMax > 0.01) {
    const up = zoom1({ data: wet, ny: n, nx: n }, HYDRO_N / n);
    halo = zoom1(gaussianFilter(up, 10.0), n / HYDRO_N).data;
  }
  const masks = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const m = Math.min(Math.max(f(hydroProf.abs_moist.data[i] + (halo ? f(halo[i] * f(0.75)) : 0.0)), 0), 1);
    masks[4 * i] = riverU8.data[i];
    masks[4 * i + 1] = lakeU8.data[i];
    masks[4 * i + 2] = Math.min(Math.max(curvFit[i], 0), 255);
    masks[4 * i + 3] = f(m * f(255));
  }

  const [minH, maxH] = minMax(carved.data);
  const heightOffset = Math.floor(minH) - 8.0;
  if (!(maxH - heightOffset < 65535 * HEIGHT_STEP)) throw new Error('relief too great for the packed heights');

  await tick('packing', 0.9);
  const climRgba = ice ? packClimate(temp, precip, season, CLIMATE_N, cut(ice.ice), cut(ice.cover)) : packClimate(temp, precip, season, CLIMATE_N);
  const files = {
    'height.u16z': await packHeights(carved, heightOffset, HEIGHT_STEP),
    'masks.u8z': await packPlanes(masks, n, 4),
    'climate.u8z': await packPlanes(climRgba, CLIMATE_N, 4),
    'rivers.json': json(riversData),
    'lakes.json': json(lakesData),
  };
  const where = `${pyFixed(Math.abs(lat), 2)}°${lat >= 0 ? 'N' : 'S'} ${pyFixed(Math.abs(lon), 2)}°${lon >= 0 ? 'E' : 'W'}`;
  const meta = {
    id,
    title: `Earth close-up · ${title}`,
    subtitle: `${where} · ${pyFixed(km, 0)} km across, ${pyFixed(realMPerPx, 0)} m/px, heights x${VERTICAL_EXAGGERATION}`,
    size: n,
    climateSize: CLIMATE_N,
    lakeGridSize: solved.lakeGridSize,
    resolution: `${Math.floor(n / 1024)}K`,
    biome: hydroProf.biome,
    worldSpan: WORLD_SPAN_M,
    minElev: pyRound(minH, 2),
    maxElev: pyRound(maxH, 2),
    seaLevel: 0.0,
    hasClimate: true,
    climateVersion: CLIMATE_VERSION,
    hasRock: false,
    packed: { heightOffset, heightStep: HEIGHT_STEP },
    tempRange: [...CLIMATE_TEMP_RANGE],
    precipRange: [...CLIMATE_PRECIP_RANGE],
    riverCount: riversData.length,
    lakeCount: lakesData.length,
    closeup: {
      name: title,
      latDeg: lat,
      lonDeg: lon,
      km,
      realMetresPerUnit: pyRound(1.0 / unitsPerM, 3),
      redRock,
    },
    landmarks: findLandmarks(carved, riverU8, lakeU8, lakesData, riversData, WORLD_SPAN_M),
  };
  files.json = json(meta, 1);
  await tick('done', 1.0);
  return { id, meta, files };
}
