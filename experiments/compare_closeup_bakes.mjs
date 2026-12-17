// Bakes the comparison places with the JS close-up bake (viewer/src/closeupBake/bake.js) in node,
// timing each, and writes the files to out/compare_closeups/js/<name>/. Everything the bake fetches
// (index7.json, the ground set's .entries/ and chunks, the depth chunks, lakes, rivers, climate, ice)
// is served from the local pieces folder, out/closeup_pieces; a file that is not there is null, as a
// 404 is to the browser. Run compare_closeup_bakes.py first (or let it call this): its Python bakes cut
// the 30 m ground a place needs. A bake that stops (the 25 MB limit, say) is recorded, not fatal.
//   node experiments/compare_closeup_bakes.mjs [--pieces DIR] [name ...]
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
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

const argv = process.argv.slice(2);
const pi = argv.indexOf('--pieces');
const piecesDir = pi >= 0 ? path.resolve(argv.splice(pi, 2)[1]) : path.join(out, 'closeup_pieces');
const names = argv;

/** What one bake was served, in bytes: ground chunks, depth chunks, and everything else. */
let served;
const kindOf = (p) => (/^ground\d+\/[^.]/.test(p) && p.endsWith('.binz') ? 'ground' : /^depth\/.*\.binz$/.test(p) ? 'depth' : 'other');
const getPiece = async (p) => {
  try {
    const b = await readFile(path.join(piecesDir, p));
    served[kindOf(p)] += b.byteLength;
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
};

const timings = {};
const downloads = {};
const errors = {};
const keys = names.length ? names : Object.keys(PLACES);
// A throwaway bake first, so the timed ones are not paying for the JIT warming up
served = { ground: 0, depth: 0, other: 0 };
await bakeCloseup(PLACES[keys[0]], { getPiece }).catch(() => {});
for (const key of keys) {
  const req = PLACES[key];
  served = { ground: 0, depth: 0, other: 0 };
  const t0 = performance.now();
  let got;
  try {
    got = await bakeCloseup(req, { getPiece });
  } catch (err) {
    errors[key] = err.message;
    await rm(path.join(dest, key), { recursive: true, force: true }); // no older bake of it is left to be compared
    console.log(`${key}: refused: ${err.message}`);
    continue;
  }
  const seconds = (performance.now() - t0) / 1000;
  const { meta, files } = got;
  const dir = path.join(dest, key);
  await mkdir(dir, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) await writeFile(path.join(dir, name), bytes);
  timings[key] = seconds;
  downloads[key] = { ...served };
  console.log(`${key}: ${seconds.toFixed(1)}s, ${meta.riverCount} rivers, ${meta.lakeCount} lakes, `
    + `${((served.ground + served.depth) / 1e6).toFixed(2)} MB of ground and depth`);
}
await mkdir(dest, { recursive: true });
const timingsFile = path.join(dest, 'timings.json');
const before = await readFile(timingsFile, 'utf8').then(JSON.parse, () => ({}));
for (const key of keys) {
  // A place baked now drops an old refusal, and a refused one its old time
  if (errors[key]) delete before[key];
  else if (before.errors) delete before.errors[key];
  if (before.downloads && errors[key]) delete before.downloads[key];
}
await writeFile(timingsFile, JSON.stringify({
  ...before,
  machine: { node: process.version, cpu: os.cpus()[0].model, os: `${os.type()} ${os.release()}` },
  ...timings,
  downloads: { ...before.downloads, ...downloads },
  errors: { ...before.errors, ...errors },
}, null, 1));
