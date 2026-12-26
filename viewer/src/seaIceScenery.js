import * as THREE from 'three';
import { frameOf } from './earthFrame.js';
import { FLOE_SPAN, ICE_TOP, SEA_ICE_GLSL } from './seaIce.js';
import { NOT_SEA_MASK, SEA_DEPTH } from './vehiclePhysics.js';

/** Units after which the snow's noise repeats: 16 squares of floes, five of which go round the Earth. */
export const ICE_LAP = 16 * FLOE_SPAN;
const ICE_FROM_LAT = 55; // no sea nearer the equator has ice

const float = (v) => v.toFixed(6);
/** The sea's own colour, for its shader (terrainShader.js) and for the water between floes far off. To
 *  come after uFogColor. */
export const OPEN_SEA_GLSL = /* glsl */ `
const vec3 DEEP_SEA = vec3(0.05, 0.20, 0.38);
// The sky in the water, the more the lower one looks: facing is 1 from straight above
vec3 withSky(vec3 col, float facing) {
  return mix(col, uFogColor * 1.05, pow(1.0 - max(facing, 0.0), 3.4) * 0.58);
}
`;

// The square a place is in, and the eight round it
const BLOCKS_ROUND = [-1, 0, 1]
  .flatMap((z) => [-1, 0, 1].map((x) => `  nearerBlock(p, low + vec2(${float(x)}, ${float(z)}), homeSquares, lap, nearest);`))
  .join('\n');

/**
 * How the ice looks, for the sheet below and for the sea (terrainShader.js), which paints the ice
 * that is far off. To come after SEA_ICE_GLSL and the uniforms uSunDir, uFogColor and uStyleMode.
 * Colours here are before the fog. Nothing here says where ice is: that is seaIceAt.
 */
