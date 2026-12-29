import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EARTH_VERSION, TILE_GENERATION, generationPath } from '../src/earth/version.js';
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
test('generation 1 is the bucket\'s root; later ones have a folder', () => {
  assert.equal(worldsUrl('earth_manifest.json', 'https://t.example', 1), 'https://t.example/earth_manifest.json');
  assert.equal(worldsUrl('earth_manifest.json', 'https://t.example/', 2), 'https://t.example/g2/earth_manifest.json');
  assert.equal(worldsUrl('regions/index.json', '/worlds', 3), '/worlds/g3/regions/index.json');
});
test('the folder of a generation', () => {
  assert.equal(generationPath(1), '');
  assert.equal(generationPath(2), 'g2/');
  assert.equal(generationPath(12), 'g12/');
});
test('this Earth is 1.0.0 and reads generation 1', () => {
  assert.equal(EARTH_VERSION, '1.0.0');
  assert.equal(TILE_GENERATION, 1);
});
test('the Earth\'s entry says its version and generation', async () => {
  const earth = await import('../src/earth/index.js');
  assert.equal(earth.EARTH_VERSION, EARTH_VERSION);
  assert.equal(earth.TILE_GENERATION, TILE_GENERATION);
});
