import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WORLDS_BASE, worldsUrl } from '../src/worldsUrl.js';

test('default base is /worlds', () => {
  assert.equal(WORLDS_BASE, '/worlds');
  assert.equal(worldsUrl('earth_manifest.json'), '/worlds/earth_manifest.json');
});
test('a remote base is used as given', () => {
  assert.equal(worldsUrl('earth_x40_y30.json', 'https://terragrok-tiles.moviesgonebad.com'),
    'https://terragrok-tiles.moviesgonebad.com/earth_x40_y30.json');
});
test('trailing slashes on the base never double up', () => {
  assert.equal(worldsUrl('a.json', 'https://h.example/'), 'https://h.example/a.json');
  assert.equal(worldsUrl('a.json', '/worlds//'), '/worlds/a.json');
});
test('an encoded id passes through unchanged', () => {
  assert.equal(worldsUrl(`${encodeURIComponent('odd id')}.json`), '/worlds/odd%20id.json');
});
