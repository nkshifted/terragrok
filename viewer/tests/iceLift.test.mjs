import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalving } from '../src/iceCalving.js';
import { addIceFronts, findFronts, wallTop } from '../src/iceFront.js';
import {
  buildSeamAtlas,
  prepareTileSlot,
  sampleAtlasHeight,
  sampleAtlasLift,
  tileKey,
  wallSideAt,
} from '../src/seamAtlas.js';

// Small tiles have Earth's 4.7-unit cells; big ones are as wide as Earth's, with 18.75-unit cells
const SMALL = { span: 600, n: 128 };
const BIG = { span: 4800, n: 256 };

/** An atlas of tiles [qi, qj] cut from functions of world XZ: height, ice fraction, lake mask, and
 *  the ice layer's codes (iceLayer.js), if it is mapped. */
function atlasOf(size, places, { height, ice = () => 1, lake = () => 0, codes }, centerQi = 0) {
  const { span, n } = size;
  const tiles = new Map();
  for (const [qi, qj] of places) {
    const m = n + 1;
    const heights = new Float32Array(m * m);
    const masks = new Uint8Array(m * m * 4);
    const climate = new Uint8Array(m * m * 4);
    for (let r = 0; r < m; r++) {
      for (let c = 0; c < m; c++) {
        const i = r * m + c;
        const x = (qi + c / n - 0.5) * span;
        const z = (qj + r / n - 0.5) * span;
        heights[i] = height(x, z);
        masks[i * 4 + 1] = lake(x, z);
        const f = ice(x, z);
        climate[i * 4 + 3] = f === null ? 255 : 254 - Math.round(254 * f);
      }
    }
    const mapped = codes && {
      data: Uint8Array.from({ length: n * n }, (_, i) =>
        codes((qi + ((i % n) + 0.5) / n - 0.5) * span, (qj + (Math.floor(i / n) + 0.5) / n - 0.5) * span),
      ),
      n,
    };
    const slot = prepareTileSlot({ heights, size: m, masks, climate, climateSize: m, ice: mapped }, n, n / 2);
    tiles.set(tileKey(qi, qj), { qi, qj, ghost: false, slot });
  }
  return buildSeamAtlas({ centerQi, tiles, tileN: n, climN: n / 2, worldSpan: span, keepClimateAlpha: true });
}

const ALL = [-1, 0, 1].flatMap((qj) => [-1, 0, 1].map((qi) => [qi, qj]));

/** Call f(i, x, z, c, r) for every cell. */
function eachCell({ meta }, f) {
  const { size: W, atlasSpan, centerX, centerZ } = meta;
  for (let r = 0, i = 0; r < W; r++) {
    for (let c = 0; c < W; c++, i++) {
      f(i, centerX + ((c + 0.5) / W - 0.5) * atlasSpan, centerZ + ((r + 0.5) / W - 0.5) * atlasSpan, c, r);
    }
  }
}

/** A flat shelf 1.5 high west of x = 0, sea east of it. The front is up to a cell further west,
 *  as the cells between the last land node and the first sea node come out as sea. */
const shelf = { height: (x) => (x < 0 ? 1.5 : -5) };

/** Where the shelf's straight front runs. */
const frontX = (atlas) => atlas.front.lines[0].x[atlas.front.lines[0].x.length >> 1];

test('wall height runs from 8 to 30', () => {
  assert.equal(wallTop(0.2), 8);
  assert.equal(wallTop(1), 8);
  assert.equal(wallTop(8), 19);
  assert.equal(wallTop(15), 30);
  assert.equal(wallTop(40), 40);
});

test('a flat shelf becomes a plateau', () => {
  const atlas = addIceFronts(atlasOf(BIG, ALL, shelf));
  const cell = BIG.span / BIG.n;
  const front = frontX(atlas);
  assert.ok(sampleAtlasHeight(atlas, front - 0.5, 0) > 8, 'a wall at the front');
  for (let x = front - 10; x > front - 1700; x -= cell) {
    const slope = Math.abs(sampleAtlasHeight(atlas, x, 0) - sampleAtlasHeight(atlas, x - cell, 0)) / cell;
    assert.ok(slope < 0.008, `slope ${slope} at x ${x}`);
  }
  assert.ok(sampleAtlasLift(atlas, front - 700, 0) > 2, 'still raised half way');
  assert.equal(sampleAtlasLift(atlas, front - 1600, 0), 0);
});

