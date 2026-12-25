import { farIce, oneCellIce, tileIce } from './iceLayer.js';
import { tileLook } from './landLooks.js';
import { nextTask } from './nextTask.js';
import { inTime } from './regionFiles.js';
import { prepareTileSlot, tileAt, tileKey } from './seamAtlas.js';
import { loadTileRasters } from './tilePack.js';
import { worldsUrl } from './worldsUrl.js';

const HEARTBEAT_MS = 2000;
const ATLAS_TILE_N = 1024;
const ATLAS_CLIM_N = 512;
/** Recentre the 3×3 window once the player is this far (in tiles) past the centre tile's middle. */
const RECENTRE_AT = 0.62;
/** Keep loaded tiles this many rings around the window centre; drop the rest. */
const KEEP_RING = 2;
/**
 * Beyond the stitched 3×3, tiles stay on screen as cheap low-detail "far" copies out to this
 * many rings, so terrain you walked through (and ghosts of what lies ahead) does not vanish.
 * A full tile costs ~9 MB here plus its share of the atlas; a far copy costs ~0.6 MB.
 */
const FAR_RING = 3;
export const FAR_N = 256;
const FAR_CLIM_N = 128;

/** Downsample a prepared slot (see seamAtlas.prepareTileSlot) into a far copy's rasters. */
function makeFarCopy(entry) {
  const { slot } = entry;
  const n = slot.tileN;
  const f = n / FAR_N;
  const heights = new Float32Array(FAR_N * FAR_N);
  for (let r = 0; r < FAR_N; r++) {
    for (let c = 0; c < FAR_N; c++) {
      let acc = 0;
      for (let dr = 0; dr < f; dr++) {
        const row = (r * f + dr) * n + c * f;
        for (let dc = 0; dc < f; dc++) acc += slot.grid[row + dc];
      }
      heights[r * FAR_N + c] = acc / (f * f);
    }
  }
  let masks = null;
  if (slot.masks) {
    masks = new Uint8Array(FAR_N * FAR_N * 4);
    const half = Math.floor(f / 2);
    for (let r = 0; r < FAR_N; r++) {
      for (let c = 0; c < FAR_N; c++) {
        const si = ((r * f + half) * n + c * f + half) * 4;
        masks.set(slot.masks.subarray(si, si + 4), (r * FAR_N + c) * 4);
      }
    }
  }
  let climate = null;
  if (slot.climate) {
    const cn = slot.climN;
    const cf = cn / FAR_CLIM_N;
    climate = new Uint8Array(FAR_CLIM_N * FAR_CLIM_N * 4);
    for (let r = 0; r < FAR_CLIM_N; r++) {
      for (let c = 0; c < FAR_CLIM_N; c++) {
        const si = (r * cf * cn + c * cf) * 4;
        climate.set(slot.climate.subarray(si, si + 4), (r * FAR_CLIM_N + c) * 4);
      }
    }
  }
  let rock = null;
  if (slot.rock) {
    const cn = slot.climN;
    const cf = cn / FAR_CLIM_N;
    rock = new Uint8Array(FAR_CLIM_N * FAR_CLIM_N * 4);
    for (let r = 0; r < FAR_CLIM_N; r++) {
      for (let c = 0; c < FAR_CLIM_N; c++) {
        const si = (r * cf * cn + c * cf) * 4;
        rock.set(slot.rock.subarray(si, si + 4), (r * FAR_CLIM_N + c) * 4);
      }
    }
  }
  return {
    key: entry.key,
    qi: entry.qi,
    qj: entry.qj,
    tileId: entry.tileId,
    rev: entry.rev,
    ghost: entry.ghost,
    walkable: entry.walkable,
    meta: entry.meta,
    lakes: entry.lakes,
    version: entry.version,
    size: FAR_N,
    climateSize: FAR_CLIM_N,
    heights,
    masks,
    climate,
    rock,
    ice: farIce(slot.ice, FAR_N),
    look: slot.look, // no finer than a far copy
  };
}

const sameData = (a, b) => a === b || Boolean(a && b && a.length === b.length && a.every((v, i) => v === b[i]));

/** Do two far copies draw the same? The data is compared too: an Earth tile baked again keeps its rev. */
function sameFarCopy(a, b) {
  return (
    a.tileId === b.tileId &&
    a.rev === b.rev &&
    sameData(a.heights, b.heights) &&
    sameData(a.masks, b.masks) &&
    sameData(a.climate, b.climate) &&
    sameData(a.rock, b.rock) &&
    sameData(a.ice.data, b.ice.data) &&
    sameData(a.look.data, b.look.data) &&
    JSON.stringify([a.meta, a.lakes]) === JSON.stringify([b.meta, b.lakes])
  );
}

