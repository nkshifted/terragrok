// Rivers and lakes for the close-up bake: export_viewer_worlds.solve_physical_hydrology and
// stage2_server.solve_hydrology_multires, ported top to bottom. flood.js stands in for landlab's
// PriorityFloodFlowRouter, riverTrace.js holds step 5 (each river's spline and carve). Sorting and
// tie-breaking follow the Python (stable sorts where Python's are stable; numpy's argsort of the
// river mouths and tributaries is not, and is taken as stable here). No three.js or DOM here: this
// runs under node for the tests.

import { cellAreaAtNode, flowAccumulation, priorityFlood } from './flood.js';
import { label, zoom1 } from './ndimage.js';
import { carveRiver, carveScratch, pairwiseSum64, percentileLinear, pyRound, rint } from './riverTrace.js';
import { meanFloat32 } from './surface.js';

/** @typedef {import('./ndimage.js').Grid} Grid */

const f = Math.fround;
const clip = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);

/**
 * scipy.ndimage.zoom(g, factor, order=0) in its default mode 'constant': nearest sample, the
 * coordinate rounded half up; a coordinate past the last sample reads as 0 (see zoom1).
 * @param {Grid} g
 * @param {number} factor
 * @returns {Grid} of g's type
 */
export function zoom0(g, factor) {
  const ny = Math.round(g.ny * factor), nx = Math.round(g.nx * factor);
  const sr = ny > 1 ? (g.ny - 1) / (ny - 1) : 0;
  const sc = nx > 1 ? (g.nx - 1) / (nx - 1) : 0;
  const out = new g.data.constructor(ny * nx);
  for (let y = 0; y < ny; y++) {
    const r = y * sr;
    for (let x = 0; x < nx; x++) {
      const c = x * sc;
      if (r < 0 || r > g.ny - 1 || c < 0 || c > g.nx - 1) continue;
      out[y * nx + x] = g.data[Math.floor(r + 0.5) * g.nx + Math.floor(c + 0.5)];
    }
  }
  return { data: out, ny, nx };
}

/**
 * Lakes and a drainage tree that reaches the sea, an edge, a lake or a bigger river; rivers carved
 * into the ground along it.
 * @param {Grid} elev float32 heights
 * @param {number} worldSpanM
 * @param {object} [opts]
 * @param {number} [opts.minLakeCells]
 * @param {number} [opts.minLakeDepthM]
 * @param {number} [opts.maxSpringRivers]
 * @param {Grid | null} [opts.runoffMap] float32 runoff; null routes plain drainage area
 * @param {number | null} [opts.maxLakes]
 * @param {number} [opts.minLakeRunoff]
 * @param {Array<[number, number, number | null]>} [opts.inflows] (row, col, discharge or null)
 * @param {{mask: Grid, level: Grid} | null} [opts.lakeSeed] lakes known in advance: the only lakes
 * @param {Grid | null} [opts.inland] dry ground below sea level (Uint8, at elev's size): never ocean,
 *   though it may reach the grid's edge
 * @param {Array<[number, number]> | null} [opts.starts] (row, col) cells where real streams begin. null
 *   invents springs from the terrain; given (even empty), nothing is invented: each start, in order,
 *   becomes a 'spring' river, skipped in a lake, in the sea or on an already traced river
 * @param {Array<[number, number]> | null} [opts.dam] (row, col) cells of the grid's edge that no water
 *   leaves by: the routing sees them higher than all other ground. The sea is not dammed;
 *   a dam that would leave the water no way out at all is ignored
 * @returns {{carved: Grid, riverU8: Grid, lakeU8: Grid, lakes: object[], rivers: object[]}}
 */
