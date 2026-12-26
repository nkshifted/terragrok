// The shapes of the trees and low plants. Each is made once, in vertex colours, for one shared material:
// props.js and the ring of close plants draw them as instances, tinted a little. Units are the world's
// (the explorer is 3.3 tall), a tree's foot at y = 0.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** height; reach, the crown's radius; tall, true for a tree and false for a low plant. A tree has also
 *  trunk, the radius that stops one who walks into it. */
export const KINDS = {
  pine: { height: 8, reach: 2.2, trunk: 0.35, tall: true },
  broadleaf: { height: 6, reach: 2.7, trunk: 0.4, tall: true },
  jungleTall: { height: 17, reach: 6.8, trunk: 0.85, tall: true },
  palm: { height: 8, reach: 5, trunk: 0.3, tall: true },
  acacia: { height: 7, reach: 4.7, trunk: 0.38, tall: true },
  olive: { height: 5, reach: 2.7, trunk: 0.45, tall: true },
  cypress: { height: 9, reach: 0.9, trunk: 0.6, tall: true },
  spruce: { height: 10, reach: 2, trunk: 0.27, tall: true },
  birch: { height: 8, reach: 2, trunk: 0.22, tall: true },
  giant: { height: 32, reach: 4.4, trunk: 1.35, tall: true },
  mangrove: { height: 5, reach: 2.5, trunk: 1.25, tall: true }, // its trunk is its ring of roots
  mangroveTall: { height: 8.5, reach: 2.9, trunk: 0.64, tall: true }, // inland: no stilts, a flared foot
  nipa: { height: 3.4, reach: 2.8, trunk: 0.38, tall: true }, // a palm with no trunk: its fronds' stump
  fir: { height: 16, reach: 2.15, trunk: 0.38, tall: true },
  eucalyptus: { height: 15, reach: 4, trunk: 0.42, tall: true },
  baobab: { height: 14, reach: 5.4, trunk: 2.2, tall: true },
  longleaf: { height: 14, reach: 2.7, trunk: 0.33, tall: true },
  cloudTree: { height: 7, reach: 3.3, trunk: 0.5, tall: true },
  treeFern: { height: 4.8, reach: 2.6, trunk: 0.26, tall: true },
  teak: { height: 11, reach: 3, trunk: 0.42, tall: true },
  cactus: { height: 4.5, reach: 1.4, trunk: 0.42, tall: true },
  scrub: { height: 1, reach: 0.7, tall: false },
  shrub: { height: 0.6, reach: 0.9, tall: false },
  fern: { height: 0.8, reach: 1.1, tall: false },
  bigLeaf: { height: 1.6, reach: 1.6, tall: false },
  reed: { height: 1.6, reach: 0.6, tall: false },
  rootPegs: { height: 0.55, reach: 0.8, tall: false }, // what mangroves breathe by
  bamboo: { height: 2.6, reach: 1.3, tall: false },
  stone: { height: 0.5, reach: 0.8, tall: false },
};

/** The crown colours in the shapes of the two kinds whose instances get a colour of their own. */
export const CROWN = { pine: '#2d6235', broadleaf: '#477f34' };

const BARK = '#563c28';
const TAU = Math.PI * 2;

// 0..1, the same for the same number
const noise = (i) => {
  const s = Math.sin(i * 12.9898 + 4.1) * 43758.5453;
  return s - Math.floor(s);
};

/** Triangles from corners, each corner [x, y, z, colour]. */
function mesh(corners) {
  const g = new THREE.BufferGeometry();
  const color = new THREE.Color();
  g.setAttribute('position', new THREE.Float32BufferAttribute(corners.flatMap(([x, y, z]) => [x, y, z]), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(corners.flatMap(([, , , c]) => color.set(c).toArray()), 3));
  return g;
}

/**
 * A skin over level rings, lowest first: [y, radius, colour, x, z]. A ring of radius 0 is a point, which
 * closes that end. `wobble` moves each corner by up to that part of its radius; `rib` draws every second one in.
 */
function loft(rings, sides, { wobble = 0, seed = 0, rib = 0, x = 0, y = 0, z = 0, size = 1 } = {}) {
  const at = rings.map(([ry, r, colour, rx = 0, rz = 0], k) =>
    Array.from({ length: sides }, (_, i) => {
      const n = seed + k * 31 + i * 7;
      const a = ((i + (r ? wobble * (noise(n) - 0.5) : 0)) / sides) * TAU + seed;
      const reach = r * (1 + wobble * (2 * noise(n + 3) - 1)) * (i % 2 ? 1 - rib : 1);
      const lift = r && k ? wobble * r * 0.5 * (2 * noise(n + 5) - 1) : 0;
      return [x + size * (rx + Math.cos(a) * reach), y + size * (ry + lift), z + size * (rz + Math.sin(a) * reach), colour];
    })
  );
  const out = [];
  for (let k = 0; k + 1 < rings.length; k++) {
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      const [a, b, c, d] = [at[k][i], at[k][j], at[k + 1][i], at[k + 1][j]];
      if (rings[k + 1][1]) out.push(a, c, d);
      if (rings[k][1]) out.push(a, d, b);
    }
  }
  return mesh(out);
}

