import * as THREE from 'three';
import { RIVER_CHANNEL } from './surf.js';
import { ICE_GLSL } from './iceShading.js';
import { LOOK_GLSL, lookPaletteData, PALETTE_CODES } from './landLooks.js';
import { SNOW_GLSL } from './snowLine.js';
import { SEA_ICE_GLSL } from './seaIce.js';
import { OPEN_SEA_GLSL, SEA_ICE_LOOK_GLSL } from './seaIceScenery.js';
import { SEA_DEPTH } from './vehiclePhysics.js';

let blankRock = null;
/** A 1×1 rock map of plain sediment, for worlds that have no rock raster. */
export function blankRockTexture() {
  if (!blankRock) {
    blankRock = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    blankRock.needsUpdate = true;
  }
  return blankRock;
}

const oneCellIceTextures = new Map();
/**
 * A 1×1 ice layer of one code (iceLayer.js), for ground whose ice is the same all over; 0 is "not
 * mapped". Shared by all that ask for it: never dispose of one.
 */
export function oneCellIceTexture(code = 0) {
  let tex = oneCellIceTextures.get(code);
  if (!tex) {
    tex = new THREE.DataTexture(new Uint8Array([code]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
    tex.needsUpdate = true;
    oneCellIceTextures.set(code, tex);
  }
  return tex;
}

/** The same for a look layer (landLooks.js). */
export const oneCellLookTexture = oneCellIceTexture;

let lookPalette = null;
/** The table of looks (lookPaletteData). Shared by all that ask for it: never dispose of it. */
export function lookPaletteTexture() {
  if (!lookPalette) {
    lookPalette = new THREE.DataTexture(lookPaletteData(), PALETTE_CODES, 4, THREE.RGBAFormat, THREE.FloatType);
    lookPalette.needsUpdate = true;
  }
  return lookPalette;
}

/** The uniforms of the looks and the snow line, the ground's and the grass's; createEarth.js sets them (setLook). */
export function lookUniforms(tileSpan) {
  return {
    uLook: { value: oneCellLookTexture() }, // the look layer (landLooks.js)
    uLookPalette: { value: lookPaletteTexture() },
    uTileSpan: { value: tileSpan }, // one tile's width, where uWorldSpan is the stitched window's
    uMetresPerUnit: { value: 1.0 }, // real metres of land height in a world unit
    uSeasonFixed: { value: -1.0 }, // the season strength to use for the climate's own, or under 0
  };
}

let blankEdge = null;
/** A 1×1 edge map with no wall in it, for ground that has no ice front (iceFront.js). */
export function blankEdgeTexture() {
  if (!blankEdge) {
    blankEdge = new THREE.DataTexture(new Uint8Array([255, 0]), 1, 1, THREE.RGFormat, THREE.UnsignedByteType);
    blankEdge.needsUpdate = true;
  }
  return blankEdge;
}

let calm = null;

/** A surf raster (surf.js) for a map without one: no surf anywhere. One, shared: not to be disposed of. */
function calmTexture() {
  if (!calm) {
    calm = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
    calm.needsUpdate = true;
  }
  return calm;
}

/** Draw a ground (createTerrainMaterial) with the simple shader, for slow phones, or with the full one. */
export function setSimpleGround(mat, on) {
  if (Boolean(mat.defines.SIMPLE_GROUND) === on) return;
  if (on) mat.defines.SIMPLE_GROUND = 1;
  else delete mat.defines.SIMPLE_GROUND;
  mat.needsUpdate = true;
}

/**
 * High-Detail Stylized-Realistic GLSL Terrain Shader:
 *   - Real heightmap ray-marched mountain self-shadowing across valleys (soft penumbra)
 *   - Triplanar procedural rock strata, cracks & micro-normal perturbation on cliffs
 *   - Multi-scale ground albedo + micro-bump on meadows/steppe/soil
 *   - Geological Curvature / Cavity AO (gullies darkened, ridges lifted)
 *   - Wet pebble/mud banks beside carved 3D river channels
 *   - Drifting cloud shadows + height-based atmospheric valley mist
 *
 *   Style modes:
 *     0 = High-Detail World (Triplanar Rock + Ray-Marched Shadows + Mist)
 *     1 = Faceted Diorama (Crisp Low-Poly Miniature)
 *     2 = Topographic Atlas (Elevation Contours + Cliff Slope Map + Rivers)
 */
export function createTerrainMaterial(
  maskTex,
  heightFloatTex,
  worldSpan,
  maxElev,
  gridSize,
  climateTex = null,
  hasClimate = false,
  tempRange = [-12.0, 28.0],
  precipRange = [0.0, 1200.0]
) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMasks: { value: maskTex },
      uHeightTex: { value: heightFloatTex },
      uClimate: { value: climateTex },
      uHasClimate: { value: hasClimate ? 1 : 0 },
      // Bedrock weights (granite, volcanic, limestone, metamorphic) on the climate raster's
      // grid; set by the caller when the world has a rock map
      uRock: { value: blankRockTexture() },
      uHasRock: { value: 0 },
      // The ice mapped on the ground (iceLayer.js), read on Earth; set by the caller
      uIceLayer: { value: oneCellIceTexture() },
      ...lookUniforms(worldSpan),
      // Where ice walls stand (iceFront.js's edge, on the height grid): r is the side (under 0.5
      // sea, over it land), g is 1 near a wall. Read only with ICE_FRONT defined
      uEdge: { value: blankEdgeTexture() },
      uHasEdge: { value: 0 },
      // Degrees the snow line sits colder than the planet's rule. On a planet tile snow stands for
      // "high and cold"; a close-up shows valleys a person walks in, which are bare in summer.
      uSnowShiftC: { value: 0.0 },
      // 0..1: bedrock is red sandstone whatever the climate (a close-up of canyon country).
      // Rock colour otherwise follows the climate, and real red rock is geology.
      uRedRock: { value: 0.0 },
      // 1 on Earth (and its close-ups): the climate alpha is the ice class (iceShading.js), not
      // the ghost flag, and polar ice follows it
      uEarthIce: { value: 0 },
      uTempRange: { value: new THREE.Vector2(tempRange[0], tempRange[1]) },
      uPrecipRange: { value: new THREE.Vector2(precipRange[0], precipRange[1]) },
      uWorldSpan: { value: worldSpan },
      uGridSize: { value: gridSize },
      // 0: node-registered single world (first/last texel on the world edge)
      // 1: cell-registered seam atlas (see seamAtlas.js)
      uCellReg: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.65, 0.45, 0.45).normalize() },
      uFogColor: { value: new THREE.Color('#a8d0ea') },
      uMistColor: { value: new THREE.Color('#d2e4f0') },
      uFogDensity: { value: 0.00044 },
      uMaxElev: { value: maxElev },
      uVScale: { value: 1.0 },
      uStyleMode: { value: 0 },
      uTime: { value: 0.0 },
      uFocusPos: { value: new THREE.Vector3(0, 0, 0) },
      // World XZ of the height / mask / climate textures' centre (the seam atlas follows the player)
      uTileOrigin: { value: new THREE.Vector2(0, 0) },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aRingData; // (stepSize, snapPeriod, edgeSnapX, edgeSnapZ)

      uniform sampler2D uHeightTex;
      uniform float uWorldSpan;
      uniform float uGridSize;
      uniform float uCellReg;
      uniform float uVScale;
      uniform vec3 uFocusPos;
      uniform vec2 uTileOrigin;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormalW;
      varying float vElevRaw;

      vec2 atlasSpan() {
        return vec2(uWorldSpan);
      }
      vec2 atlasGrid() {
        return vec2(uGridSize);
      }

      // xz is LOCAL to the tile/atlas (relative to uTileOrigin)
      vec2 localToHeightUv(vec2 localXZ) {
        vec2 span = atlasSpan();
        vec2 grid = atlasGrid();
        vec2 uv = clamp(localXZ / span + 0.5, 0.0, 1.0);
        uv.y = 1.0 - uv.y;
        return mix((uv * (grid - 1.0) + 0.5) / grid, uv, uCellReg);
      }

      float sampleRawH(vec2 localXZ) {
        return texture2D(uHeightTex, localToHeightUv(localXZ)).r;
      }

      void main() {
        float stepSize = aRingData.x;
        float snapPeriod = max(aRingData.y, 1.0);
        vec2 edgeSnap = aRingData.zw;
        // Clipmap covers a square of uWorldSpan; atlas may be rectangular inside it
        float halfSpan = uWorldSpan * 0.5;
        vec2 span = atlasSpan();
        vec2 halfAtlas = span * 0.5;

        // Uniform-snap clipmap center in LOCAL tile space
        vec2 focusLocal = uFocusPos.xz - uTileOrigin;
        vec2 ringCenter = floor(focusLocal / snapPeriod + 0.5) * snapPeriod;
        // A cell-registered raster has its samples at cell centres, half a cell from where the
        // grid would put vertices. Put the vertices ON the samples: otherwise each vertex shows
        // the average of four samples, which shaves metres off sharp ridges and cliff tops and
        // leaves everything standing on the true height (the player, grass) floating above.
        ringCenter += uCellReg * 0.5 * span / atlasGrid();
        vec2 rawLocal = ringCenter + position.xz;
        vec2 localXZ = clamp(rawLocal, -halfSpan, halfSpan);
        // Height samples clamp to atlas bounds
        vec2 sampleXZ = clamp(localXZ, -halfAtlas, halfAtlas);

        float hRaw;
        if (edgeSnap.x > 0.0 || edgeSnap.y > 0.0) {
          vec2 xzA = clamp(rawLocal - edgeSnap, -halfAtlas, halfAtlas);
          vec2 xzB = clamp(rawLocal + edgeSnap, -halfAtlas, halfAtlas);
          hRaw = 0.5 * (sampleRawH(xzA) + sampleRawH(xzB));
        } else {
          hRaw = sampleRawH(sampleXZ);
        }

        vec2 planeUv = clamp(sampleXZ / span + 0.5, 0.0, 1.0);
        planeUv.y = 1.0 - planeUv.y;
        vUv = planeUv;
        vElevRaw = hRaw;

        vec3 worldP = vec3(localXZ.x + uTileOrigin.x, hRaw * uVScale, localXZ.y + uTileOrigin.y);
        vWorldPos = worldP;

        float eps = max(stepSize, span.x / max(atlasGrid().x - 1.0, 1.0));
        float hL = sampleRawH(clamp(sampleXZ - vec2(eps, 0.0), -halfAtlas, halfAtlas)) * uVScale;
        float hR = sampleRawH(clamp(sampleXZ + vec2(eps, 0.0), -halfAtlas, halfAtlas)) * uVScale;
        float hD = sampleRawH(clamp(sampleXZ - vec2(0.0, eps), -halfAtlas, halfAtlas)) * uVScale;
        float hU = sampleRawH(clamp(sampleXZ + vec2(0.0, eps), -halfAtlas, halfAtlas)) * uVScale;
        vNormalW = normalize(vec3(hL - hR, 2.0 * eps, hD - hU));

        gl_Position = projectionMatrix * viewMatrix * vec4(worldP, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMasks;
      uniform sampler2D uHeightTex;
      uniform sampler2D uClimate;
      uniform int uHasClimate;
      uniform sampler2D uRock;
      uniform int uHasRock;
      uniform sampler2D uIceLayer;
      uniform sampler2D uLook;
      uniform sampler2D uLookPalette;
      uniform float uTileSpan;
      uniform float uMetresPerUnit;
      uniform float uSeasonFixed;
#if defined(ICE_FRONT) || defined(ICE_CAP)
      uniform sampler2D uEdge;
      uniform int uHasEdge;
#endif
      uniform float uSnowShiftC;
      uniform float uRedRock;
      uniform int uEarthIce;
      uniform vec2 uTempRange;
      uniform vec2 uPrecipRange;
      uniform float uWorldSpan;
      uniform float uGridSize;
      uniform float uCellReg;
      uniform vec2 uTileOrigin;
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform vec3 uMistColor;
      uniform float uFogDensity;
      uniform float uMaxElev;
      uniform float uVScale;
      uniform int uStyleMode;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vNormalW;
      varying float vElevRaw;
#ifdef ICE_CAP
      varying float vRim; // 1 at the edge of the ice, 0 from the front line inland
#endif

      vec2 fragAtlasSpan() {
        return vec2(uWorldSpan);
      }
      vec2 fragAtlasGrid() {
        return vec2(uGridSize);
      }

      // ---------- Fast Procedural Noise ----------
      float hash21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.53);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm3(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 3; i++) {
          v += a * vnoise(p);
          p = rot * p * 2.04;
          a *= 0.5;
        }
        return v;
      }
