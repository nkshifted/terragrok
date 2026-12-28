// The whole close-up bake, in the order of earth_closeup.bake_closeup, from a request to the
// files the viewer loads. No three.js or DOM here: this runs under node for the tests, and in the
// worker (worker.js) in the browser.
import { depthSource, groundSource, sample, sampleBytes } from './ground.js';
import { limitConcurrency, loadPieces, piecesFor } from './pieces.js';
import { applyIce, iceAt, iceChunksFor, loadIceChunks } from './ice.js';
import { clearIce, glacierShare, iceCodes, loadGlaciers, onIceOf } from './glaciers.js';
import { readClimate } from './climate.js';
import { realLakes } from './lakes.js';
import { arrivals, qMinCms, realStarts, RIVER_MIN_CMS } from './arriving.js';
import { relaxAngleOfRepose, biomeSurfaceRefinement, biomeHydrologyProfile } from './surface.js';
import { solveHydrologyMultires } from './hydrology.js';
import { dryLandlockedBasins, curvatureAo, packClimate, findLandmarks, packHeights, packPlanes } from './finish.js';
import { gaussianFilter, zoom1 } from './ndimage.js';
import { pyRound } from './riverTrace.js';
import { slug } from './slug.js';
import { pyMod1, windowLonLat } from './geo.js';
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
const INDEX = 'index7.json'; // closeup_pieces.write_index
const INDEX_VERSION = 7; // the pieces, ice chunks and climateGrid, and the prepared ground sets and depth
const OUT_OF_DATE = 'the close-up data index is out of date: reload the page (if it persists, try again in a few minutes)';
/** The most a close-up's ground and depth chunks may come to: past it the bake is refused before any chunk is fetched. */
export const MAX_BYTES = 25e6;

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
 * earth_closeup.create_closeup's checks, plus the one the browser bake adds: the edge of the map.
 * @param {{name: string, lat: number, lon: number, km: number}} req
 * @param {number} [tilePx]
 * @returns {{id: string, title: string}}
 */
export function checkRequest({ name, lat, lon, km }, tilePx = TILE_PX) {
  const tail = slug(name);
  if (!tail) throw new Error('the close-up needs a name with letters or digits in it');
  if (Math.abs(lat) > 85.0) throw new Error('close-ups stop at 85°');
  if (!(lat >= -85.0 && lat <= 85.0 && lon >= -180.0 && lon <= 180.0)) throw new Error('that is not a place on the map');
  if (!(km >= MIN_KM && km <= MAX_KM)) throw new Error(`a close-up shows between ${MIN_KM.toFixed(0)} and ${MAX_KM.toFixed(0)} km`);
  const { cv, padded } = windowOf(lat, lon, km, tilePx);
  if (cv - padded < 0 || cv + padded > 1) throw new Error("close-ups this close to the edge of the map can't be made yet");
  return { id: `earth_closeup_local_${tail}`, title: String(name).trim().slice(0, 60) };
}

/**
 * earth_closeup.read_ground's positions: the padded window as flat arrays in C order (rows of
 * latitude, columns of longitude), as its meshgrid lays them out.
 * @param {Float64Array} u
 * @param {Float64Array} v
 */
function groundPositions(u, v) {
  const { lonCols, latRows } = windowLonLat(u, v);
  const nx = lonCols.length, ny = latRows.length;
  const lons = new Float64Array(ny * nx), lats = new Float64Array(ny * nx);
  for (let r = 0; r < ny; r++) {
    lons.set(lonCols, r * nx);
    lats.fill(latRows[r], r * nx, (r + 1) * nx);
  }
  return { lons, lats };
}

/** earth_bake.final_land: the source's land, except that where BedMachine speaks its ocean overrules it and its land is added. */
function finalLand(land, ice, iceLand) {
  if (!ice || !iceLand) return land;
  const out = new Uint8Array(land.length);
  for (let i = 0; i < out.length; i++) out[i] = (land[i] && !(ice.ocean.data[i] >= 0.5)) || iceLand[i] ? 1 : 0;
  return out;
}

/**
 * earth_closeup.closeup_heights, in float32 as numpy does it: land to scale; the sea bed at half its
 * real depth, always clear of the surface.
 * @param {Float32Array} elevM
 * @param {Uint8Array} land
 * @param {number} unitsPerM
 */
function closeupHeights(elevM, land, unitsPerM) {
  const upm32 = f(unitsPerM), top = f(-SEA_MIN_DEPTH);
  const out = new Float32Array(elevM.length);
  for (let i = 0; i < out.length; i++) {
    const scaled = f(elevM[i] * upm32);
    out[i] = land[i] ? scaled : Math.min(f(scaled * 0.5), top);
  }
  return out;
}