/** A tapering branch from one point to another, open at both ends. */
function branch(from, to, r0, r1, sides, colour) {
  const [a, b] = [new THREE.Vector3(...from), new THREE.Vector3(...to)];
  const along = b.clone().sub(a);
  const g = new THREE.CylinderGeometry(r1, r0, along.length(), sides, 1, true);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize()));
  g.translate(...a.add(b).multiplyScalar(0.5).toArray());
  return paint(g, colour);
}

/** A cap of leaves, flat below and domed above; its centre at the height of its rim. */
function dome(r, up, down, sides, [low, rim, top], opts) {
  return loft([[-down, 0, low], [0, r, rim], [up * 0.72, r * 0.66, top], [up, 0, top]], sides, { wobble: 0.16, ...opts });
}

/** A rough ball of 20 triangles, or 80 with detail 1. */
function ball(r, squash, [low, top], { x = 0, y = 0, z = 0, seed = 0, wobble = 0.12, detail = 0 } = {}) {
  const g = mergeVertices(strip(new THREE.IcosahedronGeometry(r, detail)));
  g.rotateX(0.55).rotateY(seed);
  const p = g.attributes.position;
  const [c0, c1, c] = [new THREE.Color(low), new THREE.Color(top), new THREE.Color()];
  const colours = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const j = 1 + wobble * (2 * noise(seed + i * 3) - 1);
    c.lerpColors(c0, c1, 0.5 + (0.5 * p.getY(i)) / r).toArray(colours, i * 3);
    p.setXYZ(i, x + p.getX(i) * j, y + p.getY(i) * j * squash, z + p.getZ(i) * j);
  }
  g.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  return g;
}

/** Leaves about a point: each rises to its middle, bends and hangs to its tip, with a raised rib. */
function leaves(count, { x = 0, y = 0, z = 0, length, width, rise, drop, under = true, seed = 0 }, [dark, light]) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const a = ((i + 0.35 * (noise(seed + i) - 0.5)) / count) * TAU + seed;
    const l = length * (0.88 + 0.24 * noise(seed + i + 40));
    const [c, s] = [Math.cos(a), Math.sin(a)];
    const point = (out_, up, side, colour) => [x + c * out_ * l - s * side, y + up, z + s * out_ * l + c * side, colour];
    const foot = point(0, 0, 0, dark);
    const left = point(0.5, rise - width * 0.35, width / 2, light);
    const right = point(0.5, rise - width * 0.35, -width / 2, light);
    const rib = point(0.55, rise, 0, light);
    const tip = point(1, rise - drop * (0.85 + 0.3 * noise(seed + i + 80)), 0, light);
    out.push(foot, left, rib, foot, rib, right, left, tip, rib, rib, tip, right);
    if (under) out.push(foot, right, left, left, right, tip);
  }
  return mesh(out);
}

function paint(g, colour) {
  const c = new THREE.Color(colour);
  const n = g.attributes.position.count;
  g.setAttribute('color', new THREE.BufferAttribute(Float32Array.from({ length: n * 3 }, (_, i) => c.toArray()[i % 3]), 3));
  return g;
}

function strip(g) {
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  return g;
}

/**
 * One geometry of all the parts, each corner stored once: the material shades by face. Each corner carries
 * aTall, 1 for a tree and 0 for a low plant.
 */
function join(kind, parts) {
  const g = mergeVertices(mergeGeometries(parts.map((p) => (strip(p).index ? p.toNonIndexed() : p))), 1e-3);
  g.computeVertexNormals();
  g.setAttribute('aTall', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count).fill(KINDS[kind].tall ? 1 : 0), 1));
  return g;
}

const SPRUCE = ['#28523d', '#386a4a'];
const FIR = ['#152c20', '#24452f'];
const MANGROVE = ['#27431f', '#33582a', '#557a38'];
const ROOT = '#5b4a3a';
const TALL_MANGROVE = ['#2b4a28', '#6d8a45'];
const NIPA = ['#355c27', '#6c9040'];
const GUM = ['#64775a', '#a2ae86']; // below, above
const GUM_BARK = '#cdc3b0';
const LONGLEAF = ['#3f6a35', '#4d7d3c', '#6f9a4c'];
const CLOUD = ['#2f4a2a', '#3c5c30', '#6a7f45'];
const MOSS = '#4f5a34';
const TEAK = ['#5c6e2e', '#97a04c'];
const GIANT = ['#2d5a38', '#47804e'];
const whorl = (y, r, h, sides, [low, top], opts) => loft([[y + h * 0.06, 0, low], [y, r, low], [y + h, 0, top]], sides, { wobble: 0.18, ...opts });

