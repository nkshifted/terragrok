import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseAppMode } from '../src/appMode.js';
import { landingView } from '../src/landingMode.js';

const earth = parseAppMode('{"mode":"earth"}');
const closeups = parseAppMode('{"mode":"closeups"}');
const full = parseAppMode('{"mode":"full"}');

test('landingView: earth opens on Earth', () => {
  assert.equal(landingView(earth, ''), 'earth');
});

test('landingView: closeups opens on Earth', () => {
  assert.equal(landingView(closeups, ''), 'earth');
});

test('landingView: full opens on the generated planet', () => {
  assert.equal(landingView(full, ''), 'planet');
});

test('landingView: full with ?earth opens on Earth', () => {
  assert.equal(landingView(full, '?earth=1'), 'earth');
});
