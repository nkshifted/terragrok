/**
 * TerraGrok — True Seamless Spherical Plate Tectonics & Continental Drift Engine
 *
 * Generates geologically diverse planets natively on the unit sphere S^2:
 *  - Zero cube-face bias and zero edge seams (continents, rifts, mountain belts,
 *    and rivers freely cross all 6 cube-sphere faces and both poles).
 *  - Power-law weighted tectonic plates with 3D Euler rotation poles (v = w x p).
 *  - Rigid spherical continental drift & rifting (splitting supercontinents along
 *    divergent boundaries to leave matching jigsaw margins + mid-ocean ridges).
 *  - Continent-continent Himalayan collisions & narrow land bridges / isthmuses.
 *  - Ocean-continent Andean coastal mountain cordilleras + offshore trenches.
 *  - Ocean-ocean curved volcanic island arcs (Japan / New Zealand / Indonesia style).
 *  - Stationary mantle-plume hotspot volcanic chains (Hawaii style).
 *  - Prevailing-wind orographic rain shadows + latitude/lapse climate.
 *  - Exact stitched-sphere Barnes Priority-Flood hydrology (0 dead-end rivers,
 *    lakes & rivers flow seamlessly across cube-face borders).
 */

import { nudgeDir } from './globeNudge.js';

