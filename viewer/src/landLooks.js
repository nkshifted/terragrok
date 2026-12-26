// What grows on the land: the table of looks, and a tile's looks by its natural regions
// (regionLooks.js) or, without them, by its climate (climateLooks.js). See
// docs/superpowers/specs/2026-12-23-land-looks-design.md. A tile's look layer is {data, n}, as the
// ice's is (iceLayer.js): n x n codes, rows from the north, or n = 1 where one holds for the whole
// tile. Pure: no three.js, no DOM.
import { closeupLatLon, EARTH_WORLD_SPAN } from './earthGrid.js';
import { frameOf } from './earthFrame.js';
import { LOOK, lookByClimate } from './climateLooks.js';
import { lookOfRegion } from './regionLooks.js';
import { LOW_SHORE_M } from './treeRules.js';

export { LOOK, lookByClimate };

export const LOOK_N = 256;

// trees and plants are [kind, share]. keep is the chance that a try grows a tree. ground is a
// two-colour mottle and own how far it replaces the ground's colour. grass is [base, tip]. shoreM, for
// canGrow(), is only there where the land has no beach: what grows, and the look's ground, go down to the water.
// tide, only there where trees stand in the water too, has them by place (tideKind): on the bank, near it in the
// water and further off; trees are then those inland.
/** By code. */
export const LOOKS = [
  null,
  {
    name: 'Rainforest',
    dense: true,
    trees: [['jungleTall', 0.6], ['broadleaf', 0.15], ['palm', 0.25]],
    keep: 0.95,
    plants: [['bigLeaf', 1]],
    ground: ['#1d3a17', '#2b4d1c'],
    own: 0.95,
    grass: ['#1b3b16', '#3c6b28'],
    grassHeight: 0.9,
    grassShare: 0.25,
  },
  {
    name: 'Savanna',
    dense: false,
    trees: [['acacia', 0.85], ['scrub', 0.15]],
    keep: 0.1,
    plants: [['scrub', 1]],
    ground: ['#a8803f', '#a3623a'],
    own: 0.85,
    grass: ['#a07a32', '#dcb95c'],
    grassHeight: 2.4,
    grassShare: 1,
  },
  {
    name: 'Desert',
    dense: false,
    trees: [['scrub', 1]],
    treesAmericas: [['cactus', 0.6], ['scrub', 0.4]],
    keep: 0.015,
    plants: [['scrub', 1]],
    ground: ['#ddb775', '#c99657'], // not used: the desert keeps today's sand
    own: 0,
    grass: ['#a89058', '#cdb878'],
    grassHeight: 0.7,
    grassShare: 0.02,
  },
  {
    name: 'Cold Desert',
    dense: false,
    trees: [['scrub', 1]],
    keep: 0.02,
    plants: [['scrub', 0.5], ['stone', 0.5]],
    ground: ['#a4906c', '#bba986'],
    own: 0.95,
    grass: ['#8f8767', '#b9ae88'],
    grassHeight: 0.6,
    grassShare: 0.06,
  },
  {
    name: 'Grassland',
    dense: false,
    trees: [['broadleaf', 1]],
    keep: 0.006,
    plants: [],
    ground: ['#8c9a4a', '#b3a65a'],
    own: 0.9,
    grass: ['#7d8f40', '#d2c878'],
    grassHeight: 2.0,
    grassShare: 1,
  },
  {
    name: 'Mediterranean Woodland',
    dense: false,
    trees: [['olive', 0.7], ['cypress', 0.3]],
    keep: 0.35,
    plants: [['scrub', 1]],
    ground: ['#a39a58', '#8c8a4a'],
    own: 0.85,
    grass: ['#8d8a48', '#cfc27a'],
    grassHeight: 0.8,
    grassShare: 0.6,
  },
  {
    name: 'Broadleaf Forest',
    dense: true,
    trees: [['broadleaf', 0.8], ['pine', 0.2]],
    keep: 0.85,
    plants: [['fern', 1]],
    ground: ['#3f6b2b', '#55813a'],
    own: 0.7,
    grass: ['#3a6a2a', '#7fb84c'],
    grassHeight: 1,
    grassShare: 0.8,
  },
  {
    name: 'Conifer Forest',
    dense: true,
    trees: [['spruce', 0.85], ['birch', 0.15]],
    keep: 0.85,
    plants: [['fern', 0.5], ['shrub', 0.5]],
    ground: ['#3c4d2b', '#596339'],
    own: 0.9,
    grass: ['#40522e', '#7f8a4e'],
    grassHeight: 0.6,
    grassShare: 0.35,
  },
  {
    name: 'Coastal Rainforest',
    dense: true,
    trees: [['fir', 0.7], ['spruce', 0.3]],
    keep: 0.85,
    plants: [['fern', 1]],
    ground: ['#26421f', '#3a5a26'],
    own: 0.95,
    grass: ['#274a20', '#5c8a38'],
    grassHeight: 0.8,
    grassShare: 0.4,
  },
  {
    name: 'Tundra',
    dense: false,
    trees: [],
    keep: 0,
    plants: [['shrub', 0.6], ['stone', 0.4]],
    ground: ['#7d5a38', '#6f7046'],
    own: 0.95,
    grass: ['#6b6a40', '#a58d52'],
    grassHeight: 0.5,
    grassShare: 0.5,
  },
  {
    name: 'Alpine',
    dense: false,
    trees: [],
    keep: 0,
    plants: [['shrub', 0.4], ['stone', 0.6]],
    ground: ['#838045', '#958a66'],
    own: 0.85,
    grass: ['#6f7547', '#a5a268'],
    grassHeight: 0.5,
    grassShare: 0.5,
  },
  {
    name: 'Wetland',
    dense: false,
    trees: [['broadleaf', 1]],
    keep: 0.03,
    shoreM: LOW_SHORE_M,
    plants: [['reed', 1]],
    ground: ['#2c3520', '#434a29'],
    own: 0.95,
    grass: ['#3f5f27', '#8faa4c'],
    grassHeight: 2.2,
    grassShare: 1,
  },
  {
    name: 'Mangrove',
    dense: true,
    trees: [['mangroveTall', 1]],
    tide: {
      bank: [['mangroveTall', 0.35], ['mangrove', 0.35], ['nipa', 0.3]],
      near: [['mangrove', 0.7], ['nipa', 0.3]],
      off: [['mangrove', 1]],
    },
    keep: 0.9,
    shoreM: LOW_SHORE_M,
    plants: [['rootPegs', 1]], // in bare mud
    ground: ['#2f2a1e', '#3c4227'],
    own: 0.95,
    grass: ['#2f4a22', '#5c7a35'],
    grassHeight: 0.6,
    grassShare: 0.05,
  },
  {
    name: 'Redwood Forest',
    dense: true,
    trees: [['giant', 0.55], ['spruce', 0.45]],
    keep: 0.85,
    plants: [['fern', 1]],
    ground: ['#26421f', '#3a5a26'],
    own: 0.95,
    grass: ['#274a20', '#5c8a38'],
    grassHeight: 0.8,
    grassShare: 0.4,
  },
  {
    name: 'Eucalypt Forest',
    dense: true,
    trees: [['eucalyptus', 1]],
    keep: 0.7,
    plants: [['fern', 0.6], ['shrub', 0.4]],
    ground: ['#5a5f38', '#6f6a42'],
    own: 0.85,
    grass: ['#59683a', '#a3a566'],
    grassHeight: 0.8,
    grassShare: 0.5,
  },
  {
    name: 'Eucalypt Woodland',
    dense: false,
    trees: [['eucalyptus', 0.9], ['scrub', 0.1]],
    keep: 0.16,
    plants: [['scrub', 1]],
    ground: ['#a5693f', '#a98450'],
    own: 0.85,
    grass: ['#97803e', '#d9c07a'],
    grassHeight: 1.4,
    grassShare: 0.8,
  },
  {
    name: 'Baobab Savanna',
    dense: false,
    trees: [['baobab', 0.12], ['acacia', 0.78], ['scrub', 0.1]],
    keep: 0.1,
    plants: [['scrub', 1]],
    ground: ['#a5773d', '#a85f38'],
    own: 0.85,
    grass: ['#9c7a34', '#d8b75e'],
    grassHeight: 1.8,
    grassShare: 0.9,
  },
  {
    name: 'Baobab Savanna',
    dense: false,
    trees: [['baobab', 0.45], ['acacia', 0.45], ['scrub', 0.1]],
    keep: 0.1,
    plants: [['scrub', 1]],
    ground: ['#a5773d', '#a85f38'],
    own: 0.85,
    grass: ['#9c7a34', '#d8b75e'],
    grassHeight: 1.8,
    grassShare: 0.9,
  },
  {
    name: 'Pine Savanna',
    dense: false,
    trees: [['longleaf', 1]],
    keep: 0.22,
    plants: [['fern', 0.5], ['scrub', 0.5]],
    ground: ['#7d8245', '#94894f'],
    own: 0.85,
    grass: ['#6f8f3c', '#c5c46c'],
    grassHeight: 1.5,
    grassShare: 1,
  },
  {
    name: 'Mountain Pine Forest',
    dense: true,
    trees: [['longleaf', 0.7], ['broadleaf', 0.3]],
    keep: 0.6,
    plants: [['shrub', 0.5], ['fern', 0.5]],
    ground: ['#6b6a3f', '#7f7448'],
    own: 0.85,
    grass: ['#66763a', '#b0a860'],
    grassHeight: 0.8,
    grassShare: 0.6,
  },
  {
    name: 'Cloud Forest',
    dense: true,
    trees: [['cloudTree', 0.75], ['treeFern', 0.25]],
    keep: 0.95,
    plants: [['fern', 0.7], ['bigLeaf', 0.3]],
    ground: ['#273f22', '#3b5230'],
    own: 0.95,
    grass: ['#2c4d26', '#648a42'],
    grassHeight: 0.8,
    grassShare: 0.4,
  },
  {
    name: 'Monsoon Forest',
    dense: true,
    trees: [['teak', 0.9], ['palm', 0.1]],
    keep: 0.7,
    plants: [['bamboo', 0.6], ['scrub', 0.4]],
    ground: ['#8a6f3f', '#9a8049'],
    own: 0.85,
    grass: ['#8a7a3a', '#c9b468'],
    grassHeight: 0.9,
    grassShare: 0.6,
  },
];