export const SEA_ICE_LOOK_GLSL = /* glsl */ `
${OPEN_SEA_GLSL}
uniform vec2 uIceHome; // the pattern's squares that uIceGrid's places are less by, of one lap

float iceHash(vec2 knot) {
  uvec2 k = uvec2(knot) * uvec2(1597334677u, 3812015801u);
  uint n = (k.x ^ k.y) * 1597334677u;
  return float(n >> 16u) / 65535.0;
}

// Value noise on squares "cell" wide that comes round after a lap, and how it rises to the east and
// south. Its fade is one whose slope has no kinks: in a low sun they show, as creases round the squares. The place is "at" and "home" squares of floes more, which are whole cells: they go in as such,
// as tens of thousands of units would leave a 32 bit float too coarse for the snow at one's feet
vec3 iceNoise(vec2 at, vec2 home, float cell) {
  vec2 p = at / cell;
  vec2 lap = vec2(${float(ICE_LAP)} / cell);
  vec2 low = floor(p);
  vec2 i = mod(low + home * (FLOE_SPAN / cell), lap);
  vec2 j = mod(i + 1.0, lap);
  vec2 f = p - low;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (1.0 - f) * (1.0 - f) / cell;
  float a = iceHash(i);
  float b = iceHash(vec2(j.x, i.y));
  float c = iceHash(vec2(i.x, j.y));
  float d = iceHash(j);
  return vec3(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(b - a, d - c, u.y) * du.x, mix(c - a, d - b, u.x) * du.y);
}

// Broken ice: each place belongs to the nearest of some points, one to a square, unevenly placed.
// For one of the squares: nearest has the distances to the nearest point and the next, squared, in
// squares, and the nearest one's square
void nearerBlock(vec2 p, vec2 square, vec2 homeSquares, vec2 lap, inout vec4 nearest) {
  vec2 knot = mod(square + homeSquares, lap);
  vec2 way = square + 0.1 + 0.8 * vec2(iceHash(knot), iceHash(knot + vec2(100000.0, 0.0))) - p;
  float d = dot(way, way);
  if (d < nearest.x) nearest = vec4(d, nearest.x, knot);
  else if (d < nearest.y) nearest = vec4(nearest.x, d, nearest.zw);
}

// The block at a place, some "cell" units across: which way its top leans, how pale it is, 0 to 1, and
// in w how much of a pixel is its top, 0 in the joints between blocks
vec4 iceBlock(vec2 at, vec2 home, float cell, float px) {
  vec2 p = at / cell;
  vec2 low = floor(p);
  vec2 lap = vec2(${float(ICE_LAP)} / cell);
  vec2 homeSquares = home * (FLOE_SPAN / cell);
  vec4 nearest = vec4(9.0, 9.0, 0.0, 0.0);
${BLOCKS_ROUND}
  float joint = sqrt(nearest.y) - sqrt(nearest.x);
  vec2 knot = nearest.zw;
  vec2 lean = vec2(iceHash(knot + vec2(200000.0, 0.0)), iceHash(knot + vec2(300000.0, 0.0))) * 2.0 - 1.0;
  return vec4(lean, iceHash(knot + vec2(400000.0, 0.0)), smoothstep(0.0, 0.3 + px / cell, joint));
}

// The place among the floes, less uIceHome's squares, and in z the cover; and what a step of the grid
// to the east and to the south is among them. On the north's Mercator tiles the floes' own axes are
// turned, by the longitude, and a unit of the world is more than one of theirs
void iceGridAt(vec2 xz, inout vec3 grid, inout vec2 along, inout vec2 down) {
  vec2 at = (xz - uIceGridAt.xy) / uIceGridAt.z;
  vec2 node = clamp(floor(at), 0.0, uIceGridAt.w - 2.0);
  vec2 part = at - node;
  vec4 a = iceGridNode(node);
  vec4 b = iceGridNode(node + vec2(1.0, 0.0));
  vec4 c = iceGridNode(node + vec2(0.0, 1.0));
  vec4 d = iceGridNode(node + vec2(1.0, 1.0));
  along = mix(b.xy - a.xy, d.xy - c.xy, part.y);
  down = mix(c.xy - a.xy, d.xy - b.xy, part.x);
  vec2 place = mix(mix(a.xy, b.xy, part.x), mix(c.xy, d.xy, part.x), part.y);
  grid = vec3(place, iceCoverIn(vec4(a.z, b.z, c.z, d.z), part));
}

// How the snow of iceTop rises to the world's east and south
vec2 snowSlope(vec3 snow, vec2 along, vec2 down) {
  return vec2(dot(snow.yz, along), dot(snow.yz, down)) / uIceGridAt.z;
}

// No snow is so steep that a low sun leaves it dark
vec2 gentle(vec2 slope) {
  return slope * 0.25 / max(length(slope), 0.25);
}

// The share of the sea that is white where floes are too small to be drawn
float iceShare(float cover) {
  float some = cover * smoothstep(LEAST_COVER - 0.03, LEAST_COVER + 0.05, cover);
  return max(some, smoothstep(CLOSING - 0.05, CLOSING + CLOSED_OVER, cover));
}

// 1 where a pixel, px units long on the sea, is too large to show floes one by one
float iceFar(float px) {
  return smoothstep(45.0, 140.0, px);
}

// The top of the ice at a place of iceGridAt: its colour, and its snow, for the light: how high it
// stands, and how it rises along the floes' own x and z (snowSlope makes the world's of that). What is
// finer than a pixel fades to its average. The slope is that of the noise itself: from one pixel to
// the next, near by, the noise changes by little more than a float's last digit.
void iceTop(vec2 place, float inside, float px, inout vec3 col, inout vec3 snow) {
  vec2 square = floor(place / FLOE_SPAN);
  vec2 at = place - square * FLOE_SPAN;
  vec2 home = square + uIceHome;
  float slow = iceNoise(at, home, 1200.0).x * 0.55 + iceNoise(at + 3300.0, home, 400.0).x * 0.45;
  float tone = iceNoise(at + 700.0, home, 150.0).x * 0.6 + iceNoise(at, home, 37.5).x * 0.4;
  float midFade = 1.0 - smoothstep(5.0, 18.0, px);
  float fineFade = 1.0 - smoothstep(0.4, 2.0, px);

  // The ice shader's firn (iceSurfaceColor), with the wind's marks: low ridges two units wide and a
  // few times as long. The turns are of whole numbers, so that these come round after a lap too
  vec3 bend = iceNoise(at + 200.0, home, 15.0) * 0.6 + iceNoise(at, home, 6.0) * 0.4;
  float wind = 0.5;
  float windFade = 1.0 - smoothstep(0.12, 0.65, px);
  snow = bend * 0.3;
  if (windFade > 0.0) {
    vec2 along = vec2(12.0 * at.x - 9.0 * at.y, 3.0 * at.x + 4.0 * at.y);
    vec2 alongHome = vec2(12.0 * home.x - 9.0 * home.y, 3.0 * home.x + 4.0 * home.y);
    vec3 broad = iceNoise(along, alongHome, 30.0) * 0.6;
    vec3 narrow = iceNoise(along * 3.0, alongHome * 3.0, 40.0) * 0.4;
    wind = mix(0.5, broad.x + narrow.x, windFade);
    vec2 rise = (broad.yz + narrow.yz * 3.0) * windFade * 0.22;
    snow += vec3(wind * 0.22, 12.0 * rise.x + 3.0 * rise.y, 4.0 * rise.y - 9.0 * rise.x);
  }
  col = mix(vec3(0.90, 0.93, 0.98), vec3(0.98, 0.99, 1.0), wind * 0.7 + tone * 0.3);
  // Uneven snow: thin and bluer here, deep there
  float thin = 1.0 - smoothstep(0.25, 0.62, slow * 0.6 + tone * 0.4);
  col = mix(col, vec3(0.74, 0.84, 0.92), thin * 0.6);

  // Frozen cracks. Snow has covered most, by a noise that knows nothing of the squares of floes: so
  // floes run together into plains, and the same seams do not show in each square
  float drift = iceNoise(at + 1900.0, home, 600.0).x * 0.65 + iceNoise(at + 5100.0, home, 120.0).x * 0.35;
  float bare = mix(0.04, 1.0, smoothstep(0.60, 0.70, drift)) * midFade;
  float band = 1.0 - smoothstep(-3.0, 0.5, inside);
  float ridge = (1.0 - smoothstep(-7.0, -2.5, inside)) * bare;
  col = mix(col, vec3(0.60, 0.74, 0.84), band * bare * 0.5);
  if (ridge > 0.0) {
    // Broken ice in its middle: large blocks, and small ones among them. Up close snow has drifted over
    // half of it and they hardly lean; from further off it is their glitter that shows
    vec4 large = iceBlock(at, home, 4.0, px);
    vec4 small = iceBlock(at + 90.0, home, 1.5, px);
    float further = smoothstep(0.2, 0.6, px);
    vec3 over = iceNoise(at + 50.0, home, 7.5) * 0.6 + iceNoise(at + 20.0, home, 3.0) * 0.4;
    float bared = ridge * mix(1.0 - smoothstep(0.38, 0.62, over.x), 1.0, further);
    float pale = smoothstep(0.25, 0.70, mix(large.z, small.z, 0.4)) * (0.5 + 0.5 * large.w);
    col = mix(col, vec3(0.93, 0.96, 1.0), ridge * mix(0.75, pale * 0.9, bared));
    snow += over * ridge * (1.0 - further) * 0.35;
    vec2 lean = (large.xy * large.w * 0.7 + small.xy * small.w * 0.3) * mix(0.16, 0.5, further) * bared;
    snow += vec3(0.0, lean);
  }

  // Pools of melt on the floes, away from their edges
  float wet = smoothstep(0.50, 0.75, iceNoise(at + 2500.0, home, 400.0).x) * smoothstep(4.0, 11.0, inside) * midFade;
  float pool = wet * smoothstep(0.66, 0.74, iceNoise(at + 400.0, home, 60.0).x * 0.6 + iceNoise(at, home, 15.0).x * 0.4);
  col = mix(col, vec3(0.50, 0.64, 0.72), pool * 0.75);
  snow *= fineFade * (1.0 - pool);
}

// The ground's light (terrainShader.js), a little less: white in full sun would show nothing on it
vec3 iceLit(vec3 col, vec3 n, vec3 toEye) {
  vec3 sun = normalize(uSunDir);
  float facing = max(dot(n, sun), 0.0);
  vec3 sunColor = mix(vec3(1.0, 0.72, 0.46), vec3(1.0, 0.96, 0.89), smoothstep(0.10, 0.52, sun.y));
  vec3 sky = mix(vec3(0.28, 0.36, 0.52), vec3(0.42, 0.58, 0.80), smoothstep(0.10, 0.52, sun.y));
  if (uStyleMode == 1) return col * mix(vec3(0.44, 0.54, 0.72), sunColor * 1.15, mix(facing, floor(facing * 4.0 + 0.5) / 4.0, 0.4));
  if (uStyleMode == 2) return mix(col, vec3(0.70, 0.85, 0.94), 0.5) * (0.42 + 0.58 * facing);
  float glint = pow(max(dot(n, normalize(sun + toEye)), 0.0), 24.0) * 0.12;
  return col * (sky * 0.58 + sunColor * facing * 1.08) + sunColor * glint;
}

// The side of a floe, lit: up is 0 at the water and 1 at its top
vec3 iceSide(float up, vec3 toEye) {
  vec3 col = mix(vec3(0.34, 0.62, 0.74), vec3(0.80, 0.92, 0.97), smoothstep(0.0, 0.9, up));
  return iceLit(col, vec3(0.0, 1.0, 0.0), toEye) * 0.88;
}
`;