export const SEA_TOO_DEEP = 'the sea here is too deep for a close-up this small: try a larger one';

/**
 * earth_closeup.check_relief: the height offset the file starts from (just under the lowest ground), or a refusal.
 * `land` (the window's land mask) says whether the lowest point is sea: then a larger close-up is what helps.
 */
export function checkRelief(carved, land = null) {
  const [minH, maxH] = minMax(carved.data);
  const heightOffset = Math.floor(minH) - 8.0;
  if (!(maxH - heightOffset < 65535 * HEIGHT_STEP)) {
    if (land) {
      let lowest = 0; // the first lowest, as numpy's argmin
      for (let i = 1; i < carved.data.length; i++) if (carved.data[i] < carved.data[lowest]) lowest = i;
      if (!land.data[lowest]) throw new Error(SEA_TOO_DEEP);
    }
    throw new Error('relief too great for the packed heights');
  }
  return { heightOffset, minH, maxH };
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
 * @param {(path: string) => Promise<ArrayBuffer | null>} deps.getPiece path under closeup_pieces/ (`index7.json`, `<tile>.lakes.binz`,
 *   a ground or depth chunk, ...); at most 16 calls are in flight
 * @param {(step: string, fraction: number) => void} [deps.onProgress]
 * @param {AbortSignal} [deps.signal]
 * @param {{tilePx?: number, solve?: typeof solveHydrologyMultires}} [opts] tilePx under 2048, and another solver, are for tests
 * @returns {Promise<{id: string, meta: object, files: Record<string, Uint8Array>}>}
 */
export async function bakeCloseup(req, deps, opts = {}) {
  const { onProgress, signal } = deps;
  // A cancelled bake asks for nothing more
  const getPiece = limitConcurrency(async (path) => {
    if (signal?.aborted) throw abortError();
    return deps.getPiece(path);
  });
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
  const readJson = async (path, missing) => {
    const buf = await getPiece(path);
    if (!buf) throw new Error(missing);
    return JSON.parse(new TextDecoder().decode(buf));
  };

  await tick('pieces', 0.0);
  const tiles = piecesFor(lat, lon, km);
  const index = await readJson(INDEX, 'the close-up data index could not be fetched');
  if (index.version !== INDEX_VERSION || !index.climateGrid || !index.ground || !index.depth?.index) throw new Error(OUT_OF_DATE);

  const realMPerPx = (km * 1000.0) / (n - 1);
  const realMPerUnit = (km * 1000.0) / WORLD_SPAN_M;
  const unitsPerM = VERTICAL_EXAGGERATION / realMPerUnit;
  const pad = n + 2 * margin;
  const { u, v } = windowAxes(lat, lon, km, n);

  // The prepared ground (earth_closeup.read_ground): GLO-30 where a pixel is under FINE_BELOW_M
  // across, else GLO-90, and the depth. Refused before any chunk is fetched if it is too much
  const which = realMPerPx < FINE_BELOW_M ? '30' : '90';
  if (!index.ground[which]) throw new Error(OUT_OF_DATE);
  const ground = groundSource(index.ground[which], getPiece);
  const depthIndex = await readJson(index.depth.index, 'the depth data for this place could not be fetched');
  const depth = depthSource(depthIndex, index.depth.index.replace(/[^/]*$/, ''), getPiece); // depth/index.json -> depth/
  const { lons, lats } = groundPositions(u, v);
  const size = await sampleBytes(lons, lats, realMPerPx, ground, depth);
  if (size > MAX_BYTES) {
    throw new Error(`there is too much ground data to fetch for a close-up this big (${(size / 1e6).toFixed(1)} MB, over ${(MAX_BYTES / 1e6).toFixed(0)} MB): try a smaller one`);
  }
  // Earth invents no streams: the real ones (down to qMinCms(km)) start and arrive from the streams
  // pieces, which are not needed when qMinCms is the map's own 8 m3/s (then the drawn rivers alone start)
  const qm = qMinCms(km);
  const sources = await loadPieces(tiles, getPiece, index.tiles, { streams: qm < RIVER_MIN_CMS });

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

  // The mapped glaciers: an index cut before them leaves the ice to the explorer's guess, as it was
  const shares = index.glaciers ? await loadGlaciers(u, v, index.glaciers, getPiece) : null;

  await tick('elevation', 0.05);
  const src = await sample(lons, lats, realMPerPx, ground, depth);
  const ice = icePieces.length ? iceAt(u, v, icePieces) : null;
  const { elev: elevM, iceLand } = applyIce({ data: src.elev, ny: pad, nx: pad }, ice);
  // Ground below sea level that is land (the Jordan valley, the Dead Sea, Death Valley: the prepared
  // ground says which) is land at its true height, as in the planet's tiles
  const land = finalLand(src.land, ice, iceLand);
  let inlandPad = new Uint8Array(pad * pad);
  let anyInland = false;
  for (let i = 0; i < inlandPad.length; i++) {
    if (land[i] && elevM.data[i] < 0.0) { inlandPad[i] = 1; anyInland = true; }
  }
  inlandPad = anyInland ? { data: inlandPad, ny: pad, nx: pad } : null;
  const scaled = closeupHeights(elevM.data, land, unitsPerM);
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
  const glacier = glacierShare(u, v, land, lakes.mask.data, ice, shares);
  const onIce = glacier && onIceOf(glacier, margin);
  const cut = (g) => crop(g, margin, n);
  elev = cut(lakes.elev);
  const lakeSeed = { mask: cut(lakes.mask), level: cut(lakes.level) };
  const temp = cut({ data: tempC, ny: pad, nx: pad });
  const precip = cut(clim.precip), season = cut(clim.season);
  const inland = inlandPad === null ? null : cut(inlandPad);

  await tick('rivers', 0.6);
  const hydroProf = biomeHydrologyProfile(elev, temp, precip, (n / 512.0) ** 2);
  // Big rivers arrive from the map's network; the real streams down to qm arrive from the streams
  // (earth_closeup.bake_closeup). The real starts are the heads of both (realStarts), so a drawn river
  // that begins in the window is drawn from its head. No springs are invented: when qm is 8 the
  // streams are not loaded and the starts are the drawn rivers' heads alone
  const uIn = u.subarray(margin, margin + n), vIn = v.subarray(margin, margin + n);
  const streams = qm < RIVER_MIN_CMS ? sources.streams : null;
  const { arriving, dam } = arrivals(elev, uIn, vIn, realMPerUnit, realMPerPx, qm, sources.rivers, streams, Math.min(n, HYDRO_N), onIce);
  const starts = realStarts(elev, uIn, vIn, realMPerPx, qm, sources.rivers, streams, onIce);
  const solved = (opts.solve ?? solveHydrologyMultires)({
    elev, worldSpanM: WORLD_SPAN_M, hydroProf, minLakeDepthM: 0.55, lakeSeed, inflowPoints: arriving, hydroN: HYDRO_N, inland,
    startPoints: starts, dam,
  });
  const { riverU8, lakes: lakesData } = solved;
  const glacierIn = glacier && cut(glacier);
  const riversData = glacierIn ? clearIce(elev, solved.carved, riverU8, solved.lakeU8, solved.rivers, glacierIn, WORLD_SPAN_M) : solved.rivers;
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

  const { heightOffset, minH, maxH } = checkRelief(carved, cut({ data: land, ny: pad, nx: pad }));

  await tick('packing', 0.9);
  const climRgba = ice ? packClimate(temp, precip, season, CLIMATE_N, cut(ice.ice), cut(ice.cover)) : packClimate(temp, precip, season, CLIMATE_N);
  const files = {
    'height.u16z': await packHeights(carved, heightOffset, HEIGHT_STEP),
    'masks.u8z': await packPlanes(masks, n, 4),
    'climate.u8z': await packPlanes(climRgba, CLIMATE_N, 4),
    'rivers.json': json(riversData),
    'lakes.json': json(lakesData),
  };
  const codes = glacierIn && iceCodes(glacierIn, ice && cut(ice.cover).data, ice && cut(ice.ice).data);
  if (codes) files['ice.u8z'] = await packPlanes(codes.data, codes.n, 1);
  const where = `${pyFixed(Math.abs(lat), 2)}°${lat >= 0 ? 'N' : 'S'} ${pyFixed(Math.abs(lon), 2)}°${lon >= 0 ? 'E' : 'W'}`;
  const meta = {
    id,
    title: `Earth close-up · ${title}`,
    subtitle: `${where} · ${pyFixed(km, 0)} km across, ${pyFixed(realMPerPx, 0)} m/px, heights x${VERTICAL_EXAGGERATION}`,
    size: n,
    climateSize: CLIMATE_N,
    ...(codes ? { iceSize: codes.n } : {}),
    ...(index.glaciers ? { mappedIce: true } : {}), // the outlines were asked: without an ice file there are none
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
      seaMetresPerUnit: pyRound(2.0 / unitsPerM, 3), // the sea floor is at half scale
      redRock,
    },
    landmarks: findLandmarks(carved, riverU8, lakeU8, lakesData, riversData, WORLD_SPAN_M),
  };
  files.json = json(meta, 1);
  await tick('done', 1.0);
  return { id, meta, files };
}
