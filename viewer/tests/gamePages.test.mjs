// The dev server's view of the games' folder: which file answers which address.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { QUEST_DIR, STAGED_DIR, questFile, questPages } from '../build/gamePages.js';

test("an address under /geoquest/ is a file of the game's folder", () => {
  assert.equal(questFile('/geoquest/'), path.join(QUEST_DIR, 'index.html'));
  assert.equal(questFile('/geoquest/index.html?x=1'), path.join(QUEST_DIR, 'index.html'));
  assert.equal(questFile('/geoquest/start.js'), path.join(QUEST_DIR, 'start.js'));
});

test('any other address is not, nor one that climbs out of the folder', () => {
  for (const url of ['/', '/index.html', '/geoquest', '/geoquestions/', '/src/geoquest/a.js', '/geoquest/../../package.json', '/geoquest/%2e%2e/x', '/geoquest/%E0%A4%A']) {
    assert.equal(questFile(url), null, url);
  }
});

test("the build is given the game's three pages, inside the viewer, so that they come out under geoquest/", () => {
  const pages = questPages();
  assert.deepEqual(Object.keys(pages).sort(), ['geoquest-ground', 'geoquest-index', 'geoquest-map']);
  assert.equal(path.relative(path.resolve(QUEST_DIR, '../../viewer'), STAGED_DIR), 'geoquest');
  for (const file of Object.values(pages)) assert.equal(path.dirname(file), STAGED_DIR);
});
