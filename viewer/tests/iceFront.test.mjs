import assert from 'node:assert/strict';
import test from 'node:test';
import { findFronts } from '../src/iceFront.js';
import { buildSeamAtlas, prepareTileSlot, tileKey } from '../src/seamAtlas.js';

const N = 128; // atlas texels per tile
const SPAN = 600; // so a cell is 4.7 units, as on Earth
const CELL = SPAN / N;
const OPTS = { tileN: N, climN: 64, worldSpan: SPAN, keepClimateAlpha: true };

/** A tile from functions of world XZ: ground height, ice fraction (null: not covered), lake mask,
 *  and the ice layer's codes (iceLayer.js), if it is mapped. */
function iceTile(qi, qj, { height, ice = () => 1, lake = () => 0, codes, ghost = false, meta } = {}) {
  const size = N + 1;
  const heights = new Float32Array(size * size);
  const masks = new Uint8Array(size * size * 4);
  const climate = new Uint8Array(size * size * 4);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const i = r * size + c;
      const x = (qi + c / N - 0.5) * SPAN;
      const z = (qj + r / N - 0.5) * SPAN;
      heights[i] = height(x, z);
      masks[i * 4 + 1] = lake(x, z);
      const f = ice(x, z);
      climate[i * 4 + 3] = f === null ? 255 : 254 - Math.round(254 * f);
    }
  }
  const mapped = codes && {
    data: Uint8Array.from({ length: N * N }, (_, i) =>
      codes((qi + ((i % N) + 0.5) / N - 0.5) * SPAN, (qj + (Math.floor(i / N) + 0.5) / N - 0.5) * SPAN),
    ),
    n: N,
  };
  const slot = prepareTileSlot({ heights, size, masks, climate, climateSize: size, ice: mapped }, N, 64);
  return { qi, qj, ghost, meta, slot };
}

function atlasOf(...tiles) {
  return buildSeamAtlas({ ...OPTS, tiles: new Map(tiles.map((t) => [tileKey(t.qi, t.qj), t])) });
}

function frontsOf(...tiles) {
  return findFronts(atlasOf(...tiles));
}

/** Land west of x = 0, sea east of it. */
const westCoast = (x) => (x < 0 ? 5 : -5);

/** Distances between neighbouring points of a line. */
function gaps(line) {
  const out = [];
  for (let i = 1; i < line.x.length; i++) out.push(Math.hypot(line.x[i] - line.x[i - 1], line.z[i] - line.z[i - 1]));
  if (line.closed) out.push(Math.hypot(line.x[0] - line.x.at(-1), line.z[0] - line.z.at(-1)));
  return out;
}

test('a straight ice coast gives one line along it', () => {
  const { lines } = frontsOf(iceTile(0, 0, { height: westCoast }));
  assert.equal(lines.length, 1);
  const [line] = lines;
  assert.equal(line.closed, false);
  for (let i = 0; i < line.x.length; i++) {
    assert.ok(Math.abs(line.x[i]) < CELL, `x ${line.x[i]} at z ${line.z[i]}`);
    assert.ok(line.nx[i] > 0.95, `normal ${line.nx[i]},${line.nz[i]} at z ${line.z[i]} points out to sea`);
    assert.ok(Math.abs(Math.hypot(line.nx[i], line.nz[i]) - 1) < 1e-5, 'unit normal');
  }
  for (const g of gaps(line)) assert.ok(g >= 3 && g <= 6, `points ${g} apart`);
});

