import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLakeSystem } from '../src/rivers.js';

const G = 24;
const SPAN = 4800;

/** The sheet of one lake worked out the plain way: every cell within two of the lake's, and at each
 *  corner how far it is from the lake (0 where it touches ground outside the sheet). */
function plainSheet({ cells, level }) {
  const key = (r, c) => `${r},${c}`;
  const ring = new Map(cells.map(([r, c]) => [key(r, c), 0]));
  for (const [r, c] of cells) {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const [nr, nc, d] = [r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc))];
        if (nr < 0 || nr >= G || nc < 0 || nc >= G) continue;
        ring.set(key(nr, nc), Math.min(d, ring.get(key(nr, nc)) ?? 9));
      }
    }
  }
  const corner = (vr, vc) => {
    const around = [[vr - 1, vc - 1], [vr - 1, vc], [vr, vc - 1], [vr, vc]].map(([r, c]) => ring.get(key(r, c)));
    const fade = around.includes(undefined) ? 0 : [1, 0.65, 0][Math.min(...around)];
    const at = (v) => ((v - 0.5) / (G - 1) - 0.5) * SPAN;
    return [at(vc), level, at(vr), fade].map(Math.fround).join();
  };
  return [...ring.keys()].map((k) => {
    const [r, c] = k.split(',').map(Number);
    return [corner(r, c), corner(r + 1, c), corner(r, c + 1), corner(r, c + 1), corner(r + 1, c), corner(r + 1, c + 1)].join(' ');
  });
}

/** What buildLakeSystem drew, a string per cell in the same terms. */
function drawnCells(geo) {
  const [pos, fade] = ['position', 'aEdgeFade'].map((n) => geo.getAttribute(n).array);
  const corner = (v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2], fade[v]].join();
  const index = [...geo.getIndex().array];
  const cells = [];
  for (let i = 0; i < index.length; i += 6) cells.push(index.slice(i, i + 6).map(corner).join(' '));
  return cells;
}

const lakes = [
  { level: 12.3, cells: [[5, 5], [5, 6], [6, 6], [5, 5]] }, // a cell given twice
  { level: 40.1, cells: [[0, 0], [0, 1], [23, 23]] }, // at the map's edges, and in two parts
  { level: -7.7, cells: Array.from({ length: 100 }, (_, i) => [8 + Math.floor(i / 10), 8 + (i % 10)]), hotSpring: true },
];

test('a lake sheet reaches two cells past the lake and fades out there', () => {
  for (const lake of lakes) {
    const { geometry } = buildLakeSystem([lake], G, SPAN, null, null).mesh;
    assert.deepEqual(drawnCells(geometry).sort(), plainSheet(lake).sort());
  }
});

test('lakes in one mesh keep apart, each with its own level and kind of water', () => {
  const { geometry } = buildLakeSystem([lakes[0], { level: 3, cells: [] }, lakes[1], lakes[2]], G, SPAN, null, null).mesh;
  assert.deepEqual(drawnCells(geometry).sort(), lakes.flatMap(plainSheet).sort());
  const [pos, level, hot] = ['position', 'aLevel', 'aHot'].map((n) => geometry.getAttribute(n).array);
  assert.equal(level.length * 3, pos.length);
  for (let v = 0; v < level.length; v++) {
    assert.equal(level[v], pos[v * 3 + 1]);
    assert.equal(hot[v], level[v] === Math.fround(-7.7) ? 1 : 0);
  }
});

test('corners are shared within a lake, so that no water is drawn twice', () => {
  const { geometry } = buildLakeSystem([lakes[2]], G, SPAN, null, null).mesh;
  assert.equal(geometry.getAttribute('position').count, 15 * 15);
  assert.equal(geometry.getIndex().count, 14 * 14 * 6);
});

test('a mesh of more corners than 16 bits can number has a wider index', () => {
  const n = 300;
  const cells = Array.from({ length: n * n }, (_, i) => [Math.floor(i / n), i % n]);
  const { geometry } = buildLakeSystem([{ level: 1, cells }], n, SPAN, null, null).mesh;
  assert.equal(geometry.getAttribute('position').count, (n + 1) ** 2);
  assert.equal(Math.max(...[...geometry.getIndex().array].slice(-6)), (n + 1) ** 2 - 1);
});
