// Spike (terragrok-5v5, 2026-12-30): the close-up bake's priorityFlood in Blood 0.0.28, built to
// wasm32, against viewer/src/closeupBake/flood.js. Result under node 24: bit-identical output,
// 1.15-1.24x faster including the copies in and out (1024 x 1024: 124 ms JS, 104 ms wasm). Not adopted.
//
// Build (needs Blood, and Homebrew llvm + lld for the wasm backend), from this folder:
//   BLOOD_CC=/opt/homebrew/opt/llvm/bin/clang BLOOD_WASM_LD=/opt/homebrew/opt/lld/bin/wasm-ld \
//     blood build tgflood.tg_priority_flood --emit cdylib --target wasm32-unknown-unknown -o flood.wasm
// Run:
//   node bench.mjs            (RUNS=15 by default)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const here = fileURLToPath(new URL('.', import.meta.url));
const repo = fileURLToPath(new URL('../..', import.meta.url));
const wasmPath = process.argv[2] || `${here}flood.wasm`;
const { priorityFlood } = await import(`${repo}/viewer/src/closeupBake/flood.js`);
const inst = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasmPath)), {});
const ex = inst.exports;
if (ex.__wasm_call_ctors) ex.__wasm_call_ctors();

// Inputs shaped as hydrology.js hands them to the router: sea flattened to 0, shifted above 0
function prepare(E, ny, nx) {
  const N = ny * nx, z = new Float64Array(N), boundary = new Uint8Array(N);
  let zMin = Infinity;
  for (let i = 0; i < N; i++) { z[i] = E[i] <= 0 ? 0 : E[i]; if (z[i] < zMin) zMin = z[i]; }
  const shift = Math.max(0, -zMin) + 1;
  for (let i = 0; i < N; i++) {
    const y = (i / nx) | 0, x = i - y * nx;
    boundary[i] = E[i] <= 0 || y === 0 || x === 0 || y === ny - 1 || x === nx - 1 ? 1 : 0;
    z[i] += shift;
  }
  return { z, boundary, ny, nx };
}
function noise(n, seed) { // lumpy value noise with pits, heights about -150..900 m
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const E = new Float32Array(n * n);
  for (let oct = 0, cell = n / 4, amp = 500; cell >= 1; oct++, cell /= 2, amp *= 0.55) {
    const g = Math.ceil(n / cell) + 2, lat = new Float32Array(g * g);
    for (let i = 0; i < lat.length; i++) lat[i] = rnd() * 2 - 1;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const fx = x / cell, fy = y / cell, x0 = fx | 0, y0 = fy | 0, tx = fx - x0, ty = fy - y0;
      const a = lat[y0 * g + x0], b = lat[y0 * g + x0 + 1], c = lat[(y0 + 1) * g + x0], d = lat[(y0 + 1) * g + x0 + 1];
      E[y * n + x] += amp * (a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty);
    }
  }
  for (let i = 0; i < E.length; i++) E[i] += 250;
  return E;
}
function world(name) {
  const b = readFileSync(`${repo}/viewer/public/worlds/${name}.height.f32`);
  const E = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4), n = Math.sqrt(E.length);
  return { E, n };
}

const alloc = (bytes) => { const p = ex.blood_alloc(bytes, 16) >>> 0; if (!p) throw new Error('alloc'); return p; };
function runWasm(inp) {
  const N = inp.z.length;
  const pz = alloc(N * 8), pb = alloc(N), pr = alloc(N * 4), po = alloc(N * 4);
  const t0 = performance.now();
  new Float64Array(ex.memory.buffer, pz, N).set(inp.z);
  new Uint8Array(ex.memory.buffer, pb, N).set(inp.boundary);
  const t1 = performance.now();
  const rc = ex.tg_priority_flood(pz, N, pb, N, pr, N, po, N, inp.nx);
  const t2 = performance.now();
  if (rc !== 0) throw new Error(`rc ${rc}`);
  const out = {
    filled: new Float64Array(ex.memory.buffer, pz, N).slice(),
    receiver: new Int32Array(ex.memory.buffer, pr, N).slice(),
    order: new Int32Array(ex.memory.buffer, po, N).slice(),
  };
  const t3 = performance.now();
  ex.blood_free(pz, N * 8); ex.blood_free(pb, N); ex.blood_free(pr, N * 4); ex.blood_free(po, N * 4);
  return { out, kernel: t2 - t1, total: t3 - t0 };
}
function runJs(inp) {
  const t0 = performance.now();
  const r = priorityFlood({ data: inp.z, ny: inp.ny, nx: inp.nx }, inp.boundary);
  return { out: { filled: r.filled.data, receiver: r.receiver, order: r.order }, total: performance.now() - t0 };
}
const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false; return true; };
const med = (v) => v.slice().sort((a, b) => a - b)[v.length >> 1];
const min = (v) => Math.min(...v);

const cases = [];
for (const n of [512, 1024, 2048]) cases.push([`noise ${n}`, prepare(noise(n, 7), n, n)]);
for (const name of ['island', 'archipelago', 'fastscape', 'terrain_diffusion']) {
  const { E, n } = world(name);
  if (Number.isInteger(n)) cases.push([`${name} ${n}`, prepare(E, n, n)]);
}
const RUNS = Number(process.env.RUNS || 15);
console.log('case | cells raised | match | JS ms (median/min) | wasm kernel ms | wasm with copies ms | speedup (with copies)');
for (const [name, inp] of cases) {
  for (let w = 0; w < 4; w++) { runJs(inp); runWasm(inp); }
  const j = [], wk = [], wt = [];
  let ok = true, raised = 0;
  for (let r = 0; r < RUNS; r++) { // interleaved
    const a = runJs(inp), b = runWasm(inp);
    j.push(a.total); wk.push(b.kernel); wt.push(b.total);
    if (r === 0) {
      ok = same(a.out.filled, b.out.filled) && same(a.out.receiver, b.out.receiver) && same(a.out.order, b.out.order);
      for (let i = 0; i < inp.z.length; i++) if (a.out.filled[i] !== inp.z[i]) raised++;
    }
  }
  console.log(`${name} | ${raised} | ${ok ? 'exact' : 'DIFFERENT'} | ${med(j).toFixed(1)} / ${min(j).toFixed(1)} | ${med(wk).toFixed(1)} / ${min(wk).toFixed(1)} | ${med(wt).toFixed(1)} / ${min(wt).toFixed(1)} | ${(med(j) / med(wt)).toFixed(2)}x`);
}
