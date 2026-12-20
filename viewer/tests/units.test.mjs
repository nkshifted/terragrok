import test from 'node:test';
import assert from 'node:assert/strict';
import { formatElevation, formatTemperature, loadChoice, saveChoice } from '../src/units.js';

test('elevation reads in whole metres or whole feet, with thousands separators', () => {
  assert.equal(formatElevation(1904.4, 'metric'), '1,904 m');
  assert.equal(formatElevation(1904.4, 'imperial'), '6,248 ft');
  assert.equal(formatElevation(8848.86, 'imperial'), '29,032 ft');
  assert.equal(formatElevation(-173, 'metric'), '-173 m');
  assert.equal(formatElevation(-173, 'imperial'), '-568 ft');
  assert.equal(formatElevation(0, 'imperial'), '0 ft');
});

test('temperature reads in whole degrees Celsius or Fahrenheit', () => {
  assert.equal(formatTemperature(13.4, 'C'), '13°C');
  assert.equal(formatTemperature(13.4, 'F'), '56°F');
  assert.equal(formatTemperature(-40, 'F'), '-40°F');
  assert.equal(formatTemperature(100, 'F'), '212°F');
  assert.equal(formatTemperature(-0.2, 'C'), '0°C');
});

test('a choice is remembered, and an unknown or unreadable one falls back to the default', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(loadChoice('terragrok.tempUnits', ['C', 'F'], storage), 'C');
  saveChoice('terragrok.tempUnits', 'F', storage);
  assert.equal(loadChoice('terragrok.tempUnits', ['C', 'F'], storage), 'F');
  store.set('terragrok.tempUnits', 'K');
  assert.equal(loadChoice('terragrok.tempUnits', ['C', 'F'], storage), 'C');
  const broken = {
    getItem: () => {
      throw new Error('no storage');
    },
    setItem: () => {
      throw new Error('no storage');
    },
  };
  assert.equal(loadChoice('terragrok.tempUnits', ['C', 'F'], broken), 'C');
  saveChoice('terragrok.tempUnits', 'F', broken); // does not throw
});
