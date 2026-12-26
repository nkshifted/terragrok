import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { iceCodeAt, isMountainIce } from './iceLayer.js';
import { LOOKS, lookReader } from './landLooks.js';
import { clumpGeometry, CROWN, kindGeometry, KINDS, treeDepthMaterial, treeMaterial } from './treeKinds.js';
import { canGrow, inAmericas, inNipaRange, inShallows, isWet, isYoung, pickKind, tideKind } from './treeRules.js';
import { landMetresPerUnit } from './zones.js';

/**
 * Builds a tile's trees and rocks:
 *   1. Trees, of the kinds that the look of the land grows (landLooks.js, treeKinds.js). Where the
 *      look is not mapped (code 0), pines and broadleaf trees by temperature, rain and moisture.
 *   2. Craggy Cliff Boulders & Riverbank Rocks (displaced faceted rocks on steep
 *      slopes, ridges, and river channels to break up heightmap silhouettes)
 * The group's userData holds the trees and rocks by kind, and their meshes: treeMeshes has a list of
 * them for each kind, one for each block of the tile.
 *
 * `opts` places a streamed tile's props in the stitched world:
 *   originX / originZ  world offset of the tile centre
 *   surfaceAt(x, z)    raw height of the rendered (seam-stitched) surface, so nothing floats
 *   seed               per-tile scatter seed, so neighbouring tiles do not repeat one pattern
 *   density            fraction of the usual tree / rock count (distant tiles use fewer)
 */
// Tries per tile (times the span factor), and as many again where a look is dense. By climate alone
// the lushest Earth tiles keep about 4 in 5: about 10,000 trees, as many as the old fixed count
const TREE_TRIES = 6500;
const ROCK_SHORE_M = 1.5;
const ROCK_TRIES = 10000; // the rockiest keep about a third: about 6,800 rocks, as before
// A tile's trees are drawn in this many blocks a side, each left out where neither the camera nor the
// sun's shadows reach it. A far tile, with fewer trees, is one block.
const BLOCKS = 4;

