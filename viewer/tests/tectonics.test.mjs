import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { GEO_TIME_RANGE_MYR, generateTectonicPlanet, geoTimeToTau } from '../src/tectonics.js';

function fingerprint(planet) {
  const h = createHash('sha1');
  for (const f of planet.faces) {
    h.update(new Uint8Array(f.heights.buffer, f.heights.byteOffset, f.heights.byteLength));
    h.update(f.masks);
    h.update(f.climate);
    h.update(f.plateIds);
  }
  return h.digest('hex').slice(0, 16);
}

const at = (geoTimeMyr, extra = {}) => generateTectonicPlanet({ seed: 7, archetype: 'rifting', faceSize: 64, maxElev: 240, geoTimeMyr, ...extra });

function stats(planet) {
  let peak = -Infinity;
  let high = 0;
  let nan = 0;
  for (const f of planet.faces) {
    for (const h of f.heights) {
      if (!Number.isFinite(h)) nan++;
      if (h > peak) peak = h;
      if (h > 150) high++;
    }
  }
  return { peak, high, nan };
}

// The tectonics under the erosion: with erosion off, "today" is the planet the generator made
// before rivers cut valleys, so a different fingerprint here means the tectonics changed.
test('with erosion off, today is exactly the planet the tectonics always made', () => {
  const cases = [
    [{ seed: 7, archetype: 'rifting', faceSize: 64 }, '947477f32c2b7cfd'],
    [{ seed: 4242, archetype: 'supercontinent', faceSize: 64 }, 'fec1329a391be057'],
    [{ seed: 9, archetype: 'archipelago', faceSize: 64 }, '0b898cd41e804035'],
  ];
  for (const [opts, want] of cases) {
    assert.equal(fingerprint(generateTectonicPlanet({ ...opts, maxElev: 240, erosion: 0 })), want);
    assert.equal(fingerprint(generateTectonicPlanet({ ...opts, maxElev: 240, erosion: 0, geoTimeMyr: 0 })), want);
  }
});

// Rock layers reshape dry tableland both ways (see the last test), so they are off here
test('rivers cut valleys: land is lowered, never raised, and the coast does not move', () => {
  const opts = { seed: 523, archetype: 'earth', faceSize: 96, maxElev: 240, rockLayers: 0 };
  const raw = generateTectonicPlanet({ ...opts, erosion: 0 });
  const cut = generateTectonicPlanet(opts);
  assert.equal(fingerprint(cut), fingerprint(generateTectonicPlanet(opts)), 'reproducible');
  let land = 0;
  let lowered = 0;
  let removed = 0;
  for (let f = 0; f < 6; f++) {
    const a = raw.faces[f].heights;
    const b = cut.faces[f].heights;
    for (let i = 0; i < a.length; i++) {
      if (a[i] <= 0) {
        assert.equal(b[i], a[i], 'the sea floor is not touched');
        continue;
      }
      land++;
      assert.ok(b[i] > 0, 'land stays land');
      assert.ok(b[i] <= a[i] + 1e-3, 'erosion never raises the ground');
      // No river bed is cut below the coastal plain
      assert.ok(b[i] >= Math.min(a[i], 3.5) - 1e-3, `bed at ${b[i]} from ${a[i]}`);
      if (b[i] < a[i] - 0.5) lowered++;
      removed += a[i] - b[i];
    }
  }
  assert.ok(lowered / land > 0.1, `only ${lowered} of ${land} land cells were cut`);
  // Valleys, not a planed-off planet: the mean cut is a small part of the 240 peak height
  assert.ok(removed / land > 1 && removed / land < 30, `mean cut ${removed / land}`);
  assert.equal(cut.meta.landPct, raw.meta.landPct);
});