const SHEET_VERTEX = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vFromEye;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vFromEye = wp.xyz - cameraPosition;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const SHEET_FRAGMENT = /* glsl */ `
uniform mat4 projectionMatrix;
uniform sampler2D uHeightTex;
uniform sampler2D uMasks;
uniform vec3 uGround; // the window's middle x and z, and its width
uniform float uVScale;
uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform int uStyleMode;
varying vec3 vWorldPos;
varying vec3 vFromEye; // a pixel's size read off large numbers would be all grain
${SEA_ICE_GLSL}
${SEA_ICE_LOOK_GLSL}
const float SIDE_NEAR = 350.0; // units off, up to which the sides of floes are drawn whole,
const float SIDE_GONE = 700.0; // and from which they are left to the water below

// The sea, as the water's shader and the page read it
bool isSea(vec2 xz) {
  vec2 uv = vec2(xz.x - uGround.x, uGround.y - xz.y) / uGround.z + 0.5; // the first row is the south
  if (textureLod(uMasks, uv, 0.0).g > ${float(NOT_SEA_MASK)}) return false;
  return textureLod(uHeightTex, uv, 0.0).r * uVScale < ${float(SEA_DEPTH)};
}

vec3 fogged(vec3 col, float dist) {
  float density = uStyleMode == 0 ? uFogDensity : uFogDensity * 0.35;
  return mix(col, uFogColor, clamp(1.0 - exp(-pow(dist * density, 1.5)), 0.0, 0.90));
}

void main() {
  vec2 xz = vWorldPos.xz;
  vec3 fromEye = vFromEye;
  // Before any branch or discard
  float px = max(length(dFdx(fromEye.xz)), length(dFdy(fromEye.xz)));
  float far = iceFar(px);
  bool drawn = far < 1.0 && isSea(xz); // beyond that the water paints it
  vec3 ice = vec3(0.0, -1000.0, 0.0);
  if (drawn) ice = seaIceAt(xz);
  bool here = ice.x > 0.5;

  if (!drawn) discard;
  gl_FragDepth = gl_FragCoord.z;
  float dist = length(fromEye);
  vec3 toEye = -fromEye / max(dist, 0.0001);
  float off = smoothstep(SIDE_NEAR, SIDE_GONE, dist);

  if (here && fromEye.y > 0.0) {
    // From under its top one sees a floe's side
    gl_FragColor = vec4(fogged(iceSide(0.7, toEye), dist), 1.0);
    return;
  }

  if (!here && (off >= 1.0 || fromEye.y >= 0.0)) discard; // left to the water
  vec3 grid = vec3(0.0);
  vec2 along = vec2(0.0);
  vec2 down = vec2(0.0);
  iceGridAt(xz, grid, along, down);

  if (here) {
    vec3 col = vec3(1.0);
    vec3 snow = vec3(0.0);
    iceTop(grid.xy, ice.y, px, col, snow);
    vec2 slope = gentle(snowSlope(snow, along, down));
    vec3 lit = iceLit(col, normalize(vec3(-slope.x, 1.0, -slope.y)), toEye);
    // A soft edge, half a pixel in, but where the crack beside it may be closed; and the plain mix of
    // ice and water far off
    vec3 open = withSky(DEEP_SEA, toEye.y);
    float edge = grid.z > CLOSING ? 1.0 : clamp(0.5 + ice.y / max(px, 0.0001), 0.0, 1.0);
    lit = mix(mix(iceSide(0.7, toEye), open, off), lit, edge);
    lit = mix(lit, open, far * (1.0 - iceShare(grid.z)));
    gl_FragColor = vec4(fogged(lit, dist), 1.0);
    return;
  }

  // Water below: does the view meet the side of a floe on its way down to it?
  float reach = 1.0 - off;
  vec2 run = fromEye.xz * (vWorldPos.y / -fromEye.y);
  float runLength = max(length(run), 0.0001);
  // Closed cracks are ice that "inside" does not tell of
  bool closing = grid.z > CLOSING - 0.02;
  if (!closing && -ice.y > runLength * reach) discard;
  float sunk = 0.0;
  float inside = ice.y;
  bool met = false;
  for (int i = 0; i < 8; i++) {
    // As far as there is surely no ice, but enough that the last step gets to the water
    float least = (reach - sunk) / (8.0 - float(i)) * (closing || i > 4 ? 1.0 : 0.5);
    float next = sunk + max(least, closing ? 0.0 : -inside / runLength);
    if (next > reach + 0.0001) break;
    vec3 there = seaIceAt(xz + run * next);
    if (there.x > 0.5) {
      met = true;
      // Back to the edge that was stepped over
      sunk = there.y > 0.0 && inside < 0.0 ? mix(sunk, next, inside / (inside - there.y)) : next;
      break;
    }
    sunk = next;
    inside = there.y;
  }
  if (!met) discard;
  vec3 at = vec3(xz.x + run.x * sunk, vWorldPos.y * (1.0 - sunk), xz.y + run.y * sunk);
  if (!isSea(at.xz)) discard;
  vec4 clip = projectionMatrix * viewMatrix * vec4(at, 1.0);
  gl_FragDepth = clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 1.0);
  gl_FragColor = vec4(fogged(iceSide(1.0 - sunk, toEye), length(at - cameraPosition)), 1.0);
}
`;