${ICE_GLSL}${LOOK_GLSL}${SNOW_GLSL}
      // Add a cell's look to the ground's colour, times its share, and that share; and to what is
      // known: how much is mapped, how much is desert, and how much has a low shore
      void addLook(int code, float weight, float mottle, inout vec4 ground, inout vec3 known) {
        if (code != 0) {
          vec4 one = texelFetch(uLookPalette, ivec2(code, 0), 0);
          vec4 two = texelFetch(uLookPalette, ivec2(code, 1), 0);
          ground += vec4(mix(one.rgb, two.rgb, mottle), 1.0) * one.a * weight;
          known += vec3(1.0, max(two.a, 0.0), max(-two.a, 0.0)) * weight;
        }
      }

      // The looks of the four cells nearest to a uv, each by how near it is
      void blendLooks(vec2 at, float mottle, inout vec4 ground, inout vec3 known) {
        ivec2 n = textureSize(uLook, 0);
        ivec2 lo = lookCell(at - 0.5 / vec2(n));
        ivec2 hi = min(lo + 1, n - 1);
        int sw = lookCodeOf(lo);
        int se = lookCodeOf(ivec2(hi.x, lo.y));
        int nw = lookCodeOf(ivec2(lo.x, hi.y));
        int ne = lookCodeOf(hi);
        if (sw == se && sw == nw && sw == ne) {
          addLook(sw, 1.0, mottle, ground, known);
        } else {
          vec2 f = clamp(at * vec2(n) - 0.5 - vec2(lo), 0.0, 1.0);
          addLook(sw, (1.0 - f.x) * (1.0 - f.y), mottle, ground, known);
          addLook(se, f.x * (1.0 - f.y), mottle, ground, known);
          addLook(nw, (1.0 - f.x) * f.y, mottle, ground, known);
          addLook(ne, f.x * f.y, mottle, ground, known);
        }
      }

      // Ridged craggy rock height for triplanar cliff detail
      float rockPattern(vec2 p) {
        float strata = sin(p.y * 2.6 + fbm3(p * 0.6) * 3.8) * 0.5 + 0.5;
        float n1 = 1.0 - abs(vnoise(p * 1.4) * 2.0 - 1.0);
        float n2 = 1.0 - abs(vnoise(p * 3.7 + vec2(4.2, 1.7)) * 2.0 - 1.0);
        float cracks = pow(n1, 1.8) * 0.55 + pow(n2, 2.2) * 0.30;
        return mix(cracks, strata, 0.38);
      }

      // Triplanar scalar rock height + finite-difference normal perturbation. Much of the shader's
      // time goes here, so rock and soil are each worked out only where they show
      vec3 perturbTriplanarNormal(vec3 worldPos, vec3 baseN, float rockAmt, float groundAmt) {
        vec3 grad = vec3(0.0);
        if (rockAmt > 0.0) {
          vec3 w = pow(abs(baseN), vec3(4.0));
          w /= max(w.x + w.y + w.z, 0.0001);

          float scale = 0.14;
          float eps = 0.35;

          // Sample triplanar rock height around point
          float zy = rockPattern(worldPos.zy * scale) * w.x;
          float xz = rockPattern(worldPos.xz * scale) * w.y;
          float xy = rockPattern(worldPos.xy * scale) * w.z;
          float h0 = zy + xz + xy;

          float hx = zy
                   + rockPattern((worldPos.xz + vec2(eps, 0.0)) * scale) * w.y
                   + rockPattern((worldPos.xy + vec2(eps, 0.0)) * scale) * w.z;

          float hy = rockPattern((worldPos.zy + vec2(0.0, eps)) * scale) * w.x
                   + xz
                   + rockPattern((worldPos.xy + vec2(0.0, eps)) * scale) * w.z;

          float hz = rockPattern((worldPos.zy + vec2(eps, 0.0)) * scale) * w.x
                   + rockPattern((worldPos.xz + vec2(0.0, eps)) * scale) * w.y
                   + xy;

          grad = vec3(hx - h0, hy - h0, hz - h0) / eps * (1.85 * rockAmt);
        }
        if (groundAmt > 0.0) {
          // Subtle high-frequency soil/grass micro-bump on flat terrain
          float gScale = 0.42;
          float g0 = fbm3(worldPos.xz * gScale);
          float gx = fbm3((worldPos.xz + vec2(0.4, 0.0)) * gScale);
          float gz = fbm3((worldPos.xz + vec2(0.0, 0.4)) * gScale);
          grad += vec3(gx - g0, 0.0, gz - g0) * 1.1 * (0.65 * groundAmt);
        }
        // Project gradient tangent to base normal
        grad -= baseN * dot(grad, baseN);
        return normalize(baseN - grad);
      }

      // Sample exact terrain height (meters * vScale); xz is WORLD, converted via uTileOrigin
      float sampleHeightAtWorld(vec2 xz) {
        vec2 span = fragAtlasSpan();
        vec2 grid = fragAtlasGrid();
        vec2 localXZ = xz - uTileOrigin;
        vec2 uv = localXZ / span + 0.5;
        uv.y = 1.0 - uv.y;
        if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return -50.0;
        vec2 texUv = mix((uv * (grid - 1.0) + 0.5) / grid, uv, uCellReg);
        return texture2D(uHeightTex, texUv).r * uVScale;
      }

      // Full-resolution analytical heightfield normal (local to this tile/atlas)
      vec3 computeHeightTexNormal(vec2 xz) {
        vec2 span = fragAtlasSpan();
        vec2 grid = fragAtlasGrid();
        float eps = span.x / max(grid.x - 1.0, 1.0);
        vec2 halfAtlas = span * 0.5;
        vec2 localXZ = xz - uTileOrigin;
        vec2 cL = clamp(localXZ - vec2(eps, 0.0), -halfAtlas, halfAtlas) + uTileOrigin;
        vec2 cR = clamp(localXZ + vec2(eps, 0.0), -halfAtlas, halfAtlas) + uTileOrigin;
        vec2 cD = clamp(localXZ - vec2(0.0, eps), -halfAtlas, halfAtlas) + uTileOrigin;
        vec2 cU = clamp(localXZ + vec2(0.0, eps), -halfAtlas, halfAtlas) + uTileOrigin;
        float hL = sampleHeightAtWorld(cL);
        float hR = sampleHeightAtWorld(cR);
        float hD = sampleHeightAtWorld(cD);
        float hU = sampleHeightAtWorld(cU);
        return normalize(vec3(hL - hR, 2.0 * eps, hD - hU));
      }

      // Is a mapped glacier here a face or a crest, 1, or the ice of a valley, 0 (mountainFace())? By
      // the ground at the corners of a square, a wider one on a finer grid: so ice keeps its colour
      // where the near tiles meet the far copies, whose slopes are gentler. Sea counts as level with
      // the ice, which is not steep because it ends there.
      float iceFaceAt(vec2 xz) {
        float cell = uWorldSpan / uGridSize;
        float reach = sqrt(max(FAR_CELL * FAR_CELL - 0.45 * cell * cell, 0.1 * FAR_CELL * FAR_CELL));
        // The middles of the outermost cells: past them there is nothing to read
        vec2 lo = uTileOrigin - (uWorldSpan - cell) * 0.5;
        vec2 hi = uTileOrigin + (uWorldSpan - cell) * 0.5;
        vec2 at = clamp(xz, lo, hi);
        vec2 nw = max(at - reach, lo);
        vec2 se = min(at + reach, hi);
        float here = sampleHeightAtWorld(at);
        vec4 h = vec4(sampleHeightAtWorld(nw), sampleHeightAtWorld(vec2(se.x, nw.y)),
                      sampleHeightAtWorld(vec2(nw.x, se.y)), sampleHeightAtWorld(se));
        h = mix(vec4(here), h, step(0.0, h));
        vec2 rise = vec2(h.y + h.w - h.x - h.z, h.z + h.w - h.x - h.y) * 0.5 / (se - nw);
        // At the edge of the map the square is not about this point: take off what the slope adds
        float above = (h.x + h.y + h.z + h.w) * 0.25 - here - dot(rise, (nw + se) * 0.5 - at);
        return mountainFace(length(rise), above * 0.5 * FAR_CELL / (reach * reach));
      }

      // Real mountain self-shadowing via heightfield raymarch toward sun
      float computeMountainShadow(vec3 wp, vec3 sunDir) {
        if (sunDir.y <= 0.05) return 0.25;
        float shadow = 1.0;
        float t = 10.0;
        for (int i = 0; i < 14; i++) {
          vec3 samplePos = wp + sunDir * t;
          float h = sampleHeightAtWorld(samplePos.xz);
          float diff = h - samplePos.y;
          if (diff > 0.0) {
            // Soft penumbra falloff with distance
            float penumbra = clamp(1.0 - (diff / (t * 0.065 + 2.5)), 0.12, 1.0);
            shadow = min(shadow, penumbra);
            if (shadow < 0.14) break;
          }
          t *= 1.38;
          if (t > 900.0) break;
        }
        return shadow;
      }

      // Crisp Faceted Diorama mode
      vec3 facetedLook(vec3 albedo, float NdotL, float mtnShadow, vec3 sunColor, float curvAO) {
        float diff = NdotL * mix(0.45, 1.0, mtnShadow);
        float stepped = floor(diff * 4.0 + 0.5) / 4.0;
        float lit = mix(diff, stepped, 0.40);
        vec3 light = mix(vec3(0.44, 0.54, 0.72), sunColor * 1.15, lit);
        float lum = dot(albedo, vec3(0.299, 0.587, 0.114));
        vec3 satAlbedo = mix(vec3(lum), albedo, 1.16);
        return satAlbedo * light * mix(0.85, 1.08, curvAO);
      }

      // Topographic / Geomorphology Atlas mode
      vec3 topoLook(vec3 albedo, float NdotL, float baseSlope, float elev, float water) {
        float diff = 0.42 + 0.58 * NdotL;
        vec3 topoBase = mix(albedo, vec3(0.86, 0.88, 0.84), 0.35) * diff;
        float cliffWarn = smoothstep(0.14, 0.24, baseSlope) * smoothstep(2.0, 6.0, elev);
        topoBase = mix(topoBase, vec3(0.92, 0.34, 0.24), cliffWarn * 0.58);
        float elevScaled = vWorldPos.y;
        if (elev > 0.5) {
          float minor = abs(fract(elevScaled / 10.0 - 0.5) - 0.5) / max(fwidth(elevScaled / 10.0), 0.0001);
          float major = abs(fract(elevScaled / 50.0 - 0.5) - 0.5) / max(fwidth(elevScaled / 50.0), 0.0001);
          topoBase = mix(topoBase, vec3(0.14, 0.18, 0.22), (1.0 - smoothstep(0.6, 1.5, minor)) * 0.30);
          topoBase = mix(topoBase, vec3(0.06, 0.08, 0.12), (1.0 - smoothstep(0.8, 1.8, major)) * 0.70);
        }
        topoBase = mix(topoBase, vec3(0.06, 0.62, 0.98), smoothstep(0.18, 0.45, water) * 0.88);
        return topoBase;
      }

      // Height-Based Valley Mist + Aerial Perspective
      vec3 haze(vec3 color) {
        float dist = length(cameraPosition - vWorldPos);
        if (uStyleMode == 0) {
          // Valley mist settles gently in lowlands & fades with altitude so peaks pop
          float heightFactor = exp(-max(vWorldPos.y, 0.0) * 0.014);
          float valleyMist = (1.0 - exp(-dist * 0.00065)) * heightFactor * 0.48;
          color = mix(color, uMistColor, clamp(valleyMist, 0.0, 0.55));

          // Distant aerial perspective (cool blue shift with distance)
          float aerial = 1.0 - exp(-pow(dist * uFogDensity, 1.5));
          color = mix(color, uFogColor, clamp(aerial, 0.0, 0.90));
        } else {
          float density = (uStyleMode == 1) ? uFogDensity * 0.34 : uFogDensity * 0.22;
          float fogFactor = 1.0 - exp(-pow(dist * density, 1.5));
          color = mix(color, uFogColor, clamp(fogFactor, 0.0, 0.88));
        }
        return color;
      }