export function buildWorldProps(worldData, vScale = 1.0, opts = {}) {
  const { originX = 0, originZ = 0, surfaceAt = null, seed = 4242, density = 1.0 } = opts;
  const group = new THREE.Group();
  const { size, worldSpan, maxElev, hasClimate, tempRange, precipRange } = worldData.meta;
  const climateSize = worldData.meta.climateSize || size;
  const { heights, masks, climate, rock, ice, look } = worldData;
  // Fresh lava and cinder (the volcanic channel above the regional cap, see volcano.py) is
  // bare: nothing has had time to grow on it and no loose boulders lie on it. So is a salt
  // flat (the limestone channel above the cap, see basins.py) and the crust around a hot
  // spring (the granite channel above it).
  const onYoungLava = (gx, gy) => {
    if (!rock) return false;
    const cu = Math.max(0, Math.min(climateSize - 1, Math.round((gx / Math.max(size - 1, 1)) * (climateSize - 1))));
    const cv = Math.max(0, Math.min(climateSize - 1, Math.round((gy / Math.max(size - 1, 1)) * (climateSize - 1))));
    const ri = (cv * climateSize + cu) * 4;
    return isYoung(rock[ri], rock[ri + 1], rock[ri + 2]);
  };
  // Ice mapped outside the ice sheets (iceLayer.js, {data, n}): a mountain glacier, bare of trees and boulders
  const onGlacierIce = (gx, gy) => {
    if (!ice) return false;
    const u = gx / Math.max(size - 1, 1);
    const v = gy / Math.max(size - 1, 1);
    let alpha = 255; // no climate raster: no ice sheet
    if (climate) {
      const cu = Math.round(u * (climateSize - 1));
      const cv = Math.round(v * (climateSize - 1));
      alpha = climate[(cv * climateSize + cu) * 4 + 3];
    }
    return isMountainIce(iceCodeAt(ice, u, v), alpha);
  };
  const cellSize = worldSpan / (size - 1);
  const spanFactor = Math.min(Math.max(worldSpan / 2400, 1.0), 2.1);
  // A fixed number of tries per tile, each kept or not by the ground under it: the count then
  // follows how much of the tile suits a tree or rock. Stopping at a fixed count instead piled a
  // whole tile's worth into the few places that suit them (a dry coast's one strip of forest), so
  // that tile looked many times denser than its neighbours (terragrok-y0y).
  const treeTries = Math.round(TREE_TRIES * spanFactor * density);
  // The shore's height in this world's units: a beach is a few real metres high, and an Earth tile
  // or a close-up draws a real metre at a fraction of a unit (5.5 units was 183 m on the map: every
  // lowland under it, the Amazon and Madagascar's west coast among them, grew no trees)
  const metresPerUnit = landMetresPerUnit(worldData.meta);
  const rockShore = ROCK_SHORE_M / metresPerUnit;
  const rockTries = Math.round(ROCK_TRIES * spanFactor * density);

  const sampleClimateAt = (gx, gy) => {
    if (!hasClimate || !climate) return null;
    const cu = Math.max(0, Math.min(climateSize - 1, Math.round((gx / Math.max(size - 1, 1)) * (climateSize - 1))));
    const cv = Math.max(0, Math.min(climateSize - 1, Math.round((gy / Math.max(size - 1, 1)) * (climateSize - 1))));
    const cIdx = (cv * climateSize + cu) * 4;
    const tempC = tempRange[0] + (climate[cIdx] / 255) * (tempRange[1] - tempRange[0]);
    const pMm = precipRange[0] + (climate[cIdx + 1] / 255) * (precipRange[1] - precipRange[0]);
    return { tempC, pMm };
  };

  let s = seed >>> 0;
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };

  const trees = Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, []]));
  const rocks = [];

  const pl = worldData.meta.landmarks?.plains;
  const spx = pl ? (pl[0] - 0.5) * worldSpan : 99999;
  const spz = pl ? (pl[1] - 0.5) * worldSpan : 99999;

  const nearPlains = (wx, wz, r) => (wx - spx) * (wx - spx) + (wz - spz) * (wz - spz) < r * r;
  // (not Math.hypot, which is slow: this runs for tens of thousands of places)
  const slopeAt = (idx) => {
    const dzx = (heights[idx + 1] - heights[idx - 1]) / (2 * cellSize);
    const dzy = (heights[idx + size] - heights[idx - size]) / (2 * cellSize);
    return THREE.MathUtils.radToDeg(Math.atan(Math.sqrt(dzx * dzx + dzy * dzy)));
  };
  // The ground at a cell, for canGrow(); its slope and ice, which cost more, are put in later
  const ground = { metresPerUnit };
  const readGround = (gx, gy, idx, shoreM) => {
    ground.elevUnits = heights[idx];
    ground.river = masks[idx * 4] / 255;
    ground.lake = masks[idx * 4 + 1] / 255;
    ground.young = false;
    ground.ice = false;
    ground.slopeDeg = 0;
    if (!canGrow(ground, shoreM)) return false;
    ground.young = onYoungLava(gx, gy);
    return !ground.young;
  };
  // Is there water at a place of the tile? For the trees that stand by it and in it
  const near = { metresPerUnit };
  const cellAt = (w) => Math.max(0, Math.min(size - 1, Math.round((w / worldSpan + 0.5) * (size - 1))));
  const wetAt = (wx, wz) => {
    const idx = cellAt(wz) * size + cellAt(wx);
    near.elevUnits = heights[idx];
    near.river = masks[idx * 4] / 255;
    near.lake = masks[idx * 4 + 1] / 255;
    return isWet(near);
  };
  const treeAt = (wx, wz, elev, scale, moisture, hNorm, rotY, dense) => {
    const x = wx + originX;
    const z = wz + originZ;
    return { wx: x, wz: z, baseElev: surfaceAt ? surfaceAt(x, z) : elev, scale, moisture, hNorm, rotY, dense };
  };

  // --- Scatter Trees (climate-driven timberline & species!) ---
  const growByClimate = (gx, gy) => {
    const idx = gy * size + gx;
    const elev = heights[idx];
    const moisture = masks[idx * 4 + 3] / 255;
    const hNorm = elev / Math.max(maxElev, 1);
    if (!readGround(gx, gy, idx)) return;

    let tempC = 14.0 - hNorm * 18.0;
    let precipNorm = moisture;
    const clim = sampleClimateAt(gx, gy);
    if (clim) {
      tempC = clim.tempC;
      precipNorm = Math.min(Math.max(clim.pMm / 650, 0), 1);
      // Natural freezing timberline (~2.0 C) & true desert/arid cutoff (<260 mm/yr -> 0 trees!)
      if (tempC < 2.0 || clim.pMm < 260.0 || moisture < 0.16) return;
      const treeProb = THREE.MathUtils.smoothstep(Math.max(precipNorm, moisture * 0.75), 0.24, 0.70) * 0.92;
      if (rand() > treeProb) return;
    } else {
      if (hNorm > 0.56) return;
      if (rand() > THREE.MathUtils.smoothstep(moisture, 0.25, 0.72) * 0.90) return;
    }

    ground.slopeDeg = slopeAt(idx);
    if (!canGrow(ground)) return;

    const wx = (gx / (size - 1) - 0.5) * worldSpan + (rand() - 0.5) * cellSize;
    const wz = (gy / (size - 1) - 0.5) * worldSpan + (rand() - 0.5) * cellSize;
    if (nearPlains(wx, wz, 20)) return;

    const scale = (0.72 + rand() * 0.78) * (1.0 - hNorm * 0.38);
    const item = treeAt(wx, wz, elev, scale, moisture, hNorm, rand() * Math.PI * 2, false);

    // Warm moist zones get lush broadleafs; cool/boreal slopes get multi-tier conifers
    let kind = 'pine';
    if (clim) {
      if (tempC > 8.5 && Math.max(precipNorm, moisture) > 0.36 && rand() < 0.64) kind = 'broadleaf';
    } else if (hNorm < 0.26 && moisture > 0.48 && rand() < 0.55) {
      kind = 'broadleaf';
    }
    // Refused only after every draw, so the trees off the ice stay where they were
    if (!onGlacierIce(gx, gy)) trees[kind].push(item);
  };

  // A try where the look is mapped makes the same number of draws, kept or not, so the ground there never
  // moves another place's trees. One where it is not (code 0) draws as growByClimate does.
  const growByLook = (gx, gy, onlyDense) => {
    const start = s;
    const wx = (gx / (size - 1) - 0.5) * worldSpan + (rand() - 0.5) * cellSize;
    const wz = (gy / (size - 1) - 0.5) * worldSpan + (rand() - 0.5) * cellSize;
    const chance = rand();
    const which = rand();
    const grown = 0.72 + rand() * 0.78;
    const rotY = rand() * Math.PI * 2;

    const here = LOOKS[lookAt(wx, wz)];
    if (!here) {
      if (onlyDense) return;
      s = start;
      growByClimate(gx, gy);
      return;
    }
    if (chance >= here.keep || (onlyDense && !here.dense)) return;
    const idx = gy * size + gx;
    if (!readGround(gx, gy, idx, here.shoreM) && !(here.tide && inShallows(ground))) return;
    ground.slopeDeg = slopeAt(idx);
    ground.ice = onGlacierIce(gx, gy);
    if ((!here.tide && !canGrow(ground, here.shoreM)) || nearPlains(wx, wz, 20)) return;

    const americas = Boolean(here.treesAmericas) && inAmericas(worldData.meta, wx);
    const kind = here.tide
      ? tideKind(here, ground, { chance, which, x: wx, z: wz, wetAt, nipa: inNipaRange(worldData.meta, wx, wz) })
      : pickKind(americas ? here.treesAmericas : here.trees, which, americas);
    if (!kind) return;
    const elev = heights[idx];
    const hNorm = elev / Math.max(maxElev, 1);
    const tree = treeAt(wx, wz, elev, grown * (1.0 - hNorm * 0.38), masks[idx * 4 + 3] / 255, hNorm, rotY, here.dense);
    // By a low shore the ground where the tree stands, a little off the cell's middle, may be under the sea
    if (here.shoreM !== undefined) {
      const inWater = here.tide && inShallows(ground);
      ground.elevUnits = tree.baseElev;
      if (!canGrow(ground, here.shoreM) && !(inWater && inShallows(ground))) tree.drowned = true; // left out once the tints are drawn
    }
    trees[kind].push(tree);
  };

  const codes = new Set();
  for (let i = 0, last = -1; i < (look?.data.length ?? 0); i++) if (look.data[i] !== last) codes.add((last = look.data[i]));
  const mapped = codes.size > 1 || (codes.size === 1 && !codes.has(0));
  const lookAt = mapped ? lookReader(look, worldSpan) : null;
  const scatter = (grow, onlyDense) => {
    for (let attempts = 0; attempts < treeTries; attempts++) {
      const gx = Math.floor(rand() * (size - 4)) + 2;
      const gy = Math.floor(rand() * (size - 4)) + 2;
      grow(gx, gy, onlyDense);
    }
  };
  scatter(mapped ? growByLook : growByClimate, false);
  // As many tries again, for the dense looks only
  if ([...codes].some((code) => LOOKS[code]?.dense)) scatter(growByLook, true);

  // --- Scatter Craggy Boulders (Cliff bases, mountain ridges & riverbanks!) ---
  for (let attempts = 0; attempts < rockTries; attempts++) {
    const gx = Math.floor(rand() * (size - 4)) + 2;
    const gy = Math.floor(rand() * (size - 4)) + 2;
    const idx = gy * size + gx;
    const elev = heights[idx];
    const mIdx = idx * 4;
    const river = masks[mIdx] / 255;
    const lake = masks[mIdx + 1] / 255;
    if ((elev < rockShore && lake <= 0.05) || lake > 0.4) continue;
    if (onYoungLava(gx, gy)) continue;

    const slopeDeg = slopeAt(idx);
    const hNorm = elev / Math.max(maxElev, 1);

    const nearRiver = river > 0.14 && river < 0.55;
    const tempRockC = masks[mIdx + 3] !== undefined ? (masks[mIdx + 3] / 255) * 60 - 20 : 12;
    const isGlacialSheet = tempRockC < -3.0 && slopeDeg < 34;
    if (isGlacialSheet) continue;
    const rockyZone = (slopeDeg > 23 && slopeDeg < 48) || hNorm > 0.48 || nearRiver;
    if (!rockyZone) continue;

    const wx = (gx / (size - 1) - 0.5) * worldSpan + (rand() - 0.5) * cellSize;
    const wz = (gy / (size - 1) - 0.5) * worldSpan + (rand() - 0.5) * cellSize;
    if (nearPlains(wx, wz, 12)) continue;

    const baseScale = nearRiver ? 0.6 + rand() * 1.4 : 1.1 + rand() * 3.0;
    const boulder = {
      wx: wx + originX,
      wz: wz + originZ,
      baseElev: surfaceAt ? surfaceAt(wx + originX, wz + originZ) : elev,
      sx: baseScale * (0.8 + rand() * 0.6),
      sy: baseScale * (0.55 + rand() * 0.55),
      sz: baseScale * (0.8 + rand() * 0.6),
      rx: rand() * Math.PI,
      ry: rand() * Math.PI,
      rz: rand() * Math.PI,
      shade: nearRiver ? 0.52 + rand() * 0.18 : 0.68 + rand() * 0.28,
    };
    if (!onGlacierIce(gx, gy)) rocks.push(boulder); // last, as for the trees
  }

  // ---------- 1. Trees ----------
  const treeMeshes = {};
  const blocks = density < 1 ? 1 : BLOCKS;
  const blockOf = (w) => Math.max(0, Math.min(blocks - 1, Math.floor((w / worldSpan + 0.5) * blocks)));
  for (const [kind, grown] of Object.entries(trees)) {
    const items = grown.filter((p) => !p.drowned);
    if (items.length) trees[kind] = items;
    else delete trees[kind];
    // Those of a dense look apart: the isometric view draws them as clumps
    const sizes = new Uint32Array(blocks * blocks * 2);
    const partOf = Uint8Array.from(items, (p) => (blockOf(p.wz - originZ) * blocks + blockOf(p.wx - originX)) * 2 + (p.dense ? 1 : 0));
    for (const at of partOf) sizes[at]++;
    const parts = Array.from(sizes, (n) => (n ? { items: new Array(n), tints: new Float32Array(n * 3) } : null));
    sizes.fill(0);
    let k = 0;
    for (const p of grown) {
      // A drowned tree draws its tint too: which ones drown changes as the tiles beside this one load,
      // and no other tree may change its colour for that
      tintOf(kind, p, rand);
      if (p.drowned) continue;
      const at = partOf[k++];
      const i = sizes[at]++;
      parts[at].items[i] = p;
      parts[at].tints[i * 3] = tint.r;
      parts[at].tints[i * 3 + 1] = tint.g;
      parts[at].tints[i * 3 + 2] = tint.b;
    }
    if (!items.length) continue;
    treeMeshes[kind] = parts.filter(Boolean).map((part) => {
      const mesh = instances(kindGeometry(kind), treeMaterial(), part.tints);
      mesh.customDepthMaterial = treeDepthMaterial();
      mesh.userData = { kind, items: part.items };
      placeTrees(mesh, vScale, false);
      group.add(mesh);
      return mesh;
    });
  }

  // ---------- 2. Craggy Cliff Boulders & River Rocks ----------
  const shades = new Float32Array(rocks.length * 3);
  rocks.forEach((r, i) => shades.set([0.56 * r.shade, 0.54 * r.shade, 0.50 * r.shade], i * 3));
  const rockMesh = instances(rockGeometry(), rockMaterial(), shades);
  placeRocks(rockMesh, rocks, vScale);

  group.add(rockMesh);
  group.userData = { trees, rocks, treeMeshes, rockMesh };
  return group;
}