test('ice that already stands high is untouched', () => {
  // Sea so deep that no cell lies half way down the edge: such a cell would be raised to the rest
  const atlas = atlasOf(SMALL, ALL, { height: (x) => (x < 0 ? 45 : -55) });
  const before = atlas.heights.slice();
  addIceFronts(atlas);
  assert.ok(atlas.front, 'it has a front');
  assert.ok(atlas.front.lift.every((v) => v === 0));
  assert.deepEqual(atlas.heights, before);
});

test('the lift never lowers ground', () => {
  const bumpy = (x, z) => (x < 20 * Math.sin(z / 70) ? 3 - x * 0.03 + 2.5 * Math.sin(x / 9) * Math.cos(z / 13) : -5);
  const atlas = atlasOf(SMALL, ALL, { height: bumpy });
  const before = atlas.heights.slice();
  const { heights, front } = addIceFronts(atlas);
  let raised = 0;
  eachCell(atlas, (i, x, z) => {
    if (front.edge[i * 2] < 128) return;
    assert.ok(heights[i] >= before[i], `${before[i]} became ${heights[i]} at ${x}, ${z}`);
    if (heights[i] > before[i]) raised++;
  });
  assert.ok(raised > 1000);
});

test('rock beside the ice is not lifted, and the lift tapers to it', () => {
  const atlas = atlasOf(SMALL, ALL, { ...shelf, ice: (x, z) => (z < 0 ? 1 : 0) });
  const before = atlas.heights.slice();
  const { heights, meta } = addIceFronts(atlas);
  let step = 0;
  eachCell(atlas, (i, x, z) => {
    if (x > 0) return;
    if (z > SMALL.span / SMALL.n) assert.equal(heights[i], before[i], `rock at ${x}, ${z}`);
    if (Math.abs(z) < 60 && x > -400) step = Math.max(step, Math.abs(heights[i] - heights[i + meta.size]));
  });
  assert.ok(step > 0.1 && step < 1.6, `largest step ${step}`);
  assert.ok(sampleAtlasHeight(atlas, -5, -60) > 8, 'full height 60 units from the rock');
});

test('ice blended with the sea at the shore is lifted as ice', () => {
  const cell = SMALL.span / SMALL.n;
  const atlas = addIceFronts(atlasOf(SMALL, ALL, { ...shelf, ice: (x) => (x > -2 * cell ? 0.2 : 1) }));
  for (let z = -200; z <= 200; z += 7) assert.ok(sampleAtlasHeight(atlas, frontX(atlas) - 0.5, z) > 8, `z ${z}`);
});

test('sea and lakes are not lifted', () => {
  const inLake = (x, z) => Math.hypot(x + 200, z) < 40;
  const atlas = atlasOf(SMALL, ALL, { ...shelf, lake: (x, z) => (inLake(x, z) ? 255 : 0) });
  const before = atlas.heights.slice();
  const { heights, masks, front } = addIceFronts(atlas);
  let lakes = 0;
  eachCell(atlas, (i) => {
    if (masks[i * 4 + 1] > 0) {
      lakes++;
      assert.equal(heights[i], before[i]);
    }
    if (front.edge[i * 2] < 128) assert.equal(front.lift[i], 0);
  });
  assert.ok(lakes > 100);
});

test('the lift is gone at the atlas edge', () => {
  const atlas = addIceFronts(atlasOf(SMALL, ALL, shelf));
  const last = atlas.meta.size - 1;
  eachCell(atlas, (i, x, z, c, r) => {
    if (c === 0 || r === 0 || c === last || r === last) assert.equal(atlas.front.lift[i], 0);
  });
});