const shapes = {
  // As they always were
  pine() {
    const tier = (r, h, y, light) => paint(new THREE.ConeGeometry(r, h, 7).translate(0, y, 0), new THREE.Color(CROWN.pine).multiplyScalar(light));
    const trunk = paint(new THREE.CylinderGeometry(0.18, 0.4, 3, 6, 1, true).translate(0, 1.5, 0), BARK);
    return [trunk, tier(2.2, 3.4, 3.3, 1), tier(1.7, 3.1, 5.1, 1.08), tier(1.1, 2.6, 6.7, 1.16)];
  },
  broadleaf() {
    const crown = new THREE.IcosahedronGeometry(2.4, 1);
    const p = crown.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
      const j = 1.0 + 0.14 * Math.sin(x * 2.1 + z * 1.7);
      p.setXYZ(i, x * j, y * 0.78 * j + 4.4, z * j);
    }
    const trunk = paint(new THREE.CylinderGeometry(0.22, 0.45, 3.2, 6, 1, true).translate(0, 1.6, 0), BARK);
    return [trunk, paint(crown, CROWN.broadleaf)];
  },
  jungleTall() {
    const green = ['#33602a', '#35702a', '#549238'];
    return [
      loft([[0, 0.95, '#6f5d49'], [1.6, 0.42, '#8a7862'], [13, 0.3, '#9a8a72', 0.3]], 5),
      dome(5.4, 3.6, 0.9, 7, green, { x: -0.4, y: 13.4, seed: 1 }),
      dome(2.9, 2.1, 0.6, 5, green, { x: 3.2, y: 11.2, z: 1.4, seed: 4 }),
    ];
  },
  palm() {
    return [
      loft([[0, 0.34, '#6b5540'], [3.4, 0.22, '#8a7053', 0.35], [7.1, 0.17, '#97805f', 1.2]], 4),
      leaves(7, { x: 1.2, y: 7.05, length: 3.6, width: 1.15, rise: 0.85, drop: 2.3, seed: 0.4 }, ['#3d6f28', '#6ba03f']),
    ];
  },
  acacia() {
    const green = ['#6b7836', '#76853c', '#8f9c4a'];
    const wood = '#64503a';
    return [
      loft([[0, 0.42, wood], [2.2, 0.26, wood, 0.15]], 4),
      branch([0.15, 2.1, 0], [-1.9, 5.9, 0.5], 0.2, 0.1, 3, wood),
      branch([0.15, 2.1, 0], [2.2, 5.4, -0.5], 0.2, 0.1, 3, wood),
      dome(3.4, 1.1, 0.3, 7, green, { x: -1.1, y: 5.9, z: 0.4, seed: 2 }),
      dome(2.3, 0.8, 0.25, 5, green, { x: 2.2, y: 5.25, z: -0.7, seed: 5 }),
    ];
  },
  olive() {
    const green = ['#59683f', '#94a072'];
    return [
      loft([[0, 0.5, '#5f5344'], [2.7, 0.26, '#75685a', 0.2]], 5),
      ball(1.75, 0.85, green, { x: -0.35, y: 3.5, seed: 1 }),
      ball(1.35, 0.85, green, { x: 1.25, y: 2.9, z: 0.5, seed: 2 }),
      ball(1.2, 0.85, green, { x: 0.2, y: 3.8, z: -1.1, seed: 3 }),
    ];
  },
  cypress() {
    return [
      loft([[0, 0.2, BARK], [1, 0.16, BARK]], 3),
      loft([[0.55, 0, '#29492d'], [1.7, 0.78, '#2b4f30'], [4.6, 0.72, '#335e36'], [9, 0, '#437243']], 5, { wobble: 0.08, seed: 1 }),
    ];
  },
  spruce() {
    return [
      loft([[0, 0.3, '#4a3626'], [2, 0.22, '#4a3626']], 4),
      whorl(1.3, 1.75, 3.6, 7, SPRUCE, { seed: 1 }),
      whorl(3.4, 1.4, 3.2, 7, SPRUCE, { seed: 2 }),
      whorl(5.4, 1.05, 2.8, 7, SPRUCE, { seed: 3 }),
      whorl(7.2, 0.7, 2.8, 7, SPRUCE, { seed: 4 }),
    ];
  },
  birch() {
    const white = '#e9e5da';
    const dark = '#4a4540';
    return [
      loft([[0, 0.24, dark], [0.5, 0.2, white], [2.6, 0.17, white], [5.6, 0.1, white, 0.15]], 4),
      ball(1.5, 1.25, ['#7a9a3f', '#a6c25c'], { x: 0.1, y: 6.1, seed: 1 }),
      ball(1.15, 1.1, ['#7a9a3f', '#9cba55'], { x: 0.75, y: 4.6, z: 0.3, seed: 2 }),
    ];
  },
  giant() {
    const red = '#985233';
    return [
      loft([[0, 1.5, '#79402a'], [2.6, 0.8, red], [20, 0.5, '#a86341']], 6),
      whorl(13.5, 3.9, 5.5, 6, GIANT, { seed: 1 }),
      whorl(16.8, 3.7, 5.5, 6, GIANT, { seed: 2 }),
      whorl(20, 3.1, 5.4, 6, GIANT, { seed: 3 }),
      whorl(23.2, 2.4, 5, 6, GIANT, { seed: 4 }),
      whorl(26.3, 1.6, 5.7, 6, GIANT, { seed: 5 }),
    ];
  },
  mangrove() {
    // The trunk ends in a point over the ground, in the middle of roots that arch out and down
    const roots = Array.from({ length: 5 }, (_, i) => {
      const a = (i + 0.3 * noise(i)) * (TAU / 5);
      const [c, s] = [Math.cos(a), Math.sin(a)];
      return loft([[-0.05, 0, ROOT, c * 1.3, s * 1.3], [1.35 + 0.25 * noise(i + 5), 0.21, ROOT, c * 0.92, s * 0.92], [2.1, 0, ROOT]], 3, { seed: i });
    });
    return [
      ...roots,
      loft([[1.45, 0, ROOT], [2, 0.3, ROOT], [3.2, 0.22, '#6d5c4a']], 4),
      dome(1.95, 1.9, 0.6, 7, MANGROVE, { x: -0.35, y: 3.05, seed: 1 }),
      dome(1.25, 1.35, 0.5, 5, MANGROVE, { x: 1.05, y: 2.75, z: 0.5, seed: 4 }),
    ];
  },
  mangroveTall() {
    const bark = '#77685a';
    return [
      loft([[0, 0.76, ROOT], [1.2, 0.34, bark], [6, 0.2, bark, 0.15]], 6, { rib: 0.45 }),
      ball(2.3, 0.85, TALL_MANGROVE, { x: 0.1, y: 6.6, seed: 1 }),
      ball(1.6, 0.85, TALL_MANGROVE, { x: -1.2, y: 5.2, z: 0.7, seed: 4 }),
      ball(1.4, 0.85, TALL_MANGROVE, { x: 1.3, y: 5.5, z: -0.7, seed: 6 }),
    ];
  },
  nipa() {
    return [
      loft([[0, 0.45, '#5a4a30'], [0.6, 0, '#6d5c3a']], 5),
      leaves(5, { length: 2.7, width: 0.75, rise: 2.5, drop: 0.9, seed: 0.3 }, NIPA),
      leaves(4, { length: 1.5, width: 0.9, rise: 3.3, drop: 0.5, seed: 0.9 }, NIPA),
    ];
  },
  fir() {
    return [
      loft([[0, 0.42, '#3b2c22'], [3, 0.3, '#3b2c22']], 4),
      whorl(2.2, 1.85, 4.2, 6, FIR, { seed: 1 }),
      whorl(4.6, 1.65, 4, 6, FIR, { seed: 2 }),
      whorl(6.9, 1.4, 3.8, 6, FIR, { seed: 3 }),
      whorl(9.1, 1.1, 3.5, 6, FIR, { seed: 4 }),
      whorl(11.1, 0.85, 3.1, 6, FIR, { seed: 5 }),
      whorl(12.9, 0.55, 3.1, 6, FIR, { seed: 6 }),
    ];
  },
  eucalyptus() {
    return [
      loft([[0, 0.5, '#8f8371'], [1.4, 0.34, GUM_BARK], [7.4, 0.24, '#ddd5c5', 0.35]], 4),
      branch([0.3, 7, 0], [-1.7, 12, 0.5], 0.2, 0.1, 3, GUM_BARK),
      branch([0.3, 7, 0], [1.6, 11, -0.8], 0.2, 0.1, 3, GUM_BARK),
      ball(2.1, 0.85, GUM, { x: -1.4, y: 13.2, z: 0.4, seed: 1 }),
      ball(1.8, 0.8, GUM, { x: 1.8, y: 11.6, z: -0.8, seed: 4 }),
      ball(1.3, 0.8, GUM, { x: 0.8, y: 9.9, z: 0.5, seed: 7 }),
    ];
  },
  baobab() {
    // A bottle of a trunk, bare to its top, and a few short arms with small crowns
    const wood = '#8d7565';
    const green = ['#5b6f35', '#6c8040', '#8b9a50'];
    const arms = [[3.4, 12.2, 0.6, 1.9], [-0.7, 12.7, 3.1, 1.8], [-3.3, 12, -0.7, 2], [0.9, 12.9, -2.9, 1.8]];
    return [
      loft([[0, 2.6, '#75604f'], [3.2, 2.15, wood], [8.6, 1.45, '#9c8473'], [10, 0, '#9c8473']], 8, { wobble: 0.05 }),
      ...arms.flatMap(([x, y, z, r], i) => [
        branch([x * 0.2, 8.8, z * 0.2], [x, y + 0.1, z], 0.5, 0.16, 3, wood),
        dome(r, 1.1, 0.3, 5, green, { x, y, z, seed: i * 3 }),
      ]),
    ];
  },
  longleaf() {
    // Bare for more than half its height, then needles in tufts about the stem
    const tufts = [[0.95, 8.6, 0.3, 1.3], [-1.2, 10, 0.5, 1.4], [0.5, 11.2, -1, 1.35], [0.1, 12.4, 0.2, 1.4]];
    return [
      loft([[0, 0.4, '#6b4a35'], [12.4, 0.16, '#96694a']], 5),
      ...tufts.map(([x, y, z, r], i) => dome(r, i === 3 ? 1.6 : 1.1, 0.4, 5, LONGLEAF, { x, y, z, seed: i * 2 })),
    ];
  },
  cloudTree() {
    // Crooked, mossy from root to branch
    return [
      loft([[0, 0.6, MOSS], [1.5, 0.36, '#5a5238', 0.35], [3, 0.3, MOSS, -0.2, 0.25], [4.6, 0.2, '#5a5238', 0.3]], 4),
      branch([-0.1, 2.9, 0.2], [-1.6, 4.2, 0.8], 0.18, 0.1, 3, MOSS),
      dome(2.1, 2.1, 0.6, 6, CLOUD, { x: 0.5, y: 4.8, z: -0.2, seed: 1 }),
      dome(1.4, 1.2, 0.5, 5, CLOUD, { x: -1.7, y: 4.2, z: 0.8, seed: 4 }),
    ];
  },
  treeFern() {
    return [
      loft([[0, 0.3, '#3f3226'], [3.9, 0.17, '#54432f', 0.2]], 4),
      leaves(8, { x: 0.2, y: 3.8, length: 2.2, width: 0.8, rise: 0.9, drop: 1.1, seed: 0.2 }, ['#3d6f2c', '#79a848']),
    ];
  },
  teak() {
    return [
      loft([[0, 0.5, '#8c8070'], [1.3, 0.32, '#a19481'], [7, 0.2, '#a19481', 0.15]], 4),
      ball(2.3, 1.05, TEAK, { x: 0.2, y: 8.6, seed: 1 }),
      ball(1.7, 0.95, TEAK, { x: -1.2, y: 6.6, z: 0.8, seed: 4 }),
      ball(1.5, 0.95, TEAK, { x: 1.3, y: 6.1, z: -0.7, seed: 6 }),
    ];
  },
  bamboo() {
    // Canes leaning out of one root, and leaves among them
    const canes = Array.from({ length: 8 }, (_, i) => {
      const a = i * 2.4;
      const out = i ? 0.45 + 0.7 * noise(i) : 0.1;
      const [x, z] = [Math.cos(a) * out, Math.sin(a) * out];
      return loft([[-0.05, 0.09, '#6f8038', x * 0.3, z * 0.3], [i ? 1.8 + 0.6 * noise(i + 9) : 2.6, 0, i % 3 ? '#8fa84a' : '#b3ad5a', x, z]], 3, { seed: i });
    });
    return [...canes, leaves(4, { y: 1.3, length: 1.2, width: 0.45, rise: 0.6, drop: 0.7, under: false, seed: 0.6 }, ['#58792f', '#8ba545'])];
  },
  cactus() {
    const green = '#55804a';
    const pale = '#6f9a5c';
    const arm = (side, y, up, z) => [
      branch([side * 0.25, y, z / 3], [side * 1.15, y + 0.15, z], 0.24, 0.24, 4, green),
      loft([[y - 0.05, 0.27, green], [y + up, 0.24, pale], [y + up + 0.25, 0, pale]], 4, { x: side * 1.15, z }),
    ];
    return [loft([[0, 0.46, '#4a7040'], [4.1, 0.46, pale], [4.5, 0, pale]], 10, { rib: 0.3 }), ...arm(1, 1.7, 1.5, 0.15), ...arm(-1, 2.2, 1.2, -0.15)];
  },
  scrub() {
    // Thin dry tufts leaning out of one root
    return Array.from({ length: 13 }, (_, i) => {
      const a = i * 2.4;
      const out = i ? 0.2 + 0.5 * noise(i) : 0;
      const h = i ? 0.5 + 0.4 * noise(i + 9) : 1;
      const [x, z] = [Math.cos(a) * out, Math.sin(a) * out];
      return loft([[-0.05, 0.17, '#6f6540', x * 0.4, z * 0.4], [h, 0, i % 3 ? '#a89d68' : '#8f8a58', x, z]], 3, { seed: i });
    });
  },
  shrub() {
    // Low heath: short broad tufts leaning out of one root, rust and olive
    const tips = ['#a5683c', '#8f8a48', '#b08a4a'];
    return Array.from({ length: 13 }, (_, i) => {
      const a = i * 2.4;
      const out = i ? 0.34 + 0.56 * noise(i + 3) : 0;
      const h = i ? 0.28 + 0.24 * noise(i + 9) : 0.6;
      const [x, z] = [Math.cos(a) * out, Math.sin(a) * out];
      return loft([[-0.05, 0.24, '#5d5431', x * 0.5, z * 0.5], [h, 0, tips[i % 3], x, z]], 3, { seed: i });
    });
  },
  fern() {
    return [leaves(6, { y: 0, length: 1.05, width: 0.42, rise: 0.74, drop: 0.5 }, ['#2f5f28', '#5f9a43'])];
  },
  bigLeaf() {
    return [
      leaves(4, { y: 0, length: 1.45, width: 0.85, rise: 1.0, drop: 0.5 }, ['#1d4a20', '#3c7d34']),
      leaves(2, { y: 0, length: 0.8, width: 0.6, rise: 1.6, drop: 0.35, seed: 0.9 }, ['#255626', '#4f9440']),
    ];
  },
  reed() {
    // Upright blades out of one root, green, a few of them dry
    const tips = ['#7f9c45', '#93ab52', '#b5a662'];
    return Array.from({ length: 13 }, (_, i) => {
      const a = i * 2.4;
      const out = i ? 0.18 + 0.42 * noise(i) : 0;
      const h = i ? 0.95 + 0.55 * noise(i + 9) : 1.6;
      const [x, z] = [Math.cos(a) * out, Math.sin(a) * out];
      return loft([[-0.05, 0.12, '#40592a', x * 0.7, z * 0.7], [h, 0, tips[i % 3], x, z]], 3, { seed: i });
    });
  },
  rootPegs() {
    return Array.from({ length: 11 }, (_, i) => {
      const a = i * 2.4;
      const out = 0.12 + 0.65 * noise(i + 2);
      return loft([[-0.05, 0.05, '#4a3d30'], [0.24 + 0.26 * (i ? noise(i + 9) : 1), 0, '#8a7a66']], 3, { x: Math.cos(a) * out, z: Math.sin(a) * out, seed: i });
    });
  },
  stone() {
    const grey = ['#6f6b62', '#a09b8e'];
    return [
      ball(0.5, 0.6, grey, { x: -0.1, y: 0.17, seed: 1, wobble: 0.2 }),
      ball(0.27, 0.7, grey, { x: 0.5, y: 0.08, z: 0.2, seed: 2, wobble: 0.2 }),
    ];
  },
};

