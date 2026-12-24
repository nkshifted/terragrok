import assert from 'node:assert/strict';
import { test } from 'node:test';
import { globeUrl, isoFrom, returnUrl } from '../src/globeTrip.js';

const queryOf = (url) => url.slice(url.indexOf('?'));
const HERE = { lat: 51.6613, lon: 5.3621, home: 'earth_x41_y26' };
const baked = () => 'earth_x40_y26';

test('to the globe and back: the same place, view and zoom', () => {
  const back = returnUrl(queryOf(globeUrl({ ...HERE, iso: { dist: 1234.4 } })), baked);
  assert.equal(back, '/index.html?world=earth_x40_y26&at=51.6613,5.3621&view=iso&dist=1234');
  assert.deepEqual(isoFrom(queryOf(back)), { dist: 1234 });
});

test('on foot there is no isometric view to come back to', () => {
  const back = returnUrl(queryOf(globeUrl(HERE)), baked);
  assert.equal(back, '/index.html?world=earth_x40_y26&at=51.6613,5.3621');
  assert.equal(isoFrom(queryOf(back)), null);
});

test('open sea has no tile to open: the one the explorer had open is', () => {
  assert.match(returnUrl(queryOf(globeUrl(HERE)), () => null), /world=earth_x41_y26&at=51\.6613,5\.3621$/);
  assert.match(returnUrl(queryOf(globeUrl({ ...HERE, home: 'earth_n_x09_y27' })), () => null), /world=earth_n_x09_y27&/);
});

test('no way back without a place, or with a tile that is not one', () => {
  for (const q of ['', '?earth=1', '?earth=', '?earth=a,b']) assert.equal(returnUrl(q, baked), null, q);
  assert.equal(returnUrl('?earth=1,2', () => null), null);
  assert.equal(returnUrl('?earth=1,2&home=//evil.example', () => null), null);
});

test('the zoom an address names is held to what the wheel allows', () => {
  assert.deepEqual(isoFrom('?view=iso'), { dist: null });
  assert.deepEqual(isoFrom('?view=iso&dist=x'), { dist: null });
  assert.deepEqual(isoFrom('?view=iso&dist=1'), { dist: 160 });
  assert.deepEqual(isoFrom('?view=iso&dist=99999'), { dist: 7400 });
});