test('the ground is a cliff at the line', () => {
  const wavy = { height: (x, z) => (x < 25 * Math.sin(z / 60) ? 1.5 : -5) };
  const atlas = addIceFronts(atlasOf(SMALL, ALL, wavy));
  const [line] = atlas.front.lines;
  assert.equal(line.top.length, line.x.length);
  let checked = 0;
  for (let i = 0; i < line.x.length; i++) {
    if (Math.abs(line.z[i]) > 280) continue;
    const at = (d) => [line.x[i] + line.nx[i] * d, line.z[i] + line.nz[i] * d];
    assert.ok(line.top[i] > 8, `top ${line.top[i]}`);
    const inland = sampleAtlasHeight(atlas, ...at(-0.5));
    assert.ok(Math.abs(inland - line.top[i]) < 0.3, `${inland} behind a top of ${line.top[i]}`);
    assert.ok(sampleAtlasHeight(atlas, ...at(0.5)) < -0.1, `sea at z ${line.z[i]}`);
    assert.equal(wallSideAt(atlas, ...at(-0.5)), 'ice');
    assert.equal(wallSideAt(atlas, ...at(0.5)), 'sea');
    checked++;
  }
  assert.ok(checked > 100);
  assert.equal(wallSideAt(atlas, -200, 0), null, 'no wall far inland');
  assert.equal(wallSideAt(atlas, 5000, 0), null, 'nor outside the atlas');
  assert.equal(sampleAtlasLift(atlas, 5000, 0), 0);
});

test('at the end of a line the ground is a cliff just where the shader cuts it', () => {
  const atlas = addIceFronts(atlasOf(SMALL, ALL, { ...shelf, ice: (x, z) => (z < 0 ? 1 : 0) }));
  const { front, heights, meta } = atlas;
  const { size: W, atlasSpan } = meta;
  const [line] = front.lines;
  const end = line.z[0] > line.z.at(-1) ? 0 : line.z.length - 1;
  const seen = { ice: 0, sea: 0, ramp: 0 };
  for (let dz = -30; dz <= 30; dz += 0.7) {
    for (let dx = -12; dx <= 12; dx += 0.7) {
      const [x, z] = [line.x[end] + dx, line.z[end] + dz];
      // As the graphics card reads a texture between its texels
      const u = (x / atlasSpan + 0.5) * W - 0.5;
      const v = (z / atlasSpan + 0.5) * W - 0.5;
      const [c, r] = [Math.floor(u), Math.floor(v)];
      const read = (of) =>
        (of(r * W + c) * (1 - u + c) + of(r * W + c + 1) * (u - c)) * (1 - v + r) +
        (of((r + 1) * W + c) * (1 - u + c) + of((r + 1) * W + c + 1) * (u - c)) * (v - r);
      const mark = read((i) => front.edge[i * 2 + 1] / 255);
      const side = read((i) => front.edge[i * 2] / 255);
      if (Math.abs(mark - 0.5) < 1e-6 || Math.abs(side - 0.5) < 1e-6) continue;
      const kind = mark > 0.5 ? (side < 0.5 ? 'sea' : 'ice') : 'ramp';
      seen[kind]++;
      assert.equal(wallSideAt(atlas, x, z), kind === 'ramp' ? null : kind, `at ${x}, ${z}`);
      const height = sampleAtlasHeight(atlas, x, z);
      if (kind === 'ramp') assert.ok(Math.abs(height - read((i) => heights[i])) < 1e-3, `no cliff at ${x}, ${z}`);
      else assert.equal(height < 0, kind === 'sea', `height ${height} on the ${kind} side`);
    }
  }
  assert.ok(seen.ice > 100 && seen.sea > 100 && seen.ramp > 100, JSON.stringify(seen));
});