// Where the trees of a clump stand, as a part of its spread, and how tall each is
const STANDS = [[0.12, 0.62, 1], [-0.78, -0.1, 0.88], [0.62, -0.52, 0.94], [-0.2, -0.85, 0.8]];
const FOOT = -3; // a clump's trunks go this deep, for the slope under them

/** `count` trees of a dense kind about one place, as the isometric view shows it: tree(x, z, size, i). */
function clump(count, spread, tree) {
  return STANDS.slice(0, count).flatMap(([x, z, size], i) => tree(x * spread, z * spread, size, i));
}

const clumpShapes = {
  pine: () =>
    clump(4, 4.2, (x, z, size, seed) => [
      loft([[FOOT, 0.35, BARK], [3, 0.3, BARK]], 3, { x, z }),
      whorl(1.8, 2.1, 3.9, 5, [CROWN.pine, '#33693b'], { x, z, size, seed }),
      whorl(4.2, 1.5, 3.8, 5, ['#30673a', '#397142'], { x, z, size, seed: seed + 9 }),
    ]),
  broadleaf: () =>
    clump(4, 4.6, (x, z, size, seed) => [
      loft([[FOOT, 0.4, BARK], [3.2, 0.3, BARK]], 3, { x, z }),
      ball(2.5 * size, 0.8, ['#3f7430', '#4f8a38'], { x, y: 4.3 * size, z, seed }),
    ]),
  jungleTall: () =>
    clump(4, 8.5, (x, z, size, seed) => [
      loft([[FOOT, 0.6, '#7d6b56'], [13 * size, 0.35, '#94846d']], 3, { x, z }),
      dome(5.2 * size, 3.6, 0.9, 5, seed % 2 ? ['#33602a', '#2f6526', '#4b8632'] : ['#33602a', '#38742c', '#5a973c'], { x, y: 13.4 * size, z, seed }),
    ]),
  palm: () =>
    clump(3, 4.5, (x, z, size, seed) => [
      loft([[FOOT, 0.32, '#6b5540'], [7.1 * size, 0.18, '#97805f', x * 0.15, z * 0.15]], 3, { x, z }),
      leaves(7, { x: x * 1.15, y: 7.05 * size, z: z * 1.15, length: 3.6, width: 1.3, rise: 0.85, drop: 2.3, seed, under: false }, ['#3d6f28', '#6ba03f']),
    ]),
  spruce: () =>
    clump(4, 3.8, (x, z, size, seed) => [
      loft([[FOOT, 0.3, '#4a3626'], [2, 0.25, '#4a3626']], 3, { x, z }),
      whorl(1.3, 1.75, 5.2, 5, SPRUCE, { x, z, size, seed }),
      whorl(4.7, 1.2, 5.3, 5, SPRUCE, { x, z, size, seed: seed + 9 }),
    ]),
  birch: () =>
    clump(4, 3.8, (x, z, size, seed) => [
      loft([[FOOT, 0.24, '#d8d3c6'], [5.6 * size, 0.14, '#e9e5da']], 3, { x, z }),
      ball(1.65 * size, 1.3, ['#7a9a3f', '#a6c25c'], { x, y: 5.8 * size, z, seed }),
    ]),
  mangrove: () =>
    clump(4, 4, (x, z, size, seed) => [
      loft([[FOOT, 1.3 * size, ROOT], [2.7 * size, 0.3, ROOT]], 3, { x, z }),
      dome(2.4 * size, 1.9, 0.6, 5, MANGROVE, { x, y: 3.05 * size, z, seed }),
    ]),
  mangroveTall: () =>
    clump(4, 4.4, (x, z, size, seed) => [
      loft([[FOOT, 0.6, ROOT], [6 * size, 0.22, '#77685a']], 3, { x, z }),
      ball(2.6 * size, 0.9, TALL_MANGROVE, { x, y: 6.3 * size, z, seed }),
    ]),
  nipa: () =>
    clump(3, 3.4, (x, z, size, seed) => [
      loft([[FOOT, 0.4, '#5a4a30'], [0.6 * size, 0.1, '#6d5c3a']], 3, { x, z }),
      leaves(6, { x, y: 0.1, z, length: 2.5 * size, width: 0.9, rise: 2.9 * size, drop: 0.8, seed, under: false }, NIPA),
    ]),
  eucalyptus: () =>
    clump(4, 6, (x, z, size, seed) => [
      loft([[FOOT, 0.45, GUM_BARK], [12 * size, 0.2, GUM_BARK]], 3, { x, z }),
      ball(2.5 * size, 0.9, GUM, { x, y: 12.6 * size, z, seed }),
    ]),
  longleaf: () =>
    clump(4, 5, (x, z, size, seed) => [
      loft([[FOOT, 0.35, '#6b4a35'], [11 * size, 0.2, '#96694a']], 3, { x, z }),
      dome(1.9 * size, 3.4, 0.6, 5, LONGLEAF, { x, y: 10.4 * size, z, seed }),
    ]),
  cloudTree: () =>
    clump(4, 4, (x, z, size, seed) => [
      loft([[FOOT, 0.5, MOSS], [4.6 * size, 0.25, MOSS]], 3, { x, z }),
      dome(2.5 * size, 2.2, 0.7, 5, CLOUD, { x, y: 4.6 * size, z, seed }),
    ]),
  treeFern: () =>
    clump(3, 3.6, (x, z, size, seed) => [
      loft([[FOOT, 0.28, '#3f3226'], [3.9 * size, 0.18, '#54432f']], 3, { x, z }),
      leaves(7, { x, y: 3.85 * size, z, length: 2.2, width: 0.9, rise: 0.9, drop: 1.1, seed, under: false }, ['#3d6f2c', '#79a848']),
    ]),
  teak: () =>
    clump(4, 5, (x, z, size, seed) => [
      loft([[FOOT, 0.42, '#8c8070'], [7 * size, 0.25, '#a19481']], 3, { x, z }),
      ball(2.6 * size, 1.1, TEAK, { x, y: 8 * size, z, seed }),
    ]),
  fir: () =>
    clump(4, 3.6, (x, z, size, seed) => [
      loft([[FOOT, 0.4, '#3b2c22'], [3.4, 0.3, '#3b2c22']], 3, { x, z }),
      whorl(2.2, 1.9, 7.6, 5, FIR, { x, z, size, seed }),
      whorl(8, 1.3, 8, 5, FIR, { x, z, size, seed: seed + 9 }),
    ]),
  giant: () =>
    clump(3, 6, (x, z, size, seed) => [
      loft([[FOOT, 1.3, '#864730'], [17, 0.7, '#a05a39']], 3, { x, z }),
      whorl(14.5, 4, 7.5, 5, GIANT, { x, z, size, seed }),
      whorl(19.5, 3.2, 7, 5, GIANT, { x, z, size, seed: seed + 9 }),
      whorl(24.5, 2.2, 7.5, 5, GIANT, { x, z, size, seed: seed + 18 }),
    ]),
};