test('hard rock is cut less and soft rock more than when every rock is cut alike', () => {
  const opts = { seed: 523, archetype: 'earth', faceSize: 96, maxElev: 240, rockLayers: 0 };
  const raw = generateTectonicPlanet({ ...opts, erosion: 0 });
  const alike = generateTectonicPlanet({ ...opts, rockHardness: 0 });
  const byRock = generateTectonicPlanet(opts);
  const sum = { hard: [0, 0, 0], soft: [0, 0, 0] };
  for (let f = 0; f < 6; f++) {
    const r = raw.faces[f].heights;
    const a = alike.faces[f].heights;
    const b = byRock.faces[f].heights;
    const rock = raw.faces[f].rock;
    for (let i = 0; i < r.length; i++) {
      if (r[i] <= 0) {
        assert.equal(b[i], r[i], 'the sea floor is not touched');
        continue;
      }
      assert.ok(b[i] > 0 && b[i] <= r[i] + 1e-3, 'land stays land and is never raised');
      const granite = rock[i * 4] / 255;
      const metamorphic = rock[i * 4 + 3] / 255;
      const sediment = 1 - (rock[i * 4] + rock[i * 4 + 1] + rock[i * 4 + 2] + rock[i * 4 + 3]) / 255;
      const kind = granite + metamorphic > 0.7 ? sum.hard : sediment > 0.7 ? sum.soft : null;
      if (!kind) continue;
      kind[0]++;
      kind[1] += r[i] - a[i];
      kind[2] += r[i] - b[i];
    }
  }
  assert.ok(sum.hard[0] > 200 && sum.soft[0] > 200, `too few cells: ${sum.hard[0]} hard, ${sum.soft[0]} soft`);
  assert.ok(sum.hard[2] < sum.hard[1] * 0.9, `hard rock: cut ${sum.hard[2]} against ${sum.hard[1]} alike`);
  assert.ok(sum.soft[2] > sum.soft[1] * 1.1, `soft rock: cut ${sum.soft[2]} against ${sum.soft[1]} alike`);
  assert.equal(byRock.meta.landPct, alike.meta.landPct);
});

test('a moment in time is reproducible and differs from today', () => {
  assert.equal(fingerprint(at(60)), fingerprint(at(60)));
  assert.notEqual(fingerprint(at(60)), fingerprint(at(0)));
  assert.notEqual(fingerprint(at(-60)), fingerprint(at(0)));
  assert.equal(at(60).meta.geoTimeMyr, 60);
});

test('every moment in range gives a finite planet with land and sea', () => {
  for (const t of [GEO_TIME_RANGE_MYR[0], -75, -5, 5, 100, GEO_TIME_RANGE_MYR[1]]) {
    const p = at(t);
    assert.equal(stats(p).nan, 0, `NaN at ${t}`);
    assert.ok(p.meta.landPct > 8 && p.meta.landPct < 60, `land ${p.meta.landPct}% at ${t}`);
  }
});

test('time is clamped to the supported range', () => {
  assert.equal(geoTimeToTau(0), 0);
  assert.equal(geoTimeToTau(1e9), geoTimeToTau(GEO_TIME_RANGE_MYR[1]));
  assert.equal(fingerprint(at(-1e9)), fingerprint(at(GEO_TIME_RANGE_MYR[0])));
});

test('a small step in time is a small change', () => {
  const a = at(0);
  const b = at(5);
  let diff = 0;
  let n = 0;
  for (let f = 0; f < 6; f++) {
    for (let i = 0; i < a.faces[f].heights.length; i++) {
      diff += Math.abs(a.faces[f].heights[i] - b.faces[f].heights[i]);
      n++;
    }
  }
  assert.ok(diff / n < 12, `mean change ${(diff / n).toFixed(1)} m over 5 Myr`);
});

test('mountains are absent at the start and build up going forward', () => {
  const start = stats(at(GEO_TIME_RANGE_MYR[0]));
  const today = stats(at(0));
  const later = stats(at(150));
  assert.ok(start.high < today.high * 0.6, `high ground ${start.high} at the start vs ${today.high} today`);
  assert.ok(later.high > today.high, `high ground ${later.high} later vs ${today.high} today`);
});

// ---------- Rock types and volcanoes ----------
import {
  chartBasis,
  chartTileVolcanoes,
  chartToUnitDir,
  encodeChartTilePayload,
  extractChartTile,
  generateStage1Planet,
  unitDirToChart,
} from '../src/stage1Conditioning.js';

test('every face carries a rock map whose weights never exceed the regional cap', () => {
  const p = at(0);
  const seen = [0, 0, 0, 0];
  for (const f of p.faces) {
    assert.equal(f.rock.length, f.heights.length * 4);
    for (let i = 0; i < f.heights.length; i++) {
      let sum = 0;
      for (let c = 0; c < 4; c++) {
        sum += f.rock[i * 4 + c];
        if (f.rock[i * 4 + c] > 60) seen[c]++;
      }
      assert.ok(sum <= 0.8 * 255 + 4, `rock weights sum to ${sum}`);
    }
  }
  // All four rock types occur somewhere on the planet
  assert.ok(seen.every((n) => n > 20), `granite/volcanic/limestone/metamorphic cells: ${seen}`);
});

