import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRiverSystem } from '../src/rivers.js';

// A river running down a dry basin floor 10 units below sea level (like the Dead Sea's shore)
const ground = -10;
const river = { source: 'spring', dest: 'lake', points: Array.from({ length: 12 }, (_, i) => [i * 8, 0, ground + 0.2, 6, 0.01]) };
const surface = () => ground;
const topY = (sys) => {
  const ys = sys.mesh.geometry.getAttribute('position').array.filter((_, i) => i % 3 === 1);
  return Math.max(...ys);
};

test('a river on dry land below sea level stays down on its ground', () => {
  const sys = buildRiverSystem([river], surface, () => true);
  assert.ok(topY(sys) < ground + 1, `water at ${topY(sys)}, ground at ${ground}`);
});

test('where the sea can be, a river is still kept up at sea level', () => {
  const sys = buildRiverSystem([river], surface, () => false);
  assert.ok(topY(sys) >= 0, `water at ${topY(sys)}`);
  assert.ok(topY(buildRiverSystem([river], surface)) >= 0, 'with no sea check, as before');
});

test('a wide river along a ridge does not hang out over the drop beside it', () => {
  // The ground is at 4 within 3 units of the centreline (z = 0) and falls to 1 beyond
  const ridge = (x, z) => (Math.abs(z) < 3 ? 4 : 1);
  const wide = { source: 'lake', dest: 'lake', points: Array.from({ length: 12 }, (_, i) => [i * 8, 0, 4.1, 24, 0.01]) };
  const sys = buildRiverSystem([wide], ridge, () => false);
  const pos = sys.mesh.geometry.getAttribute('position').array;
  let worst = -Infinity;
  for (let i = 0; i < pos.length; i += 3) worst = Math.max(worst, pos[i + 1] - ridge(pos[i], pos[i + 2]));
  assert.ok(worst < 1, `a ribbon point hangs ${worst.toFixed(2)} over the ground`);
});

test('a river near the sea fills its channel, though its own bed lies deep under the water', () => {
  // The Tiber at Rome: held up at sea level, in a rounded bed that reaches 0.75 below it
  const bed = (x, z) => (Math.abs(z) < 11.4 ? -0.75 + 0.6 * (z / 11.4) ** 2 : 1);
  const tiber = { source: 'inflow', dest: 'edge', points: Array.from({ length: 20 }, (_, i) => [i * 2.4, 0, 0.1, 22, 0]) };
  const pos = buildRiverSystem([tiber], bed, () => false).mesh.geometry.getAttribute('position');
  for (let i = 0; i < 20; i++) {
    const across = Math.abs(pos.getZ(i * 4 + 3) - pos.getZ(i * 4));
    assert.ok(across > 20, `only ${across.toFixed(1)} of 22 across at point ${i}`);
  }
});

// How strongly each point of a river shows (0..1), and whether anything is drawn there
const shown = (sys, n) => {
  const fade = sys.mesh.geometry.getAttribute('aHeadFade').array;
  const drawn = new Set([...sys.mesh.geometry.getIndex().array].map((v) => Math.floor(v / 4)));
  return Array.from({ length: n }, (_, i) => (drawn.has(i) ? fade[i * 4 + 1] : 0));
};
const line = (n, over = {}) => ({ source: 'lake', dest: 'sea', points: Array.from({ length: n }, (_, i) => [i * 4, 0, 0, 6, 0]), ...over });

test('a river ends where the sea is open on every side, fading as it leaves its mouth', () => {
  const s = shown(buildRiverSystem([line(100)], (x) => (x < 100 ? 3 : -20), () => false), 100);
  assert.ok(Math.min(...s.slice(4, 25)) === 1, 'on land it shows in full');
  assert.ok(s[27] > 0.5, `just past the shore it still shows: ${s[27]}`);
  assert.equal(Math.max(...s.slice(38)), 0, 'nothing is left out at sea');
  for (let i = 26; i < 40; i++) assert.ok(s[i] <= s[i - 1] + 1e-6 && s[i - 1] - s[i] < 0.5, `it fades step by step at ${i}`);
});

test('a river whose own bed is below sea level, with land beside it, is left alone', () => {
  const s = shown(buildRiverSystem([line(100, { source: 'inflow', dest: 'edge' })], (x, z) => (Math.abs(z) < 5 ? -0.9 : 1), () => false), 100);
  assert.ok(Math.min(...s.slice(4)) === 1);
});

test('dry land below sea level is not open sea', () => {
  const s = shown(buildRiverSystem([line(60, { dest: 'lake' })], () => -30, () => true), 60);
  assert.ok(Math.min(...s.slice(4)) === 1);
});

test('no scrap of a river is left in deep water beside a wall of ice or a cliff', () => {
  // It starts at the foot of the ice (x < 0), passes a rock and goes on out to sea
  const fjord = (x, z) => (x < -2 || (x > 200 && x < 210 && z > 15) ? 9 : -25);
  const s = shown(buildRiverSystem([line(100, { source: 'spring' })], fjord, () => false), 100);
  assert.equal(Math.max(...s), 0);
});

test('a river crossing a fjord shows on both shores and not between them', () => {
  const s = shown(buildRiverSystem([line(100, { dest: 'edge' })], (x) => (x > 100 && x < 300 ? -20 : 3), () => false), 100);
  assert.ok(s[15] === 1 && s[90] === 1);
  assert.equal(Math.max(...s.slice(40, 60)), 0);
});