test('by a wall every cell is what its side says', () => {
  // A spit and a short bay, each one cell wide: the smoothed line cuts off the one and closes the other
  const cell = SMALL.span / SMALL.n;
  const row = (z, k) => Math.abs(z - (k + 0.5) * cell) < cell; // two rows of nodes, one of cells
  const height = (x, z) => {
    if (x < 0) return x > -2.5 * cell && row(z, 20) ? -0.9 : 1.5;
    return x < 40 && row(z, -20) ? 1.5 : -20;
  };
  const atlas = atlasOf(SMALL, ALL, { height });
  const before = atlas.heights.slice();
  const { heights, front } = addIceFronts(atlas);
  let filled = 0;
  let cut = 0;
  eachCell(atlas, (i) => {
    if (!front.edge[i * 2 + 1]) return;
    if (front.edge[i * 2] < 128) {
      assert.ok(heights[i] < -0.1);
      if (before[i] < -0.1) return;
      cut++;
      assert.ok(Math.abs(heights[i] + 0.6) < 1e-6, 'sea bed');
    } else {
      assert.ok(heights[i] >= -0.1);
      if (before[i] >= -0.1) return;
      filled++;
      assert.ok(heights[i] - front.lift[i] > 0, 'raised from the height of the land beside it');
      assert.ok(heights[i] > 8);
    }
  });
  assert.ok(filled > 0 && cut > 0, `${filled} filled, ${cut} cut`);
});

test('heights agree across a tile join', () => {
  const atlas = addIceFronts(atlasOf(SMALL, ALL, shelf));
  const { size: W, tileN } = atlas.meta;
  const { lift } = atlas.front;
  let highest = 0;
  for (let k = 0; k < W; k++) {
    for (const [a, b] of [
      [k * W + tileN - 1, k * W + tileN],
      [(tileN - 1) * W + k, tileN * W + k],
      [(2 * tileN - 1) * W + k, 2 * tileN * W + k],
    ]) {
      assert.ok(Math.abs(lift[a] - lift[b]) < 0.2, `${lift[a]} beside ${lift[b]}`);
      highest = Math.max(highest, lift[a]);
    }
  }
  assert.ok(highest > 3, 'the joins are on raised ground');
});

test('the same place has the same height after the window moves', () => {
  // Coast along z, uneven, on four tiles in a row; each window sees three of them
  const height = (x, z) => (z < 300 * Math.sin(x / 900) ? 3 + 2 * Math.sin(x / 500) : -5);
  const window = (qi) => {
    const places = [-1, 0, 1].flatMap((qj) => [-1, 0, 1].map((d) => [qi + d, qj]));
    return addIceFronts(atlasOf(BIG, places, { height }, qi));
  };
  const a = window(0);
  const b = window(1);
  let lifted = 0;
  for (let x = 300; x <= 4500; x += 37) {
    for (let z = -4500; z <= 4500; z += 41) {
      const h = sampleAtlasHeight(a, x, z);
      assert.ok(Math.abs(h - sampleAtlasHeight(b, x, z)) < 0.05, `at ${x}, ${z}`);
      if (sampleAtlasLift(a, x, z) > 1) lifted++;
    }
  }
  assert.ok(lifted > 500);
});

test('lift gives back the true height', () => {
  const tiles = [SMALL, ALL, { height: (x, z) => (x < 0 ? 2 + Math.sin(z / 50) : -5) }];
  const plain = atlasOf(...tiles);
  const atlas = addIceFronts(atlasOf(...tiles));
  for (let x = -600; x < -20; x += 7) {
    for (let z = -600; z < 600; z += 11) {
      const truth = sampleAtlasHeight(atlas, x, z) - sampleAtlasLift(atlas, x, z);
      assert.ok(Math.abs(truth - sampleAtlasHeight(plain, x, z)) < 0.05, `at ${x}, ${z}`);
    }
  }
  assert.ok(sampleAtlasLift(atlas, -20, 0) > 5);
});

test('ice whose own line was dropped is not raised', () => {
  // A speck of ice 70 units off a long front: too small for a wall, so it must not be a mound
  const speck = (x, z) => Math.hypot(x - 90, z) < 15;
  const atlas = atlasOf(SMALL, ALL, { height: (x, z) => (x < 0 || speck(x, z) ? 1.5 : -5) });
  const { lift } = addIceFronts(atlas).front;
  eachCell(atlas, (i, x) => {
    if (x > 40) assert.ok(lift[i] < 1, `lift ${lift[i]} on the speck`);
  });
});

