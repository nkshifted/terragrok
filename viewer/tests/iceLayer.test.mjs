import assert from 'node:assert/strict';
import test from 'node:test';
import { farIce, iceShareAt, iceShareOfCode, isMountainIce, oneCellIce, tileIce, iceCodeAt } from '../src/iceLayer.js';

test("a tile's ice: its codes, or one cell for the whole tile", () => {
  const codes = Uint8Array.of(1, 255, 128, 1);
  const baked = tileIce({ earth: { bake: 18 }, iceSize: 2 }, codes);
  assert.equal(baked.data, codes);
  assert.equal(baked.n, 2);
  const one = (code) => ({ data: Uint8Array.of(code), n: 1 });
  assert.deepEqual(tileIce({ earth: { bake: 18 } }, null), one(1), 'mapped, and no ice there');
  assert.deepEqual(tileIce({ earth: { bake: 19 } }, null), one(1), 'and in later bakes');
  assert.deepEqual(tileIce({ earth: { bake: 17 } }, null), one(0), 'baked before there was a map');
  assert.deepEqual(tileIce({ earth: {} }, null), one(0), 'no bake number');
  assert.deepEqual(tileIce({ earth: { bake: 18 }, iceSize: 2 }, null), one(0), 'its file did not load');
  assert.deepEqual(tileIce({ closeup: { redRock: 0 } }, null), one(0), 'a close-up baked before the outlines were asked');
  assert.deepEqual(tileIce({ closeup: { redRock: 0 }, mappedIce: true }, null), one(1), 'a close-up with no glacier in it');
  assert.equal(tileIce({ closeup: { redRock: 0 }, mappedIce: true, iceSize: 2 }, codes).n, 2);
  assert.deepEqual(tileIce({ size: 2048 }, null), one(0), 'a generated world');
});

test('the share of ice: BedMachine where it covers the point, else the mapped one', () => {
  assert.equal(iceShareOfCode(0), null);
  assert.equal(iceShareOfCode(1), 0);
  assert.equal(iceShareOfCode(128), 0.5);
  assert.equal(iceShareOfCode(255), 1);
  assert.equal(iceShareAt(255, 0), 1);
  assert.equal(iceShareAt(1, 0), 1);
  assert.equal(iceShareAt(255, 254), 0);
  assert.equal(iceShareAt(1, 255), 0);
  assert.equal(iceShareAt(255, 255), 1);
  assert.equal(iceShareAt(0, 255), null);
});

test('mountain ice is at least half ice, off the ice sheets', () => {
  assert.equal(isMountainIce(128, 255), true);
  assert.equal(isMountainIce(127, 255), false);
  assert.equal(isMountainIce(0, 255), false);
  assert.equal(isMountainIce(255, 0), false, 'on the sheet');
  assert.equal(isMountainIce(255, 254), false, 'bare ground by the sheet');
});

test('a far copy averages the ice, and a tongue one cell wide stays in it', () => {
  const n = 64;
  const data = new Uint8Array(n * n).fill(1);
  const crossed = new Set();
  for (let r = 0; r < n; r++) {
    const c = Math.floor(r / 3) + 5;
    data[r * n + c] = 255;
    crossed.add(Math.floor(r / 4) * 16 + Math.floor(c / 4));
  }
  const far = farIce({ data, n }, 16);
  assert.equal(far.n, 16);
  assert.equal(far.data.length, 16 * 16);
  far.data.forEach((code, i) => assert.equal(code > 1, crossed.has(i), `far cell ${i}: ${code}`));
  assert.deepEqual(farIce({ data: Uint8Array.of(1, 255, 255, 255), n: 2 }, 1).data, Uint8Array.of(192));
});

test('a far copy of one cell is that cell', () => {
  const ice = oneCellIce(1);
  assert.equal(farIce(ice, 256), ice);
});

test('the code at a place on a tile: nearest cell, rows from the north', () => {
  const ice = { data: Uint8Array.of(10, 20, 30, 40), n: 2 };
  assert.equal(iceCodeAt(ice, 0, 0), 10);
  assert.equal(iceCodeAt(ice, 0.9, 0.1), 20); // east
  assert.equal(iceCodeAt(ice, 0.1, 0.9), 30); // south
  assert.equal(iceCodeAt(ice, 1, 1), 40);
  assert.equal(iceCodeAt(oneCellIce(7), 0.8, 0.3), 7);
});
