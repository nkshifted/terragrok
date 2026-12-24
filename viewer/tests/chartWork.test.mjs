import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWithin, decorSignature, nearestFirst, sameWindow } from '../src/chartWork.js';

const windowOf = (centerQi, centerQj, versions) => ({
  centerQi,
  centerQj,
  tiles: new Map(Object.entries(versions).map(([key, version]) => [key, { key, version, qi: +key.split(',')[0], qj: +key.split(',')[1] }])),
});

test('a window is the same while its centre and every tile in it are', () => {
  const win = windowOf(0, 0, { '0,0': 1, '1,0': 2 });
  assert.equal(sameWindow(win, windowOf(0, 0, { '0,0': 1, '1,0': 2 })), true);
  assert.equal(sameWindow(win, windowOf(1, 0, { '0,0': 1, '1,0': 2 })), false, 'recentred');
  assert.equal(sameWindow(win, windowOf(0, 0, { '0,0': 1, '1,0': 3 })), false, 'a tile loaded again');
  assert.equal(sameWindow(win, windowOf(0, 0, { '0,0': 1 })), false, 'a tile gone');
  assert.equal(sameWindow(windowOf(0, 0, { '0,0': 1 }), win), false, 'a tile more');
  assert.equal(sameWindow(null, win), false, 'nothing on screen yet');
});

test("a tile's decor is out of date when it, a neighbour or the raising of its ice changed", () => {
  const { tiles } = windowOf(0, 0, { '0,0': 1, '1,0': 2, '2,0': 3 });
  const sig = decorSignature(tiles, tiles.get('0,0'), false);
  assert.equal(decorSignature(tiles, tiles.get('0,0'), false), sig);
  assert.notEqual(decorSignature(tiles, tiles.get('0,0'), true), sig);
  tiles.get('2,0').version = 9; // two tiles away
  assert.equal(decorSignature(tiles, tiles.get('0,0'), false), sig);
  tiles.get('1,0').version = 9;
  assert.notEqual(decorSignature(tiles, tiles.get('0,0'), false), sig);
});

test('the tile underfoot comes first, then the nearest', () => {
  const tiles = [{ qi: 2, qj: 0 }, { qi: 0, qj: 0 }, { qi: 1, qj: 0 }];
  assert.deepEqual(nearestFirst(tiles, { x: 4900, z: 0 }, 4800).map((t) => t.qi), [1, 2, 0]);
  assert.equal(tiles[0].qi, 2, 'the list given is left alone');
});

test('jobs are done until the time is up, but always one', () => {
  let clock = 0;
  const done = [];
  const job = (ms) => () => done.push((clock += ms));
  const run = (jobs, ms) => buildWithin(jobs, (j) => j(), ms, { now: () => clock });
  assert.equal(run([job(4), job(4), job(4), job(4)], 10), 3);
  assert.equal(run([job(50), job(1)], 10), 1, 'a job longer than the time');
  assert.equal(run([job(1), job(1)], 10), 2);
  assert.equal(run([], 10), 0);
  assert.equal(done.length, 6);
});

test('jobs that belong together can be asked for at least', () => {
  let clock = 0;
  const job = (ms) => () => (clock += ms);
  const run = (jobs, least) => buildWithin(jobs, (j) => j(), 10, { least, now: () => clock });
  assert.equal(run([job(50), job(50), job(1)], 2), 2);
  assert.equal(run([job(50)], 2), 1, 'no more than there are');
  assert.equal(run([job(1), job(1), job(1)], 2), 3);
});