/** Does the sea on screen, `span` units wide round (centerX, centerZ), come near where ice can be? */
export function reachesSeaIce(meta, centerX, centerZ, span) {
  const frame = frameOf(meta);
  if (!frame || meta.closeup) return false;
  if (frame.kind !== 'merc') return true;
  return [-0.5, 0.5].some((side) => Math.abs(frame.toLatLon(centerX, centerZ + side * span).lat) > ICE_FROM_LAT);
}

function patternTexture(data, n, format, filter) {
  const tex = new THREE.DataTexture(data, n, n, format, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = tex.magFilter = filter;
  tex.needsUpdate = true;
  return tex;
}

function gridTexture({ data, n }) {
  const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * The sea ice of seaIce.js, drawn: one flat sheet at the ice's height over the stitched window, cut
 * out where there is water. Past the window, and where floes are too small to see, the sea paints
 * the ice on itself (createWaterMaterial), by the same `uniforms`.
 */
export function createSeaIceScenery(scene) {
  /** What the water shares. */
  const uniforms = {
    uFloeEdge: { value: null },
    uFloe: { value: null },
    uIceGrid: { value: null },
    uIceGridAt: { value: new THREE.Vector4(0, 0, 1, 2) },
    uIceHome: { value: new THREE.Vector2() },
    uHasSeaIce: { value: 0 },
  };
  const own = {
    uHeightTex: { value: null },
    uMasks: { value: null },
    uGround: { value: new THREE.Vector3(0, 0, 1) },
    uVScale: { value: 1 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uFogColor: { value: new THREE.Color() },
    uFogDensity: { value: 0 },
    uStyleMode: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { ...uniforms, ...own },
    vertexShader: SHEET_VERTEX,
    fragmentShader: SHEET_FRAGMENT,
  });
  // In pieces, so that places near the camera are not worked out between corners a window apart
  const geometry = new THREE.PlaneGeometry(1, 1, 48, 48).rotateX(-Math.PI / 2);
  geometry.attributes.position.array.forEach((v, i, all) => {
    if (i % 3 === 1) all[i] = 0; // the turn leaves dust
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; // it lies all round
  mesh.renderOrder = 1; // after the land, which it lies among. It is worked out behind it all the same: it sets its own depth
  mesh.position.y = ICE_TOP;
  mesh.visible = false;
  scene.add(mesh);

  function setGrid(grid) {
    const shown = Boolean(grid);
    uniforms.uHasSeaIce.value = shown ? 1 : 0;
    mesh.visible = shown;
    if (!shown) return;
    const tex = uniforms.uIceGrid.value;
    if (tex?.image.width === grid.n) {
      tex.image.data = grid.data;
      tex.needsUpdate = true;
    } else {
      tex?.dispose();
      uniforms.uIceGrid.value = gridTexture(grid);
    }
    uniforms.uIceGridAt.value.set(grid.x0, grid.z0, grid.step, grid.n);
    const lap = ICE_LAP / FLOE_SPAN;
    uniforms.uIceHome.value.set(((grid.squareX % lap) + lap) % lap, ((grid.squareZ % lap) + lap) % lap);
  }

  let warm = false;

  return {
    uniforms,

    /** Have the graphics driver compile the shader in the background, when there may soon be ice: left to
     *  the first frame with ice, that frame would take longer. */
    warmUp(renderer, camera) {
      if (warm) return;
      warm = true;
      renderer.compile(mesh, camera, scene);
    },

    /** The square of floes, from createFloePattern: once, before the first grid. */
    setPattern({ n, edge, floe }) {
      uniforms.uFloeEdge.value?.dispose();
      uniforms.uFloe.value?.dispose();
      uniforms.uFloeEdge.value = patternTexture(edge, n, THREE.RedFormat, THREE.LinearFilter);
      uniforms.uFloe.value = patternTexture(floe, n, THREE.RGBAFormat, THREE.NearestFilter);
    },

    /** Draw the ice of this grid (createIceGrid), or with null none. */
    setGrid,

    /** The stitched window: its heights and masks, and where it lies. */
    setGround({ heightTex, maskTex, span, centerX, centerZ }) {
      own.uHeightTex.value = heightTex;
      own.uMasks.value = maskTex;
      own.uGround.value.set(centerX, centerZ, span);
      mesh.position.x = centerX;
      mesh.position.z = centerZ;
      mesh.scale.set(span, 1, span);
    },

    /** Change any of the sun, fog, drawing style and vertical scale. */
    setLook({ sun, fogColor, fogDensity, style, vScale }) {
      if (sun) own.uSunDir.value.copy(sun);
      if (fogColor) own.uFogColor.value.copy(fogColor);
      if (fogDensity !== undefined) own.uFogDensity.value = fogDensity;
      if (style !== undefined) own.uStyleMode.value = style;
      if (vScale !== undefined) {
        own.uVScale.value = vScale;
        mesh.position.y = ICE_TOP * vScale;
      }
    },

    /** Free what the graphics card holds. A later setGrid brings it back: the pattern is kept. */
    dispose() {
      setGrid(null);
      own.uHeightTex.value = own.uMasks.value = null; // the page's
      for (const name of ['uFloeEdge', 'uFloe', 'uIceGrid']) uniforms[name].value?.dispose();
      geometry.dispose();
      material.dispose();
      warm = false;
    },
  };
}