/** One instance for each colour, its matrix still to be written: a mesh made with its count first writes them all. */
function instances(geometry, material, colours) {
  const mesh = new THREE.InstancedMesh(geometry, material, 0);
  mesh.count = colours.length / 3;
  mesh.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(mesh.count * 16), 16);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(colours, 3);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// Shared by all tiles, as the trees' shapes are: never disposed of
let sharedRock = null;
let sharedRockMaterial = null;

function rockGeometry() {
  if (sharedRock) return sharedRock;
  const g = new THREE.DodecahedronGeometry(1.0, 1);
  const rp = g.attributes.position;
  for (let i = 0; i < rp.count; i++) {
    const x = rp.getX(i), y = rp.getY(i), z = rp.getZ(i);
    const n = 0.82 + 0.34 * Math.abs(Math.sin(x * 3.1 + y * 2.3) * Math.cos(z * 2.7 - x * 1.9));
    rp.setXYZ(i, x * n, y * n * 0.85, z * n);
  }
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  sharedRock = mergeVertices(g);
  sharedRock.computeVertexNormals();
  return sharedRock;
}

function rockMaterial() {
  sharedRockMaterial ??= new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0.04, flatShading: true });
  return sharedRockMaterial;
}

const cPineLow = new THREE.Color('#2d6235');
const cPineHigh = new THREE.Color('#204438');
const cBroadWarm = new THREE.Color('#5a8c36');
const cBroadLush = new THREE.Color('#357232');
const inShape = { pine: new THREE.Color(CROWN.pine), broadleaf: new THREE.Color(CROWN.broadleaf) };
const tint = new THREE.Color();