/** A fjord `width` wide between rock `sides` high: sea east of x = 0, a mapped glacier west of it. */
const fjord = (width, { ice = 2, sides = 60 } = {}) => ({
  height: (x, z) => (Math.abs(z) < width / 2 ? (x < 0 ? ice : -20) : sides),
  ice: () => null,
  codes: (x, z) => (x < 0 && Math.abs(z) < width / 2 ? 255 : 1),
});

test('the wall of a narrow glacier is lower, from 60 units on it is as high as any', () => {
  for (const real of [0.2, 1, 8, 15, 40]) {
    assert.equal(wallTop(real, 60), wallTop(real));
    assert.equal(wallTop(real, 80), wallTop(real));
    assert.equal(wallTop(real, 25), Math.max(8, real), 'never less than the ice');
    assert.ok(wallTop(real, 40) <= wallTop(real, 50));
  }
  assert.equal(wallTop(15, 42.5), 19);

  /** The front of a glacier 7 high, between ground as high or steep sides. */
  const frontOf = (width, sides) => {
    const { lines } = addIceFronts(atlasOf(SMALL, ALL, fjord(width, { ice: 7, sides }))).front;
    assert.equal(lines.length, 1);
    return { length: lines[0].length, highest: topOf(lines[0]) };
  };
  for (const sides of [7, 60]) {
    const narrow = frontOf(30, sides);
    assert.ok(Math.abs(narrow.length - 30) < 7, `length ${narrow.length}`);
    assert.ok(narrow.highest > 7.5 && narrow.highest < 12.5, `top ${narrow.highest}`);
    const wide = frontOf(80, sides);
    assert.ok(Math.abs(wide.length - 80) < 10, `length ${wide.length}`);
    // The steep sides reach a little into the ice, and make it higher
    const most = sides > 7 ? 30 : wallTop(7);
    assert.ok(wide.highest > wallTop(7) - 0.1 && wide.highest < most + 0.1, `top ${wide.highest}`);
  }
  assert.ok(Math.abs(frontOf(30, 7).length - frontOf(30, 60).length) < 5, 'as long whatever is beside it');
});

/** The highest that a line's wall stands on ice: its ends may run up the rock. */
const topOf = ({ top }) => Math.max(...top.slice(3, -3));

/**
 * Two glaciers that end in the sea at x = 0, their middles `apart`: one 30 wide and 2 high to the
 * north, one 120 wide and 15 high to the south, with rock 60 high about them. `field`: they come from
 * one field of ice, 2 high, that starts 100 units inland. `sheet`: the wide one and the field are an
 * ice sheet's.
 */
function pair(apart, { narrow = true, wide = true, field = false, sheet = false } = {}) {
  const inNarrow = (z) => Math.abs(z + apart / 2) < 15;
  const inWide = (z) => Math.abs(z - apart / 2) < 60;
  const inField = (x) => field && x < -100;
  return {
    height: (x, z) => {
      if (inWide(z)) return x < 0 ? 15 : -20;
      if (inNarrow(z)) return x < 0 ? 2 : -20;
      return inField(x) ? 2 : 60;
    },
    ice: (x, z) => {
      if (!sheet || !(z > apart / 2 - 90 || inField(x))) return null;
      return inField(x) || (x < 0 && inWide(z)) ? 1 : 0;
    },
    codes: (x, z) => {
      if (x >= 0) return 1;
      return (narrow && inNarrow(z)) || (!sheet && ((wide && inWide(z)) || inField(x))) ? 255 : 1;
    },
  };
}
const middleZ = ({ z }) => z[z.length >> 1];
const northern = (atlas) => atlas.front.lines.find((l) => middleZ(l) < 0);
const southern = (atlas) => atlas.front.lines.find((l) => middleZ(l) > 0);

