// The volcano cones the globe draws (terragrok-7sz), in plain JavaScript: no three.js.
//
// A synthesized patch gets its cones from experiments/volcano.py (stamp_volcanoes). The globe
// used to show a marker instead, so a volcano looked nothing like the one you would walk on, and
// the land its flanks add over the sea was missing from the globe's coast. This is the same cone
// (profile, uneven outline, gullies, crater, lava cover) as a function of a point's distance
// and bearing from the site, so the globe's shader can draw it: the shader's lines are
// GLOBE_VOLCANO_GLSL and coneAt does the same sum on the CPU for tests and checks.
//
// What is not the same as the patch: the patch measures bearing in its chart's frame and the
// globe at the site's own east and south, which differ by the chart's small rotation away from
// home; and the sea floor a cone stands in is deeper on the globe (CONE_SEA_FLOOR stands in
// for the patch's shallow one).

// The shader reads its volcanoes from a small texture, one column each (coneTextureData), and
// finds the ones near a point through a coarse cube map of indices (coneIndexCube)
export const MAX_VOLCANOES = 32;
export const CONE_ROWS = 11;
export const INDEX_FACE = 64;
// A breached cone's crater reaches this far down the flank that slid away (volcano.py BREACH_REACH)
const BREACH_REACH = 0.8;
// Cones may not rise above this in a patch (viewer metres; MAX_SUMMIT_M in volcano.py), where a
// 46 degree patch is 4800 across
const PATCH_MAX_SUMMIT = 520;
const PATCH_UNITS_PER_RAD = 4800 / ((46 * Math.PI) / 180);
// A patch's sea is shallow near shore; the globe's is not. A cone is built up from no deeper
// than this, so its flanks reach as far over the sea as the patch's do.
export const CONE_SEA_FLOOR = -12;
// Past this many radii a site changes nothing (lava tongues run out to about 1.6)
export const CONE_REACH = 1.65;

const KIND_INDEX = { strato: 0, shield: 1, cinder: 2 };
const TAU = 6.283;

/** volcano.py's _hash01: the cone's uneven outline and gullies come from the site's id. */
export function pyHash01(n, salt) {
  let h = (Math.imul(n | 0, 2654435761 | 0) + salt * 40503) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 2246822519 | 0) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return h / 4294967296;
}