const made = new Map();
function once(name, make) {
  if (!made.has(name)) made.set(name, make());
  return made.get(name);
}

/** A kind's shape. Shared: never dispose of it, nor of clumpGeometry's or treeMaterial's. */
export function kindGeometry(kind) {
  return once(kind, () => join(kind, shapes[kind]()));
}

/** Several trees of a kind in one shape, for the isometric view; null for a kind that never grows dense. */
export function clumpGeometry(kind) {
  return clumpShapes[kind] ? once(`${kind} clump`, () => join(kind, clumpShapes[kind]())) : null;
}

// ---------- The window before the explorer ----------

const { smoothstep } = THREE.MathUtils;
// Half the window's width and height at the explorer: by what stands next to them, so that a trunk they lean
// on keeps its foot, and by what is WIDE_FROM units or more before them. It narrows towards the camera
const HUG = [0.7, 2];
const WIDE = [3, 3];
const RIDING = [4.5, 3.5]; // at every distance: a horse or a car is longer than its rider
const WIDE_FROM = 6;
const EDGE = 1.6; // where its soft edge ends, as a part of its size

/**
 * How much of a tree's leaves and wood at p is left out, 0 to 1, so that the camera at `eye` sees the
 * explorer, whose middle is `me`, and what they ride: what lies between the two, and close about the camera.
 */
