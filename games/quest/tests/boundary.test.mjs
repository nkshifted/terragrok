// The game stands on the Earth and the Kit by their names alone, so that it could be moved out of this repo.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const folder = new URL('../', import.meta.url);
const read = (name) => readFileSync(new URL(name, folder), 'utf8');
const named = (ending) => readdirSync(folder).filter((name) => name.endsWith(ending));

const IMPORTED = /\bfrom\s*(['"`])(.*?)\1|\bimport\s*(?:\(\s*)?(['"`])(.*?)\3/g;
const importsOf = (code) => [...code.matchAll(IMPORTED)].map((m) => m[2] ?? m[4]);
const allowed = (path) => ['terragrok', 'terragrok/kit', 'three'].includes(path) || (path.startsWith('./') && !path.includes('..'));

test('every way to import is seen', () => {
  const code = "import a from 'a';\nimport 'b';\nexport { c } from \"c\";\nawait import('d');\nimport {\n e,\n} from 'e';";
  assert.deepEqual(importsOf(code), ['a', 'b', 'c', 'd', 'e']);
  for (const path of ['../state.js', './../x.js', '/src/main.js', 'three/addons/x.js', 'terragrok/geo.js']) assert.ok(!allowed(path), path);
});

test("the game's scripts import only the Earth, the Kit, three and each other", () => {
  const scripts = named('.js');
  assert.ok(scripts.includes('start.js'));
  for (const name of scripts) {
    for (const path of importsOf(read(name))) assert.ok(allowed(path), `${name} imports ${path}`);
  }
});

test("the game's pages reach for nothing in the viewer's source", () => {
  const pages = named('.html');
  assert.ok(pages.includes('index.html'));
  for (const name of pages) assert.ok(!read(name).includes('/src/'), name);
});