export const CUBE_FACES = [
  { name: 'px', n: [1, 0, 0], u: [0, 0, -1], v: [0, -1, 0] },
  { name: 'nx', n: [-1, 0, 0], u: [0, 0, 1], v: [0, -1, 0] },
  { name: 'py', n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { name: 'ny', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { name: 'pz', n: [0, 0, 1], u: [1, 0, 0], v: [0, -1, 0] },
  { name: 'nz', n: [0, 0, -1], u: [-1, 0, 0], v: [0, -1, 0] },
];

// ---------- Deterministic PRNG (Mulberry32) ----------
function makeRng(seed) {
  let a = (seed >>> 0) || 1;
  return function rnd() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Fast Seamless 3D Value/Gradient Noise on S^2 ----------
class Noise3D {
  constructor(seed) {
    const rnd = makeRng(seed);
    this.perm = new Uint8Array(512);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
  }

  // Standard Perlin 3D gradient noise in roughly [-1, 1]
  n3(x, y, z) {
    const X = Math.floor(x) & 255;
    const Y = Math.floor(y) & 255;
    const Z = Math.floor(z) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const zf = z - Math.floor(z);
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const w = zf * zf * zf * (zf * (zf * 6 - 15) + 10);

    const p = this.perm;
    const A = p[X] + Y;
    const AA = p[A] + Z;
    const AB = p[A + 1] + Z;
    const B = p[X + 1] + Y;
    const BA = p[B] + Z;
    const BB = p[B + 1] + Z;

    const g000 = grad3(p[AA], xf, yf, zf);
    const g100 = grad3(p[BA], xf - 1, yf, zf);
    const g010 = grad3(p[AB], xf, yf - 1, zf);
    const g110 = grad3(p[BB], xf - 1, yf - 1, zf);
    const g001 = grad3(p[AA + 1], xf, yf, zf - 1);
    const g101 = grad3(p[BA + 1], xf - 1, yf, zf - 1);
    const g011 = grad3(p[AB + 1], xf, yf - 1, zf - 1);
    const g111 = grad3(p[BB + 1], xf - 1, yf - 1, zf - 1);

    const x00 = g000 + u * (g100 - g000);
    const x10 = g010 + u * (g110 - g010);
    const x01 = g001 + u * (g101 - g001);
    const x11 = g011 + u * (g111 - g011);
    const y0 = x00 + v * (x10 - x00);
    const y1 = x01 + v * (x11 - x01);
    return y0 + w * (y1 - y0);
  }

  fbm(x, y, z, octaves = 5, lac = 2.05, gain = 0.5) {
    let sum = 0;
    let amp = 1.0;
    let freq = 1.0;
    let norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += amp * this.n3(x * freq, y * freq, z * freq);
      norm += amp;
      amp *= gain;
      freq *= lac;
    }
    return sum / norm;
  }

  ridged(x, y, z, octaves = 4, lac = 2.1, gain = 0.52) {
    let sum = 0;
    let amp = 1.0;
    let freq = 1.0;
    let weight = 1.0;
    let norm = 0;
    for (let o = 0; o < octaves; o++) {
      let n = 1.0 - Math.abs(this.n3(x * freq, y * freq, z * freq));
      n = n * n * weight;
      weight = Math.max(0.15, Math.min(1.0, n * 1.6));
      sum += n * amp;
      norm += amp;
      amp *= gain;
      freq *= lac;
    }
    return sum / norm;
  }
}

function grad3(hash, x, y, z) {
  const h = hash & 15;
  const u = h < 8 ? x : y;
  const v = h < 4 ? y : h === 12 || h === 14 ? x : z;
  return ((h & 1) === 0 ? u : -u) + ((h & 2) === 0 ? v : -v);
}

// ---------- Vector & Rodrigues Spherical Rotation Helpers ----------
function randomUnitVec(rnd) {
  const z = rnd() * 2 - 1;
  const t = rnd() * Math.PI * 2;
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return [r * Math.cos(t), z, r * Math.sin(t)];
}

function normalize3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Build a 3x3 Rodrigues rotation matrix (flat 9-element Float64Array) around unit axis k by angle theta. */
function makeRotationMatrix(k, theta) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const t = 1 - c;
  const [x, y, z] = k;
  return new Float64Array([
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ]);
}

function applyMat3(m, x, y, z, out) {
  out[0] = m[0] * x + m[1] * y + m[2] * z;
  out[1] = m[3] * x + m[4] * y + m[5] * z;
  out[2] = m[6] * x + m[7] * y + m[8] * z;
  return out;
}

export function faceUVToUnitDir(faceIdx, u, v, out = [0, 0, 0]) {
  const f = CUBE_FACES[faceIdx];
  const x = f.n[0] + u * f.u[0] + v * f.v[0];
  const y = f.n[1] + u * f.u[1] + v * f.v[1];
  const z = f.n[2] + u * f.u[2] + v * f.v[2];
  const inv = 1 / (Math.hypot(x, y, z) || 1);
  out[0] = x * inv;
  out[1] = y * inv;
  out[2] = z * inv;
  return out;
}

export function unitDirToFaceUV(x, y, z) {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const az = Math.abs(z);
  let faceIdx = 0;
  let u = 0;
  let v = 0;
  if (ax >= ay && ax >= az) {
    if (x >= 0) { faceIdx = 0; u = -z / ax; v = -y / ax; }
    else { faceIdx = 1; u = z / ax; v = -y / ax; }
  } else if (ay >= ax && ay >= az) {
    if (y >= 0) { faceIdx = 2; u = x / ay; v = z / ay; }
    else { faceIdx = 3; u = x / ay; v = -z / ay; }
  } else {
    if (z >= 0) { faceIdx = 4; u = x / az; v = -y / az; }
    else { faceIdx = 5; u = -x / az; v = -y / az; }
  }
  return { faceIdx, u: Math.max(-1, Math.min(1, u)), v: Math.max(-1, Math.min(1, v)) };
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// ---------- Archetype Parameter Presets ----------
const ARCHETYPES = {
  earth: {
    label: 'Earth-Like (Varied Continents)',
    plateRange: [10, 14],
    superClusters: [4, 6],
    minorTerranes: [2, 4],
    driftRange: [0.22, 0.38],
    oceanFrac: [0.68, 0.74],
    islandArcStrength: 1.05,
    hotspotCount: [2, 4],
    lobeScale: 1.04,
  },
  supercontinent: {
    label: 'Supercontinent (1–2 Giant Landmasses)',
    plateRange: [7, 11],
    superClusters: [1, 2],
    minorTerranes: [1, 3],
    driftRange: [0.08, 0.19],
    oceanFrac: [0.64, 0.72],
    islandArcStrength: 0.90,
    hotspotCount: [2, 3],
    lobeScale: 1.26,
  },
  rifting: {
    label: 'Rifting Breakup (Split Jigsaw Continents)',
    plateRange: [9, 13],
    superClusters: [2, 3],
    minorTerranes: [2, 4],
    driftRange: [0.30, 0.48],
    oceanFrac: [0.68, 0.74],
    islandArcStrength: 0.90,
    hotspotCount: [2, 4],
    lobeScale: 1.14,
  },
  archipelago: {
    label: 'Ring-of-Fire Archipelagos & Island Arcs',
    plateRange: [12, 16],
    superClusters: [3, 5],
    minorTerranes: [5, 9],
    driftRange: [0.24, 0.44],
    oceanFrac: [0.78, 0.85],
    islandArcStrength: 1.42,
    hotspotCount: [5, 8],
    lobeScale: 0.74,
  },
};

function pickArchetype(archetype, rnd) {
  if (archetype && ARCHETYPES[archetype]) return archetype;
  const r = rnd();
  if (r < 0.38) return 'earth';
  if (r < 0.60) return 'rifting';
  if (r < 0.80) return 'supercontinent';
  return 'archipelago';
}

function randRange(rnd, a, b) {
  return a + rnd() * (b - a);
}
function randInt(rnd, a, b) {
  return a + Math.floor(rnd() * (b - a + 1));
}

// ---------- Tectonic Model Builder (Pure S^2) ----------
export function createTectonicModel({
  seed = 42,
  archetype = 'auto',
  plateCount = null,
  driftScale = 1.0,
  seaLevelBias = 0.0,
} = {}) {
  const rnd = makeRng(seed);
  const chosenArch = pickArchetype(archetype, rnd);
  const cfg = ARCHETYPES[chosenArch];

  const nPlates = plateCount
    ? Math.max(4, Math.min(20, Math.round(plateCount)))
    : randInt(rnd, cfg.plateRange[0], cfg.plateRange[1]);

  const driftAngleBase = randRange(rnd, cfg.driftRange[0], cfg.driftRange[1]) * driftScale;
  const targetOceanFrac = Math.max(
    0.45,
    Math.min(0.88, randRange(rnd, cfg.oceanFrac[0], cfg.oceanFrac[1]) + seaLevelBias)
  );

  const nWarp = new Noise3D(seed * 7919 + 17);
  const nCrust = new Noise3D(seed * 6271 + 101);
  const nMountain = new Noise3D(seed * 3571 + 313);
  const nDetail = new Noise3D(seed * 104729 + 557);

  // 1. Build power-law weighted tectonic plates (large Pacific/Eurasian + medium + small microplates)
  // Place seeds with mild repulsion so no two seeds sit right on top of each other,
  // while power-law weights guarantee wildly varied plate sizes!
  const plates = [];
  for (let i = 0; i < nPlates; i++) {
    let bestC = randomUnitVec(rnd);
    let bestMinD = -1;
    const tries = i === 0 ? 1 : 12;
    for (let t = 0; t < tries; t++) {
      const cand = randomUnitVec(rnd);
      let minD = 99;
      for (let j = 0; j < plates.length; j++) {
        const d = Math.acos(Math.max(-1, Math.min(1, dot3(cand, plates[j].center))));
        if (d < minD) minD = d;
      }
      if (minD > bestMinD) {
        bestMinD = minD;
        bestC = cand;
      }
    }

    // Power-law size bias: first ~25% are huge major plates, last ~25% are small microplates
    const rank = i / Math.max(1, nPlates - 1);
    let sizeBias = 0;
    if (rank < 0.25) sizeBias = randRange(rnd, 0.14, 0.28);
    else if (rank < 0.65) sizeBias = randRange(rnd, -0.05, 0.10);
    else sizeBias = randRange(rnd, -0.22, -0.08);

    // Random Euler rotation pole and speed (rad per epoch)
    const axis = randomUnitVec(rnd);
    const speed = randRange(rnd, 0.35, 1.35) * (rnd() < 0.5 ? 1 : -1);
    const totalAngle = driftAngleBase * speed;
    const invRot = makeRotationMatrix(axis, -totalAngle);
    const fwdRot = makeRotationMatrix(axis, totalAngle);

    // Plate buoyancy / continental affinity: 1 giant Pacific-style oceanic plate + ~22% other oceanic plates
    // so continents naturally disperse across BOTH hemispheres instead of crowding into one half!
    const isOceanicPlate = (i === 0) || (i > 2 && rnd() < 0.24);
    const ageBias = randRange(rnd, -0.15, 0.15);

    plates.push({
      id: i,
      center: bestC,
      sizeBias,
      axis,
      omega: speed,
      totalAngle,
      invRot,
      fwdRot,
      isOceanicPlate,
      ageBias,
    });
  }

  // 2. Build asymmetric proto-continents (anisotropic tapered craton lobes + smaller terranes)
  // Anchor major continental clusters on continental plates (pre-drift) so seeds NEVER lose their
  // continents to oceanic-plate subtraction and turn the ocean floor into scattered island confetti!
  const lobes = [];
  const nClusters = randInt(rnd, cfg.superClusters[0], cfg.superClusters[1]);
  const clusterCenters = [];
  for (let c = 0; c < nClusters; c++) {
    let bestC = randomUnitVec(rnd);
    let bestScore = -1e9;
    const tries = chosenArch === 'supercontinent' ? 8 : 16;
    for (let t = 0; t < tries; t++) {
      const cand = randomUnitVec(rnd);
      // Prefer placing continental cratons on continental plates (pre-drift rotated back!)
      const pInfo = findPlate(cand[0], cand[1], cand[2], plates, nWarp);
      const pl = plates[pInfo.p1];
      let minD = 1.6;
      for (let j = 0; j < clusterCenters.length; j++) {
        const d = Math.acos(Math.max(-1, Math.min(1, dot3(cand, clusterCenters[j]))));
        if (d < minD) minD = d;
      }
      const plateBonus = pl.isOceanicPlate ? -1.4 : 0.8;
      // For supercontinent, keep clusters close; for earth/rifting, allow organic varied spacing
      const spaceScore = chosenArch === 'supercontinent' ? -minD * 0.4 : Math.min(minD, 1.35);
      const score = plateBonus + spaceScore + rnd() * 0.35;
      if (score > bestScore) {
        bestScore = score;
        // Transform candidate by plate's inverse rotation so after drift it lands cleanly on this plate!
        bestC = applyMat3(pl.invRot, cand[0], cand[1], cand[2], [0, 0, 0]);
      }
    }
    clusterCenters.push(normalize3(bestC));
  }

  // Helper to construct an oriented tangent basis on S^2 for an elongated/tapered lobe
  function addLobe(center, rx, ry, taper, strength, isBridge = false) {
    const ref = Math.abs(center[1]) < 0.85 ? [0, 1, 0] : [1, 0, 0];
    const t1 = normalize3(cross3(ref, center));
    const t2 = normalize3(cross3(center, t1));
    const ang = rnd() * Math.PI * 2;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const major = [t1[0] * ca + t2[0] * sa, t1[1] * ca + t2[1] * sa, t1[2] * ca + t2[2] * sa];
    const minor = [-t1[0] * sa + t2[0] * ca, -t1[1] * sa + t2[1] * ca, -t1[2] * sa + t2[2] * ca];
    lobes.push({ center, major, minor, rx, ry, taper, strength, isBridge });
  }

  // Major supercraton lobes with power-law continent sizing (huge -> medium -> compact!)
  for (let c = 0; c < nClusters; c++) {
    const base = clusterCenters[c];
    // First cluster is largest (Eurasia/Pangaea), subsequent clusters step down organically!
    const sizeTier = c === 0 ? 1.18 : c === 1 ? 0.94 : c === 2 ? 0.80 : randRange(rnd, 0.56, 0.78);
    const lobesPerCluster = chosenArch === 'supercontinent'
      ? randInt(rnd, 6, 9)
      : chosenArch === 'archipelago'
        ? randInt(rnd, 2, 3)
        : Math.max(2, Math.round(randInt(rnd, 3, 6) * sizeTier));

    let cursor = [...base];
    for (let l = 0; l < lobesPerCluster; l++) {
      const stepDir = randomUnitVec(rnd);
      const stepRad = l === 0 ? 0.0 : randRange(rnd, 0.14, 0.40) * cfg.lobeScale * sizeTier;
      const next = normalize3([
        cursor[0] + stepDir[0] * stepRad,
        cursor[1] + stepDir[1] * stepRad,
        cursor[2] + stepDir[2] * stepRad,
      ]);
      const mix = chosenArch === 'supercontinent' ? 0.38 : 0.45;
      cursor = normalize3([
        next[0] * (1 - mix) + base[0] * mix,
        next[1] * (1 - mix) + base[1] * mix,
        next[2] * (1 - mix) + base[2] * mix,
      ]);

      const rx = randRange(rnd, 0.22, 0.50) * cfg.lobeScale * sizeTier;
      // Anisotropic aspect ratio (1.45x to 3.4x) -> tapered South America / India / Japan / Italy forms!
      const ry = rx / randRange(rnd, 1.45, 3.35);
      const taper = randRange(rnd, -0.62, 0.62);
      const strength = randRange(rnd, 0.68, 1.12);
      addLobe(cursor, rx, ry, taper, strength, false);
    }
  }

  // Occasional narrow tectonic land bridge / isthmus (Panama / Sinai) linking two nearby clusters
  if (nClusters >= 2 && rnd() < 0.65) {
    // Pick the closest pair of clusters so the isthmus is a realistic narrow bridge!
    let bestI = 0, bestJ = 1, bestDot = -2;
    for (let i = 0; i < nClusters; i++) {
      for (let j = i + 1; j < nClusters; j++) {
        const d = dot3(clusterCenters[i], clusterCenters[j]);
        if (d > bestDot) { bestDot = d; bestI = i; bestJ = j; }
      }
    }
    if (bestDot > -0.1) {
      const mid = normalize3([
        clusterCenters[bestI][0] + clusterCenters[bestJ][0],
        clusterCenters[bestI][1] + clusterCenters[bestJ][1],
        clusterCenters[bestI][2] + clusterCenters[bestJ][2],
      ]);
      addLobe(mid, randRange(rnd, 0.24, 0.44), randRange(rnd, 0.048, 0.082), randRange(rnd, -0.35, 0.35), 0.80, true);
    }
  }

  // Smaller independent microcontinents / islands (Greenland, Madagascar, New Zealand, Great Britain scale)
  const nMinor = randInt(rnd, cfg.minorTerranes[0], cfg.minorTerranes[1]);
  for (let m = 0; m < nMinor; m++) {
    const pos = randomUnitVec(rnd);
    const rx = randRange(rnd, 0.09, 0.22);
    const ry = rx / randRange(rnd, 1.5, 3.6);
    addLobe(pos, rx, ry, randRange(rnd, -0.55, 0.55), randRange(rnd, 0.64, 0.98), false);
  }

  // 3. Mantle Plume Hotspots (Hawaii / Galapagos / Azores curved island trails)
  const nHotspots = randInt(rnd, cfg.hotspotCount[0], cfg.hotspotCount[1]);
  const hotspots = [];
  for (let h = 0; h < nHotspots; h++) {
    const pos = randomUnitVec(rnd);
    // Find which plate currently sits over this hotspot to trace its curved trail!
    const pInfo = findPlate(pos[0], pos[1], pos[2], plates, nWarp);
    const pl = plates[pInfo.p1];
    const nIslands = randInt(rnd, 4, 8);
    const spacingAngle = randRange(rnd, 0.032, 0.056);
    const chain = [];
    for (let k = 0; k < nIslands; k++) {
      // Older islands were carried forward by the plate's Euler rotation!
      const rotK = makeRotationMatrix(pl.axis, pl.omega * k * spacingAngle * 0.9);
      const ip = applyMat3(rotK, pos[0], pos[1], pos[2], [0, 0, 0]);
      const rBase = randRange(rnd, 0.015, 0.027);
      const radius = rBase * Math.pow(0.84, k);
      const hBase = randRange(rnd, 0.50, 0.88);
      const height = hBase * Math.pow(0.85, k);
      chain.push({ p: normalize3(ip), r: radius, h: height, rBase, hBase, age: k });
    }
    hotspots.push({ origin: pos, chain, axis: pl.axis, omega: pl.omega, spacingAngle });
  }

  // Tilted Magnetic Pole (7° to 21° from geographic north)
  const magTilt = (7 + rnd() * 14) * (Math.PI / 180);
  const magAz = rnd() * Math.PI * 2;
  const magNorth = normalize3([
    Math.sin(magTilt) * Math.cos(magAz),
    Math.cos(magTilt),
    Math.sin(magTilt) * Math.sin(magAz),
  ]);

  return {
    seed,
    archetype: chosenArch,
    archetypeLabel: cfg.label,
    plates,
    lobes,
    hotspots,
    nWarp,
    nCrust,
    nMountain,
    nDetail,
    driftAngleBase,
    targetOceanFrac,
    islandArcStrength: cfg.islandArcStrength,
    magNorth,
  };
}

// Fast plate lookup with 3D domain-warped coordinates (returns 1st & 2nd closest weighted plates)
function findPlate(x, y, z, plates, nWarp) {
  // Multi-octave 3D warp makes plate boundaries organic & sinuous rather than straight arcs
  const w1 = 0.24;
  const wx = x + w1 * nWarp.fbm(x * 2.1 + 3.1, y * 2.1 - 1.7, z * 2.1 + 4.3, 3);
  const wy = y + w1 * nWarp.fbm(x * 2.1 - 5.2, y * 2.1 + 2.9, z * 2.1 - 1.1, 3);
  const wz = z + w1 * nWarp.fbm(x * 2.1 + 1.4, y * 2.1 + 6.3, z * 2.1 - 3.8, 3);
  const inv = 1 / (Math.hypot(wx, wy, wz) || 1);
  const px = wx * inv;
  const py = wy * inv;
  const pz = wz * inv;

  let best1 = -1e9;
  let best2 = -1e9;
  let p1 = 0;
  let p2 = 1;
  for (let i = 0; i < plates.length; i++) {
    const pl = plates[i];
    const c = pl.center;
    const score = px * c[0] + py * c[1] + pz * c[2] + pl.sizeBias;
    if (score > best1) {
      best2 = best1;
      p2 = p1;
      best1 = score;
      p1 = i;
    } else if (score > best2) {
      best2 = score;
      p2 = i;
    }
  }
  return { p1, p2, margin: best1 - best2, wx: px, wy: py, wz: pz };
}

// Evaluate pre-drift proto-craton crustal thickness field at unit vector (x, y, z)
function evalProtoCrust(x, y, z, lobes, nCrust) {
  // 3D domain warp gives realistic peninsulas, gulfs, inland seas, and fractal margins
  const wa = 0.22;
  const qx = x + wa * nCrust.fbm(x * 2.8 + 11.3, y * 2.8 - 4.1, z * 2.8 + 2.7, 3);
  const qy = y + wa * nCrust.fbm(x * 2.8 - 6.7, y * 2.8 + 8.4, z * 2.8 - 5.2, 3);
  const qz = z + wa * nCrust.fbm(x * 2.8 + 3.9, y * 2.8 + 1.2, z * 2.8 + 9.6, 3);
  const inv = 1 / (Math.hypot(qx, qy, qz) || 1);
  const ux = qx * inv;
  const uy = qy * inv;
  const uz = qz * inv;

  let best = -1.0;
  for (let i = 0; i < lobes.length; i++) {
    const L = lobes[i];
    const dCenter = ux * L.center[0] + uy * L.center[1] + uz * L.center[2];
    if (dCenter < -0.15) continue; // back hemisphere cull

    // Project onto local tangent plane (major/minor) for anisotropic tapered teardrop shape
    const a = ux * L.major[0] + uy * L.major[1] + uz * L.major[2];
    const b = ux * L.minor[0] + uy * L.minor[1] + uz * L.minor[2];
    const uNorm = a / L.rx;
    // Taper width linearly along major axis -> South America / India / Africa wedge!
    const widthScale = Math.max(0.28, 1.0 + L.taper * Math.max(-1, Math.min(1, uNorm)));
    const vNorm = b / (L.ry * widthScale);
    const r2 = uNorm * uNorm + vNorm * vNorm + Math.max(0, 1 - dCenter) * 0.35;
    if (r2 < 2.6) {
      const val = L.strength * Math.exp(-r2 * 1.18) - 0.14;
      if (val > best) best = val;
    }
  }

  // Medium-scale fractal bays, capes, and coastal islands — strictly masked to continental margins
  // so deep ocean basins stay vast and clean instead of sprouting random FBM island confetti!
  const coastFbm = nCrust.fbm(ux * 5.2 + 2.1, uy * 5.2 - 3.4, uz * 5.2 + 1.8, 4, 2.15, 0.52);
  const marginMask = smoothstep(-0.36, 0.08, best);
  return best + coastFbm * (0.03 + 0.24 * marginMask);
}

// ---------- Stitched Cube-Sphere Barnes Priority-Flood Hydrology ----------
class MinHeap {
  constructor(capacity) {
    this.keys = new Float32Array(capacity);
    this.vals = new Int32Array(capacity);
    this.size = 0;
  }
  push(key, val) {
    let i = this.size++;
    const keys = this.keys;
    const vals = this.vals;
    keys[i] = key;
    vals[i] = val;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= keys[i]) break;
      const tk = keys[p]; keys[p] = keys[i]; keys[i] = tk;
      const tv = vals[p]; vals[p] = vals[i]; vals[i] = tv;
      i = p;
    }
  }
  popVal() {
    const out = this.vals[0];
    const n = --this.size;
    if (n > 0) {
      const keys = this.keys;
      const vals = this.vals;
      keys[0] = keys[n];
      vals[0] = vals[n];
      let i = 0;
      while (true) {
        let s = i;
        const l = (i << 1) + 1;
        const r = l + 1;
        if (l < n && keys[l] < keys[s]) s = l;
        if (r < n && keys[r] < keys[s]) s = r;
        if (s === i) break;
        const tk = keys[s]; keys[s] = keys[i]; keys[i] = tk;
        const tv = vals[s]; vals[s] = vals[i]; vals[i] = tv;
        i = s;
      }
    }
    return out;
  }
}

const SPHERE_DIRS = [
  [-1, 0], [1, 0], [0, -1], [0, 1],
  [-1, -1], [-1, 1], [1, -1], [1, 1],
];

