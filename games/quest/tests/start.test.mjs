// The start page's script, run on a stand-in page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

let copies = 0;
/** Opens the start page in a browser with this `localStorage`: the elements that are in the page itself. */
async function open(t, localStorage) {
  const els = {};
  const element = () => ({ append() {}, replaceChildren() {}, addEventListener() {} });
  const button = { disabled: false };
  els.start = { ...element(), querySelector: () => button };
  els['no-storage'] = { hidden: true };
  globalThis.document = { getElementById: (id) => (els[id] ??= element()), createElement: element };
  globalThis.window = { addEventListener() {} };
  Object.defineProperty(globalThis.window, 'localStorage', localStorage);
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
  });
  await import(`../start.js?copy=${(copies += 1)}`);
  return { told: !els['no-storage'].hidden, disabled: button.disabled };
}

test('a browser with storage may go on, and is told nothing', async (t) => {
  assert.deepEqual(await open(t, { value: { getItem: () => null, setItem() {} } }), { told: false, disabled: false });
});

test('a browser without storage is told so, and cannot go on to a map that would send it back', async (t) => {
  const refused = { get() { throw new Error('storage is not allowed'); } };
  assert.deepEqual(await open(t, refused), { told: true, disabled: true });
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<p id="no-storage"[^>]* hidden>[^<]*private browsing or blocked storage/);
});
