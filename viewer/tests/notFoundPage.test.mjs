import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shouldCopy } from '../build/copyPublic.js';

// Cloudflare Pages answers a path it does not have with index.html (200) unless the site has a
// 404.html. Right after a deploy that turned a request for a new /assets/ script into the page's
// HTML, which the browser cached for hours and the page stayed blank (terragrok-ffw). With
// 404.html a missing file is a real 404.
const page = readFileSync(new URL('../public/404.html', import.meta.url), 'utf8');

test('the site has a 404 page, and the build copies it', () => {
  assert.match(page, /<!doctype html>/i);
  assert.ok(shouldCopy('404.html'));
});

test('the 404 page loads no scripts and links back to the site', () => {
  assert.doesNotMatch(page, /<script/i);
  assert.match(page, /href="\/"/);
});