function siteFrame(c) {
  const ref = Math.abs(c[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let e = [ref[1] * c[2] - ref[2] * c[1], ref[2] * c[0] - ref[0] * c[2], ref[0] * c[1] - ref[1] * c[0]];
  const el = Math.hypot(e[0], e[1], e[2]) || 1;
  e = [e[0] / el, e[1] / el, e[2] / el];
  const n = [c[1] * e[2] - c[2] * e[1], c[2] * e[0] - c[0] * e[2], c[0] * e[1] - c[1] * e[0]];
  return { east: e, south: [-n[0], -n[1], -n[2]] };
}

/**
 * Everything the cone's shape needs, from one of the planet's volcanoes. `radius` is the
 * planet's radius in the globe's units and `baseElev` the ground at the site in the same
 * units; heights come out in those units too.
 */
export function coneParams(v, radius, baseElev) {
  const id = v.id >>> 0;
  const base = Math.max(baseElev, 1);
  const cap = (PATCH_MAX_SUMMIT * radius) / PATCH_UNITS_PER_RAD;
  let height = (v.aspect ?? 0.4) * v.radius * radius;
  height = Math.min(height, Math.max(cap - base, height * 0.35));
  const gullies = [];
  for (let m = 0; m < 4; m++) {
    gullies.push({
      k: 5 + Math.floor(pyHash01(id, 10 + m) * 14),
      twist: (pyHash01(id, 20 + m) - 0.5) * 5,
      amp: v.kind === 'shield' ? 0 : 0.012 + 0.02 * pyHash01(id, 30 + m),
      phase: TAU * pyHash01(id, 40 + m),
    });
  }
  return {
    dir: v.dir,
    ...siteFrame(v.dir),
    radius: v.radius,
    height,
    base,
    kind: KIND_INDEX[v.kind] ?? 0,
    crater: v.crater ?? 0.1,
    craterDepth: v.craterDepth ?? 0.15,
    // 0 dormant, 1 erupting (lava in the crater), 2 the hot spring (a pool in it)
    state: v.hotSpring ? 2 : v.active ? 1 : 0,
    // A caldera's floor is flat, as a shield's crater is
    flat: v.kind === 'shield' || v.flat ? 1 : 0,
    // The share of the lava cover that is still fresh
    lava: v.lava ?? 1,
    // A breached cone: the bearing of the flank that slid away and half the gap's width; no gap at 0
    breach: v.breach ?? 0,
    breachWidth: v.breach === undefined ? 0 : (v.breachWidth ?? 0.9),
    wobble: [TAU * pyHash01(id, 1), TAU * pyHash01(id, 2), TAU * pyHash01(id, 3)],
    gullies,
    tongues: [3 + Math.floor(pyHash01(id, 6) * 3), TAU * pyHash01(id, 7), 7 + Math.floor(pyHash01(id, 8) * 6), TAU * pyHash01(id, 9)],
  };
}

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth01 = (x) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
// The pull (0..0.86) over which a cone's foot fades into deep sea
const FOOT_FADE = 0.12;

/**
 * The cone at `rho` radii from the site on bearing `theta` (atan2(south, east)), over ground
 * that stands at `ground`: the new height, the lava cover (0..1) and how far inside the crater
 * the point is (1 at its centre, 0 at the rim).
 */
export function coneShape(p, rho, theta, ground) {
  const wob = 1 + 0.1 * Math.sin(2 * theta + p.wobble[0]) + 0.06 * Math.sin(3 * theta + p.wobble[1]) + 0.03 * Math.sin(7 * theta + p.wobble[2]);
  const s = rho / wob;
  let gul = 0;
  for (const g of p.gullies) gul += g.amp * Math.sin(g.k * theta + g.twist * s + g.phase);
  gul *= clamp01(Math.sin(Math.PI * clamp01(s))) ** 1.5;
  let crater = p.crater;
  if (p.breachWidth > 0) {
    const off = Math.abs(Math.atan2(Math.sin(theta - p.breach), Math.cos(theta - p.breach)));
    crater += (BREACH_REACH - crater) * smooth01(1 - off / p.breachWidth);
  }
  let bowl = clamp01(1 - (s / crater) ** 2);
  if (p.flat) bowl = clamp01(bowl * 3);
  const sp = Math.max(s, crater);
  const t = clamp01(1 - sp);
  const profile = p.kind === 1 ? clamp01(1 - sp * sp) ** 1.5 : p.kind === 2 ? t : t ** 1.7;
  const cone = p.base + p.height * Math.max(0, profile - p.craterDepth * bowl + gul);
  const pull = clamp01(1.12 - s) ** 0.75 * 0.86;
  const g0 = Math.max(ground, CONE_SEA_FLOOR);
  const built = Math.max(g0, g0 + (cone - g0) * pull);
  const tongues = 0.5 + 0.3 * Math.sin(p.tongues[0] * theta + p.tongues[1]) + 0.2 * Math.sin(p.tongues[2] * theta + p.tongues[3]);
  // In sea deeper than that floor the cone's foot fades in over its outermost reach, so the
  // deep water shoals towards the cone instead of stepping up to it
  const fade = ground < g0 ? smooth01(pull / FOOT_FADE) : 1;
  return {
    elev: ground + (built - ground) * fade,
    lava: clamp01((0.95 + 0.4 * tongues - s) / 0.3) * p.lava,
    bowl,
  };
}

/** The ground at unit direction (x, y, z) once the cones in `params` are built on it. */
export function coneAt(params, x, y, z, ground) {
  const out = { elev: ground, lava: 0, bowl: 0, state: 0 };
  for (const p of params) {
    const cd = x * p.dir[0] + y * p.dir[1] + z * p.dir[2];
    if (cd < Math.cos(p.radius * CONE_REACH)) continue;
    const dx = x * p.east[0] + y * p.east[1] + z * p.east[2];
    const dz = x * p.south[0] + y * p.south[1] + z * p.south[2];
    const c = coneShape(p, Math.atan2(Math.hypot(dx, dz), cd) / p.radius, Math.atan2(dz, dx), out.elev);
    out.elev = c.elev;
    if (c.lava > out.lava) out.lava = c.lava;
    if (c.bowl > out.bowl) {
      out.bowl = c.bowl;
      out.state = p.state;
    }
  }
  return out;
}

/**
 * The shader's volcanoes as a float texture, MAX_VOLCANOES wide and CONE_ROWS high: column i is
 * volcano i, and each row one vec4 of it (see the rows' names in GLOBE_VOLCANO_GLSL).
 */
export function coneTextureData(params) {
  const list = params.slice(0, MAX_VOLCANOES);
  const data = new Float32Array(MAX_VOLCANOES * CONE_ROWS * 4);
  const put = (i, row, v) => data.set(v, (row * MAX_VOLCANOES + i) * 4);
  list.forEach((p, i) => {
    put(i, 0, [...p.dir, p.radius]);
    put(i, 1, [...p.east, p.height]);
    put(i, 2, [...p.south, p.base]);
    put(i, 3, [p.kind, p.crater, p.craterDepth, p.state]);
    put(i, 4, [...p.wobble, Math.cos(p.radius * CONE_REACH)]);
    put(i, 5, p.tongues);
    put(i, 6, [p.flat, p.lava, p.breach, p.breachWidth]);
    p.gullies.forEach((g, m) => put(i, 7 + m, [g.k, g.twist, g.amp, g.phase]));
  });
  return { count: list.length, data };
}

// The six faces of a cube map in WebGL's order: the direction of texel (u, v), each in -1..1
const CUBE_DIRS = [
  (u, v) => [1, -v, -u],
  (u, v) => [-1, -v, u],
  (u, v) => [u, 1, v],
  (u, v) => [u, -1, -v],
  (u, v) => [u, -v, 1],
  (u, v) => [-u, -v, -1],
];

/**
 * Which volcanoes can reach each part of the sphere: six INDEX_FACE-square RGBA byte faces, a
 * texel holding up to four volcano numbers (index + 1; 0 for none), nearest first. A texel lists
 * every volcano that reaches any point of it, so the shader need look at no others.
 */
export function coneIndexCube(params) {
  const list = params.slice(0, MAX_VOLCANOES);
  const n = INDEX_FACE;
  // No point of a texel is further than this from its centre (the corner texels are the widest)
  const slack = (Math.SQRT2 / n) * 1.05;
  return CUBE_DIRS.map((dirOf) => {
    const face = new Uint8Array(n * n * 4);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const d = dirOf(((c + 0.5) / n) * 2 - 1, ((r + 0.5) / n) * 2 - 1);
        const len = Math.hypot(d[0], d[1], d[2]);
        const near = [];
        list.forEach((p, i) => {
          const ang = Math.acos(Math.min(1, (d[0] * p.dir[0] + d[1] * p.dir[1] + d[2] * p.dir[2]) / len));
          if (ang < p.radius * CONE_REACH + slack) near.push([ang / p.radius, i]);
        });
        near.sort((a, b) => a[0] - b[0]);
        for (let k = 0; k < Math.min(4, near.length); k++) face[(r * n + c) * 4 + k] = near[k][1] + 1;
      }
    }
    return face;
  });
}

