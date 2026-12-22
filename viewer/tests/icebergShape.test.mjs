import assert from 'node:assert/strict';
import test from 'node:test';
import { BERG_KINDS } from '../src/icebergs.js';
import { buildBergShape } from '../src/icebergShape.js';

const kinds = BERG_KINDS.map((name, kind) => ({ name, shape: buildBergShape(kind) }));
const points = ({ position }) => Array.from({ length: position.length / 3 }, (_, i) => position.subarray(i * 3, i * 3 + 3));

test('a berg is 1 high and 1 wide each way over the water, and goes on below it', () => {
  for (const { name, shape } of kinds) {
    const all = points(shape);
    assert.ok(all.flatMap((p) => [...p]).every(Number.isFinite), name);
    const over = all.filter(([, y]) => y > -0.1);
    assert.ok(Math.abs(Math.max(...all.map(([, y]) => y)) - 1) < 1e-6, `${name}: height`);
    assert.ok(Math.abs(Math.max(...over.map(([x, , z]) => Math.hypot(x, z))) - 1) < 1e-6, `${name}: width`);
    assert.ok(Math.min(...all.map(([, y]) => y)) < -0.6, `${name}: depth`);
  }
});

test('its faces look outwards', () => {
  for (const { name, shape } of kinds) {
    let volume = 0;
    const all = points(shape);
    for (let t = 0; t < shape.index.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => all[shape.index[t + k]]);
      volume += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    assert.ok(volume / 6 > 0.5, `${name}: volume ${volume / 6}`);
  }
});

test('the kinds differ as their names say', () => {
  /** Share of the ground a berg covers over which it is at least 0.8 high. */
  const top = ({ shape }) => {
    const high = points(shape).filter(([, y]) => y > 0.8);
    return high.length ? Math.max(...high.map(([x, , z]) => Math.hypot(x, z))) : 0;
  };
  const [tabular, , , pinnacle] = kinds.map(top);
  assert.ok(tabular > 0.6, `a table's top reaches ${tabular} out`);
  assert.ok(pinnacle < 0.4, `a pinnacle's ${pinnacle}`);
});

test('the glow starts under the ice and fades out beyond it', () => {
  for (const { name, shape } of kinds) {
    const all = points(shape.glow);
    const rim = all.filter(([, out]) => out === 1);
    const edge = all.slice(1).filter(([, out]) => out === 0);
    assert.equal(rim.length, edge.length, name);
    rim.forEach(([x, , z], i) => {
      const [ex, , ez] = edge[i];
      assert.ok(Math.hypot(ex, ez) > 0.3 && Math.hypot(ex, ez) <= 1.06, `${name}: edge at ${Math.hypot(ex, ez)}`);
      assert.ok(Math.hypot(x, z) > Math.hypot(ex, ez) + 0.25 && Math.hypot(x, z) < 1.45, `${name}: rim at ${Math.hypot(x, z)}`);
    });
  }
});