export function windowShare(p, eye, me, riding = false) {
  const [lx, ly, lz] = [me.x - eye.x, me.y - eye.y, me.z - eye.z];
  const [px, py, pz] = [p.x - eye.x, p.y - eye.y, p.z - eye.z];
  const far = Math.max(Math.hypot(lx, ly, lz), 0.001);
  const on = (px * lx + py * ly + pz * lz) / far; // how far along the line
  const [qx, qy, qz] = [px - (lx / far) * on, py - (ly / far) * on, pz - (lz / far) * on];
  const side = (qx * lz - qz * lx) / Math.max(Math.hypot(lx, lz), 0.001);
  const up = Math.sqrt(Math.max(qx * qx + qy * qy + qz * qz - side * side, 0));
  const t = Math.max(on / far, 0.001);
  const wide = smoothstep(far - on, 1, WIDE_FROM);
  const [w, h] = [0, 1].map((i) => (riding ? RIDING[i] : HUG[i] + (WIDE[i] - HUG[i]) * wide) * t);
  const line = (1 - smoothstep(Math.hypot(side / w, up / h), 1, EDGE)) * smoothstep(far - on, 0, 0.4);
  const near = 1 - smoothstep(Math.hypot(px, py, pz), 2, 5);
  return Math.max(line, near);
}