/** Sets `tint` to a tree's own, and gives it: what turns the crown's colour in its shape to the tree's.
 *  p is { hNorm, moisture }. */
export function tintOf(kind, p, rand) {
  const a = rand() - 0.5;
  const b = rand() - 0.5;
  if (!inShape[kind]) {
    const light = 1 + b * 0.3;
    tint.setRGB(light * (1 + a * 0.16), light, light * (1 - a * 0.16));
    return tint;
  }
  if (kind === 'pine') {
    tint.lerpColors(cPineLow, cPineHigh, THREE.MathUtils.clamp(p.hNorm * 1.6, 0, 1)).offsetHSL(a * 0.03, 0, b * 0.07);
  } else {
    tint.lerpColors(cBroadWarm, cBroadLush, p.moisture).offsetHSL(a * 0.04, 0, b * 0.08);
  }
  const from = inShape[kind];
  return tint.setRGB(tint.r / from.r, tint.g / from.g, tint.b / from.b);
}

const SINK = { pine: 0.35 }; // units into the ground; 0.3 for the others
const GROWN = { broadleaf: 1.05 };
const ISO_SCALE = 1.3;

/** Writes the matrices of a mesh of trees, a turn and one scale each, and the sphere that holds them all. */
function placeTrees(mesh, vScale, isDiorama) {
  const { kind, items } = mesh.userData;
  const clump = isDiorama && items[0].dense ? clumpGeometry(kind) : null;
  mesh.geometry = clump ?? kindGeometry(kind);
  const sink = SINK[kind] ?? 0.3;
  const mul = (GROWN[kind] ?? 1) * (isDiorama ? ISO_SCALE : 1);
  const m = mesh.instanceMatrix.array;
  let [x0, x1, y0, y1, z0, z1, most] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity, 0];
  for (let i = 0, o = 0; i < items.length; i++, o += 16) {
    const p = items[i];
    const k = p.scale * mul;
    const c = Math.cos(p.rotY) * k;
    const sn = Math.sin(p.rotY) * k;
    const y = p.baseElev * vScale - sink;
    m[o] = c;
    m[o + 2] = -sn;
    m[o + 5] = k;
    m[o + 8] = sn;
    m[o + 10] = c;
    m[o + 12] = p.wx;
    m[o + 13] = y;
    m[o + 14] = p.wz;
    m[o + 15] = 1;
    if (p.wx < x0) x0 = p.wx;
    if (p.wx > x1) x1 = p.wx;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (p.wz < z0) z0 = p.wz;
    if (p.wz > z1) z1 = p.wz;
    if (k > most) most = k;
  }
  mesh.instanceMatrix.needsUpdate = true;
  setBounds(mesh, new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)), most);
}