test('the side and the wall marks follow the front', () => {
  // A long coast, and far out to sea a speck of ice that must leave no mark
  const speck = (x, z) => Math.hypot(x - 230, z) < 15;
  const tile = iceTile(0, 0, { height: (x, z) => (x < -100 || speck(x, z) ? 5 : -5) });
  const atlas = atlasOf(tile);
  const { edge } = findFronts(atlas);
  const W = atlas.meta.size;
  assert.equal(edge.length, W * W * 2);
  const at = (x, z) => {
    const c = Math.floor((x / atlas.meta.atlasSpan + 0.5) * W);
    const r = Math.floor((z / atlas.meta.atlasSpan + 0.5) * W);
    return [edge[(r * W + c) * 2], edge[(r * W + c) * 2 + 1]];
  };
  assert.deepEqual(at(-200, 0), [255, 0], 'far inland');
  assert.deepEqual(at(-110, 0), [255, 255], 'land within 3 cells of the front');
  assert.ok(at(-102, 0)[0] >= 128 && at(-102, 0)[0] < 255, 'the last land cell is blurred but still inland');
  assert.ok(at(-98, 0)[0] > 0 && at(-98, 0)[0] < 128, 'the first sea cell is blurred but still sea');
  assert.deepEqual(at(20, 0), [0, 255], 'sea within 150 units of the front');
  assert.deepEqual(at(80, 0), [0, 0], 'sea further out');
  assert.equal(at(230, 0)[1], 0, 'the speck has no wall');
  assert.equal(at(215, 0)[1], 0, 'nor has the sea beside it');
  assert.equal(at(400, 0)[1], 0, 'a missing tile is never marked');
});

test('sea nearer to rock than to ice is not marked', () => {
  const tile = iceTile(0, 0, { height: westCoast, ice: (x, z) => (z < 0 ? 1 : 0) });
  const atlas = atlasOf(tile);
  const { edge } = findFronts(atlas);
  const W = atlas.meta.size;
  const nearAt = (x, z) => edge[(Math.floor((z / atlas.meta.atlasSpan + 0.5) * W) * W + Math.floor((x / atlas.meta.atlasSpan + 0.5) * W)) * 2 + 1];
  assert.equal(nearAt(50, -150), 255, 'off the ice');
  assert.equal(nearAt(50, 150), 0, 'off the rock');
  assert.equal(nearAt(-7, 150), 0, 'the rock itself');
});

test('a blended fraction at the water still makes a front', () => {
  const tile = iceTile(0, 0, { height: westCoast, ice: (x) => (x > -2 * CELL ? 0.2 : 1) });
  const { lines } = frontsOf(tile);
  assert.equal(lines.length, 1);
  const [{ z }] = lines;
  assert.ok(Math.min(...z) < -SPAN / 2 + CELL && Math.max(...z) > SPAN / 2 - CELL, 'from the north edge to the south edge');
  for (const g of gaps(lines[0])) assert.ok(g < 6, `gap ${g}`);
});

test('rock at the shore gets no wall', () => {
  assert.equal(frontsOf(iceTile(0, 0, { height: westCoast, ice: (x) => (x > -30 ? 0 : 1) })), null);
});

test('ice that starts 3 cells behind the shore cell gets no wall', () => {
  // The climate's cells are two height cells wide, so the coast moves by one between the cases:
  // the shore cell is the second or the first from x = 0, and the ice starts at the fifth or third
  const coastAt = (cells, iceCells) =>
    iceTile(0, 0, { height: (x) => (x < -cells * CELL ? 5 : -5), ice: (x) => (x < -(iceCells + 0.5) * CELL ? 1 : 0) });
  assert.ok(frontsOf(coastAt(1, 4)) === null, 'no front');
  assert.equal(frontsOf(coastAt(0, 2)).lines.length, 1, '2 cells behind it does');
});

test('uncovered ground gets no wall', () => {
  assert.equal(frontsOf(iceTile(0, 0, { height: westCoast, ice: () => null })), null);
});

test('the line crosses a tile join without a gap', () => {
  const coast = (x, z) => (x < 60 * Math.sin(z / 200) ? 5 : -5);
  const { lines } = frontsOf(...[-1, 0, 1].map((qj) => iceTile(0, qj, { height: coast })));
  assert.equal(lines.length, 1);
  const [line] = lines;
  assert.ok(Math.min(...line.z) < -1.4 * SPAN && Math.max(...line.z) > 1.4 * SPAN, 'runs through all three');
  for (const g of gaps(line)) assert.ok(g < 6, `gap ${g}`);
});

test('a missing neighbour is not sea', () => {
  assert.equal(frontsOf(iceTile(0, 0, { height: () => 0 })), null);
});