const vec2 = (v) => `vec2(${v.map((n) => n.toFixed(2)).join(', ')})`;

/** windowShare again, for a place in the world. */
export const WINDOW_GLSL = `
uniform float uWindowOn;
uniform vec3 uWindowEye;
uniform vec3 uWindowMe;
uniform float uWindowRiding;
varying vec3 vTreeAt;
varying float vTall;

float windowShare(vec3 p) {
  vec3 along = uWindowMe - uWindowEye;
  vec3 to = p - uWindowEye;
  float far = max(length(along), 0.001);
  float on = dot(to, along) / far;
  vec3 off = to - along * (on / far);
  float side = (off.x * along.z - off.z * along.x) / max(length(along.xz), 0.001);
  float up = sqrt(max(dot(off, off) - side * side, 0.0));
  float t = max(on / far, 0.001);
  vec2 size = mix(${vec2(HUG)}, ${vec2(WIDE)}, smoothstep(1.0, ${WIDE_FROM.toFixed(1)}, far - on));
  if (uWindowRiding > 0.5) size = ${vec2(RIDING)};
  size *= t;
  float line = (1.0 - smoothstep(1.0, ${EDGE.toFixed(2)}, length(vec2(side, up) / size))) * smoothstep(0.0, 0.4, far - on);
  float near = 1.0 - smoothstep(2.0, 5.0, length(to));
  return max(line, near);
}
`;