/** The columns of the shaders' table: more than there are codes. */
export const PALETTE_CODES = 32;
const PALETTE_ROWS = 4;

/**
 * The table for the shaders: RGBA floats, a column for each of PALETTE_CODES codes and 4 rows: ground 1 and own;
 * ground 2 and 1 for desert, -1 for a look with a low shore (shoreM), else 0; the grass's base and its
 * height; its tip and its share. Colours are the hex channels / 255, as the shaders use them: not
 * converted to linear.
 */
export function lookPaletteData() {
  const data = new Float32Array(PALETTE_CODES * PALETTE_ROWS * 4);
  const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  LOOKS.forEach((look, code) => {
    if (!look) return;
    const rows = [
      [look.ground[0], look.own],
      [look.ground[1], code === LOOK.DESERT ? 1 : look.shoreM === undefined ? 0 : -1],
      [look.grass[0], look.grassHeight],
      [look.grass[1], look.grassShare],
    ];
    rows.forEach(([hex, number], row) => data.set([...channels(hex), number], (row * PALETTE_CODES + code) * 4));
  });
  return data;
}

/** The season strength to use for a whole world, or null: read it from the climate raster. */
export function seasonOf(meta) {
  return meta.climateVersion >= 2 ? null : 0.4;
}

// Latitude's size at z of the tile; a world that is not of the Earth is at 40
function absLatAt(meta) {
  const frame = frameOf(meta);
  if (frame) return (z) => Math.abs(frame.toLatLon(0, z).lat);
  const c = meta.closeup;
  if (!c) return () => 40;
  const place = { lat: c.latDeg, lon: c.lonDeg, km: c.km };
  return (z) => Math.abs(closeupLatLon(place, 0, z).lat);
}