#ifndef SIMPLE_GROUND
      void main() {
        // By an ice wall the ground ends at the front line: the grid's triangles go on down to the
        // sea bed, and would stand before the wall as ramps. iceScenery.js draws the wall, and the
        // ground at its top with this same shader (ICE_CAP), which reaches out over the line.
        // Only ground that may have a front is given this (ICE_FRONT, set in createEarth.js): on a phone a
        // discard costs time even where it is never reached.
        float byWall = 0.0; // 1 within a few cells of a wall
        float atEdge = 0.0; // 1 on the last cells of ice, where the height map falls to the sea bed
#if defined(ICE_FRONT) || defined(ICE_CAP)
        if (uHasEdge == 1) {
          vec2 edge = texture2D(uEdge, vUv).rg;
#ifndef ICE_CAP
          if (edge.g > 0.5 && edge.r < 0.5 && vWorldPos.y > 0.0) discard;
#endif
          byWall = step(0.5, edge.g);
          atEdge = byWall * (1.0 - smoothstep(0.94, 1.0, edge.r));
        }
#endif

        vec4 m = texture2D(uMasks, vUv);
        float riverWet = m.r;
        float lake = m.g;
        float curvAO = m.b;     // 0 = deep gully, 0.5 = flat, 1 = sharp ridge
        float moisture = m.a;

        vec3 nTex = computeHeightTexNormal(vWorldPos.xz);
        vec3 nSmooth = normalize(mix(normalize(vNormalW), nTex, 0.88));
        // The drop to the sea bed is the wall's: the ice at its top is level
        if (atEdge > 0.0) nSmooth = normalize(mix(nSmooth, vec3(0.0, 1.0, 0.0), atEdge));
        vec3 nFlat = normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)));
        vec3 baseN = (uStyleMode == 1) ? nFlat : nSmooth;

        float baseSlope = 1.0 - clamp(baseN.y, 0.0, 1.0);
        float elev = vElevRaw;
        float hNorm = clamp(elev / max(uMaxElev, 1.0), 0.0, 1.0);
        // Dry ground below sea level (the lake mask marks it: NOT_SEA_MASK in vehiclePhysics.js)
        // is coloured as the inland ground it is, not as the beach and sea bed its height suggests
        if (lake > 0.05 && lake < 0.35) elev = max(elev, 9.0);
        // The shore goes by real metres, or a beach on the map would reach 250 m up. (A world without
        // climate has no scale to go by.)
        float realElev = uHasClimate == 1 ? elev * uMetresPerUnit : elev;

        // Triplanar rock & soil detail normal in High-Detail mode
        float rockMask = smoothstep(0.08, 0.22, baseSlope) * smoothstep(1.2, 6.5, elev);
        float groundMask = (1.0 - rockMask) * smoothstep(2.0, 7.0, realElev);
        vec3 N = (uStyleMode == 0)
          ? perturbTriplanarNormal(vWorldPos, baseN, rockMask, groundMask)
          : baseN;

        // Multi-scale painterly/natural ground variation
        float macroNoise = fbm3(vWorldPos.xz * 0.008);
        float midNoise = fbm3(vWorldPos.xz * 0.045);
        float fineNoise = vnoise(vWorldPos.xz * 0.35);

        // --- Rich Natural Albedo Palette (Climate-Driven when WorldClim data is present!) ---
        vec3 seabed     = vec3(0.08, 0.19, 0.28);
        vec3 wetSand    = vec3(0.55, 0.49, 0.36);
        vec3 drySand    = vec3(0.82, 0.75, 0.56);
        vec3 aridSteppe = vec3(0.71, 0.62, 0.38);
        vec3 warmScrub  = vec3(0.56, 0.55, 0.30);
        vec3 meadow     = vec3(0.30, 0.51, 0.22);
        vec3 lushMoss   = vec3(0.16, 0.37, 0.18);
        vec3 borealPine = vec3(0.19, 0.31, 0.19);
        vec3 alpineTund = vec3(0.42, 0.44, 0.32);

        // Layered sedimentary & granite rock colors
        vec3 rockDark   = vec3(0.24, 0.24, 0.27);
        vec3 rockWarm   = vec3(0.52, 0.43, 0.33);
        vec3 rockSlate  = vec3(0.37, 0.41, 0.46);
        vec3 snowCol    = vec3(0.95, 0.97, 1.00);

        float tempC = 14.0 - hNorm * 18.0;
        float precipNorm = moisture;
        vec4 cl = vec4(0.0);
        if (uHasClimate == 1) {
          cl = texture2D(uClimate, vUv);
          tempC = mix(uTempRange.x, uTempRange.y, cl.r);
          float precipMm = mix(uPrecipRange.x, uPrecipRange.y, cl.g);
          precipNorm = clamp(precipMm / 650.0, 0.0, 1.0);
        }

        // Bedrock: how much of each rock type lies under this spot. The lookup is nudged by
        // noise so the coarse map's boundaries come out ragged, and the weights are sharpened
        // so a hillside reads as one rock, not a blend.
        float wGranite = 0.0;
        float wVolcanic = 0.0;
        float wLime = 0.0;
        float wMeta = 0.0;
        float youngLava = 0.0;
        float saltPan = 0.0;
        float sinter = 0.0;
        if (uHasRock == 1) {
          vec2 nudge = (vec2(fbm3(vWorldPos.xz * 0.011), fbm3(vWorldPos.zx * 0.011 + 31.7)) - 0.5) * (90.0 / uWorldSpan);
          vec4 rk = texture2D(uRock, clamp(vUv + nudge, 0.0, 1.0));
          // Cones are small and exact: read them without the nudge
          vec4 rkExact = texture2D(uRock, vUv);
          youngLava = smoothstep(0.84, 0.98, rkExact.g);
          // Likewise a dry basin floor (limestone channel above the regional cap, see basins.py)
          saltPan = smoothstep(0.84, 0.98, rkExact.b);
          // ...and the mineral crust around a hot spring (granite channel, see volcano.py)
          sinter = smoothstep(0.84, 0.98, rkExact.r);
          wGranite = smoothstep(0.18, 0.5, rk.r);
          wVolcanic = max(smoothstep(0.18, 0.5, rk.g), youngLava);
          wLime = smoothstep(0.18, 0.5, rk.b);
          wMeta = smoothstep(0.18, 0.5, rk.a);
          float wSum = max(1.0, wGranite + wVolcanic + wLime + wMeta);
          wGranite /= wSum; wVolcanic /= wSum; wLime /= wSum; wMeta /= wSum;
        }
        float wRock = wGranite + wVolcanic + wLime + wMeta;

        // Biome ground blend driven by temperature + precipitation + riparian wetness
        float effMoist = clamp(mix(moisture, precipNorm, uHasClimate == 1 ? 0.55 : 0.0) + riverWet * 0.45, 0.0, 1.0);
        vec3 warmGround = mix(aridSteppe, warmScrub, smoothstep(0.18, 0.48, effMoist));
        vec3 lushGround = mix(meadow, lushMoss, smoothstep(0.52, 0.88, effMoist));
        vec3 desertSand  = vec3(0.87, 0.72, 0.46);
        vec3 desertDune  = vec3(0.79, 0.59, 0.34);
        vec3 redMesa     = vec3(0.64, 0.33, 0.21);
        vec3 tundraMoss  = vec3(0.46, 0.43, 0.29);
        vec3 glacierIce  = vec3(0.73, 0.88, 0.96);

        float desertMask = 0.0;
        float lowShore = 0.0; // how much of the land here has no beach: a marsh or a mangrove
        float glacierMask = 0.0;
        // Earth only (uEarthIce): warmest month, ice from the ice class or the map, and the edge's wobble
        float summerC = 20.0;
        float iceMask = 0.0;
        float coldSnow = 0.0; // cold ground beside mapped glaciers: snow, not ice
        float groundSnow = 0.0; // snow on mapped ground, whether or not there is ice on it as well
        float bareGroundEarth = 0.0; // ground BedMachine maps as free of ice
        float edgeWobble = 0.0;
        float iceAlpha = 1.0;
        float iceCode = 0.0;
        vec3 grassCol = mix(warmGround, lushGround, smoothstep(0.30, 0.65, effMoist));
        if (uHasClimate == 1) {
          // True Hot Sand Desert (Sahara / Namib / Arabian ergs with subtle wind ripples!)
          desertMask = smoothstep(12.0, 20.0, tempC) * (1.0 - smoothstep(0.16, 0.46, precipNorm));
          // What grows here (landLooks.js); where that is known, it says what is desert. Nothing
          // grows on the beach and the sea bed, and the noise takes time. The topographic style (2)
          // keeps its own colours
          vec4 lookGround = vec4(0.0);
          vec3 lookKnown = vec3(0.0);
          if (uStyleMode != 2 && lowShoreShare(realElev) > 0.0) {
            blendLooks(lookUv(vUv, vWorldPos.xz), midNoise, lookGround, lookKnown);
            // On a beach the look has no part in the colours
            if (realElev <= 1.0 && lookKnown.z == 0.0) {
              lookGround = vec4(0.0);
              lookKnown = vec3(0.0);
            }
            lowShore = lookKnown.z;
          }
          desertMask = desertMask * (1.0 - lookKnown.x) + lookKnown.y;
          float duneRipple = 0.5 + 0.5 * sin(vWorldPos.x * 0.16 + vWorldPos.z * 0.09 + macroNoise * 4.5);
          vec3 duneCol = mix(desertDune, desertSand, duneRipple * 0.55 + midNoise * 0.45);
          // Warm dry steppe -> true golden desert sand
          float warmDry = smoothstep(9.0, 17.0, tempC) * (1.0 - smoothstep(0.22, 0.54, precipNorm));
          grassCol = mix(grassCol, aridSteppe * 1.04, warmDry * 0.78);
          grassCol = mix(grassCol, duneCol, desertMask * 0.95);
          // Cool boreal pine -> mossy lichen tundra
          float coolBoreal = (1.0 - smoothstep(2.0, 9.5, tempC)) * smoothstep(0.25, 0.65, effMoist);
          grassCol = mix(grassCol, borealPine, coolBoreal * 0.62);
          float coldTundra = 1.0 - smoothstep(-1.5, 4.2, tempC);
          grassCol = mix(grassCol, mix(tundraMoss, alpineTund, midNoise), coldTundra * 0.85);
          grassCol = grassCol * (1.0 - lookGround.a) + lookGround.rgb;
          if (uEarthIce == 1) {
            // Earth: the ice sheets as BedMachine maps them, elsewhere the mapped glaciers or, on a
            // tile without a map, where summer stays cold
            summerC = iceSummerC(tempC, cl.b);
            edgeWobble = iceEdgeWobble(macroNoise, midNoise);
            iceAlpha = cl.a;
            iceCode = texture2D(uIceLayer, vUv).r;
            iceMask = earthIceMask(iceAlpha, iceCode, summerC, edgeWobble);
            // At the water the ice class is blended with the sea's: some ice there is ice
            if (byWall > 0.0) iceMask = max(iceMask, smoothstep(0.0, 0.1, iceShareAt(iceAlpha, iceCode)));
#ifdef ICE_CAP
            iceMask = max(iceMask, vRim);
#endif
            coldSnow = coldGroundSnow(iceAlpha, iceCode, summerC, edgeWobble, iceMask);
            glacierMask = iceMask + coldSnow;
            bareGroundEarth = earthBareGround(iceAlpha, iceMask);
          } else {
            // Off Earth: ice where summer never frees the ground of snow, right down to sea level
            glacierMask = summerGuess(iceSummerC(tempC, uSeasonFixed >= 0.0 ? uSeasonFixed : cl.b), iceEdgeWobble(macroNoise, midNoise));
          }
          grassCol = mix(grassCol, mix(snowCol * 0.94, glacierIce, midNoise * 0.35), glacierMask * 0.96);
        } else {
          grassCol = mix(grassCol, alpineTund, smoothstep(0.42, 0.72, hNorm));
        }
        // Natural soil & clover mottling at 3 scales (breaks up flat green)
        grassCol = mix(grassCol * 0.84, grassCol * 1.13, macroNoise * 0.55 + midNoise * 0.30 + fineNoise * 0.15);

        // Beach transition (wet shore -> dry sand -> grass/desert/glacier)
        vec3 sandCol = mix(wetSand, drySand, smoothstep(0.3, 2.8, realElev));
        // Beaches are ground-up bedrock: black on volcanic coasts, near-white on limestone
        sandCol = mix(sandCol, vec3(0.15, 0.14, 0.15), wVolcanic * 0.85);
        sandCol = mix(sandCol, vec3(0.93, 0.90, 0.80), wLime * 0.6);
        sandCol = mix(sandCol, glacierIce * 0.95, glacierMask * 0.85);
        vec3 albedo = mix(seabed, sandCol, smoothstep(-5.0, 0.8, elev));
        float inland = mix(smoothstep(2.0, 7.5, realElev), lowShoreShare(realElev), lowShore);
        albedo = mix(albedo, grassCol, inland);

        // Detailed stratified rock on slopes & high peaks (red sandstone mesas in deserts, glacial blue ice in polar!)
        float strataBand = rockPattern(vec2(vWorldPos.x * 0.08 + vWorldPos.z * 0.08, vWorldPos.y * 0.14));
        float coldRockT = (uHasClimate == 1) ? (1.0 - smoothstep(0.0, 14.0, tempC)) : smoothstep(0.30, 0.78, hNorm);
        vec3 rockCol = mix(rockWarm, rockSlate, coldRockT);
        rockCol = mix(rockCol, redMesa, desertMask * 0.78);
        if (uRedRock > 0.0) {
          // Flat-lying beds: each height has its own layer, from dark red shale to pale cap rock
          float bed = vnoise(vec2(vWorldPos.y * 0.05, 3.7)) * 0.7 + vnoise(vec2(vWorldPos.y * 0.21, 8.1)) * 0.3;
          vec3 beds = mix(vec3(0.47, 0.22, 0.16), redMesa, smoothstep(0.25, 0.5, bed));
          beds = mix(beds, vec3(0.80, 0.63, 0.47), smoothstep(0.6, 0.78, bed));
          rockCol = mix(rockCol, beds, uRedRock);
        }
        rockCol = mix(rockDark, rockCol * 1.16, strataBand);
        if (wRock > 0.01) {
          vec3 wp = vWorldPos;
          // Stripes finer than a pixel shimmer into moiré from afar: fade each pattern to its
          // average as its wavelength nears the size of a pixel on the ground
          vec3 fw = fwidth(wp);
          float pxSize = max(fw.x, max(fw.y, fw.z));
          float fineFade = 1.0 - smoothstep(0.25, 1.1, pxSize * 2.0);
          float bandFade = 1.0 - smoothstep(0.25, 1.1, pxSize * 1.2);
          float speck = mix(0.5, vnoise(wp.xz * 2.3 + wp.y * 1.7), fineFade);
          float joints = rockPattern(vec2(wp.x * 0.05 - wp.z * 0.03, wp.y * 0.05 + wp.z * 0.04));
          // Granite: pale, speckled, broken by widely spaced joints into rounded blocks
          vec3 granite = mix(vec3(0.40, 0.37, 0.36), vec3(0.74, 0.69, 0.65), joints * 0.7 + speck * 0.3);
          granite = mix(granite, vec3(0.80, 0.66, 0.60), smoothstep(0.55, 0.9, midNoise) * 0.35);
          // Basalt: near black, in vertical columns on cliffs and rubbly on gentle ground
          float columns = 0.5 + 0.5 * fineFade * sin((wp.x * 0.83 + wp.z * 0.71) * 1.9 + fbm3(wp.xz * 0.05) * 5.0);
          vec3 basalt = mix(vec3(0.09, 0.09, 0.10), vec3(0.25, 0.23, 0.22), mix(speck, columns, smoothstep(0.25, 0.5, baseSlope) * 0.75));
          // A young cone is loose cinder: rust red where it oxidised, black ash elsewhere
          vec3 cinder = mix(vec3(0.11, 0.10, 0.10), vec3(0.36, 0.18, 0.13), smoothstep(0.42, 0.78, fbm3(wp.xz * 0.02 + 11.0)));
          basalt = mix(basalt, cinder * (0.8 + 0.4 * speck), youngLava);
          // Limestone: cream to pale grey in thin, even, level beds, streaked dark by rain
          float beds = 0.5 + 0.5 * bandFade * sin(wp.y * 1.15 + fbm3(wp.xz * 0.02) * 2.4);
          float streaks = fbm3(vec2((wp.x + wp.z) * 0.4, wp.y * 0.05));
          vec3 lime = mix(vec3(0.62, 0.61, 0.57), vec3(0.90, 0.87, 0.78), beds * 0.6 + 0.4) * mix(0.78, 1.0, streaks);
          // Slate and schist: blue-grey sheets tilted steeply, with a faint sheen
          float folia = 0.5 + 0.5 * bandFade * sin(dot(wp, vec3(0.55, 0.80, 0.35)) * 1.5 + fbm3(wp.xz * 0.03) * 3.0);
          vec3 slate = mix(vec3(0.17, 0.20, 0.25), vec3(0.42, 0.47, 0.54), folia);
          vec3 typed = (granite * wGranite + basalt * wVolcanic + lime * wLime + slate * wMeta) / wRock;
          rockCol = mix(rockCol, typed, wRock);
        }
        // Darken rock crevices using fine rock noise + cavity AO
        rockCol *= (0.72 + 0.42 * curvAO);
        // Steep slopes on polar ice sheets expose gleaming pale-blue glacier ice + dark nunatak rock
        vec3 glacialSlope = mix(glacierIce, rockCol, smoothstep(0.28, 0.52, baseSlope));
        rockCol = mix(rockCol, glacialSlope, (glacierMask - coldSnow) * 0.82); // no blue ice under plain snow
        // High-altitude rocky scree even on moderate slopes (suppressed on flat sandy deserts & glaciers)
        float screeMask = clamp(rockMask * (1.0 - desertMask * 0.45) + smoothstep(0.58, 0.82, hNorm) * 0.65 * (1.0 - desertMask * 0.6), 0.0, 1.0);
        // Granite and limestone crop out through thin soil; a young cone is bare all over
        screeMask = clamp(screeMask + (wGranite + wLime) * 0.22 * smoothstep(0.03, 0.14, baseSlope), 0.0, 1.0);
        screeMask = max(screeMask, youngLava * smoothstep(1.0, 4.0, elev) * 0.94);
        // Thin or absent plant cover lets the bedrock colour the ground itself
        float bareGround = clamp(desertMask * 0.55 + (1.0 - smoothstep(0.15, 0.5, effMoist)) * 0.25, 0.0, 1.0) * wRock;
        albedo = mix(albedo, mix(albedo, rockCol, 0.6), bareGround * inland);
        // Red rock weathers to red soil: tint thinly covered ground with it
        albedo = mix(albedo, mix(albedo, redMesa * 1.08, 0.45), uRedRock * (1.0 - smoothstep(0.25, 0.7, effMoist)));
        albedo = mix(albedo, rockCol, screeMask);
        // Ice-free ground among the ice sheets: where summer is too cold for tundra, bare rock
        float coldRock = bareGroundEarth * (1.0 - smoothstep(1.0, 5.0, summerC)) * inland;
        if (coldRock > 0.001) {
          vec3 iceFree = mix(rubbleColor(vWorldPos.xz, macroNoise), rockCol, smoothstep(0.10, 0.30, baseSlope));
          albedo = mix(albedo, iceFree, coldRock * 0.92);
        }
        // Salt flat: blinding white crust broken into polygons by darker, damp cracks
        if (saltPan > 0.01) {
          float cell = vnoise(vWorldPos.xz * 0.22) * 0.6 + vnoise(vWorldPos.xz * 0.51 + 9.3) * 0.4;
          float crackLine = 1.0 - smoothstep(0.0, 0.05, abs(cell - 0.5));
          vec3 salt = mix(vec3(0.93, 0.92, 0.88), vec3(0.80, 0.76, 0.68), macroNoise * 0.6);
          salt = mix(salt, vec3(0.55, 0.50, 0.44), crackLine * 0.55);
          albedo = mix(albedo, salt, saltPan * smoothstep(0.2, 0.6, elev));
        }
        // Hot spring: pale silica crust, stained orange and rust where warm water runs over it
        if (sinter > 0.01) {
          vec3 crust = mix(vec3(0.90, 0.88, 0.82), vec3(0.74, 0.70, 0.62), macroNoise * 0.6);
          float mats = smoothstep(0.45, 0.68, vnoise(vWorldPos.xz * 0.07) * 0.6 + vnoise(vWorldPos.xz * 0.27 + 4.0) * 0.4);
          crust = mix(crust, mix(vec3(0.86, 0.52, 0.12), vec3(0.56, 0.25, 0.08), fineNoise), mats * 0.75);
          albedo = mix(albedo, crust, sinter);
        }

        // Snow & Polar Ice accumulation (polar ice sheets reach sea level; other snow the warmest month: snowLine.js)
        float snowMask = 0.0;
        if (uHasClimate == 1) {
          // By the warmest month, not the year's mean: a cold winter does not keep a forest white
          float snowSummerC = iceSummerC(tempC, uSeasonFixed >= 0.0 ? uSeasonFixed : cl.b);
          float alpineSnow = snowShare(snowSummerC, realElev, uSnowShiftC, macroNoise) * smoothstep(0.4, 3.5, elev);
          // Cold alone would bury the ice-free ground: only drifts lie there
          float drifts = smoothstep(0.52, 0.72, fbm3(vWorldPos.xz * 0.03 + 9.0)) * 0.55;
          alpineSnow *= mix(1.0, drifts, bareGroundEarth);
          float polarSnow = glacierMask * smoothstep(0.4, 3.5, elev);
          snowMask = max(alpineSnow, polarSnow);
          snowMask *= (1.0 - smoothstep(0.22, 0.44, baseSlope));
          // Beside mapped glaciers cold ground stays white where the guess had ice on it: on the ice
          // sheets' slopes, above the sea and off the lakes. The snow goes on under the ice: if it gave
          // way to it as coldSnow does, a line of rock would show along the edge
          if (isInventory(iceAlpha, iceCode) > 0.5) {
            float coldLimits = (1.0 - smoothstep(0.30, 0.48, baseSlope)) * smoothstep(-0.3, 0.6, elev) * (1.0 - smoothstep(0.35, 0.6, lake));
            groundSnow = max(alpineSnow * (1.0 - smoothstep(0.22, 0.44, baseSlope)), summerGuess(summerC, edgeWobble) * coldLimits);
            snowMask = max(snowMask, groundSnow);
          }
        } else {
          float snowLine = 0.62 + (macroNoise - 0.5) * 0.10 + (1.0 - moisture) * 0.06;
          snowMask = smoothstep(snowLine, snowLine + 0.13, hNorm) * (1.0 - smoothstep(0.18, 0.36, baseSlope));
        }
        snowMask *= 1.0 - sinter; // warm ground around a hot spring holds no snow
        albedo = mix(albedo, snowCol, snowMask);

        // Earth: the ice sheet's surface, nunataks, ice front and moraine (iceShading.js)
        float iceSurf = 0.0;
        if (uHasClimate == 1 && uEarthIce == 1) {
          // Derivatives first, for every fragment: fwidth inside a branch that neighbouring pixels
          // take differently is undefined
          vec3 iceFw = fwidth(vWorldPos);
          float crevPhase = iceCrevassePhase(vWorldPos);
          float crevFw = fwidth(crevPhase);
          vec3 across = dFdx(vWorldPos);
          vec3 up = dFdy(vWorldPos);
          float mountainNoise = midNoise * 2.4 + fineNoise * 0.4;
          float mountainPhase = mountainCrevassePhase(vWorldPos, mountainNoise);
          float mountainFw = fwidth(mountainPhase);
          float mountainGrad = mountainPhaseGradient(baseN, groundGradient(across.xz, up.xz, dFdx(mountainNoise), dFdy(mountainNoise)));
          float inventory = isInventory(iceAlpha, iceCode);
          // Nunataks: steep rock pokes through the ice (not the calving face)
          float cliffFace = iceCliffFace(baseSlope, elev);
          float steep = smoothstep(0.30, 0.48, baseSlope) * (1.0 - cliffFace);
          float nunatak = steep;
          // Mountains are drawn steeper than they are, and the glacier outlines leave the rock out
          // already: only the very steepest ice shows it
          if (inventory > 0.5) nunatak = smoothstep(0.60, 0.72, baseSlope) * (1.0 - cliffFace);
#ifdef ICE_CAP
          if (vRim > 0.0) steep = nunatak = 0.0; // the broken edge is steep too, but it is ice
#endif
          // The surface's noise only where there is ice (most of Earth has none)
          if (iceMask > 0.001) {
            // By a wall the height map falls to the sea bed, but the ice is level there
            float face = inventory > 0.5 && atEdge < 1.0 ? iceFaceAt(vWorldPos.xz) * (1.0 - atEdge) : 0.0;
            vec3 iceCol = iceSurfaceColor(vWorldPos, iceFw, inventory > 0.5 ? mountainPhase : crevPhase,
                                          inventory > 0.5 ? mountainFw : crevFw, baseN,
                                          summerC, macroNoise, midNoise, fineNoise, cliffFace,
                                          inventory, baseSlope, face, mountainGrad);
            iceSurf = iceMask * smoothstep(-0.3, 0.6, elev) * (1.0 - nunatak) * (1.0 - smoothstep(0.35, 0.6, lake));
            albedo = mix(albedo, rockCol, iceMask * nunatak * smoothstep(0.5, 2.0, elev));
            albedo = mix(albedo, iceCol, iceSurf);
            // The rock's relief lies deep under a glacier
            if (inventory > 0.5) N = normalize(mix(N, baseN, iceSurf * rockMask * 0.8));
          }

          // Moraine is on land and outside full ice: the sea and the ice interior skip its taps, as
          // does ground under snow, which hides the rubble
          if (elev > 0.5 && iceMask < 0.99 && groundSnow < 1.0) {
            float bandPos;
            float moraine = moraineAmount(uClimate, uIceLayer, vUv, 1.0 / uWorldSpan, iceMask, iceAlpha,
                                          iceCode, summerC, edgeWobble, elev, bandPos);
            // It hides it by the snow that goes on under the ice for the same reason
            moraine *= 1.0 - groundSnow;
            if (moraine > 0.01) {
              float flowAmt = smoothstep(0.004, 0.03, length(baseN.xz));
              albedo = mix(albedo, moraineColor(vWorldPos.xz, bandPos, flowAmt), moraine * (1.0 - steep * 0.5));
            }
          }
        }

        // Wet riverbanks & gravel bed under the 3D flowing river ribbons
        float wetSpec = 0.0;
        if (riverWet > 0.05 && elev > -1.0) {
          vec3 wetPebbles = mix(vec3(0.24, 0.23, 0.20), vec3(0.38, 0.35, 0.30), fineNoise);
          float bankMask = smoothstep(0.06, 0.45, riverWet);
          albedo = mix(albedo, wetPebbles, bankMask * 0.82);
          wetSpec = bankMask * 0.45;
        }
        // Underwater lakebeds get dark rocky silt beneath the real 3D flat lake mesh
        if (lake > 0.35 && elev > 0.0) {
          vec3 lakeBed = mix(vec3(0.22, 0.24, 0.21), vec3(0.12, 0.16, 0.18), fineNoise);
          lakeBed = mix(lakeBed, vec3(0.84, 0.56, 0.14), sinter); // a hot pool's bed is bright with mats
          albedo = mix(albedo, lakeBed, smoothstep(0.35, 0.7, lake) * 0.85);
          wetSpec = max(wetSpec, 0.35);
        }

        // Geological cavity AO (darkens gullies & river valleys, brightens exposed ridges)
        float ao = mix(0.66, 1.12, curvAO);

        // --- Lighting & Real Cast Shadows ---
        vec3 sunDir = normalize(uSunDir);
        float NdotL = max(dot(N, sunDir), 0.0);
        vec3 sunColor = mix(vec3(1.0, 0.72, 0.46), vec3(1.0, 0.96, 0.89), smoothstep(0.10, 0.52, sunDir.y));
        vec3 skyAmbient = mix(vec3(0.28, 0.36, 0.52), vec3(0.42, 0.58, 0.80), smoothstep(0.10, 0.52, sunDir.y));
        vec3 bounceLight = vec3(0.26, 0.24, 0.18) * (0.5 - 0.5 * N.y);

        vec3 color;
        if (uStyleMode == 0) {
          // Real ray-marched mountain cast shadows + gentle drifting cloud shadows
          float mtnShadow = computeMountainShadow(vWorldPos, sunDir);
          float cloudVal = fbm3(vWorldPos.xz * 0.0018 + vec2(uTime * 0.008, uTime * 0.004));
          float cloudShadow = mix(0.74, 1.0, smoothstep(0.38, 0.62, cloudVal));

          float directShadow = mtnShadow * cloudShadow;
          vec3 direct = sunColor * NdotL * directShadow * 1.38;
          vec3 ambient = (skyAmbient * (0.42 + 0.58 * max(N.y, 0.0)) + bounceLight) * ao * 0.68;

          // Subtle Blinn-Phong specular on wet riverbanks, snow & sunlit rock
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 H = normalize(sunDir + V);
          float specPow = mix(24.0, 64.0, wetSpec);
          float specAmt = (wetSpec * 0.65 + max(snowMask, iceSurf) * 0.22 + rockMask * (0.08 + wMeta * 0.16));
          vec3 spec = sunColor * pow(max(dot(N, H), 0.0), specPow) * specAmt * directShadow;

          color = albedo * (ambient + direct) + spec;
        } else if (uStyleMode == 1) {
          // Crisp Faceted Diorama mode
          float mtnShadow = computeMountainShadow(vWorldPos, sunDir);
          color = facetedLook(albedo, NdotL, mtnShadow, sunColor, curvAO);
        } else {
          color = topoLook(albedo, NdotL, baseSlope, elev, max(riverWet, lake));
        }

        color = haze(color);

        // Not-yet-synthesized "ghost" tiles (climate alpha 0) read as hazy, washed-out terrain.
        // (On Earth the alpha is the ice class, and Earth has no ghosts.)
        if (uEarthIce == 0) {
          float ghostAmt = 1.0 - texture2D(uClimate, vUv).a;
          if (ghostAmt > 0.01) {
            vec3 washed = mix(vec3(dot(color, vec3(0.30, 0.59, 0.11))), uMistColor, 0.42);
            color = mix(color, washed, ghostAmt * 0.72);
          }
        }
        gl_FragColor = vec4(color, 1.0);
      }