/** coneShape and coneAt, for the globe's vertex and fragment shaders. */
export const GLOBE_VOLCANO_GLSL = /* glsl */ `
  uniform float uVolcOn;
  uniform highp sampler2D uVolcData;   // column: volcano, rows as below
  uniform highp samplerCube uVolcIndex; // up to four volcano numbers (index + 1) near a direction

  vec4 volcRow(int i, int row) {
    return texelFetch(uVolcData, ivec2(i, row), 0);
  }

  // The ground at U with the cones built on it. info = (lava cover, inside the crater, state, near a cone)
  float volcanoLift(vec3 U, float ground, out vec4 info) {
    info = vec4(0.0);
    float elev = ground;
    if (uVolcOn < 0.5) return elev;
    vec4 near = texture(uVolcIndex, U) * 255.0;
    for (int k = 0; k < 4; k++) {
      int i = int(near[k] + 0.5) - 1;
      if (i < 0) break;
      vec4 site = volcRow(i, 0);     // direction, radius (radians)
      vec4 east = volcRow(i, 1);     // east at the site, cone height
      vec4 south = volcRow(i, 2);    // south at the site, height of the foot
      vec4 shape = volcRow(i, 3);    // kind, crater radius, crater depth, state
      vec4 wobble = volcRow(i, 4);   // three outline phases, cos(reach)
      float cd = dot(U, site.xyz);
      if (cd < wobble.w) continue;
      vec4 tg = volcRow(i, 5);       // lava tongues: count, phase, count, phase
      vec4 more = volcRow(i, 6);     // flat floor, fresh lava share, breach bearing, breach half-width
      float radius = site.w;
      float dx = dot(U, east.xyz);
      float dz = dot(U, south.xyz);
      float theta = atan(dz, dx);
      float wob = 1.0 + 0.10 * sin(2.0 * theta + wobble.x) + 0.06 * sin(3.0 * theta + wobble.y) + 0.03 * sin(7.0 * theta + wobble.z);
      float s = atan(length(vec2(dx, dz)), cd) / (radius * wob);
      float gul = 0.0;
      for (int m = 0; m < 4; m++) {
        vec4 g = volcRow(i, 7 + m);  // gully set: count, twist, depth, phase
        gul += g.z * sin(g.x * theta + g.y * s + g.w);
      }
      gul *= pow(clamp(sin(3.14159265 * clamp(s, 0.0, 1.0)), 0.0, 1.0), 1.5);
      float kind = shape.x;
      float crater = shape.y;
      if (more.w > 0.0) {
        float off = abs(atan(sin(theta - more.z), cos(theta - more.z)));
        crater += (${BREACH_REACH.toFixed(2)} - crater) * smoothstep(0.0, 1.0, 1.0 - off / more.w);
      }
      float bowl = clamp(1.0 - (s / crater) * (s / crater), 0.0, 1.0);
      if (more.x > 0.5) bowl = clamp(bowl * 3.0, 0.0, 1.0);
      float sp = max(s, crater);
      float t = clamp(1.0 - sp, 0.0, 1.0);
      float profile = kind < 0.5 ? pow(t, 1.7) : (kind < 1.5 ? pow(clamp(1.0 - sp * sp, 0.0, 1.0), 1.5) : t);
      float cone = south.w + east.w * max(0.0, profile - shape.z * bowl + gul);
      float pull = pow(clamp(1.12 - s, 0.0, 1.0), 0.75) * 0.86;
      float g0 = max(elev, ${CONE_SEA_FLOOR.toFixed(1)});
      float built = max(g0, g0 + (cone - g0) * pull);
      elev += (built - elev) * (elev < g0 ? smoothstep(0.0, ${FOOT_FADE.toFixed(2)}, pull) : 1.0);
      float tongues = 0.5 + 0.3 * sin(tg.x * theta + tg.y) + 0.2 * sin(tg.z * theta + tg.w);
      info.x = max(info.x, clamp((0.95 + 0.4 * tongues - s) / 0.3, 0.0, 1.0) * more.y);
      if (bowl > info.y) {
        info.y = bowl;
        info.z = shape.w;
      }
      info.w = 1.0;
    }
    return elev;
  }
`;
