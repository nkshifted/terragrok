// Opened from a phone's home screen the site runs with no address bar: the manifest and Apple's own tags
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const file = (path) => readFileSync(new URL(`../${path}`, import.meta.url));

/** Width and height of a PNG, from its header. */
function pngSize(path) {
  const data = file(path);
  assert.equal(data.toString('latin1', 1, 4), 'PNG', path);
  return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`;
}

test('the manifest opens the whole site as an app, with icons of the sizes it says', () => {
  const m = JSON.parse(file('public/app.webmanifest'));
  assert.equal(m.scope, '/');
  assert.equal(m.start_url, '/');
  assert.equal(m.display, 'standalone');
  assert.ok(m.icons.some((i) => i.sizes === '192x192') && m.icons.some((i) => i.sizes === '512x512'));
  for (const icon of m.icons) assert.equal(pngSize(`public${icon.src}`), icon.sizes);
});

test('both pages carry it, and the icon an iPhone takes', () => {
  for (const page of ['index.html', 'planet.html']) {
    const html = file(page).toString();
    assert.match(html, /<link rel="manifest" href="\/app\.webmanifest" \/>/, page);
    assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes" \/>/, page);
    assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/icon-180\.png" \/>/, page);
  }
  assert.equal(pngSize('public/icons/icon-180.png'), '180x180');
});
