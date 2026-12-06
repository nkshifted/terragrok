import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isAllowed, parseAppMode } from '../src/appMode.js';

test('earth mode has neither closeups nor planets', () => {
  const m = parseAppMode('{"mode":"earth"}');
  assert.equal(m.mode, 'earth');
  assert.equal(m.has('closeups'), false);
  assert.equal(m.has('planets'), false);
});

test('closeups mode has closeups only', () => {
  const m = parseAppMode('{"mode":"closeups"}');
  assert.equal(m.has('closeups'), true);
  assert.equal(m.has('planets'), false);
});

test('full mode has both', () => {
  const m = parseAppMode('{"mode":"full"}');
  assert.equal(m.has('closeups'), true);
  assert.equal(m.has('planets'), true);
});

test('missing or bad config falls back to earth', () => {
  for (const text of [null, 'not json', '{"mode":"everything"}', '{}']) {
    assert.equal(parseAppMode(text).mode, 'earth');
  }
});

test('isAllowed needs every listed need', () => {
  const full = parseAppMode('{"mode":"full"}');
  const closeups = parseAppMode('{"mode":"closeups"}');
  const earth = parseAppMode('{"mode":"earth"}');
  assert.equal(isAllowed('closeups planets', full), true);
  assert.equal(isAllowed('closeups planets', closeups), false);
  assert.equal(isAllowed('', earth), true);
});