export function solvePhysicalHydrology(elev, worldSpanM, {
  minLakeCells = 28, minLakeDepthM = 0.45, maxSpringRivers = 16, runoffMap = null, maxLakes = null,
  minLakeRunoff = 0.0, inflows = null, lakeSeed = null, inland = null, starts = null, dam = null,
} = {}) {
  const { ny, nx } = elev;
  const N = ny * nx;
  const E = elev.data;
  const cellM = worldSpanM / (nx - 1);

  if (maxSpringRivers <= 0 && (maxLakes !== null && maxLakes <= 0) && !(inflows && inflows.length) && lakeSeed === null
    && !(starts && starts.length)) {
    return {
      carved: { data: Float32Array.from(E), ny, nx }, riverU8: { data: new Uint8Array(N), ny, nx },
      lakeU8: { data: new Uint8Array(N), ny, nx }, lakes: [], rivers: [],
    };
  }

  // 1. The true ocean: cells <= 0 8-connected to the border
  const belowSea = new Uint8Array(N);
  for (let i = 0; i < N; i++) belowSea[i] = E[i] <= 0.0 ? 1 : 0;
  // Dry ground below sea level (Earth's dry basins) is never ocean, and the sea cannot cross it
  if (inland) for (let i = 0; i < N; i++) if (inland.data[i]) belowSea[i] = 0;
  const { labels: lblSea } = label({ data: belowSea, ny, nx }, true);
  const borderLabel = new Set();
  for (let x = 0; x < nx; x++) { borderLabel.add(lblSea[x]); borderLabel.add(lblSea[(ny - 1) * nx + x]); }
  for (let y = 0; y < ny; y++) { borderLabel.add(lblSea[y * nx]); borderLabel.add(lblSea[y * nx + nx - 1]); }
  borderLabel.delete(0);
  const isOcean = new Uint8Array(N);
  for (let i = 0; i < N; i++) isOcean[i] = borderLabel.has(lblSea[i]) ? 1 : 0;

  // The router (landlab PriorityFloodFlowRouter: fill, D8)
  const zIn = new Float64Array(N);
  let zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < N; i++) {
    zIn[i] = isOcean[i] ? 0.0 : E[i];
    if (zIn[i] < zMin) zMin = zIn[i];
    if (zIn[i] > zMax) zMax = zIn[i];
  }
  // Water needs a way out: with no sea and all the edge closed, the dam is left off
  if (dam && (dam.length < 2 * (ny + nx) - 4 || isOcean.includes(1))) {
    for (const [r, c] of dam) if (!isOcean[r * nx + c]) zIn[r * nx + c] = zMax + 1.0;
  }
  const zShift = Math.max(0.0, -zMin) + 1.0;
  const zRouter = new Float64Array(N);
  for (let i = 0; i < N; i++) zRouter[i] = zIn[i] + zShift;
  const perimeter = (i) => {
    const y = (i / nx) | 0, x = i - y * nx;
    return y === 0 || x === 0 || y === ny - 1 || x === nx - 1;
  };
  const boundary = new Uint8Array(N);
  for (let i = 0; i < N; i++) boundary[i] = isOcean[i] || perimeter(i) ? 1 : 0;

  const inflowCells = [];
  let flux = null;
  if (runoffMap !== null) {
    flux = new Float64Array(N);
    for (let i = 0; i < N; i++) flux[i] = clip(runoffMap.data[i], 0.001, 4.0);
    if (inflows && inflows.length) {
      const cellArea = cellM * cellM;
      const defaultQ = (pairwiseSum64(flux) / N) * cellArea * 0.12 * ny * nx;
      for (const [r0, c0, q] of inflows) {
        const ir = clip(Math.trunc(r0), 1, ny - 2), ic = clip(Math.trunc(c0), 1, nx - 2);
        if (isOcean[ir * nx + ic]) continue;
        flux[ir * nx + ic] += (q === null || q === undefined ? defaultQ : q) / cellArea;
        inflowCells.push([ir, ic]);
      }
    }
  }

  const flood = priorityFlood({ data: zRouter, ny, nx }, boundary);
  const rec = flood.receiver;
  // What each node puts in: landlab weighs water__unit_flux_in by dx^2 on core nodes, unless it is
  // all ones, when it uses its cell areas (0 on the perimeter only; not quite dx^2, see cellAreaAtNode)
  const allOnes = flux === null || flux.every((v) => v === 1);
  let weight;
  if (allOnes) weight = cellAreaAtNode(ny, nx, cellM);
  else {
    weight = new Float64Array(N);
    for (let i = 0; i < N; i++) weight[i] = boundary[i] ? 0 : flux[i] * cellM * cellM;
  }
  const da = flowAccumulation(rec, flood.order, weight, boundary);

  let filled = new Float64Array(N);
  for (let i = 0; i < N; i++) filled[i] = flood.filled.data[i] - zShift;
  let depDepth = new Float64Array(N);
  for (let i = 0; i < N; i++) depDepth[i] = filled[i] - zIn[i];
  let seeded = null;
  if (lakeSeed !== null) {
    seeded = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      seeded[i] = lakeSeed.mask.data[i] && !isOcean[i] ? 1 : 0;
      const lv = lakeSeed.level.data[i];
      depDepth[i] = seeded[i] ? Math.max(lv - zIn[i], 0.06) : 0.0;
      if (seeded[i]) filled[i] = lv;
    }
  }

  // 2. Lakes: 8-connected components of the flooded basins (or of the known lakes)
  let rawLake = seeded;
  if (rawLake === null) {
    rawLake = new Uint8Array(N);
    for (let i = 0; i < N; i++) rawLake[i] = depDepth[i] > 0.05 && !isOcean[i] && filled[i] > 1.2 ? 1 : 0;
  }
  const { labels: lbl, count: nRaw } = label({ data: rawLake, ny, nx }, true);
  // Cells of each component in raster order
  const compStart = new Int32Array(nRaw + 2), compCells = new Int32Array(N);
  for (let i = 0; i < N; i++) if (lbl[i]) compStart[lbl[i] + 1]++;
  for (let k = 1; k <= nRaw + 1; k++) compStart[k] += compStart[k - 1];
  {
    const fillAt = compStart.slice();
    for (let i = 0; i < N; i++) if (lbl[i]) compCells[fillAt[lbl[i]]++] = i;
  }
  const cellsOf = (cid) => compCells.subarray(compStart[cid], compStart[cid + 1]);

  const qualifying = [];
  if (seeded !== null) {
    for (let cid = 1; cid <= nRaw; cid++) {
      const comp = cellsOf(cid);
      if (comp.length >= 4) qualifying.push({ key: comp.length, comp });
    }
  } else if (maxLakes === null || maxLakes > 0) {
    for (let cid = 1; cid <= nRaw; cid++) {
      const comp = cellsOf(cid);
      let maxD = -Infinity;
      for (const i of comp) if (depDepth[i] > maxD) maxD = depDepth[i];
      if (comp.length < minLakeCells || maxD < Math.max(minLakeDepthM, 1.0)) continue;
      if (runoffMap !== null && minLakeRunoff > 0.0) {
        if (meanFloat32(Float32Array.from(comp, (i) => runoffMap.data[i])) < minLakeRunoff) continue;
      }
      qualifying.push({ key: comp.length * maxD, comp });
    }
  }
  qualifying.sort((a, b) => b.key - a.key);
  const kept = maxLakes !== null && seeded === null ? qualifying.slice(0, maxLakes) : qualifying;

  const lakeId = new Int32Array(N);
  const lakeLevels = new Map();
  const keptLakes = [];
  kept.forEach(({ comp }, k) => {
    const lid = k + 1;
    for (const i of comp) lakeId[i] = lid;
    lakeLevels.set(lid, percentileLinear(Float64Array.from(comp, (i) => filled[i]), 25));
    keptLakes.push({ lid, comp });
  });

  const lakes = [];
  const spillways = []; // [lid, r, c, discharge]
  const inRing = new Uint8Array(N);
  for (const { lid, comp } of keptLakes) {
    const level = lakeLevels.get(lid);
    // One cell onto rising shore only: never the sea, another lake or a lower outlet
    const shoreMin = f(level - 0.15);
    const ring = [];
    for (const i of comp) {
      const y = (i / nx) | 0, x = i - y * nx;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy < 0 || xx < 0 || yy >= ny || xx >= nx) continue;
          const j = yy * nx + xx;
          if (inRing[j] || lakeId[j] === lid || isOcean[j] || lakeId[j] > 0 || !(E[j] >= shoreMin)) continue;
          inRing[j] = 1;
          ring.push(j);
        }
      }
    }
    const pad = Int32Array.from([...comp, ...ring]).sort();
    for (const j of ring) inRing[j] = 0;
    const cells = [];
    for (const j of pad) {
      const r = (j / nx) | 0, c = j - r * nx;
      cells.push([r, c, pyRound(Math.max(level - E[j], 0.0), 2)]);
    }
    let sumR = 0, sumC = 0, maxD = -Infinity;
    for (const i of comp) {
      const r = (i / nx) | 0;
      sumR += r; sumC += i - r * nx;
      if (depDepth[i] > maxD) maxD = depDepth[i];
    }
    const meanR = sumR / comp.length, meanC = sumC / comp.length;
    lakes.push({
      id: lid,
      level: pyRound(level, 2),
      areaCells: comp.length,
      maxDepth: pyRound(maxD, 2),
      cx: pyRound((meanC / (nx - 1) - 0.5) * worldSpanM, 2),
      cz: pyRound((meanR / (ny - 1) - 0.5) * worldSpanM, 2),
      cells,
    });

    // The spillway: the lake cell draining out of the lake with the most water
    let best = -1, bestDa = -1.0;
    for (const i of comp) {
      if (lakeId[rec[i]] !== lid && da[i] > bestDa) { bestDa = da[i]; best = i; }
    }
    if (best >= 0) spillways.push([lid, (best / nx) | 0, best % nx, bestDa]);
  }

  // 3. Each cell's biggest donor (ties: the highest node id, as numpy's last write wins)
  const maxDonor = new Int32Array(N).fill(-1);
  for (let d = 0; d < N; d++) {
    if (isOcean[d] || rec[d] === d) continue;
    const r = rec[d];
    if (maxDonor[r] < 0 || da[d] >= da[maxDonor[r]]) maxDonor[r] = d;
  }

  const claimed = new Uint8Array(N);
  const land = new Uint8Array(N);
  let nLand = 0;
  for (let i = 0; i < N; i++) if (!isOcean[i] && lakeId[i] === 0) { land[i] = 1; nLand++; }
  let daRef = 1e5, daMax = 1e6;
  if (nLand > 0) {
    const landDa = new Float64Array(nLand);
    let k = 0, top = -Infinity;
    for (let i = 0; i < N; i++) if (land[i]) { landDa[k++] = da[i]; if (da[i] > top) top = da[i]; }
    daRef = percentileLinear(landDa, 97.5);
    daMax = Math.max(top, daRef * 2.0);
  }

  const seenStamp = new Int32Array(N);
  let stamp = 0;
  const traceDownstream = (startR, startC, startLake = 0) => {
    const pr = [], pc = [], pd = [];
    let idx = startR * nx + startC;
    let dest = 'dead_end', destLake = 0;
    stamp++;
    for (let step = 0; step < 4000; step++) {
      if (seenStamp[idx] === stamp) break;
      seenStamp[idx] = stamp;
      const r = (idx / nx) | 0, c = idx - r * nx;
      pr.push(r); pc.push(c); pd.push(da[idx]);
      if (isOcean[idx]) {
        dest = 'sea';
        const nxt = rec[idx];
        if (nxt !== idx) { pr.push((nxt / nx) | 0); pc.push(nxt % nx); pd.push(da[idx]); }
        break;
      }
      const cur = lakeId[idx];
      if (cur > 0 && cur !== startLake && pr.length > 2) {
        dest = 'lake';
        destLake = cur;
        const nxt = rec[idx];
        if (nxt !== idx) { pr.push((nxt / nx) | 0); pc.push(nxt % nx); pd.push(da[idx]); }
        break;
      }
      if (claimed[idx] && pr.length > 3) { dest = 'confluence'; break; }
      const nxt = rec[idx];
      if (nxt === idx) {
        if (isOcean[idx] || (E[idx] <= 0.5 && !(inland && inland.data[idx]))) dest = 'sea';
        else if (r === 0 || r === ny - 1 || c === 0 || c === nx - 1) dest = 'edge';
        break;
      }
      idx = nxt;
    }
    if (pr.length < 8) return null;
    return { path: { r: Int32Array.from(pr), c: Int32Array.from(pc), da: Float64Array.from(pd) }, dest, destLake };
  };

  const traces = [];
  const register = (res, source, startLake) => {
    const { path } = res;
    for (let k = 0; k < path.r.length - 1; k++) {
      const node = path.r[k] * nx + path.c[k];
      if (lakeId[node] === 0 && !isOcean[node]) claimed[node] = 1;
    }
    traces.push({ path, source, startLake, dest: res.dest, destLake: res.destLake });
  };

  // 4. Rivers, in order: arriving rivers, lake outlets (highest lake first), then springs
  for (const [ir, ic] of inflowCells) {
    if (lakeId[ir * nx + ic] > 0) continue;
    const res = traceDownstream(ir, ic);
    if (res) register(res, 'inflow', 0);
  }
  spillways.sort((a, b) => lakeLevels.get(b[0]) - lakeLevels.get(a[0]));
  for (const [lid, sr, sc] of spillways) {
    const res = traceDownstream(sr, sc, lid);
    if (res) register(res, 'lake', lid);
  }

  // Real starts in place of invented springs: each traced down from where it is known to begin
  for (const [r0, c0] of starts || []) {
    const sr = clip(r0, 0, ny - 1), sc = clip(c0, 0, nx - 1), node = sr * nx + sc;
    if (lakeId[node] > 0 || isOcean[node] || claimed[node]) continue;
    const res = traceDownstream(sr, sc, 0);
    if (res) register(res, 'spring', 0);
  }
  const invent = starts === null; // with real starts given, no springs are invented

  const springLimit = cellM * cellM * 45.0;
  /** Up the biggest donors to a spring (or a lake: returns -1). */
  const walkUp = (node, steps) => {
    let curr = node;
    stamp++;
    for (let s = 0; s < steps; s++) {
      if (seenStamp[curr] === stamp) break;
      seenStamp[curr] = stamp;
      if (lakeId[curr] > 0) return -1;
      if (da[curr] < springLimit) break;
      const d = maxDonor[curr];
      if (d < 0 || d === curr) break;
      curr = d;
    }
    return curr;
  };
  // Most water first. numpy's argsort(-da) here is quicksort, not stable; this sort is. Exact da
  // ties are common where runoff is uniform or clipped (to 0.001): equal catchments give equal
  // discharge. Then the two can pick sources in a different order (accepted; see the task 6 report).
  const byDaDesc = (cells) => cells.sort((a, b) => da[b] - da[a]);

  // Coastal mouths (land cells 4-adjacent to the sea) with the most water, traced up to springs
  const mouths = [];
  for (let i = 0; i < N; i++) {
    if (!invent || !land[i] || !(da[i] >= daRef * 1.4)) continue;
    const y = (i / nx) | 0, x = i - y * nx;
    const nearSea = isOcean[i] || (y > 0 && isOcean[i - nx]) || (y < ny - 1 && isOcean[i + nx])
      || (x > 0 && isOcean[i - 1]) || (x < nx - 1 && isOcean[i + 1]);
    if (nearSea) mouths.push(i);
  }
  let springAdded = 0;
  for (const node of byDaDesc(mouths)) {
    if (springAdded >= maxSpringRivers) break;
    if (claimed[node]) continue;
    const src = walkUp(node, 2500);
    if (src < 0) continue;
    if (E[src] < 12.0) continue;
    const res = traceDownstream((src / nx) | 0, src % nx, 0);
    if (res && res.path.r.length >= 18) { register(res, 'spring', 0); springAdded++; }
  }

  // Big inland tributaries, traced up to springs
  const tribs = [];
  for (let i = 0; i < N; i++) if (invent && land[i] && da[i] >= daRef * 1.6) tribs.push(i);
  for (const node of byDaDesc(tribs)) {
    if (springAdded >= maxSpringRivers + Math.floor(maxSpringRivers / 3)) break;
    if (claimed[node]) continue;
    const src = walkUp(node, 2000);
    if (src < 0) continue;
    if (E[src] < 18.0) continue;
    const res = traceDownstream((src / nx) | 0, src % nx, 0);
    if (res && res.path.r.length >= 16) { register(res, 'spring', 0); springAdded++; }
  }

  // 5. Carve the rivers and lay their splines
  const carved = Float32Array.from(E);
  const channel = new Float32Array(N);
  const state = {
    ny, nx, cellM, worldSpanM, elev: E, filled, lakeId, lakeLevels, seeded: seeded !== null, daMax,
    nodeWaterY: new Map(), carved, channel, scratch: carveScratch(N),
  };
  const rivers = [];
  let deadEnds = 0;
  for (const t of traces) {
    if (t.dest === 'dead_end') { deadEnds++; continue; }
    rivers.push(carveRiver(state, t));
  }
  if (deadEnds !== 0) throw new Error(`Hydrology invariant violated: ${deadEnds} dead-end rivers!`);

  const riverU8 = new Uint8Array(N), lakeU8 = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    riverU8[i] = clip(f(channel[i] * 255), 0, 255);
    lakeU8[i] = lakeId[i] > 0 ? 255 : 0;
  }
  return {
    carved: { data: carved, ny, nx }, riverU8: { data: riverU8, ny, nx }, lakeU8: { data: lakeU8, ny, nx }, lakes, rivers,
  };
}

