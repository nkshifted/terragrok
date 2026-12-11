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