/** The sphere a mesh is culled by, from the box round its instances' places and the largest one's scale. */
function setBounds(mesh, box, most) {
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  const shape = mesh.geometry.boundingSphere;
  mesh.boundingSphere ??= new THREE.Sphere();
  box.getBoundingSphere(mesh.boundingSphere);
  mesh.boundingSphere.radius = Math.max(0, mesh.boundingSphere.radius) + (shape.center.length() + shape.radius) * most;
}

export function updatePropsTransform(group, vScale, isDiorama) {
  if (!group || !group.userData) return;
  const { rocks, treeMeshes, rockMesh } = group.userData;
  for (const mesh of Object.values(treeMeshes).flat()) placeTrees(mesh, vScale, isDiorama);
  placeRocks(rockMesh, rocks, vScale);
}

/** Adds to `out`, as { x, z, r }, the trunks of a tile's trees within `reach` of (x, z) that go up past the height y. */
export function trunksNear(group, x, z, reach, y, vScale, out) {
  for (const mesh of Object.values(group.userData.treeMeshes).flat()) {
    const { center, radius } = mesh.boundingSphere;
    if (Math.hypot(center.x - x, center.z - z) > radius + reach) continue;
    const { kind, items } = mesh.userData;
    const { trunk, height } = KINDS[kind];
    for (const p of items) {
      if (Math.abs(p.wx - x) > reach || Math.abs(p.wz - z) > reach) continue;
      const scale = p.scale * (GROWN[kind] ?? 1);
      if (p.baseElev * vScale + height * scale > y) out.push({ x: p.wx, z: p.wz, r: trunk * scale });
    }
  }
}

function placeRocks(mesh, rocks, vScale) {
  const [at, turn, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
  const angles = new THREE.Euler();
  const matrix = new THREE.Matrix4();
  const box = new THREE.Box3();
  let most = 0;
  for (let i = 0; i < rocks.length; i++) {
    const r = rocks[i];
    at.set(r.wx, r.baseElev * vScale - r.sy * 0.25, r.wz);
    turn.setFromEuler(angles.set(r.rx, r.ry, r.rz));
    matrix.compose(at, turn, size.set(r.sx, r.sy, r.sz)).toArray(mesh.instanceMatrix.array, i * 16);
    box.expandByPoint(at);
    most = Math.max(most, r.sx, r.sy, r.sz);
  }
  mesh.instanceMatrix.needsUpdate = true;
  setBounds(mesh, box, most);
}