/** The neighbour of a cell on the stitched cube-sphere: (face, r, c, dr, dc) -> cell index. */
function makeSphereNeighbor(N) {
  const N2 = N * N;
  // Cache boundary neighbor mapping via 3D direction projection so edges stitch with zero bugs
  const edgeCache = new Map();
  const tmpDir = [0, 0, 0];
  return function getNeighbor(face, r, c, dr, dc) {
    const nr = r + dr;
    const nc = c + dc;
    if (nr >= 0 && nr < N && nc >= 0 && nc < N) {
      return face * N2 + nr * N + nc;
    }
    const key = ((face * N + r) * N + c) * 9 + (dr + 1) * 3 + (dc + 1);
    let hit = edgeCache.get(key);
    if (hit !== undefined) return hit;
    const u = (nc / (N - 1)) * 2 - 1;
    const v = (nr / (N - 1)) * 2 - 1;
    faceUVToUnitDir(face, u, v, tmpDir);
    const mapped = unitDirToFaceUV(tmpDir[0], tmpDir[1], tmpDir[2]);
    const r2 = Math.max(0, Math.min(N - 1, Math.round((mapped.v + 1) * 0.5 * (N - 1))));
    const c2 = Math.max(0, Math.min(N - 1, Math.round((mapped.u + 1) * 0.5 * (N - 1))));
    hit = mapped.faceIdx * N2 + r2 * N + c2;
    edgeCache.set(key, hit);
    return hit;
  };
}

/**
 * Barnes Priority-Flood from the sea over the stitched sphere. `order` lists every cell from
 * the sea upstream (a cell always comes after the cell it drains to), `receiver` is the cell
 * each one drains to (-1 for the sea), `filled` is the height with every pit filled.
 */
function priorityFloodSphere(N, heights, getNeighbor) {
  const N2 = N * N;
  const total = 6 * N2;
  const visited = new Uint8Array(total);
  const filled = new Float32Array(heights);
  const receiver = new Int32Array(total);
  receiver.fill(-1);

  const heap = new MinHeap(total + 64);

  // Seed priority flood from all ocean cells (elev <= 0)
  for (let i = 0; i < total; i++) {
    if (heights[i] <= 0) {
      visited[i] = 1;
      filled[i] = heights[i];
      heap.push(heights[i], i);
    }
  }

  const order = new Int32Array(total);
  let orderLen = 0;

  while (heap.size > 0) {
    const cur = heap.popVal();
    order[orderLen++] = cur;
    const curElev = filled[cur];
    const face = Math.floor(cur / N2);
    const rem = cur - face * N2;
    const r = Math.floor(rem / N);
    const c = rem - r * N;

    for (let d = 0; d < 8; d++) {
      const nb = getNeighbor(face, r, c, SPHERE_DIRS[d][0], SPHERE_DIRS[d][1]);
      if (visited[nb]) continue;
      visited[nb] = 1;
      // Downstream receiver points strictly toward the already-drained ocean-connected cell!
      receiver[nb] = cur;
      const nbElev = heights[nb];
      const nextElev = nbElev <= curElev ? curElev + 0.002 : nbElev;
      filled[nb] = nextElev;
      heap.push(nextElev, nb);
    }
  }
  return { order, orderLen, receiver, filled };
}

/**
 * The flood sends each cell to its lowest neighbour. A corner neighbour is farther off, so it
 * is lower more often, and water then runs along the grid's diagonals in ruler lines. Here
 * each cell on open ground drains down its steepest side: the drop over the distance. Cells
 * in a filled pit keep the flood's way out. The flood's order still holds, since a lower cell
 * always comes before a higher one.
 */
function steepestReceivers(N, heights, flood, getNeighbor) {
  const N2 = N * N;
  const { order, orderLen, receiver, filled } = flood;
  for (let k = 0; k < orderLen; k++) {
    const i = order[k];
    const h = filled[i];
    if (heights[i] <= 0 || receiver[i] < 0 || h > heights[i]) continue;
    const face = Math.floor(i / N2);
    const rem = i - face * N2;
    const r = Math.floor(rem / N);
    const c = rem - r * N;
    let best = receiver[i];
    let bestSlope = 0;
    for (let d = 0; d < 8; d++) {
      const nb = getNeighbor(face, r, c, SPHERE_DIRS[d][0], SPHERE_DIRS[d][1]);
      const slope = (h - filled[nb]) * (d < 4 ? 1 : Math.SQRT1_2);
      if (slope > bestSlope) {
        bestSlope = slope;
        best = nb;
      }
    }
    receiver[i] = best;
  }
  return flood;
}

export const EROSION_DEFAULTS = {
  strength: 1, // 0 turns erosion off
  rockHardness: 1, // 0: every rock is cut alike
  rockLayers: 1, // 0: sediment has no hard and soft beds
  passes: 4, // each pass traces the rivers again on the ground the last one cut
};
// How far inland one pass cuts, in radians of arc, for a river that drains one whole cube face
const EROSION_REACH = 3;
// A river starts to cut once it drains this share of a cube face; slopes above it are left alone
const EROSION_CHANNEL_HEAD = 2e-5;
// Every land cell counts this much toward a river, so a dry land still has old valleys
const EROSION_BASE_RUNOFF = 0.12;
// The steepest valley side erosion leaves, as height per planet unit of ground
const EROSION_TALUS = 0.55;
// The lowest a river cuts its bed: the height where the coastal plain starts
const EROSION_FLOOR = 3.5;
// The least a river bed climbs, as height per planet unit of ground
const EROSION_MIN_GRADE = 0.012;

/**
 * Rivers cut valleys (stream-power incision, solved implicitly from the sea upstream, after
 * the method in Bob's generator): each river cell is lowered toward the cell it drains to,
 * more where more water flows. Lakes keep their water: a cell under a lake's surface is not
 * touched. A second sweep then lays the valley sides back to EROSION_TALUS.
 * Changes `heights` in place; the sea is never touched and land stays above 0.
 */
// How hard each bedrock is, 0 (soft) to 1 (hard), in the order of the rock map's four weights
// (granite, volcanic, limestone, metamorphic); what the weights leave over is sediment
const ROCK_HARDNESS = [1.0, 0.6, 0.4, 0.9];
const SEDIMENT_HARDNESS = 0.15;
// A river cuts the softest rock this many times as fast as it did before hardness counted,
// and the hardest rock this many times as fast
const SOFT_ROCK_CUT = 1.7;
const HARD_ROCK_CUT = 0.35;
// The hardest rock holds a valley side this many times as steep as the talus slope; the
// softest, this many times
const HARD_ROCK_TALUS = 1.5;
const SOFT_ROCK_TALUS = 0.7;

// Rock layers. Flat-lying sediment is a stack of hard and soft beds: each STRATA_PERIOD of
// height holds one hard bed (the top STRATA_CAP_SHARE of it) over soft rock. A hard bed is cut
// slowly and stands as a cliff; the soft rock under it wears back to a gentle slope. So a river
// that cuts into such country leaves flat tops, cliffs and benches: plateaus and mesas.
const STRATA_PERIOD = 60;
const STRATA_CAP_SHARE = 0.2;
// Below the hard bed, this share of a period is the ramp of soft rock; the rest, at the foot,
// is the bench: the flat top of the hard bed underneath
const STRATA_RAMP_SHARE = 0.3;
// The coastal plain is not benched: the benches fade in between these heights
const STRATA_FROM = [6, 20];
// The bench lies this far up its period, so it gathers ground from a little below it and
// from more above it: a plateau's top stays at the level of its hard bed
const STRATA_BENCH_LEVEL = 0.2;
// How far up the period the ramp has climbed where the cliff starts; the rest is the hard bed
const STRATA_RAMP_TOP = 0.6;
// Beds are thicker in one region than in the next, by this much either way
const STRATA_THICKNESS_VARIES = 0.35;
// In dry layered country only a real stream cuts: one that drains this many times the area
// a channel needs elsewhere. It cuts this many times as fast, so it saws a canyon through
// the beds and eats a notch back into each cliff, in place of small valleys everywhere.
const STRATA_STREAM_HEAD = 10;
const STRATA_CANYON_CUT = 5;
// The bed a real stream keeps across a bench, so its canyon follows its old winding course
const STRATA_STREAM_BED = 3;
// A canyon is wider than its stream. Where the stream runs corner to corner, the lower of the
// two cells beside that step goes down to the floor, so the floor is one joined strip and not
// a row of pits. And the ground right beside a canyon keeps only this share of its height
// over the floor: the first step of the canyon's wall.
const STRATA_CANYON_SHOULDER = 0.5;
const STRATA_CAP_HARDNESS = 1.0;
const STRATA_SOFT_HARDNESS = 0.05;
// Valley sides in layered rock, as multiples of the talus slope: a cliff in the hard bed, a
// ramp in the soft one. Only dry country shows them; rain and soil round a slope off.
const STRATA_CLIFF_TALUS = 6;
const STRATA_RAMP_TALUS = 0.5;
// Moisture (0..1) under which the cliffs show in full, and over which not at all
const STRATA_DRY = 0.25;
const STRATA_WET = 0.45;

/** How much of the bedrock at each cell is flat-lying sediment, 0 to 1 (limestone counts in part). */
function layeredField(rock, total) {
  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const g = rock[i * 4] / 255;
    const v = rock[i * 4 + 1] / 255;
    const l = rock[i * 4 + 2] / 255;
    const m = rock[i * 4 + 3] / 255;
    const sediment = Math.max(0, 1 - g - v - l - m);
    out[i] = Math.max(0, Math.min(1, (sediment + 0.7 * l - 0.55) / 0.25));
  }
  return out;
}

/** Hardness of the bedrock at every cell, 0 to 1, from the rock map's blend weights. */
function rockHardnessField(rock, total) {
  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const g = rock[i * 4] / 255;
    const v = rock[i * 4 + 1] / 255;
    const l = rock[i * 4 + 2] / 255;
    const m = rock[i * 4 + 3] / 255;
    const sediment = Math.max(0, 1 - g - v - l - m);
    out[i] = Math.min(1, g * ROCK_HARDNESS[0] + v * ROCK_HARDNESS[1] + l * ROCK_HARDNESS[2] + m * ROCK_HARDNESS[3] + sediment * SEDIMENT_HARDNESS);
  }
  return out;
}

