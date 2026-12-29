import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseAppMode } from '../src/appMode.js';
import { helpContent } from '../src/helpScreen.js';

const mode = (m) => parseAppMode(JSON.stringify({ mode: m }));
const titles = (c) => c.sections.map((s) => s.title);
const text = (c) => JSON.stringify(c);

test('the explorer help covers moving, views, explorers, rides, Earth and the screen in every mode', () => {
  for (const m of ['earth', 'closeups', 'full']) {
    const t = titles(helpContent(mode(m), 'explorer'));
    for (const want of ['Getting around', 'Views', 'Rides', 'Gliding', 'Exploring Earth', 'On screen']) {
      assert.ok(t.includes(want), `${m}: missing ${want}`);
    }
  }
});

test('earth mode shows how to visit and make close-ups (in the browser), but not generated planets', () => {
  const c = helpContent(mode('earth'), 'explorer');
  assert.ok(titles(c).includes('Close-ups'));
  assert.ok(!titles(c).includes('Generated worlds'));
  assert.match(text(c), /Create Close-up/);
  assert.doesNotMatch(text(c), /terrain server|planet generator|synthesi/i);
});

test('closeups mode adds making close-ups but not generated planets', () => {
  const c = helpContent(mode('closeups'), 'explorer');
  assert.match(text(c), /Create Close-up/);
  assert.match(text(c), /terrain server/);
  assert.ok(!titles(c).includes('Generated worlds'));
});

test('full mode adds generated worlds', () => {
  const t = titles(helpContent(mode('full'), 'explorer'));
  assert.ok(t.includes('Close-ups'));
  assert.ok(t.includes('Generated worlds'));
});

test('the landing page help is about picking a place, and the generator only in full', () => {
  const earth = helpContent(mode('earth'), 'landing');
  assert.ok(titles(earth).includes('Picking a place'));
  assert.ok(!titles(earth).includes('Planet generator'));
  assert.ok(titles(helpContent(mode('full'), 'landing')).includes('Planet generator'));
});

test('each section has rows of keys and what they do, and the subtitle names the mode', () => {
  for (const m of ['earth', 'closeups', 'full']) {
    for (const page of ['explorer', 'landing']) {
      const c = helpContent(mode(m), page);
      assert.ok(c.subtitle.length > 0);
      for (const s of c.sections) {
        assert.ok(s.rows.length > 0, `${m}/${page}/${s.title} is empty`);
        for (const row of s.rows) {
          assert.equal(row.length, 2);
          assert.ok(typeof row[0] === 'string' && row[1].length > 0);
        }
      }
    }
  }
  assert.match(helpContent(mode('earth'), 'explorer').subtitle, /Earth/);
});

test('the explorer help explains the minimap, and the landing help does not', () => {
  assert.match(text(helpContent(mode('earth'), 'explorer')), /Minimap/);
  assert.doesNotMatch(text(helpContent(mode('full'), 'landing')), /Minimap/);
});

