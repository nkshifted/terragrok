import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWorldProps } from '../src/props.js';
import { landMetresPerUnit } from '../src/zones.js';

// A flat, warm, wet tile; `landCols` of its columns are land at `landH` world units, the rest sea.
function tile({ landCols = 64, landH = 20, earth = null } = {}) {
  const n = 64;
  const heights = new Float32Array(n * n);
  const masks = new Uint8Array(n * n * 4);
  const climate = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      heights[i] = x < landCols ? landH : -5;
      masks[i * 4 + 3] = 230; // moisture
      climate[i * 4] = Math.round(((24 + 16) / 48) * 255); // 24 C in [-16, 32]
      climate[i * 4 + 1] = 255; // 1800 mm
    }
  const meta = { size: n, worldSpan: 4800, maxElev: 100, hasClimate: true, climateSize: n, tempRange: [-16, 32], precipRange: [0, 1800], ...(earth ? { earth } : {}) };
  return { meta, heights, masks, climate };
}

function treeCount(group) {
  let pines = 0, broad = 0;
  group.traverse((o) => {
    if (!o.isInstancedMesh) return;
    if (o.geometry.type === 'ConeGeometry') pines = o.count;
    if (o.geometry.type === 'IcosahedronGeometry') broad = o.count;
  });
  return pines + broad;
}

test('a tile with a quarter of its land suited to trees gets about a quarter of the trees', () => {
  const full = treeCount(buildWorldProps(tile(), 1));
  const quarter = treeCount(buildWorldProps(tile({ landCols: 16 }), 1));
  assert.ok(full > 5000, `a lush tile is wooded (${full})`);
  const ratio = quarter / full;
  assert.ok(ratio > 0.18 && ratio < 0.32, `trees follow the land, not a fixed count (ratio ${ratio.toFixed(2)})`);
});

test('the shore line is real metres: low Earth land grows trees, a beach does not', () => {
  const earth = { vScale: 0.03 };
  // 1 world unit on the map is 33 m: lowland, well above a beach
  assert.ok(treeCount(buildWorldProps(tile({ landH: 1, earth }), 1)) > 5000);
  // 0.1 world unit is 3.3 m: a beach
  assert.equal(treeCount(buildWorldProps(tile({ landH: 0.1, earth }), 1)), 0);
  // A generated world is drawn 1:1: 3 m is a beach there too
  assert.equal(treeCount(buildWorldProps(tile({ landH: 3 }), 1)), 0);
});

test('landMetresPerUnit reads a close-up, an Earth tile and a generated world', () => {
  assert.equal(landMetresPerUnit({ closeup: { realMetresPerUnit: 6.25 } }), 6.25);
  assert.ok(Math.abs(landMetresPerUnit({ earth: { vScale: 0.03 } }) - 33.333333) < 1e-5);
  assert.equal(landMetresPerUnit({}), 1);
  assert.equal(landMetresPerUnit(null), 1);
});