test('an ocean placeholder tile is sea', () => {
  // The placeholder is bent up to meet the ice at the join, so the water starts some way into
  // it. It is given ice here: the front it shows is the placeholder's own sea.
  const fronts = frontsOf(iceTile(0, 0, { height: () => 5 }), iceTile(1, 0, { height: () => -55, meta: { ocean: true } }));
  assert.equal(fronts.lines.length, 1);
  for (const x of fronts.lines[0].x) assert.ok(x > SPAN / 2 && x < SPAN, `x ${x}`);
});

test('a speck of ice is skipped', () => {
  assert.equal(frontsOf(iceTile(0, 0, { height: (x, z) => (Math.hypot(x, z) < 15 ? 5 : -5) })), null);
});

test('a short line is kept where it reaches the edge of the known ground', () => {
  // The same 40-unit headland of ice, on the tile's edge and in the middle of the tile
  const headland = (x0) => iceTile(0, 0, { height: (x, z) => (Math.hypot(x - x0, z) < 15 ? 5 : -5) });
  const { lines } = frontsOf(headland(SPAN / 2));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].closed, false);
  assert.ok(gaps(lines[0]).reduce((a, b) => a + b, 0) < 60, 'shorter than the least length');
  assert.equal(frontsOf(headland(0)), null);
});

test('land is marked only close to a kept line', () => {
  // A long ice coast and, 80 units off it, an islet too small for a wall. A causeway one cell
  // wide joins them: too thin for a line of its own, but front cells all the way
  const islet = (x, z) => Math.hypot(x - 95, z) < 15;
  const causeway = (x, z) => x < 95 && Math.abs(z - CELL / 2) < CELL; // two rows of nodes, so one of cells
  const atlas = atlasOf(iceTile(0, 0, { height: (x, z) => (x < 0 || islet(x, z) || causeway(x, z) ? 5 : -20) }));
  const { edge, lines } = findFronts(atlas);
  const { size: W, atlasSpan } = atlas.meta;
  let marked = 0;
  for (let r = 0; r < W; r++) {
    for (let c = 0; c < W; c++) {
      const x = ((c + 0.5) / W - 0.5) * atlasSpan;
      const z = ((r + 0.5) / W - 0.5) * atlasSpan;
      const i = r * W + c;
      if (atlas.heights[i] < 0 || !edge[i * 2 + 1]) continue;
      marked++;
      const away = Math.min(...lines.flatMap((l) => Array.from(l.x, (lx, i) => Math.hypot(lx - x, l.z[i] - z))));
      assert.ok(away <= 30, `marked land at ${x}, ${z} is ${away} from a line`);
    }
  }
  assert.ok(marked > 100);
});

test('the marks end where the line does', () => {
  // Rock south of z = 0: marked past its end, the ground there would be cut with no wall before it
  const atlas = atlasOf(iceTile(0, 0, { height: westCoast, ice: (x, z) => (z < 0 ? 1 : 0) }));
  const { edge, lines } = findFronts(atlas);
  assert.equal(lines.length, 1);
  const end = Math.max(...lines[0].z);
  const { size: W, atlasSpan } = atlas.meta;
  const marks = { before: [], past: [] };
  for (let r = 0; r < W; r++) {
    for (let c = 0; c < W; c++) {
      const x = ((c + 0.5) / W - 0.5) * atlasSpan;
      const z = ((r + 0.5) / W - 0.5) * atlasSpan - end;
      if (Math.abs(x) > 2 * CELL || Math.abs(z) > 5 * CELL || (z < 0 && z > -3 * CELL)) continue;
      marks[z < 0 ? 'before' : 'past'].push(edge[(r * W + c) * 2 + 1]);
    }
  }
  assert.ok(marks.before.length > 0 && marks.before.every((v) => v === 255));
  assert.ok(marks.past.length > 0 && marks.past.every((v) => v === 0));
  // The shader reads between the cells, so the last cell before the end is left unmarked too
  const row = Math.floor((end / atlasSpan + 0.5) * W - 0.5);
  assert.equal(edge[(row * W + W / 2) * 2 + 1], 0);
});

