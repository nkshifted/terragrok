// Bakes the comparison places with the JS close-up bake (viewer/src/closeupBake/bake.js) in node,
// timing each, and writes the files to out/compare_closeups/js/<name>/. Elevation comes from the
// Terrarium PNGs the Python bake cached (out/earth_cache/terrarium), the pieces from
// out/closeup_pieces. Run compare_closeup_bakes.py first (or let it call this).
//   node experiments/compare_closeup_bakes.mjs [--pieces DIR] [name ...]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { bakeCloseup } from '../viewer/src/closeupBake/bake.js';
import { decodeTerrariumPng } from '../viewer/src/closeupBake/png.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'out');
const dest = path.join(out, 'compare_closeups', 'js');

const PLACES = Object.fromEntries(
  JSON.parse(await readFile(path.join(root, 'experiments', 'compare_closeup_places.json'), 'utf8')).map((p) => [p.name, p]),
);

const getTile = async (z, x, y) =>
  decodeTerrariumPng(await readFile(path.join(out, 'earth_cache', 'terrarium', String(z), String(x), `${y}.png`)));
const getPiece = async (p) => {
  try {
    const b = await readFile(path.join(piecesDir, p));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
};

const argv = process.argv.slice(2);
const pi = argv.indexOf('--pieces');
const piecesDir = pi >= 0 ? path.resolve(argv.splice(pi, 2)[1]) : path.join(out, 'closeup_pieces');
const names = argv;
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