/** A layer with one code for the whole tile. */
export function oneCellLook(code) {
  return { data: Uint8Array.of(code), n: 1 };
}

/**
 * A tile's look layer, from its regions and its climate.
 * @param {object} meta  the tile's JSON
 * @param {Uint8Array | null} climate  its climate raster: RGBA, temperature, rain, season
 * @param {{codes: Uint16Array | number, biomes: number[]} | null} regions  the region of each of its
 *        LOOK_N x LOOK_N cells, rows from the north, or the one region of them all; and each
 *        region's biome. Null: the climate alone chooses.
 */
export function tileLook(meta, climate, regions = null) {
  if (!climate) return oneCellLook(0);
  const size = meta.climateSize || meta.size;
  const [t0, t1] = meta.tempRange || [-12.0, 28.0];
  const [p0, p1] = meta.precipRange || [0.0, 1200.0];
  const season = seasonOf(meta);
  const latAt = absLatAt(meta);
  const codes = regions?.codes ?? 0;
  const oneCode = typeof codes === 'number';
  const n = LOOK_N;
  // The climate's pixel nearest the middle of cell i
  const pixel = (i) => Math.round(((i + 0.5) / n) * (size - 1));
  const columns = Int32Array.from({ length: n }, (_, c) => pixel(c) * 4);
  const data = new Uint8Array(n * n);
  const here = { tempC: 0, rainMm: 0, season: 0, absLat: 0 }; // one for all the cells
  for (let r = 0; r < n; r++) {
    here.absLat = latAt(((r + 0.5) / n - 0.5) * EARTH_WORLD_SPAN);
    const row = pixel(r) * size * 4;
    for (let c = 0; c < n; c++) {
      const at = row + columns[c];
      here.tempC = t0 + (climate[at] / 255) * (t1 - t0);
      here.rainMm = p0 + (climate[at + 1] / 255) * (p1 - p0);
      here.season = season ?? climate[at + 2] / 255;
      const code = oneCode ? codes : codes[r * n + c];
      data[r * n + c] = lookOfRegion(code, regions?.biomes[code], here);
    }
  }
  return { data, n };
}