test('a line keeps its marks beside the end of another', () => {
  // Rock between two fronts, their ends 4 cells apart: nearer than marks are cleared past an end
  const atlas = atlasOf(iceTile(0, 0, { height: westCoast, ice: (x, z) => (Math.abs(z) < 18 ? 0 : 1) }));
  const { edge, lines } = findFronts(atlas);
  assert.equal(lines.length, 2);
  const { size: W, atlasSpan } = atlas.meta;
  const cell = (v) => Math.round((v / atlasSpan + 0.5) * W - 0.5);
  for (const { x, z } of lines) {
    for (let i = 2; i < x.length - 2; i++) {
      assert.equal(edge[(cell(z[i]) * W + cell(x[i])) * 2 + 1], 255, `point ${i} of ${x.length}, z ${z[i]}`);
    }
  }
});

test('a larger island of ice is walled all the way round', () => {
  const { lines } = frontsOf(iceTile(0, 0, { height: (x, z) => (Math.hypot(x, z) < 40 ? 5 : -5) }));
  assert.equal(lines.length, 1);
  const [line] = lines;
  assert.equal(line.closed, true);
  for (let i = 0; i < line.x.length; i++) {
    const out = (line.x[i] * line.nx[i] + line.z[i] * line.nz[i]) / Math.hypot(line.x[i], line.z[i]);
    assert.ok(out > 0.9, `normal ${i} points away from the island`);
  }
  for (const g of gaps(line)) assert.ok(g >= 3 && g <= 6, `points ${g} apart`);
});

test('dry ground below sea level is not sea', () => {
  const tile = iceTile(0, 0, { height: westCoast, lake: (x) => (x < 0 ? 0 : 20) });
  assert.equal(frontsOf(tile), null);
});

/** A fjord `width` wide between rock 60 high, sea east of x = 0 and a glacier west of it. */
const fjord = (width) => {
  const inside = (z) => Math.abs(z) < width / 2;
  return { inside, height: (x, z) => (inside(z) ? (x < 0 ? 2 : -20) : 60) };
};
const mountains = (width) => {
  const { inside, height } = fjord(width);
  return { height, ice: () => null, codes: (x, z) => (x < 0 && inside(z) ? 255 : 1) };
};
const lengthOf = (line) => gaps(line).reduce((a, b) => a + b, 0);

test('a mapped glacier gets a line from about 25 units, an ice sheet from 60', () => {
  const { lines } = frontsOf(iceTile(0, 0, mountains(30)));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].mountain, true);
  assert.ok(lengthOf(lines[0]) > 25 && lengthOf(lines[0]) < 40, `length ${lengthOf(lines[0])}`);
  assert.equal(frontsOf(iceTile(0, 0, mountains(15))), null, 'too narrow');

  const { inside, height } = fjord(30);
  const sheet = { height, ice: (x, z) => (x < 0 && inside(z) ? 1 : 0) };
  assert.equal(frontsOf(iceTile(0, 0, sheet)), null, 'an ice sheet');
  assert.equal(frontsOf(iceTile(0, 0, { ...sheet, codes: () => 255 })), null, 'BedMachine is asked first');
});

test('whether a glacier gets a line goes by the width of its ice, however it lies on the grid', () => {
  /** The length of the line of a glacier `width` wide that flows `angle` degrees off east, between
   *  sides so high in a fjord, or down to an open coast; 0 where it has none. */
  const measured = (width, angle, offset, sides) => {
    const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    const inside = (x, z) => Math.abs(z * cos - x * sin - offset) < width / 2;
    const inland = (x, z) => x * cos + z * sin < (offset * 3.6) % CELL;
    const height = (x, z) => {
      if (sides && !inside(x, z)) return sides;
      return inland(x, z) ? 2 : -20;
    };
    const codes = (x, z) => (inland(x, z) && inside(x, z) ? 255 : 1);
    const lines = frontsOf(iceTile(0, 0, { height, ice: () => null, codes }))?.lines ?? [];
    assert.ok(lines.length <= 1);
    return lines[0]?.length ?? 0;
  };
  for (const angle of [0, 15, 30, 45, 60]) {
    for (let offset = 0; offset < 2 * CELL; offset += 0.94) {
      for (const sides of [60, 12, null]) {
        const length = measured(30, angle, offset, sides);
        assert.ok(length > 27 && length < 37, `30 wide, ${angle} degrees, ${offset} off, sides ${sides}: ${length}`);
      }
      for (const width of [10, 15]) assert.equal(measured(width, angle, offset, null), 0, `${width} wide, ${angle} degrees`);
    }
  }
});

