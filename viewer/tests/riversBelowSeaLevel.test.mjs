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