/** The code of the cell at (u, v), 0..1 across a tile from its west edge and its north edge. */
export function lookCodeAt({ data, n }, u, v) {
  return data[Math.min(n - 1, Math.floor(v * n)) * n + Math.min(n - 1, Math.floor(u * n))];
}

// The shaders' noise (grass.js), step by step in 32-bit floats as the graphics card does it: the
// hash turns a difference in the last bit into another number
const f = Math.fround;
const HASH_X = f(127.1);
const HASH_Y = f(311.7);
const HASH_ADD = f(34.53);
const fract = (x) => f(x - Math.floor(x));
const mix = (a, b, t) => f(f(a * f(1 - t)) + f(b * t));
const fade = (t) => f(f(t * t) * f(3 - f(2 * t)));

function hash21(x, y) {
  const px = fract(f(x * HASH_X));
  const py = fract(f(y * HASH_Y));
  const d = f(f(px * f(px + HASH_ADD)) + f(py * f(py + HASH_ADD)));
  return fract(f(f(px + d) * f(py + d)));
}

export function vnoise(x, y) {
  const px = f(x);
  const py = f(y);
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const ux = fade(fract(px));
  const uy = fade(fract(py));
  return mix(mix(hash21(ix, iy), hash21(ix + 1, iy), ux), mix(hash21(ix, iy + 1), hash21(ix + 1, iy + 1), ux), uy);
}

export function fbm3(x, y) {
  let px = f(x);
  let py = f(y);
  let v = 0;
  let a = 0.5;
  for (let i = 0; i < 3; i++) {
    v = f(v + f(a * vnoise(px, py)));
    // mat2(0.8, 0.6, -0.6, 0.8) * p * 2.04
    const qx = f(f(f(0.8) * px) + f(f(-0.6) * py));
    py = f(f(f(f(0.6) * px) + f(f(0.8) * py)) * f(2.04));
    px = f(qx * f(2.04));
    a *= 0.5;
  }
  return v;
}

// The borders' shift: three cells at most, none within reach of a tile's edge, so that a tile needs
// nothing of its neighbour's
const SHIFT_MAX = 56;
const SHIFT_REACH = 75;

/** How far, in x and z, to move the place whose look is read. The noise is read at the place within
 *  its tile: the same after the home tile moves, and in small numbers for 32-bit floats. */