/**
 * stage2_server.solve_hydrology_multires: grids up to `hydroN` are solved directly; bigger ones are
 * solved at hydroN and the carve (and the lake and river masks) brought back up as a delta.
 * @param {object} a
 * @param {Grid} a.elev float32
 * @param {number} a.worldSpanM
 * @param {object} a.hydroProf surface.biomeHydrologyProfile's result (min_lake_cells, max_spring_rivers, runoff_map, max_lakes, min_lake_runoff)
 * @param {number} [a.minLakeDepthM]
 * @param {{mask: Grid, level: Grid} | null} [a.lakeSeed] at the size of elev
 * @param {Array<{r: number, c: number, q: number | null}>} [a.inflowPoints] rivers fed in inside the tile (r, c: 0..1)
 * @param {Array<{r: number, c: number}> | null} [a.startPoints] where real streams begin (r, c: 0..1; other
 *   keys ignored), largest first; null invents springs (see solvePhysicalHydrology's starts)
 * @param {Array<[number, number]> | null} [a.dam] cells (row, col) of the solve's own grid that no water
 *   leaves by (see solvePhysicalHydrology)
 * @param {number} [a.hydroN] the solve size (1024 in the bake; tests use smaller)
 * @param {Grid | null} [a.inland] dry ground below sea level (Uint8, at elev's size)
 * @returns {{carved: Grid, riverU8: Grid, lakeU8: Grid, lakes: object[], rivers: object[], lakeGridSize: number}}
 */
