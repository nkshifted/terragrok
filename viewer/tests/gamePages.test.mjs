// The dev server's view of the games' folder: which file answers which address.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { QUEST_DIR, questFile } from '../build/gamePages.js';

test("an address under /quest/ is a file of the game's folder", () => {
  assert.equal(questFile('/quest/'), path.join(QUEST_DIR, 'index.html'));
  assert.equal(questFile('/quest/index.html?x=1'), path.join(QUEST_DIR, 'index.html'));
  assert.equal(questFile('/quest/start.js'), path.join(QUEST_DIR, 'start.js'));
});

test('any other address is not, nor one that climbs out of the folder', () => {
  for (const url of ['/', '/index.html', '/quest', '/questions/', '/src/quest/a.js', '/quest/../../package.json', '/quest/%2e%2e/x', '/quest/%E0%A4%A']) {
    assert.equal(questFile(url), null, url);
  }
});
