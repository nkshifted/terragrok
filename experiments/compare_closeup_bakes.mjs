// Bakes the comparison places with the JS close-up bake (viewer/src/closeupBake/bake.js) in node,
// timing each, and writes the files to out/compare_closeups/js/<name>/. Elevation comes from the
// Terrarium PNGs the Python bake cached (out/earth_cache/terrarium), the pieces from
// out/closeup_pieces. Run compare_closeup_bakes.py first (or let it call this).
//   node experiments/compare_closeup_bakes.mjs [name ...]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { bakeCloseup } from '../viewer/src/closeupBake/bake.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'out');
const dest = path.join(out, 'compare_closeups', 'js');

const PLACES = Object.fromEntries(
  JSON.parse(await readFile(path.join(root, 'experiments', 'compare_closeup_places.json'), 'utf8')).map((p) => [p.name, p]),
);

/** 8-bit RGB/RGBA non-interlaced PNG to metres (Terrarium: r*256 + g + b/256 - 32768). */
function decodeTerrariumPng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8, w = 0, h = 0, channels = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = body.readUInt32BE(0); h = body.readUInt32BE(4);
      const depth = body[8], colour = body[9], interlace = body[12];
      if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace) throw new Error('unsupported PNG');
      channels = colour === 2 ? 3 : 4;
    } else if (type === 'IDAT') idat.push(body);
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  const px = new Uint8Array(h * stride);
  for (let y = 0; y < h; y++) {
    const ft = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? px[row + i - channels] : 0;
      const b = y ? px[row - stride + i] : 0;
      const c = y && i >= channels ? px[row - stride + i - channels] : 0;
      let p;
      if (ft === 0) p = 0;
      else if (ft === 1) p = a;
      else if (ft === 2) p = b;
      else if (ft === 3) p = (a + b) >> 1;
      else {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[row + i] = (raw[src + i] + p) & 255;
    }
  }
  const metres = new Float32Array(w * h);
  for (let i = 0; i < metres.length; i++) {
    metres[i] = px[i * channels] * 256 + px[i * channels + 1] + px[i * channels + 2] / 256 - 32768;
  }
  return metres;
}

const getTile = async (z, x, y) =>
  decodeTerrariumPng(await readFile(path.join(out, 'earth_cache', 'terrarium', String(z), String(x), `${y}.png`)));
const getPiece = async (p) => {
  try {
    const b = await readFile(path.join(out, 'closeup_pieces', p));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
};

const names = process.argv.slice(2);
const timings = {};
const keys = names.length ? names : Object.keys(PLACES);
// A throwaway bake first, so the timed ones are not paying for the JIT warming up
await bakeCloseup(PLACES[keys[0]], { getTile, getPiece });
for (const key of keys) {
  const req = PLACES[key];
  const t0 = performance.now();
  const { meta, files } = await bakeCloseup(req, { getTile, getPiece });
  const seconds = (performance.now() - t0) / 1000;
  const dir = path.join(dest, key);
  await mkdir(dir, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(dir, name), bytes);
  timings[key] = seconds;
  console.log(`${key}: ${seconds.toFixed(1)}s, ${meta.riverCount} rivers, ${meta.lakeCount} lakes`);
}
await mkdir(dest, { recursive: true });
const timingsFile = path.join(dest, 'timings.json');
const before = await readFile(timingsFile, 'utf8').then(JSON.parse, () => ({}));
await writeFile(timingsFile, JSON.stringify({ ...before, machine: { node: process.version, cpu: os.cpus()[0].model, os: `${os.type()} ${os.release()}` }, ...timings }, null, 1));