export function solveHydrologyMultires({
  elev, worldSpanM, hydroProf, minLakeDepthM = 0.55, lakeSeed = null, inflowPoints = null, hydroN = 1024, inland = null,
  startPoints = null, dam = null,
}) {
  const outN = elev.ny;
  const hn = Math.min(outN, hydroN);
  const cells = (inflowPoints || []).map((p) => [rint(p.r * (hn - 1)), rint(p.c * (hn - 1)), p.q ?? null]);
  const common = {
    minLakeDepthM, maxSpringRivers: hydroProf.max_spring_rivers, maxLakes: hydroProf.max_lakes,
    minLakeRunoff: hydroProf.min_lake_runoff, inflows: cells, dam,
    starts: startPoints === null ? null : startPoints.map((p) => [rint(p.r * (hn - 1)), rint(p.c * (hn - 1))]),
  };
  if (outN <= hydroN) {
    const r = solvePhysicalHydrology(elev, worldSpanM, {
      ...common, minLakeCells: hydroProf.min_lake_cells, runoffMap: hydroProf.runoff_map, lakeSeed, inland,
    });
    return { ...r, lakeGridSize: outN };
  }

  const down = hydroN / outN;
  const elevLo = zoom1(elev, down);
  const runoffLo = zoom1(hydroProf.runoff_map, down);
  const minCellsLo = Math.max(16, rint(hydroProf.min_lake_cells * down ** 2));
  let seedLo = null;
  if (lakeSeed !== null) {
    const m = zoom0({ data: Uint8Array.from(lakeSeed.mask.data, (v) => (v ? 1 : 0)), ny: outN, nx: outN }, down);
    seedLo = { mask: m, level: zoom0({ data: Float32Array.from(lakeSeed.level.data), ny: outN, nx: outN }, down) };
  }
  const inlandLo = inland === null ? null : zoom0({ data: Uint8Array.from(inland.data, (v) => (v ? 1 : 0)), ny: outN, nx: outN }, down);
  const lo = solvePhysicalHydrology(elevLo, worldSpanM, {
    ...common, minLakeCells: minCellsLo, runoffMap: runoffLo, lakeSeed: seedLo, inland: inlandLo,
  });
  const { lakes, rivers } = lo;
  const N = outN * outN;
  if (lakes.length === 0 && rivers.length === 0) {
    return {
      carved: { data: Float32Array.from(elev.data), ny: outN, nx: outN }, riverU8: { data: new Uint8Array(N), ny: outN, nx: outN },
      lakeU8: { data: new Uint8Array(N), ny: outN, nx: outN }, lakes, rivers, lakeGridSize: hydroN,
    };
  }

  const up = outN / hydroN;
  const deltaLo = new Float32Array(elevLo.data.length);
  for (let i = 0; i < deltaLo.length; i++) deltaLo[i] = lo.carved.data[i] - elevLo.data[i];
  const deltaHi = zoom1({ data: deltaLo, ny: hydroN, nx: hydroN }, up);
  const toU8 = (g) => {
    const z = zoom1({ data: Float32Array.from(g.data), ny: hydroN, nx: hydroN }, up).data;
    return Uint8Array.from(z, (v) => clip(v, 0, 255));
  };
  const rivHi = toU8(lo.riverU8), lakHi = toU8(lo.lakeU8);

  const carved = new Float32Array(N);
  let lakMax = 0;
  for (let i = 0; i < N; i++) {
    carved[i] = elev.data[i] + deltaHi.data[i];
    if (lakHi[i] > lakMax) lakMax = lakHi[i];
  }
  // Keep lake beds under their flat surfaces: no high-res bumps poking through
  if (lakMax > 100) {
    const carvedUp = zoom1(lo.carved, up).data;
    for (let i = 0; i < N; i++) {
      const blend = clip(f(f(lakHi[i] - 90) / 110), 0, 1);
      carved[i] = f(f(carved[i] * f(1 - blend)) + f(Math.min(carved[i], carvedUp[i]) * blend));
    }
  }
  return {
    carved: { data: carved, ny: outN, nx: outN }, riverU8: { data: rivHi, ny: outN, nx: outN },
    lakeU8: { data: lakHi, ny: outN, nx: outN }, lakes, rivers, lakeGridSize: hydroN,
  };
}