/**
 * Which of the far tiles still to build are to be built now, nearest the window first: `limit` of
 * them, but always every one whose ground has been on screen, or there would be a hole until its turn.
 * @param {Array<{key: string, qi: number, qj: number}>} missing
 * @param {{centerQi: number, centerQj: number}} win
 * @param {number} limit
 * @param {Set<string>} [shown]  keys of the tiles whose ground was on screen until now
 */
export function farTilesNow(missing, { centerQi, centerQj }, limit, shown = new Set()) {
  const away = (e) => Math.hypot(e.qi - centerQi, e.qj - centerQj);
  const sorted = [...missing].sort((a, b) => away(a) - away(b));
  const must = sorted.filter((e) => shown.has(e.key));
  const rest = sorted.filter((e) => !shown.has(e.key));
  return [...must, ...rest.slice(0, Math.max(0, limit - must.length))];
}

/**
 * Tile stream client.
 *
 * Posts the player's position to the Stage 2 server every couple of seconds. The server keeps
 * synthesizing the tiles nearest the player (experiments/tile_stream.py) and answers with what
 * exists; this module loads those tiles and maintains the 3×3 window the explorer stitches.
 *
 * Earth's tiles are static files and never touch the server; a generated planet's are only
 * streamed when `serverTiles()` says the app's mode has the planet server.
 *
 * @param {{ onChange: () => void, getPlayerPos: () => {x: number, z: number}, serverTiles?: () => boolean,
 *   regions?: { forTile: (meta: object, tileId: string) => Promise<object | null> } }} deps
 *   `regions` is the page's reader of natural regions (regionFiles.js); without it looks are by climate
 */
