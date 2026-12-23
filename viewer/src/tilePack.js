// Reader for packed tile rasters (the Earth world's tiles). experiments/tile_pack.py is the
// writer and documents the format; the two must agree. No three.js or DOM here: this runs
// under node for the tests.

import { nextTask } from './nextTask.js';

/** gzip bytes -> Uint8Array */
export async function gunzip(buffer) {
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Unzipped height planes -> Float32Array(n * n) of world metres. */
export function decodeHeights(raw, n, offset, step) {
  const count = n * n;
  if (raw.length !== count * 2) throw new Error(`packed heights: expected ${count * 2} bytes, got ${raw.length}`);
  const d = new Uint16Array(count);
  for (let i = 0; i < count; i++) d[i] = raw[i] | (raw[count + i] << 8);
  // Undo the two differences; Uint16Array wraps like the writer's arithmetic
  for (let r = 0; r < n; r++) {
    const o = r * n;
    for (let c = 1; c < n; c++) d[o + c] += d[o + c - 1];
  }
  for (let i = n; i < count; i++) d[i] += d[i - n];
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) out[i] = d[i] * step + offset;
  return out;
}

/** Unzipped byte planes -> Uint8Array(n * n * channels), channels interleaved. */
export function decodePlanes(raw, n, channels = 4) {
  const count = n * n;
  if (raw.length !== count * channels) throw new Error(`packed planes: expected ${count * channels} bytes, got ${raw.length}`);
  const out = new Uint8Array(count * channels);
  for (let ch = 0; ch < channels; ch++) {
    const base = ch * count;
    for (let r = 0; r < n; r++) {
      let v = 0;
      const o = base + r * n;
      for (let c = 0; c < n; c++) {
        v = (v + raw[o + c]) & 255;
        out[(r * n + c) * channels + ch] = v;
      }
    }
  }
  return out;
}

/**
 * A tile's rasters, whichever way it is stored. `meta.packed` marks a packed tile.
 * `get(url)` resolves to an ArrayBuffer and rejects when the file is missing.
 * `ice` is null where the tile has no such file, and where it could not be read: the tile does without.
 * @returns {Promise<{heights: Float32Array, masks: Uint8Array, climate: Uint8Array | null, ice: Uint8Array | null}>}
 */
export async function loadTileRasters(base, meta, get) {
  const n = meta.size;
  const cn = meta.climateSize || n;
  if (!meta.packed) {
    const [h, m, c] = await Promise.all([
      get(`${base}.height.f32`),
      get(`${base}.masks.u8`),
      meta.hasClimate ? get(`${base}.climate.u8`) : null,
    ]);
    return { heights: new Float32Array(h), masks: new Uint8Array(m), climate: c ? new Uint8Array(c) : null, ice: null };
  }
  const { heightOffset, heightStep } = meta.packed;
  const [h, m, c, ice] = await Promise.all([
    get(`${base}.height.u16z`).then(gunzip),
    get(`${base}.masks.u8z`).then(gunzip),
    meta.hasClimate ? get(`${base}.climate.u8z`).then(gunzip) : null,
    meta.iceSize ? loadIce(`${base}.ice.u8z`, meta.iceSize, get) : null,
  ]);
  // One at a time, with a chance to draw between: together they take 40 ms, and tiles come by the dozen
  const heights = decodeHeights(h, n, heightOffset, heightStep);
  await nextTask();
  const masks = decodePlanes(m, n, 4);
  await nextTask();
  return { heights, masks, climate: c ? decodePlanes(c, cn, 4) : null, ice };
}

/** A tile's mapped ice (iceLayer.js), asked for once more if that fails, or null and a warning. */
async function loadIce(url, n, get) {
  const load = async () => decodePlanes(await gunzip(await get(url)), n, 1);
  try {
    return await load().catch(load);
  } catch (err) {
    console.warn('[tile-pack] no mapped ice:', err.message);
    return null;
  }
}