test('volcanoes stand on land, apart from each other, and are the same every time', () => {
  // Scheme 2: the rules worlds made before the collapsed volcanoes were picked by
  const p = generateStage1Planet({ seed: 101, archetype: 'earth', volcanoScheme: 2 });
  const q = generateStage1Planet({ seed: 101, archetype: 'earth', volcanoScheme: 2 });
  assert.deepEqual(p.volcanoes, q.volcanoes);
  // A small planet has a handful of obvious volcanoes, not a rash of them
  assert.ok(p.volcanoes.length >= 3 && p.volcanoes.length <= 8, `${p.volcanoes.length} volcanoes`);
  assert.equal(p.meta.volcanoCount, p.volcanoes.length);
  const kinds = new Set(p.volcanoes.map((v) => v.kind));
  assert.ok(kinds.has('strato'));
  for (let i = 0; i < p.volcanoes.length; i++) {
    for (let j = i + 1; j < p.volcanoes.length; j++) {
      const a = p.volcanoes[i];
      const b = p.volcanoes[j];
      const ang = Math.acos(Math.min(1, a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] + a.dir[2] * b.dir[2]));
      assert.ok(ang > 0.4, `${a.kind} and ${b.kind} only ${ang.toFixed(3)} rad apart`);
    }
  }
});

test('the chart inverse undoes chartToUnitDir', () => {
  const basis = chartBasis(31.5, -47.25);
  for (const [tx, ty] of [[0.3, -0.2], [-0.7, 0.45], [0.001, 0.0], [1.1, 0.9]]) {
    const d = chartToUnitDir(basis, tx, ty);
    const [bx, by] = unitDirToChart(basis, d[0], d[1], d[2]);
    assert.ok(Math.abs(bx - tx) < 1e-6 && Math.abs(by - ty) < 1e-6, `${tx},${ty} -> ${bx},${by}`);
  }
});

test('scheme 3: states follow the tectonics, and collapsed volcanoes come on top of the standing ones', () => {
  const totals = { joint: new Set(), stratos: new Set(), shields: new Set(), collapsed: new Set(), breach: 0, caldera: 0, islandCaldera: 0 };
  for (const seed of [101, 523, 777, 42, 2024, 31337]) {
    const p = generateStage1Planet({ seed, archetype: 'earth' });
    assert.deepEqual(p.volcanoes, generateStage1Planet({ seed, archetype: 'earth' }).volcanoes);
    const standing = p.volcanoes.filter((v) => !v.collapse);
    const collapsed = p.volcanoes.filter((v) => v.collapse);
    const stratos = standing.filter((v) => v.kind === 'strato');
    const shields = standing.filter((v) => v.kind === 'shield');
    // The standing cones keep their caps; the low collapsed ones are extra
    assert.ok(stratos.length <= 5 && shields.length <= 2, `seed ${seed}: ${stratos.length} stratos, ${shields.length} shields`);
    assert.ok(collapsed.length <= 6 && p.volcanoes.length <= 32, `seed ${seed}: ${collapsed.length} collapsed`);
    // Cinder cones and hot springs share a total of 0 to 3
    const joint = standing.filter((v) => v.kind === 'cinder').length + p.volcanoes.filter((v) => v.hotSpring).length;
    assert.ok(joint <= 3, `seed ${seed}: ${joint} cinder cones and hot springs`);
    totals.joint.add(joint);
    // The stronger half of the stratovolcanoes erupt (a hot spring takes one of the others)
    assert.equal(stratos.filter((v) => v.active).length, Math.ceil(stratos.length / 2), `seed ${seed}`);
    assert.ok(shields.filter((v) => v.active).length <= 1);
    for (const v of p.volcanoes) {
      if (v.hotSpring) assert.ok(v.kind !== 'cinder' && !v.active && !v.collapse);
      if (v.collapse) assert.ok(!v.active && !v.hotSpring && v.lava < 0.75, `seed ${seed}: a collapsed volcano is dead and weathered`);
      if (v.collapse === 'breach') assert.ok(v.breach >= 0 && v.breachWidth > 0.5);
      if (v.collapse === 'caldera') assert.ok(v.crater > 0.4);
    }
    assert.ok(stratos.length >= 2, `seed ${seed}: every planet keeps at least two stratovolcanoes`);
    totals.stratos.add(stratos.length);
    totals.shields.add(shields.length);
    totals.collapsed.add(collapsed.length);
    totals.breach += collapsed.filter((v) => v.collapse === 'breach').length;
    totals.caldera += collapsed.filter((v) => v.collapse === 'caldera').length;
    totals.islandCaldera += collapsed.filter((v) => v.kind === 'shield').length;
    // No cone runs into another
    for (let i = 0; i < p.volcanoes.length; i++) {
      for (let j = i + 1; j < p.volcanoes.length; j++) {
        const a = p.volcanoes[i];
        const b = p.volcanoes[j];
        const ang = Math.acos(Math.min(1, a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] + a.dir[2] * b.dir[2]));
        assert.ok(ang > (a.radius + b.radius) * 1.29 && ang > 0.19, `seed ${seed}: ${a.kind} and ${b.kind} only ${ang.toFixed(3)} rad apart`);
        if (!a.collapse && !b.collapse) assert.ok(ang > 0.4, `seed ${seed}: standing cones ${ang.toFixed(3)} rad apart`);
      }
    }
  }
  assert.ok(totals.joint.size > 1, 'the joint total differs between seeds');
  // The seed draws each planet's own limits, so planets do not all hold the same counts
  assert.ok(totals.stratos.size > 1 && totals.shields.size > 1 && totals.collapsed.size > 2, JSON.stringify([[...totals.stratos], [...totals.shields], [...totals.collapsed]]));
  assert.ok(totals.breach > 0 && totals.caldera > 0 && totals.islandCaldera > 0, JSON.stringify(totals));
});