export function createTileStreamController({ onChange, getPlayerPos, serverTiles = () => true, regions = null }) {
  let homeWorldId = null;
  let worldSpan = 4800;
  let timer = null;
  let busy = false;
  let generation = 0;
  let live = false;
  let centre = { qi: 0, qj: 0 };
  let lastStatus = null;
  let version = 0;
  /**
   * Set for an Earth world: its tiles are pre-baked static files on a fixed grid, so the
   * window is worked out here instead of asked of the server. `have` holds the baked "i,j";
   * a grid position that is not baked is open sea and gets a flat sea-floor tile made on the spot.
   */
  let earth = null;
  /** @type {Map<string, object>} full tiles near the window (stitched into the atlas) */
  const tiles = new Map();
  /** @type {Map<string, object>} low-detail copies of every tile seen, drawn outside the window */
  const far = new Map();

  function ringFromCentre(qi, qj) {
    return Math.max(Math.abs(qi - centre.qi), Math.abs(qj - centre.qj));
  }

  function remember(entry) {
    tiles.set(entry.key, entry);
    // A tile coming into the window mostly has its copy already. A new one, with its new version,
    // would have the viewer build the same far tile again
    const copy = makeFarCopy(entry);
    const have = far.get(entry.key);
    if (!have || !sameFarCopy(have, copy)) far.set(entry.key, copy);
  }

  // A tile's files are fetched with no-cache: the browser keeps them, so coming back to a place does
  // not download them again, but asks each time whether they are still the same (a tile may be baked again)
  async function fetchBytes(url, Type, expected) {
    const resp = await fetch(url, { cache: 'no-cache' });
    if (!resp.ok) throw new Error(`${url}: HTTP ${resp.status}`);
    const arr = new Type(await resp.arrayBuffer());
    if (expected != null && arr.length !== expected) {
      throw new Error(`${url}: expected ${expected} values, got ${arr.length}`);
    }
    return arr;
  }

  /** What the server's heartbeat answer would be, for an Earth world (around centre `c` on map `e`). */
  function earthStatus(e = earth, c = centre) {
    const out = [];
    const pad = (v) => String(v).padStart(2, '0');
    for (let dj = -FAR_RING; dj <= FAR_RING; dj++) {
      for (let di = -FAR_RING; di <= FAR_RING; di++) {
        const qi = c.qi + di;
        const qj = c.qj + dj;
        if (qi === 0 && qj === 0) continue;
        let tileId;
        let baked;
        if (e.polar) {
          // A polar map is a square around its pole: no wrap, nothing past its edges
          const i = e.i + qi;
          const j = e.j + qj;
          if (i < 0 || i >= e.grid || j < 0 || j >= e.grid) continue;
          baked = e.have.has(`${i},${j}`);
          tileId = baked ? `earth_${e.polar}_x${pad(i)}_y${pad(j)}` : `earth_sea_${e.polar}_${i}_${j}`;
        } else {
          const gj = e.j + qj;
          if (gj < 0 || gj >= e.grid) continue; // beyond the map's north or south edge
          const gi = (((e.i + qi) % e.grid) + e.grid) % e.grid; // wraps eastwards
          baked = e.have.has(`${gi},${gj}`);
          tileId = baked ? `earth_x${pad(gi)}_y${pad(gj)}` : `earth_sea_${gi}_${gj}`;
        }
        out.push({
          qi,
          qj,
          tileId,
          ocean: !baked,
          rev: 1,
          quality: '2k',
          dist: Math.hypot(di, dj),
        });
      }
    }
    return { ok: true, homeRev: 0, tiles: out, active: null };
  }

  function oceanTile(st) {
    const size = 64;
    return {
      key: tileKey(st.qi, st.qj),
      qi: st.qi,
      qj: st.qj,
      tileId: st.tileId,
      rev: st.rev,
      quality: st.quality,
      ghost: false,
      walkable: true,
      meta: { id: st.tileId, size, ocean: true },
      rivers: [],
      lakes: [],
      version: ++version,
      // Open sea has no ice to map: 1 is "mapped, no ice"
      slot: prepareTileSlot({ heights: new Float32Array(size * size).fill(-55), size, ice: oneCellIce(1) }, ATLAS_TILE_N, ATLAS_CLIM_N),
    };
  }

  async function loadTile(st) {
    if (st.ocean) return oceanTile(st);
    const base = worldsUrl(encodeURIComponent(st.tileId));
    const meta = await fetch(`${base}.json`, { cache: 'no-cache' }).then((r) => {
      if (!r.ok) throw new Error(`${base}.json: HTTP ${r.status}`);
      return r.json();
    });
    const ghost = meta.quality === 'ghost';
    const size = meta.size;
    const entry = {
      key: tileKey(st.qi, st.qj),
      qi: st.qi,
      qj: st.qj,
      tileId: st.tileId,
      rev: st.rev,
      quality: ghost ? 'ghost' : st.quality,
      ghost,
      walkable: !ghost,
      meta,
      rivers: [],
      lakes: [],
      version: ++version,
    };
    if (ghost) {
      const heights = await fetchBytes(`${base}.ghost.height.f32`, Float32Array, size * size);
      entry.slot = prepareTileSlot({ heights, size }, ATLAS_TILE_N, ATLAS_CLIM_N);
      return entry;
    }
    const climateSize = meta.climateSize || size;
    const regionsComing = regions?.forTile(meta, st.tileId) ?? null;
    const [{ heights, masks, climate, ice }, rivers, lakes, rock] = await Promise.all([
      loadTileRasters(base, meta, async (url) => (await fetchBytes(url, Uint8Array, null)).buffer).then((r) => {
        if (r.heights.length !== size * size || r.masks.length !== size * size * 4) throw new Error(`${base}: wrong raster size`);
        if (r.climate && r.climate.length !== climateSize * climateSize * 4) throw new Error(`${base}: wrong climate size`);
        return r;
      }),
      fetch(`${base}.rivers.json`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : [])),
      fetch(`${base}.lakes.json`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : [])),
      meta.hasRock ? fetchBytes(`${base}.rock.u8`, Uint8Array, climateSize * climateSize * 4) : null,
    ]);
    const raw = { heights, size, masks, climate, climateSize, rock, ice: tileIce(meta, ice) };
    const tileRegions = await inTime(regionsComing);
    await nextTask();
    raw.look = tileLook(meta, climate, tileRegions);
    await nextTask();
    entry.slot = prepareTileSlot(raw, ATLAS_TILE_N, ATLAS_CLIM_N);
    entry.rivers = rivers;
    entry.lakes = lakes;
    await nextTask(); // the caller makes its far copy
    return entry;
  }

  function recentre(pos) {
    const fx = pos.x / worldSpan - centre.qi;
    const fz = pos.z / worldSpan - centre.qj;
    const next = { ...centre };
    if (Math.abs(fx) > RECENTRE_AT) next.qi = Math.round(pos.x / worldSpan);
    if (Math.abs(fz) > RECENTRE_AT) next.qj = Math.round(pos.z / worldSpan);
    if (next.qi === centre.qi && next.qj === centre.qj) return false;
    centre = next;
    return true;
  }

  async function beat() {
    if (!homeWorldId || busy) return;
    busy = true;
    const gen = generation;
    let changed = false;
    try {
      const pos = getPlayerPos();
      let st;
      if (earth) {
        if (!earth.have) return; // manifest still loading
        st = earthStatus();
      } else {
        const resp = await fetch('/api/tiles/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ homeWorldId, x: pos.x, z: pos.z }),
        });
        st = await resp.json().catch(() => null);
        if (gen !== generation) return;
        if (!resp.ok || !st?.ok) {
          // 400 / 404: this world cannot be tiled (not planet-synthesized, or deleted) - stop asking.
          // Anything else (server restarting, dev proxy 5xx) is transient: keep the heartbeat going.
          if (resp.status === 400 || resp.status === 404) stopTimer();
          return;
        }
      }
      lastStatus = st;
      if (!live) {
        live = true;
        changed = true;
      }
      if (recentre(pos)) {
        // Show the shifted window at once with what is already in memory; loads follow below
        changed = true;
        onChange();
        if (earth) lastStatus = st = earthStatus(); // the window moved: list the tiles around its new centre
      }

      // The server rewrote the home tile's files (e.g. a climate refresh): reload it in place
      const home = tiles.get(tileKey(0, 0));
      if (home && st.homeRev > 0 && st.homeRev !== home.rev) {
        try {
          const entry = await loadTile({ tileId: homeWorldId, qi: 0, qj: 0, rev: st.homeRev, quality: home.quality });
          if (gen !== generation) return;
          remember(entry);
          changed = true;
        } catch (err) {
          console.warn('[tile-stream] home reload failed', err.message);
        }
      }

      // Window tiles first (they are walkable terrain), nearest first
      const wanted = (st.tiles || []).filter((t) => !(t.qi === 0 && t.qj === 0));
      for (const t of wanted) {
        if (ringFromCentre(t.qi, t.qj) > 1) continue;
        const have = tiles.get(tileKey(t.qi, t.qj));
        if (have && have.tileId === t.tileId && have.rev === t.rev) continue;
        try {
          const entry = await loadTile(t);
          if (gen !== generation) return;
          remember(entry);
          changed = true;
        } catch (err) {
          // Usually a tile that is mid-write; the next heartbeat retries
          console.warn('[tile-stream] load failed', t.tileId, err.message);
        }
      }

      // Then page in far copies of tiles outside the window: a few per heartbeat, nearest
      // first, each loaded once, downsampled and released
      const missingFar = wanted
        .filter((t) => {
          const ring = ringFromCentre(t.qi, t.qj);
          if (ring <= 1 || ring > FAR_RING) return false;
          const have = far.get(tileKey(t.qi, t.qj));
          return !(have && have.tileId === t.tileId && have.rev === t.rev);
        })
        .sort((a, b) => a.dist - b.dist)
        .slice(0, 3);
      for (const t of missingFar) {
        try {
          const entry = await loadTile(t);
          if (gen !== generation) return;
          far.set(entry.key, makeFarCopy(entry));
          changed = true;
        } catch (err) {
          console.warn('[tile-stream] far load failed', t.tileId, err.message);
        }
      }

      for (const [key, e] of tiles) {
        if (key === tileKey(0, 0)) continue;
        if (ringFromCentre(e.qi, e.qj) > KEEP_RING) tiles.delete(key);
      }
      for (const [key, e] of far) {
        // Home is not in the server's tile list, so its copy could never be paged back in
        if (key === tileKey(0, 0)) continue;
        if (ringFromCentre(e.qi, e.qj) > FAR_RING + 1) far.delete(key);
      }
    } catch {
      // Stage 2 server offline: the explorer keeps working on the home tile alone
    } finally {
      busy = false;
      if (changed && gen === generation) onChange();
    }
  }

  /** The manifest's baked tiles of a home's map (Mercator or one pole's), as a Set of "i,j". */
  function bakedOf(e) {
    return fetch(worldsUrl('earth_manifest.json'), { cache: 'no-store' })
      .then((r) => r.json())
      .then((m) => {
        const list = e.polar ? m.polar?.[e.polar]?.tiles : m.tiles;
        return new Set((list || []).map(([i, j]) => `${i},${j}`));
      })
      .catch(() => new Set());
  }

  function earthOf(homeMeta) {
    // A Mercator tile (gi, gj on the 80 x 80 square) or a polar one (pi, pj on its pole's map)
    const h = homeMeta.earth;
    const polar = h.polar || null;
    return polar ? { polar, i: h.pi, j: h.pj, grid: h.grid || 35, have: null } : { polar: null, i: h.gi, j: h.gj, grid: h.grid, have: null };
  }

  /** The stream's entry for a home tile, from its meta and rasters. */
  function homeEntry(homeMeta, home) {
    const size = homeMeta.size;
    return {
      key: tileKey(0, 0),
      qi: 0,
      qj: 0,
      tileId: homeMeta.id,
      rev: 0,
      quality: String(homeMeta.resolution || '2k').toLowerCase(),
      ghost: false,
      walkable: true,
      meta: homeMeta,
      rivers: home.rivers,
      lakes: home.lakes,
      version: ++version,
      slot: prepareTileSlot(
        {
          heights: home.heights,
          size,
          masks: home.masks,
          climate: home.climate,
          climateSize: homeMeta.climateSize || size,
          rock: home.rock,
          ice: home.ice,
          look: home.look,
        },
        ATLAS_TILE_N,
        ATLAS_CLIM_N
      ),
    };
  }

  /**
   * Load the tiles around `pos` on an Earth home's map before switching to it (mapSwitch.js),
   * so the ground is all there the moment the explorer arrives: the home and the stitched
   * window in full, the far rings as far copies. `win` is what getWindow() will give after
   * start(), so the caller can stitch the atlas ahead of the switch. Runs beside the current
   * stream; hand the result to start().
   * @returns {Promise<{earth: object, centre: {qi: number, qj: number}, home: object, window: object[], far: object[], win: object}>}
   */
  async function prepare(homeMeta, home, pos) {
    const span = homeMeta.worldSpan || 4800;
    const e = earthOf(homeMeta);
    e.have = await bakedOf(e);
    const c = { qi: Math.round(pos.x / span), qj: Math.round(pos.z / span) };
    const list = earthStatus(e, c).tiles.filter((t) => !(t.qi === 0 && t.qj === 0));
    const ring = (t) => Math.max(Math.abs(t.qi - c.qi), Math.abs(t.qj - c.qj));
    const load = (t) =>
      loadTile(t).catch((err) => {
        // The heartbeat after the switch tries again
        console.warn('[tile-stream] preload failed', t.tileId, err.message);
        return null;
      });
    const win = (await Promise.all(list.filter((t) => ring(t) <= 1).map(load))).filter(Boolean);
    // Far copies a few at a time, each downsampled as it lands so only a few full tiles are held
    const queue = list.filter((t) => ring(t) > 1).sort((a, b) => a.dist - b.dist);
    const farCopies = [];
    const worker = async () => {
      for (let t = queue.shift(); t; t = queue.shift()) {
        const entry = await load(t);
        await nextTask();
        if (entry) farCopies.push(makeFarCopy(entry));
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    await nextTask();
    const homeE = homeEntry(homeMeta, home);
    const winFar = [];
    for (const entry of win) {
      await nextTask();
      winFar.push(makeFarCopy(entry));
    }
    await nextTask();
    const tilesNear = new Map(win.map((t) => [t.key, t]));
    if (ring(homeE) <= 1) tilesNear.set(homeE.key, homeE);
    return {
      earth: e,
      centre: c,
      home: homeE,
      homeFar: makeFarCopy(homeE),
      window: win,
      // Window tiles have far copies too (the stream draws one while a full tile is reloading)
      far: [...farCopies, ...winFar],
      win: { centerQi: c.qi, centerQj: c.qj, tiles: tilesNear },
    };
  }

  function stopTimer() {
    if (timer) window.clearInterval(timer);
    timer = null;
  }

  /**
   * @param {object} homeMeta  the home world's meta JSON
   * @param {{heights: Float32Array, masks: Uint8Array, climate: Uint8Array|null, ice: {data: Uint8Array, n: number}, look: {data: Uint8Array, n: number}, rivers: object[], lakes: object[]}} home
   * @param {object} [staged]  from prepare(): start live, with the tiles around the player loaded
   */
  function start(homeMeta, home, staged = null) {
    stop();
    if (staged) {
      earth = staged.earth;
      centre = { ...staged.centre };
    } else if (homeMeta?.earth) {
      const e = earthOf(homeMeta);
      earth = e;
      bakedOf(e).then((have) => {
        e.have = have;
      });
    } else if (!serverTiles() || !homeMeta?.planetOrigin || homeMeta.drillOrigin || homeMeta.tileOrigin) return;
    homeWorldId = homeMeta.id;
    worldSpan = homeMeta.worldSpan || 4800;
    if (staged) {
      // Everything below was made by prepare(), so starting costs next to nothing
      tiles.set(staged.home.key, staged.home);
      far.set(staged.home.key, staged.homeFar);
      for (const entry of staged.window) tiles.set(entry.key, entry);
      for (const copy of staged.far) far.set(copy.key, copy);
      // Live at once, so the atlas can be stitched before the next frame draws
      live = true;
      lastStatus = earthStatus();
    } else remember(homeEntry(homeMeta, home));
    beat();
    timer = window.setInterval(beat, HEARTBEAT_MS);
  }

  function stop() {
    stopTimer();
    generation++;
    earth = null;
    homeWorldId = null;
    live = false;
    busy = false;
    centre = { qi: 0, qj: 0 };
    lastStatus = null;
    tiles.clear();
    far.clear();
  }

  /** True once the server has confirmed a stream for this world. */
  function isLive() {
    return live;
  }

  /** The 3×3 window to stitch: centre tile + every loaded tile within one ring of it. */
  function getWindow() {
    const win = new Map();
    for (const [key, e] of tiles) {
      if (Math.max(Math.abs(e.qi - centre.qi), Math.abs(e.qj - centre.qj)) <= 1) win.set(key, e);
    }
    return { centerQi: centre.qi, centerQj: centre.qj, tiles: win };
  }

  /**
   * Far copies of every known tile that is not part of a stitched window, window tiles whose full
   * data is still loading (just after a teleport) among them.
   * @param {{tiles: Map<string, object>}} win  the window on screen, from getWindow() or prepare()
   */
  function getFarTiles(win) {
    return [...far.values()].filter((e) => !win.tiles.has(e.key));
  }

  /** Real (synthesized) terrain here? True for window tiles and for far tiles alike. */
  function isWalkable(x, z) {
    const { qi, qj } = tileAt(worldSpan, x, z);
    const key = tileKey(qi, qj);
    // Right after the window shifts, a tile inside it may still be only a far copy for a few
    // seconds. It is real terrain either way, so it must not act as a wall (a boat at full
    // speed reaches the seam well before the full tile has loaded).
    return Boolean(tiles.get(key)?.walkable || far.get(key)?.walkable);
  }

  /** Low-detail height (raw metres) from a far copy; null where nothing is known. */
  function sampleFarHeight(x, z) {
    const { qi, qj } = tileAt(worldSpan, x, z);
    const e = far.get(tileKey(qi, qj));
    if (!e) return null;
    const n = e.size;
    const fx = Math.min(n - 1, Math.max(0, (x / worldSpan + 0.5 - qi) * n - 0.5));
    const fz = Math.min(n - 1, Math.max(0, (z / worldSpan + 0.5 - qj) * n - 0.5));
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const x1 = Math.min(n - 1, x0 + 1);
    const z1 = Math.min(n - 1, z0 + 1);
    const tx = fx - x0;
    const tz = fz - z0;
    const h = e.heights;
    const a = h[z0 * n + x0] * (1 - tx) + h[z0 * n + x1] * tx;
    const b = h[z1 * n + x0] * (1 - tx) + h[z1 * n + x1] * tx;
    return a * (1 - tz) + b * tz;
  }

  /** Run a heartbeat now (after a teleport) instead of waiting for the next tick. */
  function poke() {
    beat();
  }

  /** One-line progress for the HUD, or '' when there is nothing to say. */
  function describe() {
    if (!live || !lastStatus) return '';
    const pos = getPlayerPos();
    const p = tileAt(worldSpan, pos.x, pos.z);
    let real = 0;
    let total = 0;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        total++;
        if (tiles.get(tileKey(p.qi + di, p.qj + dj))?.walkable) real++;
      }
    }
    const a = lastStatus.active;
    const where = p.qi === 0 && p.qj === 0 ? 'home tile' : `tile ${p.qi},${p.qj}`;
    const work = a ? ` · synthesizing ${a.qi},${a.qj}` : real < total ? (earth ? ' · loading' : ' · queued') : '';
    return `${where} · ${real}/${total} nearby tiles ready${work}`;
  }

  return {
    start,
    prepare,
    stop,
    poke,
    isLive,
    getWindow,
    getFarTiles,
    isWalkable,
    sampleFarHeight,
    describe,
    tileN: ATLAS_TILE_N,
    climN: ATLAS_CLIM_N,
    farRing: FAR_RING,
  };
}
