import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ICE_GLSL, iceCoverFromAlpha } from '../src/iceShading.js';

test('the climate alpha decodes to an ice fraction, or null when BedMachine does not cover the point', () => {
  assert.equal(iceCoverFromAlpha(255), null);
  assert.equal(iceCoverFromAlpha(254.6), null);
  assert.equal(iceCoverFromAlpha(254), 0);
  assert.equal(iceCoverFromAlpha(127), 0.5);
  assert.equal(iceCoverFromAlpha(0), 1);
});

test('the GLSL decoder is present', () => {
  assert.match(ICE_GLSL, /float iceCoverFromAlpha\(float a01\)/);
});

/** The chosen functions of the GLSL as JavaScript: they use only floats, ifs and returns. */
function fromGlsl(...names) {
  const bodies = names.map((name) => {
    const [, args, body] = ICE_GLSL.match(new RegExp(`\\nfloat ${name}\\(([^)]*)\\) \\{\\n([\\s\\S]*?)\\n\\}`));
    return `function ${name}(${args.replaceAll('float ', '')}) {\n${body.replaceAll('float ', 'let ')}\n}`;
  });
  return new Function(`
    const { max, min } = Math;
    const clamp = (x, lo, hi) => min(hi, max(lo, x));
    const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
    ${bodies.join('\n')}
    return { ${names.join(', ')} };`)();
}
const glsl = fromGlsl(
  'iceCoverFromAlpha', 'iceShareOfCode', 'iceShareAt', 'isInventory', 'earthIceMask', 'earthBareGround', 'coldGroundSnow',
);
const NOT_COVERED = 1; // the climate's alpha, 0..1, where BedMachine has nothing
const code = (c) => c / 255; // as the texture gives it

test('GLSL: a code is a share of ice, or -1 where the tile is not mapped', () => {
  assert.equal(glsl.iceShareOfCode(0), -1);
  assert.equal(glsl.iceShareOfCode(code(0.4)), -1);
  assert.equal(glsl.iceShareOfCode(code(0.6)), 0, 'between a tile without a map and one with: no ice, not less than none');
  assert.equal(glsl.iceShareOfCode(code(1)), 0);
  assert.ok(Math.abs(glsl.iceShareOfCode(code(128)) - 0.5) < 1e-9);
  assert.equal(glsl.iceShareOfCode(1), 1);
});

test('GLSL: the inventory answers where a tile is mapped and BedMachine has nothing', () => {
  assert.equal(glsl.isInventory(NOT_COVERED, code(1)), 1);
  assert.equal(glsl.isInventory(NOT_COVERED, 1), 1);
  assert.equal(glsl.isInventory(NOT_COVERED, 0), 0);
  assert.equal(glsl.isInventory(code(254), 1), 0, 'covered, and bare');
  assert.equal(glsl.isInventory(0, 1), 0);
});

test('GLSL: BedMachine and the guess by summer warmth do not change with a map', () => {
  for (const wobble of [-1, 0, 1]) {
    for (const alpha of [0, 100, 127, 160, 254]) {
      const old = glsl.earthIceMask(code(alpha), 0, 10, wobble);
      for (const c of [1, 128, 255]) assert.equal(glsl.earthIceMask(code(alpha), code(c), 10, wobble), old);
      assert.equal(glsl.coldGroundSnow(code(alpha), 1, -20, wobble, old), 0);
    }
    assert.equal(glsl.coldGroundSnow(NOT_COVERED, 0, -20, wobble, 1), 0);
  }
  assert.equal(glsl.earthIceMask(NOT_COVERED, 0, 3, 0), 1, 'no map: cold is ice');
  assert.equal(glsl.earthIceMask(NOT_COVERED, 0, 5, 0), 0);
});

test('GLSL: on mapped ground ice is where the map has it, and other cold ground is snow', () => {
  assert.equal(glsl.earthIceMask(NOT_COVERED, 1, 15, 0), 1, 'however warm the valley');
  assert.equal(glsl.earthIceMask(NOT_COVERED, code(1), -20, 0), 0, 'however cold the summit');
  assert.equal(glsl.coldGroundSnow(NOT_COVERED, code(1), -20, 0, 0), 1);
  assert.equal(glsl.coldGroundSnow(NOT_COVERED, code(1), 10, 0, 0), 0);
  assert.equal(glsl.coldGroundSnow(NOT_COVERED, 1, -20, 0, 1), 0, 'the ice is not under snow');
  assert.equal(glsl.earthBareGround(NOT_COVERED, 0), 0, '"no ice here" is not bare rock');
  // The wobble is at most about 1: it must not open a gap in a tongue that fills its cells
  for (const wobble of [-1, 1]) assert.ok(glsl.earthIceMask(NOT_COVERED, code(180), 10, wobble) > 0.9);
});

test('GLSL: the ice sheets keep their widths, and mapped glaciers have their own', () => {
  const body = (name) => ICE_GLSL.match(new RegExp(`\\nfloat ${name}\\([\\s\\S]*?\\n\\}`))[0];
  assert.match(body('earthIceMask'), /smoothstep\(0\.38, 0\.62, cover \+ wobble \* 0\.22\)/);
  assert.match(body('earthIceMask'), /smoothstep\(0\.38, 0\.62, share \+ wobble \* 0\.05\)/);
  const moraine = body('moraineAmount');
  for (const distance of ['14.0', '28.0', '6.0', '12.0']) assert.ok(moraine.includes(distance), distance);
  assert.match(moraine, /texture2D\(iceLayer,/);
});