test('both pages credit every Earth data source in every mode, with a link to each', () => {
  for (const m of ['earth', 'closeups', 'full']) {
    for (const page of ['explorer', 'landing']) {
      const { credits } = helpContent(mode(m), page);
      const all = JSON.stringify(credits);
      for (const want of [
        /GEBCO_2026 Grid/, /Copernicus/, // elevation and sea floor
        /HydroSHEDS version 1 database which is © World Wildlife Fund, Inc\. \(2006-2022\)/, /Lehner/, /Messager/, // water
        /CHELSA/, /Karger/, // climate
        /RESOLVE Ecoregions 2017/, /Dinerstein/, // natural regions
        /BedMachine Greenland/, /BedMachine Antarctica/, /Morlighem/, // ice
        /RGI 7\.0 Consortium/, /10\.5067\/f6jmovy5navz/, // glaciers
        /DLR e\.V\. 2010-2014/, /Airbus Defence and Space GmbH 2014-2018/, // Copernicus DEM
      ]) {
        assert.match(all, want, `${m}/${page}: missing ${want}`);
      }
      assert.doesNotMatch(all, /Terrain Tiles|Tilezen/, `${m}/${page}: names a source no longer used`);
      for (const c of credits) {
        assert.ok(c.what && c.text, `${m}/${page}: a credit lacks a name or text`);
        assert.match(c.url, /^https:\/\//);
      }
    }
  }
});

test('the CC BY credits link the licence and say what was changed', () => {
  const { credits } = helpContent(mode('earth'), 'explorer');
  const by = (what) => credits.find((c) => c.what === what).text;
  for (const what of ['Lakes', 'Natural regions', 'Glaciers']) {
    assert.match(by(what), /CC BY 4\.0, https:\/\/creativecommons\.org\/licenses\/by\/4\.0\//, what);
    assert.match(by(what), /Changed here: /, what);
  }
  assert.match(by('Lakes'), /1 km².*simplified.*thin.*ice shelves.*beds/);
  assert.match(by('Natural regions'), /drawn on a grid.*our coasts.*our own choice of trees and ground/);
  assert.match(by('Glaciers'), /rasterised.*cut to our land and lakes/);
});

test('the credits line, shown while the credits are folded, names every source', () => {
  const { creditsSummary } = helpContent(mode('earth'), 'explorer');
  for (const want of [/Copernicus/, /GEBCO/, /HydroSHEDS © WWF/, /CHELSA/, /RESOLVE Ecoregions/, /BedMachine/, /Randolph Glacier Inventory/, /NOAA\/NSIDC/]) assert.match(creditsSummary, want);
});

test('the sea ice credit cites the record as NSIDC asks, and says what was changed', () => {
  const { text: given, url } = helpContent(mode('earth'), 'explorer').credits.find((c) => c.what === 'Sea ice');
  for (const want of ['Meier, W. N.', 'G02202, Version 6', 'doi:10.7265/b18j-z797', 'Changed here: ']) assert.ok(given.includes(want), want);
  assert.equal(url, 'https://nsidc.org/data/g02202/versions/6');
});

test('on a touch screen the help tells of fingers, and not of keys', () => {
  const c = helpContent(mode('earth'), 'explorer', true);
  assert.equal(titles(c)[0], 'Moving');
  assert.ok(titles(c).includes('The round menu'));
  assert.ok(titles(c).includes('Close-ups'));
  assert.match(text(c), /Add to Home Screen/);
  assert.match(text(c), /Globe/);
  assert.match(text(c), /One hand/);
  assert.match(text(c), /Hold Climb/);
  assert.doesNotMatch(text(c), /get off first/i); // a tap on the map moves a rider too
  assert.match(text(c), /Two thumbs/);
  assert.doesNotMatch(text(c), /W A S D|Scroll|Shift|"N \/|Esc/);
  assert.equal(c.credits.length, helpContent(mode('earth'), 'explorer').credits.length);
});

test('the globe page help tells of fingers on a touch screen, and not of the mouse or keys', () => {
  const c = helpContent(mode('earth'), 'landing', true);
  assert.match(text(c), /Pinch/);
  assert.match(text(c), /Tap/);
  assert.doesNotMatch(text(c), /[Cc]lick|[Ss]croll|Esc|Hide or show/);
  assert.match(text(helpContent(mode('earth'), 'landing')), /scroll/);
});

test('the help leaves out what a game has hidden', () => {
  const help = (page, touch, ...hidden) => text(helpContent(mode('earth'), page, touch, new Set(hidden)).sections);
  const all = ['goTo', 'closeups', 'places', 'landmarks', 'names', 'latLon'];
  for (const [page, touch, part, words] of [
    ['explorer', false, 'goTo', /Go to box/], ['explorer', false, 'closeups', /[Cc]lose-up/], ['explorer', false, 'landmarks', /Teleport/],
    ['explorer', false, 'names', /Names on the Map/], ['explorer', false, 'latLon', /Coordinates/],
    ['explorer', true, 'goTo', /go to others/], ['explorer', true, 'closeups', /[Cc]lose-up/], ['explorer', true, 'landmarks', /landmarks/],
    ['explorer', true, 'names', /names/], ['explorer', true, 'latLon', /Coordinates/],
    ['landing', false, 'places', /Famous spots/], ['landing', false, 'closeups', /[Cc]lose-up|[Pp]ins/],
    ['landing', true, 'places', /Famous spots/], ['landing', true, 'closeups', /[Cc]lose-up|[Pp]in button|pins/],
  ]) {
    const where = `${page} ${touch ? 'touch ' : ''}${part}`;
    assert.match(help(page, touch), words, where);
    assert.doesNotMatch(help(page, touch, part), words, where);
    // Under fingers the way to go to others is a tap on the coordinates
    const needed = touch && part === 'goTo' ? [part, 'latLon'] : [part];
    for (const other of all.filter((p) => !needed.includes(p))) assert.match(help(page, touch, other), words, `${where}, without ${other}`);
  }
  assert.doesNotMatch(help('landing', true, 'places', 'closeups'), /"Places"/);
  for (const touch of [false, true]) assert.match(help('explorer', touch, ...all), /Walk/);
});