test('scheme 2: one big volcano per planet is a hot spring and does not erupt', () => {
  for (const [seed, archetype] of [[7, 'rifting'], [4242, 'supercontinent'], [9, 'archipelago']]) {
    const p = generateTectonicPlanet({ seed, archetype, faceSize: 64, volcanoScheme: 2 });
    const springs = p.volcanoes.filter((v) => v.hotSpring);
    assert.equal(springs.length, 1, `seed ${seed}`);
    assert.ok(springs[0].kind !== 'cinder' && springs[0].active === false);
  }
});

test('neighbouring tiles agree on where a shared volcano stands', () => {
  const p = generateStage1Planet({ seed: 101, archetype: 'earth' });
  const v = p.volcanoes.find((x) => x.kind === 'strato');
  const lat = (Math.asin(v.dir[1]) * 180) / Math.PI;
  const lon = (Math.atan2(v.dir[0], v.dir[2]) * 180) / Math.PI;
  // Home placed so the volcano sits on the seam between tile (0,0) and tile (1,0)
  const home = chartBasis(lat, lon);
  const west = chartToUnitDir(home, (-23 * Math.PI) / 180, 0);
  const chart = {
    homeLatDeg: (Math.asin(west[1]) * 180) / Math.PI,
    homeLonDeg: (Math.atan2(west[0], west[2]) * 180) / Math.PI,
    spanDeg: 46,
  };
  const a = chartTileVolcanoes(p, { ...chart, qi: 0, qj: 0 }).find((x) => x.id === v.id);
  const b = chartTileVolcanoes(p, { ...chart, qi: 1, qj: 0 }).find((x) => x.id === v.id);
  assert.ok(a && b, 'both tiles list it');
  assert.ok(Math.abs(a.x - 0.5) < 0.02, `on the east edge of the home tile: x=${a.x}`);
  assert.ok(Math.abs(a.x - b.x - 1) < 1e-4 && Math.abs(a.z - b.z) < 1e-4);
  assert.equal(a.baseDem, b.baseDem);
  assert.equal(a.radius, b.radius);
});

