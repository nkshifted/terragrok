import test from 'node:test';
import assert from 'node:assert/strict';
import { seaZone } from '../src/zones.js';

test('the sea is shallows down to the shelf edge and deep ocean below', () => {
  assert.equal(seaZone(0.3), 'Ocean Shallows');
  assert.equal(seaZone(-10), 'Ocean Shallows');
  assert.equal(seaZone(-10.01), 'Deep Ocean');
  assert.equal(seaZone(-186), 'Deep Ocean');
});