function erodeSphere(N, heights, runoff, unitX, unitY, unitZ, radius, { strength, passes, rock = null, rockHardness = 0, rockLayers = 0, moisture = null, strataOffset = null, strataScale = null }) {
  if (!(strength > 0) || !(passes > 0)) return;
  const N2 = N * N;
  const total = 6 * N2;
  const getNeighbor = makeSphereNeighbor(N);
  const flow = new Float32Array(total);
  const level = new Float32Array(total); // the water surface over each cell
  const before = new Float32Array(total); // the ground as this pass found it
  const reach = EROSION_REACH * strength / passes;
  // Hard rock is cut slower and holds a steeper side; soft rock the other way. `rockHardness`
  // says how much of that counts (0: every rock alike, as before hardness counted).
  const hard = rock && rockHardness > 0 ? rockHardnessField(rock, total) : null;
  const cutFor = (hardness) => SOFT_ROCK_CUT + (HARD_ROCK_CUT - SOFT_ROCK_CUT) * hardness;
  const talusFor = (hardness) => SOFT_ROCK_TALUS + (HARD_ROCK_TALUS - SOFT_ROCK_TALUS) * hardness;
  // Rock layers: `layered` is how much of a cell is bedded sediment, `dry` how bare it is
  const layered = rock && rockLayers > 0 ? layeredField(rock, total) : null;
  const dry = layered && moisture ? new Float32Array(total) : null;
  if (dry) {
    for (let i = 0; i < total; i++) dry[i] = Math.max(0, Math.min(1, (STRATA_WET - moisture[i]) / (STRATA_WET - STRATA_DRY)));
  }
  const share = Math.min(1, rockLayers);
  /** How far up its period (0..1) ground at this height lies, measured from the bench. */
  const inPeriod = (i, h) => {
    const t = (h + (strataOffset ? strataOffset[i] : 0)) / (STRATA_PERIOD * (strataScale ? strataScale[i] : 1));
    return t - Math.floor(t);
  };
  /** Is ground at this height, in country already worn to its beds, in a hard bed? */
  const inCap = (i, h) => {
    const t = (h + (strataOffset ? strataOffset[i] : 0)) / (STRATA_PERIOD * (strataScale ? strataScale[i] : 1)) - STRATA_BENCH_LEVEL;
    return t - Math.floor(t) > STRATA_RAMP_TOP;
  };
  /** How much a cell is dry layered country, 0 to 1. */
  const tableland = (i) => (dry ? layered[i] * dry[i] * share : 0);
  const cutOf = (i, h) => {
    let cut = hard ? 1 + rockHardness * (cutFor(hard[i]) - 1) : 1;
    if (layered && layered[i] > 0) {
      const bed = cutFor(inCap(i, h) ? STRATA_CAP_HARDNESS : STRATA_SOFT_HARDNESS);
      cut += (bed - cut) * layered[i] * share;
      cut *= 1 + (STRATA_CANYON_CUT - 1) * tableland(i);
    }
    return cut;
  };
  const headOf = (i) => EROSION_CHANNEL_HEAD * (1 + (STRATA_STREAM_HEAD - 1) * tableland(i));
  const talusOf = (i, h) => {
    let talus = hard ? 1 + rockHardness * (talusFor(hard[i]) - 1) : 1;
    const table = tableland(i);
    if (table > 0) {
      const bed = inCap(i, h) ? STRATA_CLIFF_TALUS : STRATA_RAMP_TALUS;
      talus += (bed - talus) * table;
    }
    return talus;
  };

  // Ages of weather have already worn dry, layered country back to its beds: going uphill
  // through one period the ground is a bench (the top of a hard bed), a ramp of soft rock, and
  // the cliff of the next hard bed. Ground near the bench's level goes to it, from a little
  // below and from more above. The streams then cut through it.
  if (dry) {
    const benchEnd = 1 - STRATA_CAP_SHARE - STRATA_RAMP_SHARE;
    const rampEnd = 1 - STRATA_CAP_SHARE;
    // Where the streams ran before: a bench is nearly level, and water finds a straight way
    // over level ground. So each real stream keeps a shallow bed on the new ground, and its
    // canyon follows the winding course the stream had.
    const was = steepestReceivers(N, heights, priorityFloodSphere(N, heights, getNeighbor), getNeighbor);
    for (let i = 0; i < total; i++) flow[i] = heights[i] > 0 ? (EROSION_BASE_RUNOFF + runoff[i]) / N2 : 0;
    for (let k = was.orderLen - 1; k >= 0; k--) {
      const idx = was.order[k];
      const rec = was.receiver[idx];
      if (rec >= 0 && heights[idx] > 0) flow[rec] += flow[idx];
    }
    const raw = Float32Array.from(heights);
    for (let i = 0; i < total; i++) {
      const h = heights[i];
      if (h <= STRATA_FROM[0] || layered[i] <= 0 || dry[i] <= 0) continue;
      const f = inPeriod(i, h);
      let g;
      if (f < benchEnd) g = 0.04 * (f / benchEnd);
      else if (f < rampEnd) g = 0.04 + (STRATA_RAMP_TOP - 0.04) * ((f - benchEnd) / STRATA_RAMP_SHARE);
      else g = STRATA_RAMP_TOP + (1 - STRATA_RAMP_TOP) * ((f - rampEnd) / STRATA_CAP_SHARE);
      const fade = Math.min(1, (h - STRATA_FROM[0]) / (STRATA_FROM[1] - STRATA_FROM[0]));
      const period = STRATA_PERIOD * (strataScale ? strataScale[i] : 1);
      // Never under the coastal plain: lower ground than that is drawn as beach
      const bed = flow[i] > headOf(i) ? STRATA_STREAM_BED * tableland(i) * fade : 0;
      heights[i] = Math.max(EROSION_FLOOR, h - tableland(i) * fade * (f - g - STRATA_BENCH_LEVEL) * period - bed);
    }
    // Benching lifts some ground and lowers other ground, so a bench can dam a stream. The
    // water then leaves over the level bench by a straight way and saws a straight canyon.
    // So no stream is dammed: going down each old stream, the ground never rises again.
    for (let k = was.orderLen - 1; k >= 0; k--) {
      const idx = was.order[k];
      const rec = was.receiver[idx];
      if (rec < 0 || heights[idx] <= 0 || heights[rec] <= 0 || flow[idx] <= EROSION_CHANNEL_HEAD) continue;
      if (raw[rec] > raw[idx] || heights[rec] <= heights[idx]) continue; // it was a lake's floor, or it still goes down
      if (heights[rec] !== raw[rec] || heights[idx] !== raw[idx]) heights[rec] = Math.max(EROSION_FLOOR, heights[idx]);
    }
  }

  const uncut = dry ? Float32Array.from(heights) : null; // the ground before any stream cut it
  for (let p = 0; p < passes; p++) {
    const { order, orderLen, receiver } = steepestReceivers(N, heights, priorityFloodSphere(N, heights, getNeighbor), getNeighbor);
    before.set(heights);
    for (let i = 0; i < total; i++) {
      flow[i] = heights[i] > 0 ? (EROSION_BASE_RUNOFF + runoff[i]) / N2 : 0;
    }
    for (let k = orderLen - 1; k >= 0; k--) {
      const idx = order[k];
      const rec = receiver[idx];
      if (rec >= 0 && heights[idx] > 0) flow[rec] += flow[idx];
    }
    for (let k = 0; k < orderLen; k++) {
      const i = order[k];
      const h = heights[i];
      if (h <= 0) { level[i] = 0; continue; }
      const j = receiver[i];
      const base = j >= 0 ? level[j] : 0;
      if (h <= base) { level[i] = base; continue; } // under a lake
      const area = flow[i] - headOf(i);
      if (area <= 0) { level[i] = h; continue; }
      const dist = Math.hypot(unitX[i] - unitX[j], unitY[i] - unitY[j], unitZ[i] - unitZ[j]) || 1e-6;
      const a = reach * cutOf(i, h) * Math.sqrt(area) / dist;
      // A valley floor stays on the coastal plain's level or above, and climbs a little inland
      const floor = Math.max(EROSION_FLOOR, base + EROSION_MIN_GRADE * dist * radius);
      const nh = Math.max(base + (h - base) / (1 + a), floor);
      heights[i] = Math.min(h, nh);
      level[i] = heights[i];
    }

    // In layered country, join a canyon floor that steps corner to corner (see
    // STRATA_CANYON_SHOULDER)
    if (dry) {
      for (let k = 0; k < orderLen; k++) {
        const i = order[k];
        const j = receiver[i];
        const table = tableland(i);
        if (j < 0 || table <= 0 || heights[i] <= 0 || flow[i] <= headOf(i)) continue;
        const face = Math.floor(i / N2);
        const rem = i - face * N2;
        const r = Math.floor(rem / N);
        const c = rem - r * N;
        for (let d = 0; d < 8; d++) {
          const dr = SPHERE_DIRS[d][0];
          const dc = SPHERE_DIRS[d][1];
          if (dr === 0 || dc === 0 || getNeighbor(face, r, c, dr, dc) !== j) continue;
          const s1 = getNeighbor(face, r, c, dr, 0);
          const s2 = getNeighbor(face, r, c, 0, dc);
          const side = heights[s1] <= heights[s2] ? s1 : s2;
          if (heights[side] > heights[i]) heights[side] -= table * (heights[side] - heights[i]);
          break;
        }
      }
    }

    // Valley sides: where a neighbour was cut, a land cell stands above it by no more than
    // the talus slope, or by the step that was there before if that was steeper (a cliff the
    // tectonics made stays a cliff). Cells come lowest first, so lower neighbours are final.
    for (let k = 0; k < orderLen; k++) {
      const i = order[k];
      const h = heights[i];
      if (h <= 0) continue;
      const face = Math.floor(i / N2);
      const rem = i - face * N2;
      const r = Math.floor(rem / N);
      const c = rem - r * N;
      let cap = h;
      const talus = talusOf(i, before[i]);
      const table = tableland(i);
      for (let d = 0; d < 8; d++) {
        const nb = getNeighbor(face, r, c, SPHERE_DIRS[d][0], SPHERE_DIRS[d][1]);
        const hn = Math.max(0, heights[nb]);
        if (hn >= cap) continue;
        const dist = Math.hypot(unitX[i] - unitX[nb], unitY[i] - unitY[nb], unitZ[i] - unitZ[nb]) * radius;
        let lim = hn + Math.max(EROSION_TALUS * talus * dist, before[i] - Math.max(0, before[nb]));
        if (table > 0 && hn > 0 && flow[nb] > headOf(nb) && uncut[i] > hn) {
          // the first step of a canyon's wall
          const step = hn + (1 - table * (1 - STRATA_CANYON_SHOULDER)) * (uncut[i] - hn);
          if (step < lim) lim = step;
        }
        if (lim < cap) cap = lim;
      }
      heights[i] = cap;
    }
  }
}

/**
 * Run Barnes Priority-Flood over the stitched sphere to fill depressions (alpine lakes) and
 * trace pit-free precipitation-weighted rivers seamlessly across cube-face borders!
 */
function runSphericalHydrology(N, heights, precip, masksOut) {
  const N2 = N * N;
  const total = 6 * N2;
  const { order, orderLen, receiver, filled } = priorityFloodSphere(N, heights, makeSphereNeighbor(N));

  // Accumulate climate-gated liquid runoff in exact upstream->downstream topological order!
  // Dry deserts and frozen glaciers contribute 0.0 local runoff so they stay river-free
  // (exotic rivers can still traverse desert edges if fed by wet highland headwaters).
  const flowAcc = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    if (heights[i] > 0) {
      flowAcc[i] = precip[i] * 2.0;
    }
  }
  for (let k = orderLen - 1; k >= 0; k--) {
    const idx = order[k];
    const rec = receiver[idx];
    if (rec >= 0 && heights[idx] > 0) {
      flowAcc[rec] += flowAcc[idx];
    }
  }

  // Write river & alpine lake masks into RGBA masksOut (R=river, G=lake, B=tectonicBoundary, A=255)
  let lakeCells = 0;
  let riverCells = 0;
  const riverThresh = Math.max(28, (N * N) * 0.0026);
  for (let i = 0; i < total; i++) {
    const h = heights[i];
    const lakeDepth = h > 0 ? filled[i] - h : 0;
    let isLake = 0;
    if (h > 48.0 && lakeDepth > 38.0 && flowAcc[i] > 14.0 && precip[i] > 0.08) {
      isLake = Math.min(255, Math.round(150 + Math.min(105, (lakeDepth - 30) * 2.2)));
      // Raise lake surface slightly to flat spillway elevation
      heights[i] = filled[i] - 0.1;
      lakeCells++;
    }
    let riverVal = 0;
    if (h > 0 && flowAcc[i] > riverThresh) {
      const logF = Math.log10(flowAcc[i] / riverThresh + 1);
      riverVal = Math.min(255, Math.round(95 + logF * 135));
      riverCells++;
    }
    masksOut[i * 4 + 0] = riverVal;
    masksOut[i * 4 + 1] = isLake;
    masksOut[i * 4 + 3] = 255;
  }

  return { lakeCells, riverCells };
}