test('a narrow glacier keeps its low wall near a high one, which keeps its full height', () => {
  for (const field of [false, true]) {
    for (const apart of [100, 150, 400, 600]) {
      const at = `${apart} apart, ${field ? 'one field' : 'rock between'}`;
      const both = addIceFronts(atlasOf(SMALL, ALL, pair(apart, { field })));
      const alone = topOf(northern(addIceFronts(atlasOf(SMALL, ALL, pair(apart, { field, wide: false })))));
      const low = topOf(northern(both));
      // With 25 units of rock between them, room is short for the slope: only the high one is held to
      const more = apart > 100 ? 2 : 10;
      assert.ok(low >= alone - 0.01 && low < alone + more, `${low}, alone ${alone}, ${at}`);

      const wide = addIceFronts(atlasOf(SMALL, ALL, pair(apart, { field, narrow: false })));
      const [a, b] = [southern(both).top, southern(wide).top];
      assert.ok(topOf(southern(both)) > 29, `${topOf(southern(both))} ${at}`);
      a.forEach((top, i) => assert.ok(top >= b[i] - 1e-3, `${top}, was ${b[i]}, ${at}`));

      // On the ice field, clear of the rock, the way from the low ice to the high one has no step
      if (!field) continue;
      const { size: W } = both.meta;
      let step = 0;
      eachCell(both, (i, x, z) => {
        if (x > -125 || x < -500 || Math.abs(z) > apart / 2) return;
        for (const j of [i + 1, i + W]) step = Math.max(step, Math.abs(both.heights[i] - both.heights[j]));
      });
      // A lift of 30 that tapers to rock over 40 units has steps of 5, so this is well within
      assert.ok(step < 2, `step ${step} ${at}`);
    }
  }
});

test("an ice sheet stands as high as it would without a mountain glacier's low front near it", () => {
  for (const [apart, field] of [[150, false], [400, false], [400, true]]) {
    const at = `${apart} apart, ${field ? 'one field' : 'rock between'}`;
    const both = addIceFronts(atlasOf(SMALL, ALL, pair(apart, { field, sheet: true })));
    const alone = addIceFronts(atlasOf(SMALL, ALL, pair(apart, { field, sheet: true, narrow: false })));
    assert.equal(northern(alone), undefined);
    const low = topOf(northern(addIceFronts(atlasOf(SMALL, ALL, pair(apart, { wide: false })))));
    assert.ok(topOf(northern(both)) < low + 2, `${topOf(northern(both))}, alone ${low}, ${at}`);
    assert.deepEqual(southern(both), southern(alone));
    let ice = 0;
    eachCell(both, (i, x, z) => {
      // By the glacier itself the field has no rock any more to taper to
      if (Math.abs(z + apart / 2) < 65) return;
      assert.equal(both.heights[i], alone.heights[i], `at ${x}, ${z}, ${at}`);
      if (both.front.lift[i] > 5) ice++;
    });
    assert.ok(ice > 1000);
  }
});

test('a glacier in a narrow fjord is raised, and the valley sides and the fjord are not', () => {
  const width = 40;
  // Sides as low as the ice, so that any lift would show
  const atlas = atlasOf(SMALL, ALL, fjord(width, { sides: 2 }));
  const before = atlas.heights.slice();
  const { heights, front } = addIceFronts(atlas);
  const cell = SMALL.span / SMALL.n;
  let rock = 0;
  eachCell(atlas, (i, x, z) => {
    if (Math.abs(z) > width / 2 + cell) {
      rock++;
      assert.equal(heights[i], before[i], `valley side at ${x}, ${z}`);
    }
    // The line may bend a cell or so to either side of the cells' stairs, no more
    if (before[i] < -0.1 && x > 2 * cell) assert.ok(heights[i] < -0.1, `dammed at ${x}, ${z}`);
  });
  assert.ok(rock > 1000);
  const middle = front.lines[0].x.length >> 1;
  assert.ok(front.lines[0].top[middle] >= 8, `top ${front.lines[0].top[middle]} in the middle`);
  assert.ok(sampleAtlasLift(atlas, -60, 0) > 5, 'full height 20 units from the rock');
});

test('a mapped glacier calves from a front 30 units wide', () => {
  const { lines } = addIceFronts(atlasOf(SMALL, ALL, fjord(30))).front;
  const calving = createCalving({ random: () => 0.5 });
  calving.breakSoon();
  const [event] = calving.step(0.1, { player: { x: 200, z: 0 }, viewX: -1, viewZ: 0, lines, active: true, now: 0 });
  assert.equal(event?.type, 'crack');
});