export function lookShift(x, z, tileSpan) {
  const tx = x / tileSpan + 0.5;
  const tz = z / tileSpan + 0.5;
  const fx = tx - Math.floor(tx);
  const fz = tz - Math.floor(tz);
  const edge = Math.min(fx, 1 - fx, fz, 1 - fz) * tileSpan;
  const x0 = (fx - 0.5) * tileSpan;
  const z0 = (fz - 0.5) * tileSpan;
  const noise = (ox, oz) => 2 * (0.7 * vnoise(x0 * 0.018 + ox, z0 * 0.018 + oz) + 0.3 * vnoise(x0 * 0.09 + ox, z0 * 0.09 + oz)) - 1;
  const dx = noise(11.3, 47.9);
  const dz = noise(83.1, 5.7);
  const reach = (SHIFT_MAX * Math.min(1, edge / SHIFT_REACH)) / Math.max(1, Math.hypot(dx, dz));
  return [dx * reach, dz * reach];
}

const READER_BLOCK = 8; // cells
const MIXED = 255;

/**
 * A quick way to read many places of one tile: gives (x, z), measured from the tile's middle, to the
 * code that counts there, shift included. The noise is only worked out near a border.
 */
export function lookReader(layer, tileSpan) {
  const { data, n } = layer;
  if (n === 1) return () => data[0];
  const across = Math.ceil(n / READER_BLOCK);
  const reach = Math.ceil((SHIFT_MAX * n) / tileSpan);
  // For each block of cells, the one code within a shift's reach of it, or MIXED
  const only = new Uint8Array(across * across);
  for (let b = 0; b < only.length; b++) {
    const r0 = Math.floor(b / across) * READER_BLOCK;
    const c0 = (b % across) * READER_BLOCK;
    const r1 = Math.min(n, r0 + READER_BLOCK + reach);
    const c1 = Math.min(n, c0 + READER_BLOCK + reach);
    let code = data[r0 * n + c0];
    for (let r = Math.max(0, r0 - reach); r < r1 && code !== MIXED; r++) {
      for (let c = Math.max(0, c0 - reach); c < c1; c++) {
        if (data[r * n + c] !== code) {
          code = MIXED;
          break;
        }
      }
    }
    only[b] = code;
  }
  const cell = (w) => Math.max(0, Math.min(n - 1, Math.floor((w / tileSpan + 0.5) * n)));
  return (x, z) => {
    const code = only[((cell(z) / READER_BLOCK) | 0) * across + ((cell(x) / READER_BLOCK) | 0)];
    if (code !== MIXED) return code;
    const [dx, dz] = lookShift(x, z, tileSpan);
    return data[cell(z + dz) * n + cell(x + dx)];
  };
}

/**
 * lookShift() in GLSL, and how to read the look layer's texture. The including shader must already
 * declare `float vnoise(vec2)`, `sampler2D uLook`, and `float uTileSpan` and `uWorldSpan`, the widths of
 * a tile and of what the texture covers. A uv's v runs north, as the texture's rows do.
 */
export const LOOK_GLSL = /* glsl */ `
float lookNoise(vec2 xz, vec2 o) {
  return 2.0 * (0.7 * vnoise(xz * 0.018 + o) + 0.3 * vnoise(xz * 0.09 + o)) - 1.0;
}

vec2 lookShift(vec2 xz, float tileSpan) {
  vec2 t = fract(xz / tileSpan + 0.5);
  vec2 e = min(t, 1.0 - t) * tileSpan;
  vec2 p = (t - 0.5) * tileSpan;
  vec2 d = vec2(lookNoise(p, vec2(11.3, 47.9)), lookNoise(p, vec2(83.1, 5.7)));
  float reach = ${SHIFT_MAX.toFixed(1)} * min(1.0, min(e.x, e.y) / ${SHIFT_REACH.toFixed(1)}) / max(1.0, length(d));
  return d * reach;
}

// The uv whose look counts at uv, which is at world xz
vec2 lookUv(vec2 uv, vec2 xz) {
  vec2 d = lookShift(xz, uTileSpan) / uWorldSpan;
  return uv + vec2(d.x, -d.y);
}

ivec2 lookCell(vec2 uv) {
  ivec2 n = textureSize(uLook, 0);
  return clamp(ivec2(floor(uv * vec2(n))), ivec2(0), n - 1);
}

int lookCodeOf(ivec2 cell) {
  return int(texelFetch(uLook, cell, 0).r * 255.0 + 0.5);
}

// How much of a look with a low shore there is at so many real metres over the sea: it has no beach
float lowShoreShare(float metres) {
  return smoothstep(0.3, 0.8, metres);
}
`;