// Its soft edge is a fine grain of pixels drawn and not: what is seen through needs no sorting
const CUT_GLSL = `
  if (uWindowOn > 0.5 && vTall > 0.5 && windowShare(vTreeAt) > fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard;
#include <clipping_planes_fragment>`;

// ---------- The close ring's edge ----------

const GROWS_OVER = 0.3; // of its distance

/** How much of a tree or plant of the close ring is left at `d` units from the explorer, up and down too.
 *  `fadeAt` is where it is gone. */
export function fadeShare(fadeAt, d) {
  return 1 - smoothstep(d, fadeAt * (1 - GROWS_OVER), fadeAt);
}

/** treeFade: what is left of an instance of the close ring. The scatter's have no aFade, which then reads
 *  0: they never fade. */
export const FADE_GLSL = `
attribute float aFade;
uniform float uGrown;
uniform vec3 uWindowMe;

float treeFade(vec3 foot) {
  if (aFade <= 0.0) return 1.0;
  return uGrown * (1.0 - smoothstep(aFade * ${(1 - GROWS_OVER).toFixed(2)}, aFade, length(uWindowMe - foot)));
}
`;

const SHRINK_GLSL = `
#ifdef USE_INSTANCING
  mat4 treeAt = modelMatrix * instanceMatrix;
#else
  mat4 treeAt = modelMatrix;
#endif
  transformed *= treeFade(treeAt[3].xyz);
`;

// Shared by the trees' material and their shadows'
const aim = {
  uWindowOn: { value: 0 },
  uWindowEye: { value: new THREE.Vector3() },
  uWindowMe: { value: new THREE.Vector3() },
  uWindowRiding: { value: 0 },
  uGrown: { value: 0 },
};

/** Call before each frame: the camera, the explorer's middle, whether they ride, and whether trees
 *  between them are seen through. */
export function aimTrees({ on, eye, me, riding }) {
  openWindow(on);
  aim.uWindowEye.value.copy(eye);
  aim.uWindowMe.value.copy(me);
  aim.uWindowRiding.value = riding ? 1 : 0;
}

/** The window open or shut, for a drawing by another camera. */
export function openWindow(on) {
  aim.uWindowOn.value = on ? 1 : 0;
}

/** How far the whole close ring has grown in, 0 to 1. */
export function growRing(share) {
  aim.uGrown.value = share;
}

function fades(shader) {
  Object.assign(shader.uniforms, aim);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>${FADE_GLSL}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>${SHRINK_GLSL}`);
}

// Leaves let light through: a crown's shaded side is dim, not black, under a low sun. All that
// treeMaterial draws glows a little by it, stones and cactus too
const GLOW_GLSL = `#include <emissivemap_fragment>
  totalEmissiveRadiance += diffuseColor.rgb * 0.16;`;

export function treeMaterial() {
  return once('material', () => {
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.87 });
    material.onBeforeCompile = (shader) => {
      fades(shader);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aTall;\nvarying vec3 vTreeAt;\nvarying float vTall;')
        .replace('#include <project_vertex>', '#include <project_vertex>\n  vTreeAt = (treeAt * vec4(transformed, 1.0)).xyz;\n  vTall = aTall;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>${WINDOW_GLSL}`)
        .replace('#include <clipping_planes_fragment>', CUT_GLSL)
        .replace('#include <emissivemap_fragment>', GLOW_GLSL);
    };
    return material;
  });
}

/** For customDepthMaterial of every mesh drawn with treeMaterial. A tree's shadow has no window. */
export function treeDepthMaterial() {
  return once('depth', () => {
    const material = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    material.onBeforeCompile = fades;
    return material;
  });
}
