// Runs scalar GLSL as JavaScript, so that a test can check values and not only text: floats, ifs
// and returns, no vectors.
import { ICE_GLSL } from '../src/iceShading.js';

const BUILT_IN = `
  const { max, min } = Math;
  const clamp = (x, lo, hi) => min(hi, max(lo, x));
  const mix = (a, b, t) => a * (1 - t) + b * t;
  const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };`;

const toJs = (glsl) => glsl.replaceAll('float ', 'let ');

function functionsOf(names) {
  return names
    .map((name) => {
      const [, args, body] = ICE_GLSL.match(new RegExp(`\\nfloat ${name}\\(([^)]*)\\) \\{\\n([\\s\\S]*?)\\n\\}`));
      return `function ${name}(${args.replaceAll('float ', '')}) {\n${toJs(body)}\n}`;
    })
    .join('\n');
}

/** Functions of ICE_GLSL, by name. */
export function iceFunctions(...names) {
  return new Function(`${BUILT_IN}\n${functionsOf(names)}\nreturn { ${names.join(', ')} };`)();
}

/**
 * A piece of a shader's main() as a function of the variables it reads.
 * @param {string} glsl  the piece
 * @param {string[]} names  the functions of ICE_GLSL that it calls
 * @param {string[]} inputs  what it reads; it may write to them
 * @param {string} output  the variable to give back
 */
export function runnable(glsl, names, inputs, output) {
  return new Function(`{ ${inputs.join(', ')} }`, `${BUILT_IN}\n${functionsOf(names)}\n${toJs(glsl)}\nreturn ${output};`);
}