test('a small island of mapped ice gets no wall', () => {
  const island = (r) => ({ height: (x, z) => (Math.hypot(x, z) < r ? 5 : -5), ice: () => null, codes: () => 255 });
  assert.equal(frontsOf(iceTile(0, 0, island(20))), null);
  const { lines } = frontsOf(iceTile(0, 0, island(40)));
  assert.equal(lines[0].closed, true);
  assert.equal(lines[0].mountain, true);
});

test('a line is of the mountains when more than half its front cells are', () => {
  /** One line along the coast, an ice sheet north of z = `at` and a mapped glacier south of it. */
  const joined = (at) => {
    const tile = { height: westCoast, ice: (x, z) => (z < at ? 1 : null), codes: (x, z) => (z < at ? 1 : 255) };
    const { lines } = frontsOf(iceTile(0, 0, tile));
    assert.equal(lines.length, 1);
    return lines[0].mountain;
  };
  assert.equal(joined(-60), true);
  assert.equal(joined(60), false);
});

test('a line has its length: all of it, or on a mountain glacier that of the ice behind it', () => {
  const [sheet] = frontsOf(iceTile(0, 0, { height: westCoast })).lines;
  assert.equal(sheet.length, lengthOf(sheet));
  const [glacier] = frontsOf(iceTile(0, 0, { height: westCoast, ice: () => null, codes: (x, z) => (Math.abs(z) < 50 ? 255 : 1) })).lines;
  assert.ok(Math.abs(glacier.length - 100) < 6 && lengthOf(glacier) > 108, `${glacier.length} of ${lengthOf(glacier)}`);
});

test("an ice sheet's front ends where BedMachine's cover does, unless mapped ice goes on", () => {
  const cover = { height: westCoast, ice: (x, z) => (z < 0 ? 1 : null) };
  const south = (tile) => Math.max(...frontsOf(iceTile(0, 0, tile)).lines.flatMap((l) => [...l.z]));
  const end = south(cover);
  assert.ok(end < 2 * CELL, `ends at ${end}`);
  assert.equal(south({ ...cover, codes: () => 1 }), end);
  assert.equal(south({ ...cover, codes: () => 100 }), end, 'less than half ice is none');
  assert.ok(south({ ...cover, codes: () => 255 }) > SPAN / 2 - CELL);

  // An ice sheet right behind a shore that BedMachine does not cover
  const inland = { height: westCoast, ice: (x) => (x > -2 * CELL ? null : 1) };
  const none = (tile) => assert.equal(frontsOf(iceTile(0, 0, tile))?.lines.length, undefined);
  none(inland);
  none({ ...inland, codes: () => 1 });
  assert.equal(frontsOf(iceTile(0, 0, { ...inland, codes: () => 255 })).lines.length, 1);
});

test('atlas says where ice and known tiles are', () => {
  const ice = iceTile(0, 0, { height: () => 5 });
  const bare = iceTile(1, 0, { height: () => 5, ice: () => 0 });
  const ghost = iceTile(0, 1, { height: () => 5, ghost: true });
  assert.equal(ice.slot.hasIce, true);
  assert.equal(bare.slot.hasIce, false);

  const { meta } = atlasOf(ice, bare, ghost, iceTile(-1, -1, { height: () => -55, ice: () => null, meta: { ocean: true } }));
  assert.equal(meta.hasIce, true);
  assert.deepEqual(meta.known, Uint8Array.of(1, 0, 0, 0, 1, 1, 0, 0, 0));

  const ghostOnly = atlasOf(iceTile(0, 0, { height: () => 5, ghost: true }));
  assert.equal(ghostOnly.meta.hasIce, false);
  assert.deepEqual(ghostOnly.meta.known, new Uint8Array(9));

  const generated = buildSeamAtlas({ ...OPTS, keepClimateAlpha: false, tiles: new Map([[tileKey(0, 0), ice]]) });
  assert.equal(generated.meta.hasIce, false);
});