test('a tile payload carries its rock raster and volcano list', () => {
  const p = generateStage1Planet({ seed: 101, archetype: 'earth' });
  const site = p.volcanoes.find((x) => x.kind === 'strato').dir;
  const homeLatDeg = Number(((Math.asin(site[1]) * 180) / Math.PI).toFixed(2));
  const homeLonDeg = Number(((Math.atan2(site[0], site[2]) * 180) / Math.PI).toFixed(2));
  const tile = extractChartTile(p, { homeLatDeg, homeLonDeg, spanDeg: 46, coarseSize: 8, margin: true });
  const full = tile.refSize + 2 * tile.refPad;
  assert.equal(tile.ref.rock.length, full * full * 4);
  const payload = encodeChartTilePayload(tile);
  assert.equal(Buffer.from(payload.refRock, 'base64').length, full * full * 4);
  assert.ok(Array.isArray(payload.volcanoes) && payload.volcanoes.length > 0);
  for (const v of payload.volcanoes) assert.ok(v.baseDem > 0 && v.radius > 0);
});

test('dry layered country is worn to benches and cliffs; wet country and hard rock are not', () => {
  const opts = { seed: 523, archetype: 'earth', faceSize: 128, maxElev: 240 };
  const plain = generateTectonicPlanet({ ...opts, rockLayers: 0 });
  const beds = generateTectonicPlanet(opts);
  let dryN = 0;
  let dryChange = 0;
  let otherN = 0;
  let otherChange = 0;
  let flatPlain = 0;
  let flatBeds = 0;
  const N = 128;
  for (let f = 0; f < 6; f++) {
    const a = plain.faces[f].heights;
    const b = beds.faces[f].heights;
    const rock = plain.faces[f].rock;
    const climate = plain.faces[f].climate;
    for (let i = 0; i < a.length; i++) {
      assert.equal(a[i] > 0, b[i] > 0, 'the coast does not move');
      if (a[i] <= 0) {
        assert.equal(b[i], a[i], 'the sea floor is not touched');
        continue;
      }
      const sediment = 1 - (rock[i * 4] + rock[i * 4 + 1] + rock[i * 4 + 2] + rock[i * 4 + 3]) / 255;
      const moist = climate[i * 4 + 1] / 255;
      const change = Math.abs(a[i] - b[i]);
      if (sediment > 0.9 && moist < 0.22 && a[i] > 25) {
        dryN++;
        dryChange += change;
        // Level ground: a cell that stands within one unit of the next one along its row
        if (i % N < N - 1 && a[i + 1] > 0) {
          if (Math.abs(a[i + 1] - a[i]) < 1) flatPlain++;
          if (Math.abs(b[i + 1] - b[i]) < 1) flatBeds++;
        }
      } else if (sediment < 0.1 || moist > 0.6) {
        otherN++;
        otherChange += change;
      }
    }
  }
  assert.ok(dryN > 300 && otherN > 300, `too few cells: ${dryN} dry layered, ${otherN} other`);
  assert.ok(dryChange / dryN > 2, `dry layered country changed by only ${dryChange / dryN}`);
  // Rivers that rise in layered country reach other ground, so that changes a little too
  assert.ok(otherChange / otherN < (dryChange / dryN) / 4, `other ground changed by ${otherChange / otherN}`);
  assert.ok(flatBeds > flatPlain * 1.25, `level cells: ${flatBeds} with beds, ${flatPlain} without`);
});

test('a canyon in layered country is one joined strip, not a row of pits that touch at corners', () => {
  const N = 128;
  const opts = { seed: 523, archetype: 'earth', faceSize: N, maxElev: 240 };
  /** Squares of four land cells where one diagonal pair lies far under the other pair. */
  const cornerPits = (planet) => {
    let n = 0;
    for (const face of planet.faces) {
      const h = face.heights;
      for (let r = 0; r < N - 1; r++) {
        for (let c = 0; c < N - 1; c++) {
          const p = h[r * N + c];
          const q = h[r * N + c + 1];
          const s = h[(r + 1) * N + c];
          const t = h[(r + 1) * N + c + 1];
          if (Math.min(p, q, s, t) <= 0) continue;
          if (Math.min(q, s) - Math.max(p, t) > 15 || Math.min(p, t) - Math.max(q, s) > 15) n++;
        }
      }
    }
    return n;
  };
  const plain = cornerPits(generateTectonicPlanet({ ...opts, rockLayers: 0 }));
  const beds = cornerPits(generateTectonicPlanet(opts));
  assert.ok(beds <= plain + 8, `corner pits: ${beds} with beds, ${plain} without`);
});