test("an ice sheet's short front has room for slabs as wide as before there were mountain glaciers", () => {
  // Rock on either side; the line is wavy, so that its points cut corners
  const height = (x, z) => (x < 6 * Math.sin(z / 9) ? 5 : -20);
  const { lines } = addIceFronts(atlasOf(SMALL, ALL, { height, ice: (x, z) => (Math.abs(z) < 28 ? 1 : 0) })).front;
  assert.equal(lines.length, 1);
  const [{ x, z, mountain }] = lines;
  assert.equal(mountain, false);
  let length = 0;
  for (let i = 1; i < x.length; i++) length += Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
  const room = length - 2 * 25;
  assert.ok(room > 12 && room < 40, `room ${room}`);
  const calving = createCalving({ random: () => 0.5 });
  calving.breakSoon();
  const [event] = calving.step(0.1, { player: { x: 200, z: 0 }, viewX: -1, viewZ: 0, lines, active: true, now: 0 });
  assert.equal(event.slab.width, 10 + (room - 10) * 0.5);
});

test('where no glacier is mapped, a map of the ice changes nothing', () => {
  const wavy = (x, z) => (x < 25 * Math.sin(z / 60) ? 3 + 2 * Math.sin(z / 40) : -5);
  const scenes = {
    covered: { height: wavy },
    'rock beside the ice': { height: wavy, ice: (x, z) => (z < 0 ? 1 : 0) },
    "the edge of BedMachine's cover": { height: wavy, ice: (x, z) => (z < 0 ? 1 : null) },
    'cover that ends at the shore': { height: wavy, ice: (x) => (x > -10 ? null : 1) },
    'ice blended with the sea': { height: wavy, ice: (x) => (x > -10 ? 0.2 : 1) },
  };
  for (const [name, scene] of Object.entries(scenes)) {
    const plain = addIceFronts(atlasOf(SMALL, ALL, scene));
    const mapped = addIceFronts(atlasOf(SMALL, ALL, { ...scene, codes: () => 1 }));
    assert.equal(plain.ice, null);
    assert.ok(mapped.ice.every((code) => code === 1));
    assert.deepEqual(mapped.front, plain.front, name);
    assert.deepEqual(mapped.heights, plain.heights, name);
  }
});

test('an atlas with no front samples exactly as before', () => {
  const atlas = atlasOf(SMALL, ALL, { height: (x, z) => 4 * Math.sin(x / 40) + z / 90, ice: () => null });
  const before = atlas.heights.slice();
  /** The sampling as it was before there were fronts. */
  const plain = (x, z) => {
    const W = atlas.meta.size;
    const cx = Math.min(W - 1, Math.max(0, (x / atlas.meta.atlasSpan + 0.5) * W - 0.5));
    const cz = Math.min(W - 1, Math.max(0, (z / atlas.meta.atlasSpan + 0.5) * W - 0.5));
    const x0 = Math.floor(cx);
    const z0 = Math.floor(cz);
    const x1 = Math.min(W - 1, x0 + 1);
    const z1 = Math.min(W - 1, z0 + 1);
    const tx = cx - x0;
    const tz = cz - z0;
    const a = before[z0 * W + x0] * (1 - tx) + before[z0 * W + x1] * tx;
    const b = before[z1 * W + x0] * (1 - tx) + before[z1 * W + x1] * tx;
    return a * (1 - tz) + b * tz;
  };
  assert.equal(addIceFronts(atlas), atlas);
  assert.equal(atlas.front, null);
  assert.deepEqual(atlas.heights, before);
  for (let x = -899; x < 900; x += 13.7) {
    for (let z = -899; z < 900; z += 17.3) assert.equal(sampleAtlasHeight(atlas, x, z), plain(x, z));
  }
  assert.equal(sampleAtlasLift(atlas, 0, 0), 0);
  assert.equal(wallSideAt(atlas, 0, 0), null);
  assert.equal(findFronts(atlas), null);
});
