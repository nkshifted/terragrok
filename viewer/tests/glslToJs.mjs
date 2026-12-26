// Runs GLSL as JavaScript, so that a test can check values and not only text: floats, vectors, ifs
// and returns.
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

// The same for functions that use vectors, which JavaScript has no operators for: the expressions
// are parsed, and + - * / become calls. A vector is an array. Enough of GLSL for iceSurfaceColor():
// no loops, matrices or writes to a part of a vector. What a function has as `inout` it gives back.
const each = (f) => (...args) => {
  const wide = args.find(Array.isArray);
  return wide ? wide.map((_, i) => f(...args.map((a) => (Array.isArray(a) ? a[i] : a)))) : f(...args);
};
const flat = (n) => (...args) => (args.length === 1 && !Array.isArray(args[0]) ? Array(n).fill(args[0]) : args.flat());
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const partAt = (c) => 'xyzwrgba'.indexOf(c) % 4;
const VECTOR_BUILT_IN = {
  '+': each((a, b) => a + b),
  '-': each((a, b) => a - b),
  '*': each((a, b) => a * b),
  '/': each((a, b) => a / b),
  vec2: flat(2),
  vec3: flat(3),
  vec4: flat(4),
  ivec2: (...args) => flat(2)(...args).map(Math.trunc),
  int: Math.trunc,
  step: each((edge, x) => (x < edge ? 0 : 1)),
  part: (v, names) => (names.length === 1 ? v[partAt(names)] : [...names].map((c) => v[partAt(c)])),
  mix: each((a, b, t) => a * (1 - t) + b * t),
  smoothstep: each(smoothstep),
  clamp: each((x, lo, hi) => Math.min(hi, Math.max(lo, x))),
  max: each(Math.max),
  min: each(Math.min),
  abs: each(Math.abs),
  floor: each(Math.floor),
  fract: each((x) => x - Math.floor(x)),
  sin: each(Math.sin),
  sqrt: each(Math.sqrt),
  length: (v) => Math.hypot(...v),
  dot: (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0),
  normalize: (v) => v.map((x) => x / Math.hypot(...v)),
};
const BINDS = { '?': 1, '||': 2, '&&': 3, '==': 4, '!=': 4, '<': 5, '>': 5, '<=': 5, '>=': 5, '+': 6, '-': 6, '*': 7, '/': 7 };

const TYPE = 'float|vec2|vec3|vec4|int|ivec2|bool';

/** GLSL statements as JavaScript that calls `gl` for every operator and function. `inouts` holds the
 *  places of such arguments, by function. */
function vectorJs(glsl, inouts) {
  const tokens = glsl.replace(/\/\/.*/g, '').match(/\d*\.\d+|\d+\.?|\w+|[-+*/]=|[<>=!]=|&&|\|\||\S/g);
  let at = 0;
  const take = (wanted) => {
    const token = tokens[at++];
    if (wanted && token !== wanted) throw new Error(`GLSL: ${wanted} expected, not ${token}`);
    return token;
  };
  const operand = () => {
    const token = take();
    let js = token;
    if (token === '-') return `gl['-'](0, ${expression(7)})`;
    if (token === '(') {
      js = `(${expression(0)})`;
      take(')');
    } else if (tokens[at] === '(') {
      const args = [];
      for (take('('); tokens[at] !== ')'; ) {
        args.push(expression(0));
        if (tokens[at] === ',') take();
      }
      take(')');
      js = `gl.${token}(${args.join(', ')})`;
    }
    while (tokens[at] === '.') {
      take('.');
      js = `gl.part(${js}, '${take()}')`;
    }
    return js;
  };
  const expression = (least) => {
    let js = operand();
    while (BINDS[tokens[at]] > least) {
      const op = take();
      if (op === '?') {
        const yes = expression(0);
        take(':');
        js = `(${js} ? ${yes} : ${expression(0)})`;
      } else {
        const right = expression(BINDS[op]);
        js = '+-*/'.includes(op) ? `gl['${op}'](${js}, ${right})` : `(${js} ${op} ${right})`;
      }
    }
    return js;
  };
  const statement = () => {
    if (tokens[at] === '{') {
      let js = '';
      for (take('{'); tokens[at] !== '}'; ) js += statement();
      take('}');
      return `{ ${js} }\n`;
    }
    if (tokens[at] === 'if') {
      take('if');
      const js = `if ${operand()} ${statement()}`;
      if (tokens[at] !== 'else') return js;
      take('else');
      return `${js} else ${statement()}`;
    }
    let js;
    if (tokens[at] === 'return') js = `return ${(take(), expression(0))}`;
    else {
      const declared = new RegExp(`^(${TYPE})$`).test(tokens[at]) && take() ? 'let ' : '';
      if (!declared && tokens[at + 1] === '(') {
        const name = tokens[at];
        const args = [];
        for (take(), take('('); tokens[at] !== ')'; ) {
          args.push(expression(0));
          if (tokens[at] === ',') take();
        }
        take(')');
        take(';');
        return `[${inouts[name].map((i) => args[i]).join(', ')}] = gl.${name}(${args.join(', ')});\n`;
      }
      const name = take();
      const op = take()[0];
      js = `${declared}${name} = ${op === '=' ? expression(0) : `gl['${op}'](${name}, ${expression(0)})`}`;
    }
    take(';');
    return `${js};\n`;
  };
  let js = '';
  while (at < tokens.length) js += statement();
  return js;
}

/** Functions of a piece of GLSL, by name; `given` holds what they call or read that is not in it. */
export function vectorFunctions(source, names, given = {}) {
  const gl = { ...VECTOR_BUILT_IN, ...given };
  const consts = [...source.matchAll(/^const float (\w+) = ([\d.]+);/gm)].map(([, name, value]) => `const ${name} = ${value};`).join(' ');
  const uniforms = Object.keys(given).filter((name) => typeof given[name] !== 'function');
  const inouts = {};
  for (const name of names) {
    const [, args, body] = source.match(new RegExp(`\\n(?:void|${TYPE}) ${name}\\(([^)]*)\\) \\{\\n([\\s\\S]*?)\\n\\}`));
    const params = args.replace(new RegExp(`\\b(inout |${TYPE.replaceAll('|', ' |')} )`, 'g'), '');
    inouts[name] = args.split(',').flatMap((arg, i) => (/\binout /.test(arg) ? [i] : []));
    const back = inouts[name].map((i) => params.split(',')[i].trim());
    const end = back.length ? `return [${back.join(', ')}];` : '';
    gl[name] = new Function('gl', `${consts} const { ${uniforms.join(', ')} } = gl; return (${params}) => {\n${vectorJs(body, inouts)}${end}\n};`)(gl);
  }
  return gl;
}