#else // the simple ground
      // The ground for a slow phone (groundDetail.js): the full one's colours, by the same rules, from
      // two noises instead of dozens. No relief finer than the height map, no mountain shadows, no
      // cracks in the ice, no moraine, and rock types only by climate.
      void main() {
        float byWall = 0.0;
        float atEdge = 0.0;
#if defined(ICE_FRONT) || defined(ICE_CAP)
        if (uHasEdge == 1) {
          vec2 edge = texture2D(uEdge, vUv).rg;
#ifndef ICE_CAP
          if (edge.g > 0.5 && edge.r < 0.5 && vWorldPos.y > 0.0) discard;
#endif
          byWall = step(0.5, edge.g);
          atEdge = byWall * (1.0 - smoothstep(0.94, 1.0, edge.r));
        }
#endif
        vec4 m = texture2D(uMasks, vUv);
        float riverWet = m.r;
        float lake = m.g;
        float curvAO = m.b;
        float moisture = m.a;

        vec3 N = (uStyleMode == 1)
          ? normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos)))
          : normalize(mix(normalize(vNormalW), computeHeightTexNormal(vWorldPos.xz), 0.88));
        if (atEdge > 0.0) N = normalize(mix(N, vec3(0.0, 1.0, 0.0), atEdge));
        float slope = 1.0 - clamp(N.y, 0.0, 1.0);
        float elev = vElevRaw;
        float hNorm = clamp(elev / max(uMaxElev, 1.0), 0.0, 1.0);
        if (lake > 0.05 && lake < 0.35) elev = max(elev, 9.0);
        float realElev = uHasClimate == 1 ? elev * uMetresPerUnit : elev;
        float rockMask = smoothstep(0.08, 0.22, slope) * smoothstep(1.2, 6.5, elev);

        // As fbm3's range, 0 to 0.875
        float macroNoise = 0.875 * vnoise(vWorldPos.xz * 0.012);
        float midNoise = 0.875 * vnoise(vWorldPos.xz * 0.07);

        vec3 snowCol = vec3(0.95, 0.97, 1.00);
        vec3 glacierIce = vec3(0.73, 0.88, 0.96);
        float tempC = 14.0 - hNorm * 18.0;
        float precipNorm = moisture;
        vec4 cl = vec4(0.0);
        if (uHasClimate == 1) {
          cl = texture2D(uClimate, vUv);
          tempC = mix(uTempRange.x, uTempRange.y, cl.r);
          precipNorm = clamp(mix(uPrecipRange.x, uPrecipRange.y, cl.g) / 650.0, 0.0, 1.0);
        }
        float effMoist = clamp(mix(moisture, precipNorm, uHasClimate == 1 ? 0.55 : 0.0) + riverWet * 0.45, 0.0, 1.0);

        // What grows
        vec3 warmGround = mix(vec3(0.71, 0.62, 0.38), vec3(0.56, 0.55, 0.30), smoothstep(0.18, 0.48, effMoist));
        vec3 lushGround = mix(vec3(0.30, 0.51, 0.22), vec3(0.16, 0.37, 0.18), smoothstep(0.52, 0.88, effMoist));
        vec3 grassCol = mix(warmGround, lushGround, smoothstep(0.30, 0.65, effMoist));
        float desertMask = 0.0;
        float lowShore = 0.0;
        float iceMask = 0.0;
        float whiteMask = 0.0; // ice, or ground that summer never frees of snow
        float bareRock = 0.0;
        float snowMask = 0.0;
        if (uHasClimate == 1) {
          vec4 lookGround = vec4(0.0);
          vec3 lookKnown = vec3(0.0);
          if (uStyleMode != 2 && lowShoreShare(realElev) > 0.0) {
            blendLooks(vUv, midNoise, lookGround, lookKnown);
            if (realElev <= 1.0 && lookKnown.z == 0.0) {
              lookGround = vec4(0.0);
              lookKnown = vec3(0.0);
            }
            lowShore = lookKnown.z;
          }
          desertMask = smoothstep(12.0, 20.0, tempC) * (1.0 - smoothstep(0.16, 0.46, precipNorm));
          desertMask = desertMask * (1.0 - lookKnown.x) + lookKnown.y;
          grassCol = mix(grassCol, mix(vec3(0.79, 0.59, 0.34), vec3(0.87, 0.72, 0.46), 0.25 + midNoise * 0.5), desertMask * 0.95);
          grassCol = mix(grassCol, vec3(0.19, 0.31, 0.19), (1.0 - smoothstep(2.0, 9.5, tempC)) * smoothstep(0.25, 0.65, effMoist) * 0.62);
          grassCol = mix(grassCol, mix(vec3(0.46, 0.43, 0.29), vec3(0.42, 0.44, 0.32), midNoise), (1.0 - smoothstep(-1.5, 4.2, tempC)) * 0.85);
          grassCol = grassCol * (1.0 - lookGround.a) + lookGround.rgb;

          float summerC = iceSummerC(tempC, uSeasonFixed >= 0.0 ? uSeasonFixed : cl.b);
          float wobble = iceEdgeWobble(macroNoise, midNoise);
          float bareGround = 0.0;
          if (uEarthIce == 1) {
            float iceSummer = iceSummerC(tempC, cl.b);
            float iceCode = texture2D(uIceLayer, vUv).r;
            iceMask = earthIceMask(cl.a, iceCode, iceSummer, wobble);
            if (byWall > 0.0) iceMask = max(iceMask, smoothstep(0.0, 0.1, iceShareAt(cl.a, iceCode)));
#ifdef ICE_CAP
            iceMask = max(iceMask, vRim);
#endif
            whiteMask = iceMask + coldGroundSnow(cl.a, iceCode, iceSummer, wobble, iceMask);
            bareGround = earthBareGround(cl.a, iceMask);
            bareRock = bareGround * (1.0 - smoothstep(1.0, 5.0, iceSummer));
          } else {
            whiteMask = summerGuess(summerC, wobble);
            iceMask = whiteMask;
          }
          grassCol = mix(grassCol, mix(snowCol * 0.94, glacierIce, midNoise * 0.35), whiteMask * 0.96);
          float alpineSnow = snowShare(summerC, realElev, uSnowShiftC, macroNoise) * smoothstep(0.4, 3.5, elev) * mix(1.0, 0.25, bareGround);
          snowMask = max(alpineSnow, whiteMask * smoothstep(0.4, 3.5, elev)) * (1.0 - smoothstep(0.22, 0.44, slope));
        } else {
          grassCol = mix(grassCol, vec3(0.42, 0.44, 0.32), smoothstep(0.42, 0.72, hNorm));
          float snowLine = 0.62 + (macroNoise - 0.5) * 0.10 + (1.0 - moisture) * 0.06;
          snowMask = smoothstep(snowLine, snowLine + 0.13, hNorm) * (1.0 - smoothstep(0.18, 0.36, slope));
        }
        grassCol *= 0.88 + macroNoise * 0.17 + midNoise * 0.12;

        // From the sea bed over the beach to the land
        vec3 sandCol = mix(vec3(0.55, 0.49, 0.36), vec3(0.82, 0.75, 0.56), smoothstep(0.3, 2.8, realElev));
        sandCol = mix(sandCol, glacierIce * 0.95, whiteMask * 0.85);
        vec3 albedo = mix(vec3(0.08, 0.19, 0.28), sandCol, smoothstep(-5.0, 0.8, elev));
        float inland = mix(smoothstep(2.0, 7.5, realElev), lowShoreShare(realElev), lowShore);
        albedo = mix(albedo, grassCol, inland);

        // Rock, in beds
        float coldRockT = (uHasClimate == 1) ? (1.0 - smoothstep(0.0, 14.0, tempC)) : smoothstep(0.30, 0.78, hNorm);
        vec3 redMesa = vec3(0.64, 0.33, 0.21);
        vec3 rockCol = mix(vec3(0.52, 0.43, 0.33), vec3(0.37, 0.41, 0.46), coldRockT);
        rockCol = mix(rockCol, redMesa, max(desertMask * 0.78, uRedRock));
        float beds = 0.38 + 0.22 * sin(vWorldPos.y * 0.36 + midNoise * 5.0);
        rockCol = mix(vec3(0.24, 0.24, 0.27), rockCol * 1.16, beds) * (0.72 + 0.42 * curvAO);
        rockCol = mix(rockCol, mix(glacierIce, rockCol, smoothstep(0.28, 0.52, slope)), iceMask * 0.82);
        float scree = clamp(rockMask * (1.0 - desertMask * 0.45) + smoothstep(0.58, 0.82, hNorm) * 0.65 * (1.0 - desertMask * 0.6), 0.0, 1.0);
        albedo = mix(albedo, mix(albedo, redMesa * 1.08, 0.45), uRedRock * (1.0 - smoothstep(0.25, 0.7, effMoist)));
        albedo = mix(albedo, rockCol, max(scree, bareRock * inland * 0.92));
        albedo = mix(albedo, snowCol, snowMask);

        // Glaciers, but for the steepest rock in them
        float iceShown = iceMask * smoothstep(-0.3, 0.6, elev) * (1.0 - smoothstep(0.60, 0.72, slope)) * (1.0 - smoothstep(0.35, 0.6, lake));
        albedo = mix(albedo, mix(snowCol * 0.97, glacierIce, 0.15 + midNoise * 0.35), iceShown);

        // Wet river banks, and the beds of lakes
        if (elev > -1.0) albedo = mix(albedo, vec3(0.31, 0.29, 0.25), smoothstep(0.06, 0.45, riverWet) * 0.82);
        if (elev > 0.0) albedo = mix(albedo, vec3(0.17, 0.20, 0.20), smoothstep(0.35, 0.7, lake) * 0.85);

        vec3 sunDir = normalize(uSunDir);
        float NdotL = max(dot(N, sunDir), 0.0);
        float high = smoothstep(0.10, 0.52, sunDir.y);
        vec3 sunColor = mix(vec3(1.0, 0.72, 0.46), vec3(1.0, 0.96, 0.89), high);
        vec3 color;
        if (uStyleMode == 0) {
          vec3 skyAmbient = mix(vec3(0.28, 0.36, 0.52), vec3(0.42, 0.58, 0.80), high);
          vec3 bounceLight = vec3(0.26, 0.24, 0.18) * (0.5 - 0.5 * N.y);
          vec3 ambient = (skyAmbient * (0.42 + 0.58 * max(N.y, 0.0)) + bounceLight) * mix(0.66, 1.12, curvAO) * 0.68;
          color = albedo * (ambient + sunColor * NdotL * 1.2); // 1.38 in the full one, less its clouds' shadows
        } else if (uStyleMode == 1) {
          color = facetedLook(albedo, NdotL, 1.0, sunColor, curvAO);
        } else {
          color = topoLook(albedo, NdotL, slope, elev, max(riverWet, lake));
        }
        gl_FragColor = vec4(haze(color), 1.0);
      }