// ---------- Connected-Component Landmass Counter (True Stitched Sphere!) ----------
function analyzeContinents(N, heights) {
  const N2 = N * N;
  const total = 6 * N2;
  const seen = new Uint8Array(total);
  const queue = new Int32Array(total);
  const sizes = [];
  const centroids = [];
  const tmpDir = [0, 0, 0];

  function get4Nb(face, r, c, dr, dc) {
    const nr = r + dr;
    const nc = c + dc;
    if (nr >= 0 && nr < N && nc >= 0 && nc < N) return face * N2 + nr * N + nc;
    const u = (nc / (N - 1)) * 2 - 1;
    const v = (nr / (N - 1)) * 2 - 1;
    faceUVToUnitDir(face, u, v, tmpDir);
    const m = unitDirToFaceUV(tmpDir[0], tmpDir[1], tmpDir[2]);
    const r2 = Math.max(0, Math.min(N - 1, Math.round((m.v + 1) * 0.5 * (N - 1))));
    const c2 = Math.max(0, Math.min(N - 1, Math.round((m.u + 1) * 0.5 * (N - 1))));
    return m.faceIdx * N2 + r2 * N + c2;
  }

  const d4 = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  let totalLand = 0;
  for (let i = 0; i < total; i++) {
    if (heights[i] <= 0 || seen[i]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    seen[i] = 1;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let maxH = 0;
    let bestLandDir = null;

    while (head < tail) {
      const cur = queue[head++];
      totalLand++;
      const f = Math.floor(cur / N2);
      const rem = cur - f * N2;
      const r = Math.floor(rem / N);
      const c = rem - r * N;
      const u = (c / (N - 1)) * 2 - 1;
      const v = (r / (N - 1)) * 2 - 1;
      faceUVToUnitDir(f, u, v, tmpDir);
      cx += tmpDir[0];
      cy += tmpDir[1];
      cz += tmpDir[2];
      if (heights[cur] > maxH && heights[cur] < 520) {
        maxH = heights[cur];
        bestLandDir = [tmpDir[0], tmpDir[1], tmpDir[2]];
      }
      for (let d = 0; d < 4; d++) {
        const nb = get4Nb(f, r, c, d4[d][0], d4[d][1]);
        if (!seen[nb] && heights[nb] > 0) {
          seen[nb] = 1;
          queue[tail++] = nb;
        }
      }
    }
    sizes.push(tail);
    centroids.push({
      cells: tail,
      fracPct: (tail / total) * 100,
      dir: bestLandDir || normalize3([cx, cy, cz]),
    });
  }

  centroids.sort((a, b) => b.cells - a.cells);
  const majorContinents = centroids.filter((c) => c.fracPct >= 1.6).length;
  const islands = centroids.filter((c) => c.fracPct >= 0.04 && c.fracPct < 1.6).length;
  return {
    landPct: (totalLand / total) * 100,
    majorContinents,
    islands,
    landmasses: centroids.slice(0, 8),
  };
}

// ---------- Full Cube-Sphere Tectonic Planet Generator ----------
/**
 * Generates all 6 seamless cube-sphere faces of a brand-new tectonic planet!
 * Returns:
 *  - meta: radius, seed, archetype, continent stats, magNorth, plates, etc.
 *  - faces: array of 6 { heights: Float32Array, masks: Uint8Array, climate: Uint8Array, plateIds: Uint8Array }
 */
// ---------- Geological time ----------
/**
 * The generated planet is "today": `GEO_HISTORY_MYR` after its continents started to drift.
 * Other moments are reached by moving every plate rigidly about its own pole, carrying both its
 * crust and its outline. `tau` is time in units of that history: 0 is today, -1 the start.
 */
export const GEO_HISTORY_MYR = 150;
export const GEO_TIME_RANGE_MYR = [-150, 200];

export function geoTimeToTau(geoTimeMyr) {
  const t = Number(geoTimeMyr) || 0;
  return Math.max(GEO_TIME_RANGE_MYR[0], Math.min(GEO_TIME_RANGE_MYR[1], t)) / GEO_HISTORY_MYR;
}

/**
 * How far inside plate `i`'s outline the point q (given in today's frame) lies; negative outside.
 * `marginRival` is left holding the plate that bounds it there.
 */
let marginRival = 0;
function plateMarginAt(i, x, y, z, plates, nWarp) {
  // Same warp as findPlate
  const w1 = 0.24;
  const wx = x + w1 * nWarp.fbm(x * 2.1 + 3.1, y * 2.1 - 1.7, z * 2.1 + 4.3, 3);
  const wy = y + w1 * nWarp.fbm(x * 2.1 - 5.2, y * 2.1 + 2.9, z * 2.1 - 1.1, 3);
  const wz = z + w1 * nWarp.fbm(x * 2.1 + 1.4, y * 2.1 + 6.3, z * 2.1 - 3.8, 3);
  const inv = 1 / (Math.hypot(wx, wy, wz) || 1);
  const px = wx * inv;
  const py = wy * inv;
  const pz = wz * inv;
  let own = 0;
  let other = -1e9;
  for (let j = 0; j < plates.length; j++) {
    const c = plates[j].center;
    const score = px * c[0] + py * c[1] + pz * c[2] + plates[j].sizeBias;
    if (j === i) own = score;
    else if (score > other) {
      other = score;
      marginRival = j;
    }
  }
  return own - other;
}

/** Speed of a plate (velocity v at point p) outward through its own edge, whose rival today was `rival`. */
function edgeSpeed(centerNow, fromToday, rival, x, y, z, vx, vy, vz, tmp) {
  applyMat3(fromToday, rival[0], rival[1], rival[2], tmp);
  let nx = tmp[0] - centerNow[0];
  let ny = tmp[1] - centerNow[1];
  let nz = tmp[2] - centerNow[2];
  const ndp = nx * x + ny * y + nz * z;
  nx -= ndp * x; ny -= ndp * y; nz -= ndp * z;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  return (vx * nx + vy * ny + vz * nz) / nLen;
}

/** Hotspot islands at time tau: the plume stays put, the plate carries older islands away. */
function hotspotIslandsAt(model, tau) {
  const out = [];
  for (const hs of model.hotspots) {
    if (tau === 0) {
      for (const isl of hs.chain) out.push(isl);
      continue;
    }
    const n = hs.chain.length;
    const step = hs.spacingAngle * 0.9;
    // Islands born per unit of tau, so that a full history carries one the plate's whole drift
    const shift = (tau * model.driftAngleBase) / step;
    for (let j = Math.ceil(-shift - 1); j + shift < n; j++) {
      const age = j + shift;
      if (age <= -1) continue;
      const base = hs.chain[((j % n) + n) % n];
      const grown = Math.max(0, age);
      const life = Math.min(1, age + 1) * Math.min(1, n - age);
      if (life <= 0.02) continue;
      const rot = makeRotationMatrix(hs.axis, hs.omega * grown * step);
      const ip = applyMat3(rot, hs.origin[0], hs.origin[1], hs.origin[2], [0, 0, 0]);
      out.push({
        p: normalize3(ip),
        r: base.rBase * Math.pow(0.84, grown),
        h: base.hBase * Math.pow(0.85, grown) * life,
        age: grown,
      });
    }
  }
  return out;
}

/**
 * Pass 1: raw tectonic height at every (face, row, col) of the cube-sphere at time `tau`.
 * With tau = 0 this is exactly the original fixed-outline evaluation (worlds synthesized from a
 * planet regenerate it from the seed, so "today" must never change).
 */
function evalTectonicField(model, N, tau) {
  const { plates, lobes, nWarp, nCrust, nMountain, nDetail } = model;
  const nP = plates.length;
  const N2 = N * N;
  const total = 6 * N2;
  const moving = tau !== 0;

  const rawHeight = new Float32Array(total);
  const plateIds = new Uint8Array(total);
  const boundaryStrength = new Float32Array(total); // >0 convergent, <0 divergent
  const orogenyField = new Float32Array(total);
  const unitX = new Float32Array(total);
  const unitY = new Float32Array(total);
  const unitZ = new Float32Array(total);
  // Bedrock as four blend weights (granite, volcanic, limestone, metamorphic); what is left
  // over is sandstone and other sediment. Derived from the same tectonic setting as the
  // heights, never fed back into them.
  const rock = new Uint8Array(total * 4);
  // Where a volcano could stand, and of which kind (see VOLCANO_KINDS)
  const volcPot = new Float32Array(total);
  const volcKind = new Uint8Array(total);

  // Per-plate rotations for this moment: here -> today's outline, here -> pre-drift crust
  const toToday = [];
  const fromToday = [];
  const toProto = [];
  const centerNow = [];
  for (let i = 0; i < nP; i++) {
    const pl = plates[i];
    toToday.push(makeRotationMatrix(pl.axis, -tau * pl.totalAngle));
    toProto.push(makeRotationMatrix(pl.axis, -(1 + tau) * pl.totalAngle));
    fromToday.push(makeRotationMatrix(pl.axis, tau * pl.totalAngle));
    centerNow.push(moving ? applyMat3(fromToday[i], pl.center[0], pl.center[1], pl.center[2], [0, 0, 0]) : pl.center);
  }
  const islands = hotspotIslandsAt(model, tau);
  // Nothing has had time to build right after the continents start to move
  const young = tau < 0 ? Math.min(1, (1 + tau) * 4) : 1;

  const dir = [0, 0, 0];
  const p0A = [0, 0, 0];
  const p0B = [0, 0, 0];
  const q = [0, 0, 0];
  const qA = [0, 0, 0];
  const qB = [0, 0, 0];

  for (let f = 0; f < 6; f++) {
    const faceBase = f * N2;
    for (let r = 0; r < N; r++) {
      const v = (r / (N - 1)) * 2 - 1;
      for (let c = 0; c < N; c++) {
        const u = (c / (N - 1)) * 2 - 1;
        faceUVToUnitDir(f, u, v, dir);
        const x = dir[0];
        const y = dir[1];
        const z = dir[2];
        const idx = faceBase + r * N + c;
        unitX[idx] = x;
        unitY[idx] = y;
        unitZ[idx] = z;

        // 1. The two plates that matter here, and how far inside each one's outline we are.
        //    mA >= mB. Both positive: the plates overlap (collision). mA negative: a gap that
        //    neither covers (new or since-swallowed ocean floor).
        let iA = 0;
        let iB = 1;
        let mA = 0;
        let mB = 0;
        let rivalA = 0; // the plate that bounds A's outline here, and likewise B's
        let rivalB = 0;
        if (!moving) {
          const plInfo = findPlate(x, y, z, plates, nWarp);
          iA = plInfo.p1;
          iB = plInfo.p2;
          mA = plInfo.margin;
          mB = -plInfo.margin;
        } else {
          for (let pass = 0; pass < 2; pass++) {
            iA = -1;
            iB = -1;
            mA = -1e9;
            mB = -1e9;
            for (let i = 0; i < nP; i++) {
              applyMat3(toToday[i], x, y, z, q);
              if (pass === 0) {
                // Cheap unwarped test first: the warp cannot pull a plate in from this far out
                let own = 0;
                let other = -1e9;
                for (let j = 0; j < nP; j++) {
                  const cj = plates[j].center;
                  const sc = q[0] * cj[0] + q[1] * cj[1] + q[2] * cj[2] + plates[j].sizeBias;
                  if (j === i) own = sc;
                  else if (sc > other) other = sc;
                }
                if (own - other < -0.4) continue;
              }
              const m = plateMarginAt(i, q[0], q[1], q[2], plates, nWarp);
              if (m > mA) {
                mB = mA; iB = iA; rivalB = rivalA; qB[0] = qA[0]; qB[1] = qA[1]; qB[2] = qA[2];
                mA = m; iA = i; rivalA = marginRival; qA[0] = q[0]; qA[1] = q[1]; qA[2] = q[2];
              } else if (m > mB) {
                mB = m; iB = i; rivalB = marginRival; qB[0] = q[0]; qB[1] = q[1]; qB[2] = q[2];
              }
            }
            if (iB >= 0) break; // otherwise retry without the cheap test
          }
        }
        const pl1 = plates[iA];
        const pl2 = plates[iB];
        plateIds[idx] = pl1.id;
        // Distance from the line midway between the two outlines, and how much they have
        // closed on each other since today (positive: overlap, negative: gap)
        const bDist = moving ? (mA - mB) * 0.5 : mA;
        const closed = moving ? mA + mB : 0;

        // 2. Inverse Euler rotation to reconstruct pre-drift crust (gives real rifting & matching coasts!)
        applyMat3(toProto[iA], x, y, z, p0A);
        let crust1 = evalProtoCrust(p0A[0], p0A[1], p0A[2], lobes, nCrust);
        if (pl1.isOceanicPlate) crust1 -= 0.42;

        applyMat3(toProto[iB], x, y, z, p0B);
        let crust2 = evalProtoCrust(p0B[0], p0B[1], p0B[2], lobes, nCrust);
        if (pl2.isOceanicPlate) crust2 -= 0.42;

        // 3. Relative plate velocity across boundary normal (from plate 1 -> plate 2)
        // Plate surface velocity v_i = omega_i * (axis_i x p)
        const v1x = pl1.omega * (pl1.axis[1] * z - pl1.axis[2] * y);
        const v1y = pl1.omega * (pl1.axis[2] * x - pl1.axis[0] * z);
        const v1z = pl1.omega * (pl1.axis[0] * y - pl1.axis[1] * x);

        const v2x = pl2.omega * (pl2.axis[1] * z - pl2.axis[2] * y);
        const v2y = pl2.omega * (pl2.axis[2] * x - pl2.axis[0] * z);
        const v2z = pl2.omega * (pl2.axis[0] * y - pl2.axis[1] * x);

        // Convergence > 0 means plates collide; < 0 means plates diverge (rift!)
        let vConv;
        if (!moving) {
          // Approximate boundary normal pointing from plate 1 toward plate 2
          let nx = pl2.center[0] - pl1.center[0];
          let ny = pl2.center[1] - pl1.center[1];
          let nz = pl2.center[2] - pl1.center[2];
          // Make tangent to sphere at p
          const ndp = nx * x + ny * y + nz * z;
          nx -= ndp * x; ny -= ndp * y; nz -= ndp * z;
          const nLen = Math.hypot(nx, ny, nz) || 1;
          nx /= nLen; ny /= nLen; nz /= nLen;
          const vRelX = v1x - v2x;
          const vRelY = v1y - v2y;
          const vRelZ = v1z - v2z;
          vConv = vRelX * nx + vRelY * ny + vRelZ * nz;
        } else {
          // Each outline was drawn against today's neighbour and travels with its plate, so
          // each plate has its own edge normal. The closing speed is how fast plate 1 pushes
          // out through its edge plus how fast plate 2 pushes out through its own.
          vConv = edgeSpeed(centerNow[iA], fromToday[iA], plates[rivalA].center, x, y, z, v1x, v1y, v1z, q)
            + edgeSpeed(centerNow[iB], fromToday[iB], plates[rivalB].center, x, y, z, v2x, v2y, v2z, q);
        }

        // 4. Rifting / Divergence vs Convergence / Subduction / Island Arcs!
        // Smoothly blend raw advected crust across passive/convergent boundaries so we never get
        // artificial hard Voronoi jump cliffs, while preserving crisp jagged rift oceans!
        let h = crust1;
        if (bDist < 0.055 && vConv >= -0.04) {
          const blendT = 0.5 * (1.0 - smoothstep(0.0, 0.055, bDist));
          h = crust1 * (1.0 - blendT) + crust2 * blendT;
        }
        // Where both plates cover the point the more buoyant crust stays on top
        if (mB > 0) {
          const top = crust1 > crust2 ? crust1 : crust2;
          h += (top - h) * smoothstep(0.0, 0.02, mB);
        }
        let mountainBoost = 0;
        let rG = 0; // granite
        let rV = crust1 < -0.05 ? 0.55 : 0; // volcanic: the ocean floor is basalt
        let rL = 0; // limestone
        let rM = 0; // metamorphic
        let vPot = 0;
        let vKind = 0;

        if (vConv < -0.04) {
          // DIVERGING BOUNDARY (RIFTING!)
          const divRate = Math.min(1.6, -vConv);
          // Jagged rift coastline modulation so split margins look fractal, not ruler-straight
          const riftJitter = nDetail.fbm(x * 7.2 + 2.1, y * 7.2 - 4.7, z * 7.2 + 1.3, 4) * 0.036;
          const bRift = Math.max(0, bDist + riftJitter);
          // The trough's shoulders sit at the edges of the opened gap; before it opens
          // (plates still overlapping) there is no trough at all
          const bShoulder = closed < 0 ? Math.max(0, bDist + closed * 0.5 + riftJitter) : bRift;
          const opened = closed > 0 ? Math.max(0, 1 - closed / 0.05) : 1;
          const riftWidth = 0.028 + divRate * model.driftAngleBase * 0.26;
          const riftMask = Math.exp(-(bShoulder * bShoulder) / (2 * riftWidth * riftWidth)) * opened;
          h -= riftMask * (0.52 + divRate * 0.28);
          // Subtle underwater Mid-Ocean Ridge right along the center of the rift
          const mor = Math.exp(-(bRift * bRift) / (2 * 0.010 * 0.010));
          h += mor * 0.14 * opened;
          boundaryStrength[idx] = -riftMask;
          // Flood basalt on the rift shoulders; small cones along the axis of a rift on land
          rV = Math.max(rV, riftMask * 0.75);
          if (crust1 > 0.05 && bRift < 0.02) {
            vPot = 0.5 * opened * (1 - bRift / 0.02);
            vKind = 3;
          }
        } else if (vConv > 0.04) {
          // CONVERGING BOUNDARY (COLLISION / SUBDUCTION / ISLAND ARCS!)
          const convRate = Math.min(1.8, vConv);
          const cont1 = crust1 > 0.02;
          const cont2 = crust2 > 0.02;
          // Ranges build up as the plates keep closing (levelling off), and are absent
          // before the collision began
          const grow = (closed >= 0 ? 1 + 0.9 * (1 - Math.exp(-closed / 0.12)) : Math.max(0, 1 + closed / 0.07)) * young;
          const wide = grow > 1 ? Math.sqrt(grow) : 0.5 + 0.5 * grow;

          // Anisotropic directional mountain spine along plate boundary!
          const ridge = nMountain.ridged(x * 7.5 + 1.3, y * 7.5 - 2.4, z * 7.5 + 5.1, 4, 2.15, 0.54);
          const ridgeFine = nDetail.ridged(x * 16.0 - 4.2, y * 16.0 + 3.1, z * 16.0 - 1.9, 3);

          if (grow <= 0) {
            // not yet in contact
          } else if (cont1 && cont2) {
            // HIMALAYAN CONTINENT-CONTINENT COLLISION + SUTURE / LAND BRIDGE
            const sig = 0.085 * wide;
            const belt = Math.exp(-(bDist * bDist) / (2 * sig * sig));
            const uplift = belt * (0.42 + convRate * 0.44) * (0.45 + 0.85 * ridge) * grow;
            h += uplift + belt * 0.12 * grow;
            mountainBoost += uplift * 1.4;
            boundaryStrength[idx] = belt;
            // Squeezed, cooked core along the suture; folded seabed limestone on its flanks
            rM = belt * belt * 0.9;
            rL = belt * (1 - belt) * 2.6;
            rG = belt * belt * belt * 0.25;
          } else if (cont1 !== cont2) {
            // OCEAN UNDER CONTINENT. Everything is placed from the continental plate's edge:
            // inside it the ANDEAN COASTAL CORDILLERA, outside it the DEEP OFFSHORE TRENCH
            const edge = cont1 ? mA : mB;
            if (cont1 ? edge >= 0 : edge > 0) {
              const sig = 0.046 * wide;
              const cordillera = Math.exp(-((edge - 0.026) * (edge - 0.026)) / (2 * sig * sig));
              const uplift = cordillera * (0.34 + convRate * 0.42) * (0.40 + 0.90 * ridge + 0.25 * ridgeFine) * grow;
              h += uplift;
              mountainBoost += uplift * 1.3;
              boundaryStrength[idx] = cordillera;
              // Granite batholith under the range, and a line of volcanoes just inland of
              // its crest where the sinking plate melts
              const arcLine = Math.exp(-((edge - 0.05) * (edge - 0.05)) / (2 * 0.02 * 0.02));
              rG = cordillera * 0.7;
              rM = cordillera * 0.25;
              rV = Math.max(rV, arcLine * 0.6 * Math.min(1, grow));
              vPot = arcLine * Math.min(1, grow) * (0.55 + 0.45 * Math.min(1, convRate));
              vKind = 1;
            } else {
              const out = -edge;
              const trench = Math.exp(-((out - 0.016) * (out - 0.016)) / (2 * 0.018 * 0.018));
              h -= trench * (0.42 + convRate * 0.25) * grow;
              boundaryStrength[idx] = trench * 0.7;
            }
          } else {
            // OCEAN-OCEAN SUBDUCTION -> CURVED VOLCANIC ISLAND ARC (Japan / NZ / Indonesia / Aleutians!)
            // Volcanic arcs rise from the abyssal floor to pierce sea level (like real Mariana/Tonga/Japan arcs!)
            const over1 = (pl1.ageBias > pl2.ageBias) || (pl1.ageBias === pl2.ageBias && pl1.id > pl2.id);
            const edge = over1 ? mA : mB; // distance inside the overriding plate
            if (over1 ? edge >= 0 : edge > 0) {
              if (convRate > 0.12) {
                const arcBand = Math.exp(-((edge - 0.036) * (edge - 0.036)) / (2 * 0.018 * 0.018));
                const arcChain = nMountain.fbm(x * 11.5 + 7.1, y * 11.5 - 3.3, z * 11.5 + 2.2, 3);
                const arcPeaks = smoothstep(-0.08, 0.42, arcChain) * (0.55 + 0.65 * ridge);
                const arcBoost = arcBand * arcPeaks * (0.62 + convRate * 0.34) * model.islandArcStrength * grow;
                if (arcBoost > 0.08) {
                  const arcElev = -0.34 + arcBoost * 0.92;
                  if (arcElev > h) h = arcElev;
                  mountainBoost += arcBoost * 1.1;
                  vPot = Math.min(1, arcBoost * 1.6);
                  vKind = 1;
                }
                boundaryStrength[idx] = arcBand;
                rV = Math.max(rV, arcBand * 0.8);
              }
            } else {
              // Deep Marianas-style trench beside the island arc
              const out = -edge;
              const trench = Math.exp(-((out - 0.014) * (out - 0.014)) / (2 * 0.016 * 0.016));
              h -= trench * 0.38 * grow;
              boundaryStrength[idx] = trench * 0.6;
            }
          }
        }

        // A gap no plate covers is ocean floor, with a ridge down its middle
        if (mA < 0) {
          const floor = -0.95 + 0.14 * Math.exp(-(bDist * bDist) / (2 * 0.012 * 0.012));
          const gapT = smoothstep(0.0, 0.02, -mA);
          h += (floor - h) * gapT;
          mountainBoost *= 1 - gapT;
          rV = Math.max(rV, 0.55 * gapT);
          vPot *= 1 - gapT;
        }

        // 5. Stationary Mantle Plume Hotspot Chains (Hawaii / Galapagos / Azores)
        // Shield volcanoes rise straight from the abyssal floor to break sea level in open oceans!
        for (let k = 0; k < islands.length; k++) {
          const isl = islands[k];
          const dDot = x * isl.p[0] + y * isl.p[1] + z * isl.p[2];
          if (dDot < 0.96) continue;
          const angDist = Math.acos(Math.min(1, dDot));
          if (angDist < isl.r * 2.5) {
            const cone = Math.exp(-(angDist * angDist) / (2 * isl.r * isl.r));
            const rough = 0.45 + 0.72 * nDetail.ridged(x * 18.0 + 1.1, y * 18.0 - 2.3, z * 18.0 + 0.7, 3);
            const boost = cone * isl.h * 0.72 * rough;
            const hsElev = -0.38 + boost * 1.05;
            if (hsElev > h) h = hsElev;
            mountainBoost += boost * 0.75;
            rV = Math.max(rV, Math.min(0.8, cone * 1.4));
          }
        }

        // 6. Fine 3D Fractal Coastlines, Fjords & Interior Terrain Relief (100% seamless on S^2!)
        // The detail rides with its plate; near a boundary the two plates' patterns are mixed
        let fineCoast;
        let microCrag;
        if (!moving) {
          fineCoast = nDetail.fbm(x * 13.5 - 2.3, y * 13.5 + 5.7, z * 13.5 - 4.1, 4, 2.1, 0.5);
          microCrag = nDetail.ridged(x * 24.0 + 3.1, y * 24.0 - 1.9, z * 24.0 + 6.4, 3);
        } else {
          fineCoast = nDetail.fbm(qA[0] * 13.5 - 2.3, qA[1] * 13.5 + 5.7, qA[2] * 13.5 - 4.1, 4, 2.1, 0.5);
          microCrag = nDetail.ridged(qA[0] * 24.0 + 3.1, qA[1] * 24.0 - 1.9, qA[2] * 24.0 + 6.4, 3);
          if (bDist < 0.05) {
            const w = 0.5 * (1.0 - smoothstep(0.0, 0.05, bDist));
            fineCoast += (nDetail.fbm(qB[0] * 13.5 - 2.3, qB[1] * 13.5 + 5.7, qB[2] * 13.5 - 4.1, 4, 2.1, 0.5) - fineCoast) * w;
            microCrag += (nDetail.ridged(qB[0] * 24.0 + 3.1, qB[1] * 24.0 - 1.9, qB[2] * 24.0 + 6.4, 3) - microCrag) * w;
          }
        }
        // Stronger fractal detail right along coastlines for fjords/bays, solid continental craton interiors
        const coastWeight = 0.052 + 0.045 * Math.exp(-h * h * 6.0);
        h += fineCoast * coastWeight + (h > 0.02 ? microCrag * 0.085 : 0);

        // Gently blend minor plate discontinuities ONLY inside deep ocean so ocean floors stay smooth
        if (bDist < 0.02 && h < -0.05 && crust1 < 0 && crust2 < 0) {
          h += (nDetail.n3(x * 8, y * 8, z * 8) * 0.03);
        }

        rawHeight[idx] = h;
        orogenyField[idx] = mountainBoost;

        // 7. Bedrock away from the boundaries: old shield granite where the continental crust
        // is thickest, limestone on its low margins (former shallow seas). Patterns are fixed to
        // the crust, so they drift with their continent.
        if (crust1 > 0) {
          const shield = nCrust.fbm(p0A[0] * 4.3 + 17.1, p0A[1] * 4.3 - 8.6, p0A[2] * 4.3 + 3.3, 3);
          const basin = nCrust.fbm(p0A[0] * 5.1 - 12.4, p0A[1] * 5.1 + 6.9, p0A[2] * 5.1 - 9.7, 3);
          const thick = smoothstep(0.12, 0.42, crust1);
          rG = Math.max(rG, thick * smoothstep(-0.12, 0.2, shield) * 0.8);
          // Where the old core is not granite it is its metamorphic wrapping (gneiss, schist)
          rM = Math.max(rM, thick * smoothstep(0.02, 0.3, -shield) * 0.7);
          rL = Math.max(rL, (1 - smoothstep(0.15, 0.5, crust1)) * smoothstep(-0.12, 0.2, basin) * 0.75);
        }
        const rSum = rG + rV + rL + rM;
        const rNorm = rSum > 0.8 ? 0.8 / rSum : 1; // regional rock tops out at 0.8; fresh lava goes above
        const ri = idx * 4;
        rock[ri] = Math.round(rG * rNorm * 255);
        rock[ri + 1] = Math.round(rV * rNorm * 255);
        rock[ri + 2] = Math.round(rL * rNorm * 255);
        rock[ri + 3] = Math.round(rM * rNorm * 255);
        volcPot[idx] = vPot;
        volcKind[idx] = vKind;
      }
    }
  }

  return { rawHeight, plateIds, boundaryStrength, orogenyField, unitX, unitY, unitZ, rock, volcPot, volcKind, islands };
}

// ---------- Volcanoes ----------
/**
 * Shapes are in units of the cone's own radius: `aspect` is height / radius, `crater` the crater
 * radius and `craterDepth` its depth as a share of the height. Radii are radians of arc.
 */
export const VOLCANO_KINDS = {
  strato: { radius: [0.034, 0.054], aspect: 0.56, crater: 0.1, craterDepth: 0.14, most: 5, minScore: 0.78 },
  shield: { radius: [0.06, 0.09], aspect: 0.15, crater: 0.15, craterDepth: 0.28, most: 2, minScore: 0 },
  cinder: { radius: [0.01, 0.016], aspect: 0.5, crater: 0.26, craterDepth: 0.3, most: 1, minScore: 0.4 },
};
const VOLCANO_KIND_NAMES = [null, 'strato', 'shield', 'cinder'];
// A planet is small: it gets its few most obvious volcanoes, each well away from the next
const VOLCANO_SPACING = 0.42; // radians of arc

function hash01(n) {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Pick the planet's volcanoes: only the handful of places where the tectonics most plainly
 * calls for one. The strongest stretches of subduction arc get a stratovolcano, the largest
 * hotspot islands a shield, the most active rifts on land a cinder cone, and no two stand
 * close together.
 */
function pickVolcanoesV2(seed, N, heights, unitX, unitY, unitZ, volcPot, volcKind, islands, heightAtDir) {
  const out = [];
  const count = { strato: 0, shield: 0, cinder: 0 };
  const lim = Math.cos(VOLCANO_SPACING);
  const tooClose = (x, y, z) => out.some((v) => x * v.dir[0] + y * v.dir[1] + z * v.dir[2] > lim);
  const add = (kind, x, y, z, key, radius) => {
    const k = VOLCANO_KINDS[kind];
    const r = radius ?? k.radius[0] + (k.radius[1] - k.radius[0]) * hash01(key * 7 + 1);
    count[kind]++;
    out.push({
      id: key >>> 0,
      kind,
      dir: [x, y, z],
      radius: r,
      aspect: k.aspect * (0.85 + 0.3 * hash01(key * 7 + 2)),
      crater: k.crater,
      craterDepth: k.craterDepth,
      active: hash01(key * 7 + 3) < 0.5,
    });
  };

  // Arcs and rifts first, strongest first; the tiny hash only settles ties between equals
  const cand = [];
  for (let i = 0; i < volcPot.length; i++) {
    if (volcKind[i] > 0 && heights[i] > 2 && volcPot[i] >= VOLCANO_KINDS[VOLCANO_KIND_NAMES[volcKind[i]]].minScore) cand.push(i);
  }
  const score = (i) => volcPot[i] + 0.02 * hash01(seed * 977 + i);
  cand.sort((a, b) => score(b) - score(a) || a - b);
  const cell = Math.PI / 2 / (N - 1);
  for (const i of cand) {
    const kind = VOLCANO_KIND_NAMES[volcKind[i]];
    if (count[kind] >= VOLCANO_KINDS[kind].most) continue;
    // Jitter inside the grid cell so sites do not sit on the lattice
    const key = seed * 977 + i;
    const jx = (hash01(key * 3 + 11) - 0.5) * cell;
    const jy = (hash01(key * 3 + 12) - 0.5) * cell;
    const jz = (hash01(key * 3 + 13) - 0.5) * cell;
    const d = normalize3([unitX[i] + jx, unitY[i] + jy, unitZ[i] + jz]);
    if (heightAtDir(d[0], d[1], d[2]) <= 2) continue; // the nudge put it in the sea
    if (tooClose(d[0], d[1], d[2])) continue;
    add(kind, d[0], d[1], d[2], key);
  }

  // Then the biggest hotspot islands that stand clear of the sea
  const k = VOLCANO_KINDS.shield;
  islands
    .map((isl, i) => ({ isl, i }))
    .filter(({ isl }) => isl.h >= 0.3 && heightAtDir(isl.p[0], isl.p[1], isl.p[2]) > 1)
    .sort((a, b) => b.isl.h * b.isl.r - a.isl.h * a.isl.r || a.i - b.i)
    .forEach(({ isl, i }) => {
      if (count.shield >= k.most || tooClose(isl.p[0], isl.p[1], isl.p[2])) return;
      add('shield', isl.p[0], isl.p[1], isl.p[2], seed * 131 + i, Math.max(k.radius[0], Math.min(k.radius[1], isl.r * 1.5)));
    });

  // One of the planet's big volcanoes is not erupting but simmering: its crater holds a hot,
  // mineral-rich pool that steams (see fill_hot_springs in experiments/volcano.py)
  let spring = null;
  let springScore = -1;
  for (const v of out) {
    const h = hash01(v.id * 7 + 5);
    if (v.kind !== 'cinder' && h > springScore) {
      spring = v;
      springScore = h;
    }
  }
  if (spring) {
    spring.hotSpring = true;
    spring.active = false;
  }
  return out;
}

/**
 * Which rules pick a planet's volcanoes. A synthesized world records the scheme its home tile was
 * built with (planetOrigin.volcanoVersion), and its later tiles are sampled with the same one.
 *  2: a few standing cones, each erupting on a coin flip, and exactly one hot spring.
 *  3: state follows the tectonics, cinder cones and hot springs share a total of 0 to 3, and
 *     collapsed volcanoes (breached cones, calderas) stand where activity has faded.
 */
export const VOLCANO_SCHEME = 3;
// Collapsed volcanoes come on top of the standing ones: they are low, so the planet can hold more
const COLLAPSED_MOST = 6;
const BREACHED_MOST = 2;
// Old hotspot islands keep room among the collapsed for their calderas
const ARC_RUINS_MOST = 4;
const ISLAND_RUINS_MOST = 3;
const STRATOS_LEAST = 2;

/**
 * A planet's own limits, drawn by its seed within the limits above: the tectonics offer more
 * sites than any of them on almost every planet, so fixed limits would give every planet the
 * same count of each kind.
 */
function volcanoCaps(seed) {
  const draw = (salt, least, most) => least + Math.floor(hash01(seed * 59 + salt) * (most - least + 1));
  const arcRuins = draw(3, 1, ARC_RUINS_MOST);
  return {
    strato: draw(1, STRATOS_LEAST, VOLCANO_KINDS.strato.most),
    shield: draw(2, 0, VOLCANO_KINDS.shield.most),
    arcRuins,
    breach: Math.min(arcRuins, draw(4, 0, BREACHED_MOST)),
    collapsed: Math.min(COLLAPSED_MOST, arcRuins + draw(5, 0, ISLAND_RUINS_MOST)),
  };
}
// A weak or fading arc scores below a standing cone's minimum; this is the least that leaves a ruin
const RUIN_MIN_SCORE = 0.5;
// The stronger ruins have only lost a flank; the weaker are down to a ring
const BREACH_MIN_SCORE = 0.66;
// Collapsed volcanoes may stand closer than standing ones, but never run into another cone
const COLLAPSED_SPACING = 0.2;
// A patch reads the planet through the globe's coast nudge, on a grid this coarse (a 46 degree
// patch's 256 reference cells; stage1Conditioning.js chartTileVolcanoes). A site must be land
// there too, or the patch would have no ground to build its cone on.
const PATCH_CELL_RAD = ((46 * Math.PI) / 180) / 256;

/**
 * Scheme 3. Standing cones are picked as before (the strongest arcs, the youngest hotspot islands,
 * the most open rifts), up to the planet's own limits (volcanoCaps), then:
 *  - of the stratovolcanoes the stronger half erupt; of the shields the youngest island does
 *  - cinder cones and hot springs share a total of 0 to 3 that the seed picks, each one or the
 *    other on even odds; the planet may offer fewer sites than that
 *  - arcs too weak for a standing cone, strong arcs past the cap, and old hotspot islands get a
 *    collapsed volcano: a breached cone (`collapse: 'breach'`) or a caldera (`'caldera'`)
 */
function pickVolcanoesV3(seed, N, heights, unitX, unitY, unitZ, volcPot, volcKind, islands, heightAtDir) {
  const out = [];
  const count = { strato: 0, shield: 0, cinder: 0, collapsed: 0, breach: 0 };
  const caps = volcanoCaps(seed);
  const clear = (x, y, z, radius, least) =>
    out.every((v) => x * v.dir[0] + y * v.dir[1] + z * v.dir[2] < Math.cos(Math.max(least, (radius + v.radius) * 1.3)));
  const sized = (kind, key) => {
    const k = VOLCANO_KINDS[kind];
    return k.radius[0] + (k.radius[1] - k.radius[0]) * hash01(key * 7 + 1);
  };
  const add = (kind, x, y, z, key, radius, extra) => {
    const k = VOLCANO_KINDS[kind];
    const v = {
      id: key >>> 0,
      kind,
      dir: [x, y, z],
      radius,
      aspect: k.aspect * (0.85 + 0.3 * hash01(key * 7 + 2)),
      crater: k.crater,
      craterDepth: k.craterDepth,
      active: false,
      ...extra,
    };
    out.push(v);
    return v;
  };

  const joint = Math.floor(hash01(seed * 53 + 7) * 4);
  let cindersWanted = 0;
  for (let m = 0; m < joint; m++) if (hash01(seed * 53 + 11 + m) < 0.5) cindersWanted++;
  const springsWanted = joint - cindersWanted;

  const cand = [];
  for (let i = 0; i < volcPot.length; i++) {
    if (volcKind[i] > 0 && heights[i] > 2 && volcPot[i] >= (volcKind[i] === 1 ? RUIN_MIN_SCORE : VOLCANO_KINDS.cinder.minScore)) cand.push(i);
  }
  const score = (i) => volcPot[i] + 0.02 * hash01(seed * 977 + i);
  cand.sort((a, b) => score(b) - score(a) || a - b);
  const cell = Math.PI / 2 / (N - 1);
  const nudged = [0, 0, 0];
  // Land as the planet stands, and land as a patch will read it, with the coast nudge or without
  const onLand = (x, y, z, least) => {
    if (heightAtDir(x, y, z) <= least) return false;
    nudgeDir(x, y, z, nudged, PATCH_CELL_RAD);
    return heightAtDir(nudged[0], nudged[1], nudged[2]) > 0;
  };
  const siteOf = (i) => {
    // Jitter inside the grid cell so sites do not sit on the lattice
    const key = seed * 977 + i;
    const jx = (hash01(key * 3 + 11) - 0.5) * cell;
    const jy = (hash01(key * 3 + 12) - 0.5) * cell;
    const jz = (hash01(key * 3 + 13) - 0.5) * cell;
    const d = normalize3([unitX[i] + jx, unitY[i] + jy, unitZ[i] + jz]);
    return onLand(d[0], d[1], d[2], 2) ? { d, key } : null; // else the jitter put it in the sea
  };

  // Standing cones, strongest first
  const stratos = [];
  const rest = [];
  for (const i of cand) {
    const kind = VOLCANO_KIND_NAMES[volcKind[i]];
    const standing = kind === 'cinder' ? count.cinder < cindersWanted : kind === 'strato' && volcPot[i] >= VOLCANO_KINDS.strato.minScore && count.strato < caps.strato;
    const site = standing ? siteOf(i) : null;
    const radius = site ? sized(kind, site.key) : 0;
    if (!site || !clear(site.d[0], site.d[1], site.d[2], radius, VOLCANO_SPACING)) {
      if (kind === 'strato') rest.push(i);
      continue;
    }
    count[kind]++;
    const v = add(kind, site.d[0], site.d[1], site.d[2], site.key, radius);
    if (kind === 'strato') stratos.push(v);
    else v.active = volcPot[i] >= 0.45; // a cinder cone erupts where the rift is opening under it
  }
  stratos.forEach((v, n) => {
    v.active = n < Math.ceil(stratos.length / 2);
  });

  // Hotspot islands that stand clear of the sea, youngest first: the plume is under the youngest
  const k = VOLCANO_KINDS.shield;
  const emerged = islands
    .map((isl, i) => ({ isl, i }))
    .filter(({ isl }) => onLand(isl.p[0], isl.p[1], isl.p[2], 1))
    .sort((a, b) => (a.isl.age ?? 0) - (b.isl.age ?? 0) || b.isl.h * b.isl.r - a.isl.h * a.isl.r || a.i - b.i);
  const oldIslands = [];
  for (const { isl, i } of emerged) {
    const radius = Math.max(k.radius[0], Math.min(k.radius[1], isl.r * 1.5));
    if (isl.h < 0.3 || count.shield >= caps.shield || !clear(isl.p[0], isl.p[1], isl.p[2], radius, VOLCANO_SPACING)) {
      oldIslands.push({ isl, i });
      continue;
    }
    count.shield++;
    add('shield', isl.p[0], isl.p[1], isl.p[2], seed * 131 + i, radius, { active: count.shield === 1 });
  }

  // Hot springs: big volcanoes that simmer instead of erupting, the dormant ones first
  const simmer = out
    .filter((v) => v.kind !== 'cinder')
    .sort((a, b) => Number(a.active) - Number(b.active) || hash01(b.id * 7 + 5) - hash01(a.id * 7 + 5) || a.id - b.id);
  for (const v of simmer.slice(0, springsWanted)) {
    v.hotSpring = true;
    v.active = false;
  }
  // A dormant cone has had time to weather and green over; `lava` is the share of fresh cover
  for (const v of out) if (!v.active && !v.hotSpring) v.lava = 0.75;

  // Collapsed volcanoes, where the activity has faded or moved on
  const ruin = (kind, x, y, z, key, radius, collapse) => {
    count.collapsed++;
    if (collapse === 'breach') {
      count.breach++;
      // One flank slid away: the crater opens to that side as a horseshoe, and the top is gone
      const v = add(kind, x, y, z, key, radius, { collapse, breach: 6.283 * hash01(key * 7 + 6), breachWidth: 0.7 + 0.4 * hash01(key * 7 + 7), lava: 0.5 });
      v.aspect *= 0.8;
    } else if (kind === 'shield') {
      add(kind, x, y, z, key, radius, { collapse, crater: 0.45 + 0.1 * hash01(key * 7 + 6), craterDepth: 0.5, lava: 0.2 });
    } else {
      // The summit fell in: a wide ring around a flat floor, a third of the old height
      add(kind, x, y, z, key, radius, { collapse, crater: 0.42 + 0.13 * hash01(key * 7 + 6), craterDepth: 0.3, flat: true, lava: 0.25 });
    }
  };
  for (const i of rest) {
    if (count.collapsed >= caps.arcRuins) break;
    const collapse = volcPot[i] >= BREACH_MIN_SCORE ? 'breach' : 'caldera';
    if (collapse === 'breach' && count.breach >= caps.breach) continue;
    const site = siteOf(i);
    if (!site) continue;
    const radius = sized('strato', site.key);
    if (!clear(site.d[0], site.d[1], site.d[2], radius, COLLAPSED_SPACING)) continue;
    ruin('strato', site.d[0], site.d[1], site.d[2], site.key, radius, collapse);
  }
  for (const { isl, i } of oldIslands) {
    if (count.collapsed >= caps.collapsed) break;
    const radius = Math.max(0.03, Math.min(0.05, isl.r * 1.5));
    if (!clear(isl.p[0], isl.p[1], isl.p[2], radius, COLLAPSED_SPACING)) continue;
    ruin('shield', isl.p[0], isl.p[1], isl.p[2], seed * 131 + i, radius, 'caldera');
  }
  return out;
}

function pickVolcanoes(scheme, ...args) {
  return scheme >= 3 ? pickVolcanoesV3(...args) : pickVolcanoesV2(...args);
}

// Highest raw height of "today", which fixes the height scale for every other moment
let peakMemo = { key: '', value: 0 };
function todayPeakRaw(model, N, key) {
  if (peakMemo.key !== key) {
    const raw = evalTectonicField(model, N, 0).rawHeight;
    let peak = -1e9;
    for (let i = 0; i < raw.length; i++) if (raw[i] > peak) peak = raw[i];
    peakMemo = { key, value: peak };
  }
  return peakMemo.value;
}

export function generateTectonicPlanet({
  seed = 42,
  archetype = 'auto',
  climateMode = 'earth',
  faceSize = 128,
  radius = 3000,
  plateCount = null,
  driftScale = 1.0,
  seaLevelBias = 0.0,
  maxElev = 680,
  geoTimeMyr = 0,
  volcanoScheme = VOLCANO_SCHEME,
  erosion = EROSION_DEFAULTS.strength,
  erosionPasses = EROSION_DEFAULTS.passes,
  rockHardness = EROSION_DEFAULTS.rockHardness,
  rockLayers = EROSION_DEFAULTS.rockLayers,
} = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const model = createTectonicModel({ seed, archetype, plateCount, driftScale, seaLevelBias });
  const { plates, nCrust } = model;
  const tau = geoTimeToTau(geoTimeMyr);

  const N = faceSize;
  const N2 = N * N;
  const total = 6 * N2;

  // Pass 1: Evaluate true seamless spherical tectonics at every (f, r, c) -> unit vector on S^2
  const { rawHeight, plateIds, boundaryStrength, orogenyField, unitX, unitY, unitZ, rock, volcPot, volcKind, islands } =
    evalTectonicField(model, N, tau);

  // Pass 2: Calibrate sea level to target Earth-like ocean fraction (bimodal hypsography!)
  const sampleCount = 12000;
  const stride = Math.max(1, Math.floor(total / sampleCount));
  const samples = [];
  for (let i = 0; i < total; i += stride) samples.push(rawHeight[i]);
  samples.sort((a, b) => a - b);
  const quantileSea = samples[Math.min(samples.length - 1, Math.floor(samples.length * model.targetOceanFrac))];
  // Guardrail: never let quantile sea-level drop down into the -0.85 abyssal ocean floor!
  const seaThreshold = Math.max(-0.27, quantileSea);

  // Convert normalized raw tectonic height -> realistic meters with bimodal continental shelf + alpine peaks
  const heights = new Float32Array(total);
  let maxRawAbove = 0.001;
  if (tau === 0) {
    for (let i = 0; i < total; i++) {
      const d = rawHeight[i] - seaThreshold;
      if (d > maxRawAbove) maxRawAbove = d;
    }
  } else {
    // Heights at other moments are measured against today's tallest peak, so ranges really
    // are lower before a collision and higher after it
    const key = `${seed}|${archetype}|${plateCount}|${driftScale}|${N}`;
    maxRawAbove = Math.max(0.001, todayPeakRaw(model, N, key) - seaThreshold);
  }

  for (let i = 0; i < total; i++) {
    const d = rawHeight[i] - seaThreshold;
    if (d >= 0) {
      // Nonlinear Earth land hypsography: clean coastal plains (>4m) + dramatic tectonic mountain spines!
      let t = d / maxRawAbove;
      if (t > 1) t = 1 + 0.35 * (1 - Math.exp(-(t - 1) / 0.35)); // taller than today's tallest: ease off
      const mountainWeight = Math.min(1.0, orogenyField[i] * 1.45);
      const elev = 3.5 + (Math.pow(t, 1.15) * 0.65 + Math.pow(t, 2.0) * 0.35 + mountainWeight * t * 0.25) * (maxElev - 3.5);
      heights[i] = Math.min(maxElev * 1.08, elev);
    } else {
      // Sharp continental shelf drop-off into deep ocean basins
      const s = Math.min(1.0, -d / 0.55);
      const depth = -(3.0 + Math.pow(s, 0.75) * 230.0 + s * 60.0);
      heights[i] = depth;
    }
  }

  // Pass 3: Spherical Climate with Latitude + Lapse Rate + Prevailing-Wind Orographic Rain Shadows!
  const tempC = new Float32Array(total);
  const precip = new Float32Array(total);
  const climateAll = new Uint8Array(total * 4);
  const masksAll = new Uint8Array(total * 4);

  // Helper to sample height at arbitrary unit direction (for upwind rain shadow lookup!)
  function sampleHeightAtDir(ux, uy, uz) {
    const m = unitDirToFaceUV(ux, uy, uz);
    const r = Math.max(0, Math.min(N - 1, Math.round((m.v + 1) * 0.5 * (N - 1))));
    const c = Math.max(0, Math.min(N - 1, Math.round((m.u + 1) * 0.5 * (N - 1))));
    return heights[m.faceIdx * N2 + r * N + c];
  }

  // Climate preset offsets: Earth Varied | Arid Dune World | Frozen Ice World | Lush Tropical
  const climTempBias = climateMode === 'arid' ? 7.5 : climateMode === 'frozen' ? -15.5 : climateMode === 'lush' ? 4.0 : 0.0;
  const climMoistBias = climateMode === 'arid' ? -0.32 : climateMode === 'frozen' ? -0.10 : climateMode === 'lush' ? 0.24 : 0.0;
  const liquidRunoff = new Float32Array(total);

  for (let i = 0; i < total; i++) {
    const x = unitX[i];
    const y = unitY[i];
    const z = unitZ[i];
    const h = heights[i];
    const absLat = Math.abs(y); // sin(|lat|) in [0, 1]
    const latDeg = Math.asin(Math.min(1, absLat)) * (180 / Math.PI);

    // Latitude + elevation lapse rate temperature (°C)
    const regionalTempNoise = nCrust.fbm(x * 2.5 + 14.2, y * 2.5 - 3.1, z * 2.5 + 7.4, 2) * 4.2;
    const seaTemp = 29.0 - Math.pow(absLat, 1.32) * 47.0 + regionalTempNoise + climTempBias;
    const altDrop = (Math.max(0, h) / Math.max(1, maxElev)) * 21.0; // ~21°C drop on tallest alpine ranges -> snowcapped peaks!
    const tC = seaTemp - altDrop;
    tempC[i] = tC;

    // Hadley Cell baseline moisture warped by planetary Rossby waves so deserts NEVER look like horizontal stripes!
    const rossbyWarp = nCrust.fbm(x * 2.1 + 9.4, y * 2.1 - 5.2, z * 2.1 + 3.7, 3) * 14.0;
    const effLatDeg = Math.max(0, Math.min(90, latDeg + rossbyWarp));
    const tropWet = Math.exp(-Math.pow(effLatDeg / 19.0, 2)) * 0.48;
    const subtropDry = Math.exp(-Math.pow((effLatDeg - 27.0) / 13.0, 2)) * 0.44;
    const midLatWet = Math.exp(-Math.pow((effLatDeg - 54.0) / 15.0, 2)) * 0.40;
    const moistureNoise = nCrust.fbm(x * 3.1 - 7.1, y * 3.1 + 4.3, z * 3.1 - 2.6, 3) * 0.34;

    // Prevailing wind direction: Easterlies (Trades) in tropics (<32°), Westerlies in mid-lats (32°-68°)
    const windSign = latDeg < 32 ? -1 : 1; // +1 = blowing eastward (upwind is west)
    const eqLen = Math.hypot(x, z) || 1;
    const upX = -windSign * (-z / eqLen);
    const upZ = -windSign * (x / eqLen);

    // Sample upwind 3 steps to detect ocean breeze vs continental interior aridity & mountain rain shadows!
    let rainShadow = 0;
    let coastalHumid = 0;
    if (h > 0) {
      const s1 = 0.045;
      const s2 = 0.11;
      const s3 = 0.22;
      const u1 = normalize3([x + upX * s1, y, z + upZ * s1]);
      const u2 = normalize3([x + upX * s2, y, z + upZ * s2]);
      const u3 = normalize3([x + upX * s3, y, z + upZ * s3]);
      const hUp1 = sampleHeightAtDir(u1[0], u1[1], u1[2]);
      const hUp2 = sampleHeightAtDir(u2[0], u2[1], u2[2]);
      const hUp3 = sampleHeightAtDir(u3[0], u3[1], u3[2]);

      // Upwind ocean -> lush moist eastern/western windward coasts!
      if (hUp1 <= 0) coastalHumid += 0.28;
      else if (hUp2 <= 0) coastalHumid += 0.16;
      else if (hUp3 <= 0) coastalHumid += 0.05;
      else coastalHumid -= 0.22; // Deep continental interior continentality (Gobi/Sahara/Outback!)

      // Upwind high mountain barrier -> strong leeward rain shadow desert (Atacama/Patagonia!)
      const barrier = Math.max(hUp1, hUp2) - h;
      if (barrier > 60) rainShadow -= Math.min(0.52, (barrier - 60) / 340);
      // Windward slope rising into wind -> orographic rainfall!
      if (h - hUp1 > 50 && hUp2 < h) rainShadow += Math.min(0.28, (h - hUp1) / 320);
    }

    const moist = Math.max(0.02, Math.min(1.0, 0.31 + tropWet - subtropDry + midLatWet + coastalHumid + rainShadow + moistureNoise + climMoistBias));
    precip[i] = moist;
    // Physical liquid runoff for spherical rivers: 0 on frozen glaciers (<-3.5°C) and bone-dry deserts (<0.18)!
    const freezeFrac = Math.max(0, Math.min(1, (tC + 3.5) / 6.0));
    const aridFrac = Math.max(0, Math.min(1, (moist - 0.18) / 0.72));
    liquidRunoff[i] = freezeFrac * aridFrac;

    // Pack climate RGBA: R=tempNorm [-20..40]->[0..255], G=moisture [0..255], B=orogeny [0..255], A=255
    climateAll[i * 4 + 0] = Math.max(0, Math.min(255, Math.round(((tC + 20) / 60) * 255)));
    climateAll[i * 4 + 1] = Math.max(0, Math.min(255, Math.round(moist * 255)));
    climateAll[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(Math.min(1, orogenyField[i] * 1.3) * 255)));
    climateAll[i * 4 + 3] = 255;

    // Pack tectonic boundary indicator in masks B channel (128=neutral, >128 convergent, <128 divergent)
    masksAll[i * 4 + 2] = Math.max(0, Math.min(255, Math.round(128 + boundaryStrength[i] * 120)));
  }

  // Pass 3b: rivers cut valleys into the tectonic heights, before the rivers are drawn
  // The beds of layered rock lie a little higher in one region than in the next
  // ...and are thicker there, or thinner
  let strataOffset = null;
  let strataScale = null;
  if (erosion > 0 && rockLayers > 0) {
    strataOffset = new Float32Array(total);
    strataScale = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      strataOffset[i] = nCrust.fbm(unitX[i] * 1.7 + 31.4, unitY[i] * 1.7 - 12.9, unitZ[i] * 1.7 + 5.8, 2) * STRATA_PERIOD * 1.5;
      const thick = nCrust.fbm(unitX[i] * 1.1 - 8.3, unitY[i] * 1.1 + 21.6, unitZ[i] * 1.1 - 14.2, 2);
      strataScale[i] = 1 + STRATA_THICKNESS_VARIES * Math.max(-1, Math.min(1, thick * 2));
    }
  }
  erodeSphere(N, heights, liquidRunoff, unitX, unitY, unitZ, radius, {
    strength: erosion, passes: erosionPasses, rock, rockHardness, rockLayers, moisture: precip, strataOffset, strataScale,
  });

  // Pass 4: Exact Seamless Stitched-Sphere Priority-Flood Rivers & Alpine Lakes (climate-gated!)
  const hydro = runSphericalHydrology(N, heights, liquidRunoff, masksAll);

  // Pass 5: Measure real continent count, island count, and largest landmass centroids!
  const stats = analyzeContinents(N, heights);

  const volcanoes = pickVolcanoes(volcanoScheme, seed, N, heights, unitX, unitY, unitZ, volcPot, volcKind, islands, sampleHeightAtDir);

  // Slice into 6 per-face objects matching viewer/src/planet.js
  const faces = [];
  for (let f = 0; f < 6; f++) {
    const start = f * N2;
    faces.push({
      name: CUBE_FACES[f].name,
      heights: heights.subarray(start, start + N2),
      masks: masksAll.subarray(start * 4, (start + N2) * 4),
      climate: climateAll.subarray(start * 4, (start + N2) * 4),
      plateIds: plateIds.subarray(start, start + N2),
      rock: rock.subarray(start * 4, (start + N2) * 4),
    });
  }

  const elapsedMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0);

  return {
    meta: {
      seed,
      geoTimeMyr: tau * GEO_HISTORY_MYR,
      archetype: model.archetype,
      archetypeLabel: model.archetypeLabel,
      radius,
      diameterKm: Number(((radius * 2) / 1000).toFixed(2)),
      circumferenceKm: Number(((2 * Math.PI * radius) / 1000).toFixed(2)),
      faceSize: N,
      maxElev,
      plateCount: plates.length,
      magNorth: model.magNorth,
      landPct: Number(stats.landPct.toFixed(1)),
      majorContinents: stats.majorContinents,
      islands: stats.islands,
      landmasses: stats.landmasses,
      lakeCells: hydro.lakeCells,
      riverCells: hydro.riverCells,
      volcanoCount: volcanoes.length,
      genTimeMs: elapsedMs,
    },
    faces,
    volcanoes,
  };
}
