import assert from 'node:assert/strict';
import test from 'node:test';
import { worldSubtitle, worldTitle } from '../src/worldText.js';

const serengeti = {
  id: 'earth_x47_y40',
  title: 'Earth · 2°S 34°E (Tropical Rainforest)',
  subtitle: 'Tropical Rainforest (22°C, 1159mm) · real terrain, 245 m/px',
};

test("an Earth tile's text leaves out the bake's word for its climate", () => {
  assert.equal(worldTitle(serengeti), 'Earth · 2°S 34°E');
  assert.equal(worldSubtitle(serengeti), 'Average 22°C, 1159 mm a year · real terrain, 245 m/px');
  const polar = { id: 'earth_n_x10_y08', title: 'Earth · 84°N 30°W (Polar Glacier)', subtitle: 'Polar Glacier (-19°C, 120mm) · real terrain, 150 m/px' };
  assert.equal(worldTitle(polar), 'Earth · 84°N 30°W');
  assert.equal(worldSubtitle(polar), 'Average -19°C, 120 mm a year · real terrain, 150 m/px');
});

test('other worlds keep their text', () => {
  for (const id of ['archipelago', 'earth_closeup_fuji', 'planet_1_x01_y02']) {
    const world = { ...serengeti, id };
    assert.equal(worldTitle(world), world.title);
    assert.equal(worldSubtitle(world), world.subtitle);
  }
  assert.equal(worldTitle({ id: 'bare' }), 'bare');
  assert.equal(worldSubtitle({ id: 'earth_x01_y01', subtitle: 'open sea' }), 'open sea');
});