#endif
    `,
    extensions: {
      derivatives: true,
    },
  });
}

/** SWELL_GLSL for the page: the two must agree. */
export function swellHeight(x, z, t) {
  return Math.sin(x * 0.045 + t * 0.68) * 0.24 + Math.cos(z * 0.055 - t * 0.54) * 0.2;
}

/** How high the sea's swell stands at `p`, a place on the water mesh before it is scaled. */
export const SWELL_GLSL = /* glsl */ `
float swell(vec2 p, float t) {
  // A slow swell (9 to 12 s per wave): faster reads as the whole sea sloshing in and out
  return sin(p.x * 0.045 + t * 0.68) * 0.24 + cos(p.y * 0.055 - t * 0.54) * 0.20;
}
`;

/**
 * Animated Ocean Water Plane with exact Float32 depth-based turquoise shallows,
 * moving wave ripples, Fresnel sky reflection, and shoreline foam.
 * @param {object | null} [seaIce]  the uniforms of createSeaIceScenery, for a sea that can have ice
 */
export function createWaterMaterial(heightFloatTex, maskTex, worldSpan, gridSize = 1024, seaIce = null) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    defines: seaIce ? { SEA_ICE: 1 } : {},
    uniforms: {
      ...seaIce,
      uHeightTex: { value: heightFloatTex },
      uMasks: { value: maskTex },
      // Where waves break (surf.js), over the same square
      uSurf: { value: calmTexture() },
      // Span, texel count and world-XZ centre of the height / mask textures
      uWorldSpan: { value: worldSpan },
      uGridSize: { value: gridSize },
      uCellReg: { value: 0 },
      uTexOrigin: { value: new THREE.Vector2(0, 0) },
      uSunDir: { value: new THREE.Vector3(0.65, 0.45, 0.45).normalize() },
      uFogColor: { value: new THREE.Color('#a8d0ea') },
      uFogDensity: { value: 0.00044 },
      uTime: { value: 0.0 },
      uStyleMode: { value: 0 },
      uVScale: { value: 1.0 },
      // 1 in the isometric view: no sea over ground at or above sea level, nor in river channels
      uLandCut: { value: 0.0 },
      // Where ice walls stand: as the ground's, and with ICE_FRONT too
      uEdge: { value: blankEdgeTexture() },
      uHasEdge: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uLandCut;
      varying vec3 vWorldPos;
      ${SWELL_GLSL}
      void main() {
        vec3 pos = position;
        pos.y += swell(pos.xz, uTime) * (1.0 - uLandCut);
        vec4 wp = modelMatrix * vec4(pos, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uHeightTex;
      uniform sampler2D uMasks;
      uniform sampler2D uSurf;
      uniform float uWorldSpan;
      uniform float uGridSize;
      uniform float uCellReg;
      uniform vec2 uTexOrigin;
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform float uTime;
      uniform int uStyleMode;
      uniform float uVScale;
      uniform float uLandCut;
#ifdef ICE_FRONT
      uniform sampler2D uEdge;
      uniform int uHasEdge;
#endif
#ifdef SEA_ICE
      uniform int uHasSeaIce;
${SEA_ICE_GLSL}
${SEA_ICE_LOOK_GLSL}
#else
${OPEN_SEA_GLSL}
#endif

      varying vec3 vWorldPos;

      float hash21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.53);
        return fract(p.x * p.y);
      }

      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
                   mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
      }

      vec2 texelAt(vec2 uv) {
        return mix((uv * (uGridSize - 1.0) + 0.5) / uGridSize, uv, uCellReg);
      }

      float heightAt(vec2 uv) {
        return texture2D(uHeightTex, texelAt(uv)).r;
      }

      // 1 off a river's channel, 0 in it
      float offRiver(float riverMask) {
        return 1.0 - smoothstep(${(RIVER_CHANNEL * 0.5).toFixed(3)}, ${(RIVER_CHANNEL * 1.5).toFixed(3)}, riverMask);
      }

      // How close the shore is: 1 at the water's edge, falling to 0 about 4 world units out.
      // Three rings of eight taps; each tap counts by how dry it is (soft, so the band moves
      // smoothly as the view does) and by how near its ring is.
      float shoreNear(vec2 uv) {
        float near = 0.0;
        for (int ring = 0; ring < 3; ring++) {
          float r = ring == 0 ? 0.8 : ring == 1 ? 1.8 : 3.2;
          float weight = 1.0 - r / 4.0;
          for (int k = 0; k < 8; k++) {
            float a = (float(k) + 0.5 * float(ring)) * 0.7853982;
            float dry = smoothstep(-0.04, 0.04, heightAt(uv + vec2(cos(a), sin(a)) * r / uWorldSpan));
            near = max(near, dry * weight);
          }
        }
        return near;
      }

      // On land: how close open water is, 1 at its edge and 0 about 6 world units inland. The swell
      // stands higher than a low plain does, so this is what keeps the sea from washing over it.
      float seaNear(vec2 uv) {
        float near = 0.0;
        for (int ring = 0; ring < 2; ring++) {
          float r = ring == 0 ? 2.0 : 4.5;
          float weight = ring == 0 ? 1.0 : 0.5;
          for (int k = 0; k < 8; k++) {
            float a = (float(k) + 0.5 * float(ring)) * 0.7853982;
            vec2 at = texelAt(uv + vec2(cos(a), sin(a)) * r / uWorldSpan);
            vec4 there = texture2D(uMasks, at);
            float open = there.g > 0.05 ? 0.0 : offRiver(there.r);
            near = max(near, weight * open * (1.0 - smoothstep(-0.1, 0.0, texture2D(uHeightTex, at).r)));
          }
        }
        return near;
      }

      void main() {
#ifdef SEA_ICE
        float icePx = max(length(dFdx(vWorldPos.xz)), length(dFdy(vWorldPos.xz)));
#endif
        vec2 uv = (vWorldPos.xz - uTexOrigin) / uWorldSpan + 0.5;
        uv.y = 1.0 - uv.y;
        bool inMap = (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0);
        vec2 texUv = texelAt(uv);
        // Never draw the y=0 ocean sheet underneath an inland crater lake whose floor dips below sea level!
        vec4 masks = inMap ? texture2D(uMasks, texUv) : vec4(0.0);
        if (masks.g > 0.05) discard;
        float terrainH = inMap
          ? texture2D(uHeightTex, texUv).r * uVScale
          : -30.0;

        // Off an ice wall there is water right up to the face, though the height map is still on
        // its way down from the ice there
        bool offWall = false;
        float cutGround = 0.0; // 1 where the ground is cut away under the water
#ifdef ICE_FRONT
        if (uHasEdge == 1) {
          vec2 edge = texture2D(uEdge, texUv).rg;
          offWall = inMap && edge.g > 0.5 && edge.r < 0.5;
          if (offWall) {
            cutGround = smoothstep(-0.6, 0.0, terrainH);
            terrainH = min(terrainH, -0.6);
          }
        }
#endif

        float depthM = max(-terrainH, 0.0);

        // In the isometric view the sheet lies still (uLandCut: no swell to wash over low plains)
        // and is drawn only where the bed is under the sea, so it can never flash through land a
        // little above it. The camera's near plane is pushed out there too (main.js), which is
        // what lets the depth buffer tell the sheet from a bed just below it: shallows used to be
        // left dry instead, and river mouths and fjords with them.
        float seaKeep = 1.0;
        if (uLandCut > 0.5 && inMap && !offWall) {
          seaKeep = 1.0 - smoothstep(-0.10, -0.02, terrainH);
          if (seaKeep < 0.004) discard;
        }

        // Waves break by the sea and large lakes only. Elsewhere the sheet keeps to its bed: the
        // swell must not carry it over a river's banks
        float surf = inMap ? texture2D(uSurf, uv).r * offRiver(masks.r) : 0.0;
        float onLand = inMap && !offWall ? smoothstep(-0.04, 0.04, heightAt(uv)) : 0.0;
        if (onLand > 0.0) {
          surf *= mix(1.0, seaNear(uv), onLand);
          seaKeep *= mix(1.0, smoothstep(0.0, 0.5, surf), onLand);
          if (seaKeep < 0.004) discard;
        }

        // Dual scrolling wave normals
        vec2 p1 = vWorldPos.xz * 0.14 + vec2(uTime * 0.45, uTime * 0.28);
        vec2 p2 = vWorldPos.xz * 0.27 - vec2(uTime * 0.32, -uTime * 0.41);
        float w1 = vnoise(p1);
        float w2 = vnoise(p2);
        vec3 N = normalize(vec3((w1 - 0.5) * 0.24 + (w2 - 0.5) * 0.14, 1.0, (w2 - 0.5) * 0.24 - (w1 - 0.5) * 0.14));

        vec3 shallowCol = vec3(0.14, 0.62, 0.66);
        vec3 baseCol = mix(shallowCol, DEEP_SEA, smoothstep(0.0, 16.0, depthM));

        // Shoreline foam: animated bands along the coast. Measured from the shore, not by depth: a
        // shelf a few metres deep can be tens of kilometres wide, and a map draws depth at 1/20.
        // An ice wall has its own wet foot instead (iceScenery.js)
        float shoreMask = surf > 0.0 && !offWall ? shoreNear(uv) * surf : 0.0;
        float foamRipple = sin(shoreMask * 9.0 - uTime * 1.1 + w1 * 3.0) * 0.5 + 0.5;
        float foam = smoothstep(0.42, 0.72, shoreMask + foamRipple * shoreMask * 0.5);
        baseCol = mix(baseCol, vec3(0.92, 0.97, 1.0), foam * 0.85);

#ifdef SEA_ICE
        // Sea ice. In the window its sheet (seaIceScenery.js) hides this. What is left to the water is
        // the ice past the window, the mix of ice and water far off, the foot of a floe's side, and
        // the pale rim under water. Where the cover is 0 nothing is looked up.
        float iceHere = 0.0;
        vec3 iceColor = vec3(0.0);
        if (uHasSeaIce == 1 && (!inMap || terrainH < ${SEA_DEPTH.toFixed(6)})) {
          vec3 grid = vec3(0.0);
          vec2 along = vec2(0.0);
          vec2 down = vec2(0.0);
          iceGridAt(vWorldPos.xz, grid, along, down);
          if (grid.z > 0.0) {
            float farIce = iceFar(icePx);
            vec3 ice = vec3(0.0, -1000.0, 0.0);
            if (farIce < 1.0) ice = seaIceAt(vWorldPos.xz);
            iceHere = ice.z > 0.5 ? 1.0 : clamp(0.5 + ice.y / max(icePx, 0.0001), 0.0, 1.0);
            iceHere = mix(iceHere, iceShare(grid.z), farIce);
            if (iceHere > 0.0) {
              vec3 eye = cameraPosition - vWorldPos;
              float eyeDist = length(eye);
              vec3 snow = vec3(0.0); // not seen from as far as this
              iceTop(grid.xy, ice.y, icePx, iceColor, snow);
              iceColor = iceLit(iceColor, vec3(0.0, 1.0, 0.0), eye / eyeDist);
              if (inMap) iceColor = mix(iceSide(0.15, eye / eyeDist), iceColor, smoothstep(350.0, 700.0, eyeDist));
            }
            float rim = (1.0 - smoothstep(0.0, 6.0, -ice.y)) * (1.0 - smoothstep(1.0, 4.0, icePx));
            baseCol = mix(baseCol, vec3(0.42, 0.76, 0.82), rim * 0.6);
          }
        }
#endif

        // Fresnel sky reflection + crisp sun sparkle
        vec3 V = normalize(cameraPosition - vWorldPos);
        baseCol = withSky(baseCol, dot(N, V));

        vec3 H = normalize(normalize(uSunDir) + V);
        float spec = pow(max(dot(N, H), 0.0), 96.0);
        baseCol += vec3(1.0, 0.96, 0.86) * spec * 0.95;

#ifdef SEA_ICE
        baseCol = mix(baseCol, iceColor, iceHere);
#endif

        float dist = length(cameraPosition - vWorldPos);
        float density = (uStyleMode == 0) ? uFogDensity : uFogDensity * 0.35;
        float fogFactor = 1.0 - exp(-pow(dist * density, 1.5));
        baseCol = mix(baseCol, uFogColor, clamp(fogFactor, 0.0, 0.90));

        float alpha = mix(0.65, 0.95, smoothstep(0.0, 4.0, depthM));
        // With no bed below, the sky behind it would show through
        if (offWall) alpha = max(alpha, cutGround);
#ifdef SEA_ICE
        alpha = max(alpha, iceHere);
#endif
        gl_FragColor = vec4(baseCol, alpha * seaKeep);
      }
    `,
  });
}

/**
 * Sky dome with atmospheric horizon glow & sun disc.
 */
export function createSkyDome() {
  const geo = new THREE.SphereGeometry(5200, 32, 20);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.65, 0.45, 0.45).normalize() },
      uZenith: { value: new THREE.Color('#276bc4') },
      uHorizon: { value: new THREE.Color('#b6dcf5') },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      varying vec3 vDir;

      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(uHorizon, uZenith, pow(h, 0.52));

        float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
        col += vec3(1.0, 0.86, 0.62) * pow(sunDot, 10.0) * 0.38;
        col += vec3(1.0, 0.98, 0.90) * smoothstep(0.9985, 0.9994, sunDot) * 1.6;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  return new THREE.Mesh(geo, mat);
}
