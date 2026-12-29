import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { explorerUrl, globeUrl } from '../src/globeTrip.js';
import { pages, setPages } from '../src/pages.js';

const place = { lat: 51.6613, lon: 5.3621 };
const toGlobe = () => globeUrl({ ...place, home: 'earth_x40_y26' });
const toGround = () => explorerUrl('earth_x40_y26', place.lat, place.lon);

test("the pages are the explorer's own unless said otherwise", () => {
  assert.deepEqual(pages, { ground: '/index.html', map: '/planet.html' });
});

test('setPages changes where the addresses built from then on lead', () => {
  try {
    setPages({ ground: '/quest/ground.html', map: '/quest/map.html' });
    assert.match(toGlobe(), /^\/quest\/map\.html\?earth=/);
    assert.match(toGround(), /^\/quest\/ground\.html\?world=/);
  } finally {
    setPages({ ground: '/index.html', map: '/planet.html' });
  }
  assert.match(toGlobe(), /^\/planet\.html\?earth=/);
  assert.match(toGround(), /^\/index\.html\?world=/);
});

test('setPages takes only paths from the root, and both or neither', () => {
  const before = { ...pages };
  assert.throws(() => setPages({ ground: 'x', map: '/m' }));
  assert.throws(() => setPages({ ground: '/g', map: 'm' }));
  assert.throws(() => setPages({ ground: '/g' }));
  assert.deepEqual(pages, before);
});

test('no file but pages.js writes the address of a page', () => {
  const src = new URL('../src/', import.meta.url);
  const files = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.js') && f !== 'pages.js');
  assert.ok(files.includes('main.js'));
  const writing = files.filter((f) => {
    // comments stripped as in earthBoundary.test.mjs
    const code = readFileSync(new URL(f, src), 'utf8').replace(/(^|\s)\/\/.*$/gm, '$1').replace(/\/\*[\s\S]*?\*\//g, '');
    return /\/(index|planet)\.html/.test(code);
  });
  assert.deepEqual(writing, []);
});
