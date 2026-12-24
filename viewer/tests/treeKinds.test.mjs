import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { LOOKS } from '../src/landLooks.js';
import { aimTrees, clumpGeometry, fadeShare, growRing, KINDS, kindGeometry, SINK_GLSL, sinkShare, treeDepthMaterial, treeMaterial } from '../src/treeKinds.js';
import { vectorFunctions } from './glslToJs.mjs';

const TABLE = {
  // height, triangles at most, tall
  pine: [8, 110, true],
  broadleaf: [6, 110, true],
  jungleTall: [17, 70, true],
  palm: [8, 60, true],
  acacia: [7, 70, true],
  olive: [5, 70, true],
  cypress: [9, 40, true],
  spruce: [10, 70, true],
  birch: [8, 70, true],
  giant: [32, 90, true],
  cactus: [4.5, 70, true],
  scrub: [1, 40, false],
  shrub: [0.6, 40, false],
  fern: [0.8, 40, false],
  bigLeaf: [1.6, 40, false],
  stone: [0.5, 40, false],
};

const triangles = (g) => g.index.count / 3;
const near = (got, want, what) => assert.ok(Math.abs(got - want) <= want * 0.1 + 1e-6, `${what}: ${got}, not ${want}`);

test('each kind has its height, stands on the ground and keeps to its triangles', () => {
  assert.deepEqual(Object.keys(KINDS).sort(), Object.keys(TABLE).sort());
  for (const [kind, [height, most, tall]] of Object.entries(TABLE)) {
    const g = kindGeometry(kind);
    g.computeBoundingBox();
    const { min, max } = g.boundingBox;
    assert.equal(KINDS[kind].height, height);
    assert.equal(KINDS[kind].tall, tall);
    near(max.y - min.y, height, `${kind}, height`);
    assert.ok(min.y <= 1e-6 && min.y >= -0.1, `${kind}, foot at ${min.y}`);
    assert.ok(triangles(g) <= most, `${kind}, ${triangles(g)} triangles`);
    const p = g.attributes.position;
    const reach = Math.max(...Array.from({ length: p.count }, (_, i) => Math.hypot(p.getX(i), p.getZ(i))));
    near(reach, KINDS[kind].reach, `${kind}, reach`);
    assert.equal(g.attributes.color.count, p.count);
  }
});

/** How many separate trees a shape holds: its unjoined parts that go below the ground. */
function stems(g) {
  const to = Array.from({ length: g.attributes.position.count }, (_, i) => i);
  const root = (i) => (to[i] === i ? i : (to[i] = root(to[i])));
  for (let i = 0; i < g.index.count; i += 3) {
    to[root(g.index.getX(i))] = root(g.index.getX(i + 1));
    to[root(g.index.getX(i + 1))] = root(g.index.getX(i + 2));
  }
  return new Set(to.map((_, i) => i).filter((i) => g.attributes.position.getY(i) < -1).map(root)).size;
}

test('each tree of a dense look has a clump of three to five; the others have none', () => {
  const dense = new Set(LOOKS.filter((l) => l?.dense).flatMap((l) => l.trees.map(([kind]) => kind)));
  for (const kind of Object.keys(KINDS)) {
    const g = clumpGeometry(kind);
    if (!dense.has(kind)) {
      assert.equal(g, null, kind);
      continue;
    }
    assert.ok(triangles(g) <= 110, `${kind}, ${triangles(g)} triangles`);
    assert.ok(stems(g) >= 3 && stems(g) <= 5, `${kind}, ${stems(g)} trees`);
  }
});

test('shapes and material are made once', () => {
  assert.equal(kindGeometry('spruce'), kindGeometry('spruce'));
  assert.equal(clumpGeometry('spruce'), clumpGeometry('spruce'));
  assert.equal(treeMaterial(), treeMaterial());
  assert.ok(treeMaterial().vertexColors && treeMaterial().flatShading);
});

test('every kind that a look names has a shape', () => {
  for (const look of LOOKS.filter(Boolean)) {
    for (const [kind] of [...look.trees, ...(look.treesAmericas ?? []), ...look.plants]) assert.ok(KINDS[kind], kind);
  }
});

test("every corner of a tree carries its crown's radius, foot and top, single or in a clump, and a low plant's 0", () => {
  for (const [kind, { reach, crownFrom, top, tall }] of Object.entries(KINDS)) {
    for (const g of [kindGeometry(kind), clumpGeometry(kind)].filter(Boolean)) {
      const a = g.attributes.aCrown;
      assert.ok(a, `${kind} has no aCrown`);
      assert.equal(a.itemSize, 3);
      assert.equal(a.count, g.attributes.position.count);
      const want = tall ? [reach, crownFrom, top] : [0, 0, 0];
      assert.ok(a.array.every((v, i) => v === Math.fround(want[i % 3])), kind);
    }
  }
});

test("a tree's crown begins and ends where its shape's does", () => {
  for (const [kind, { reach, crownFrom, top, tall }] of Object.entries(KINDS)) {
    if (!tall) continue;
    const p = kindGeometry(kind).attributes.position;
    const corners = Array.from({ length: p.count }, (_, i) => ({ y: p.getY(i), out: Math.hypot(p.getX(i), p.getZ(i)) }));
    assert.ok(Math.abs(Math.max(...corners.map((c) => c.y)) - top) < 0.1, `${kind}, top`);
    const wide = corners.filter((c) => c.y > 0.5 && c.out > reach * 0.4).map((c) => c.y);
    assert.ok(Math.abs(Math.min(...wide) - crownFrom) < (kind === 'cypress' ? 1.2 : 0.35), `${kind}, crown from ${Math.min(...wide)}`);
  }
});

// ---------- Trees that would hide the explorer ----------
const ME = { x: 100, y: 21.5, z: -40 }; // the explorer's chest, on ground at 20
const FAR = { x: 100, y: 26, z: -10 }; // a camera 30 units off, a little above
const treeOf = (kind, x, z, { y = 20, scale = 1 } = {}) => {
  const { reach, crownFrom, top } = KINDS[kind];
  return { x, y, z, reach: reach * scale, crownFrom: crownFrom * scale, top: top * scale };
};
const TALL = Object.keys(KINDS).filter((kind) => KINDS[kind].tall);
const smooth = (a, b, x) => THREE.MathUtils.smoothstep(x, a, b);

test('no tall tree stands within 4 units of the explorer, whatever the view and the slope', () => {
  for (const kind of TALL) {
    for (const eye of [FAR, ME, { x: 104, y: 60, z: -36 }]) {
      for (const scale of [0.5, 1.5]) {
        for (const slope of [-1, -0.5, 0, 0.5, 1]) {
          for (let a = 0; a < 6; a += 0.5) {
            for (const d of [0, 3.9]) {
              const tree = treeOf(kind, ME.x + d * Math.cos(a), ME.z + d * Math.sin(a), { y: 20 + d * slope, scale });
              for (const up of [0, 4]) assert.equal(sinkShare(tree, eye, ME, up), 1, `${kind} x${scale}, slope ${slope}, ${up} up`);
            }
          }
        }
      }
    }
  }
});

test('the circle goes as the explorer rises from the ground', () => {
  const at = (up) => sinkShare(treeOf('palm', ME.x + 2, ME.z, { y: ME.y - 1.5 - up }), ME, ME, up);
  assert.ok(at(12) > 0.2 && at(12) < 0.8);
  assert.equal(at(20), 0);
});

test('a crown in the line from the camera to the explorer sinks by its own radius', () => {
  const broadleaf = (d) => sinkShare(treeOf('broadleaf', ME.x + d, -22, { y: 19, scale: 1.4 }), FAR, ME);
  assert.equal(broadleaf(4.7), 1);
  assert.equal(broadleaf(1.4 * KINDS.broadleaf.reach + 6), 0);
  const palm = (d) => sinkShare(treeOf('palm', ME.x + d, -22, { y: 16 }), FAR, ME);
  assert.equal(palm(6), 1);
  assert.ok(Math.abs(palm(8.5) - 0.5) < 1e-6);
  assert.equal(palm(11), 0);
});

test('under a high crown only the trunk is in the way', () => {
  const at = (d) => sinkShare(treeOf('jungleTall', ME.x + d, -22), FAR, ME);
  assert.equal(at(3.9), 1);
  assert.ok(Math.abs(at(6.5) - 0.5) < 1e-6);
  assert.equal(at(9), 0);
});

test('a tree whose top is well under the line stays', () => {
  const eye = { x: 100, y: 60, z: -10 };
  assert.equal(sinkShare(treeOf('broadleaf', 100, -22), eye, ME), 0);
  // a glider over a wood
  const pilot = { x: 100, y: 80, z: -40 };
  for (const kind of TALL) assert.equal(sinkShare(treeOf(kind, 101, -40), { x: 100, y: 88, z: -10 }, pilot, 58.5), 0, kind);
});

test('a tree stays beyond the explorer, and behind the camera', () => {
  for (const kind of TALL) {
    const r = Math.max(4, KINDS[kind].reach + 1);
    assert.equal(sinkShare(treeOf(kind, 100, ME.z - r - 5), FAR, ME), 0, kind);
    assert.equal(sinkShare(treeOf(kind, 100, FAR.z + r + 5), FAR, ME), 0, kind);
  }
});

test('a crown that the camera stands in sinks', () => {
  const eye = { x: 100, y: 33, z: -10 };
  assert.equal(sinkShare(treeOf('jungleTall', 104, -6), eye, ME), 1);
});

test('in first person only the circle of 4 holds', () => {
  const head = { ...ME, y: 24.2 };
  for (const kind of TALL) {
    for (const d of [3, 4.7, 5.5, 6.4, 8]) {
      const got = sinkShare(treeOf(kind, ME.x + d, ME.z, { scale: 1.5 }), head, head);
      assert.ok(Math.abs(got - (1 - smooth(4, 9, d))) < 1e-9, `${kind} at ${d}: ${got}`);
    }
  }
});

test('a low plant never sinks', () => {
  assert.equal(sinkShare({ x: ME.x, y: 20, z: ME.z, scale: 1, reach: 0, crownFrom: 0, top: 0 }, FAR, ME), 0);
});

/** The most that any tree's share changes for each unit walked, the camera following at this pitch. */
function quickest(pitch) {
  const step = 0.05;
  let seed = 11;
  const n = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  let most = 0;
  for (const kind of TALL) {
    for (let i = 0; i < 12000; i++) {
      const dist = [8, 18, 60][i % 3];
      const [out, up] = [Math.cos(pitch) * dist, 2.7 + Math.sin(pitch) * dist];
      const eye = { x: ME.x + out, y: ME.y + up, z: ME.z };
      const tree = treeOf(kind, ME.x - 14 + (out + 28) * n(), ME.z + 32 * n() - 16, { y: 8 + 24 * n(), scale: 0.5 + n() });
      const way = 2 * Math.PI * n();
      const [dx, dz] = [step * Math.cos(way), step * Math.sin(way)];
      const on = (p) => ({ x: p.x + dx, y: p.y, z: p.z + dz });
      most = Math.max(most, Math.abs(sinkShare(tree, on(eye), on(ME)) - sinkShare(tree, eye, ME)) / step);
    }
  }
  return most;
}

test('nothing pops: a unit walked changes no tree by half, nor by its whole where the camera looks steeply down', () => {
  for (const [pitch, limit] of [[-0.1, 0.5], [0.09, 0.5], [0.35, 0.5], [0.7, 1], [1, 1], [1.25, 1]]) {
    const most = quickest(pitch);
    assert.ok(most < limit, `pitch ${pitch}: ${most.toFixed(2)} a unit`);
  }
});

test('the camera sees the explorer past every tree, whatever its kind, size and place', () => {
  const ray = new THREE.Raycaster();
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const chest = new THREE.Vector3(0, 1.5, 0);
  const body = [[0.3, 0], [1.6, 0.5], [1.6, -0.5], [3.3, 0]].map(([y, z]) => new THREE.Vector3(0, y, z)); // 3.3 tall as drawn
  const hidden = [];
  for (const kind of TALL) {
    const mesh = new THREE.Mesh(kindGeometry(kind), material);
    for (const scale of [0.75, 1.5]) {
      for (const pitch of [-0.1, 0.09, 0.35, 0.7, 1, 1.25]) {
        for (const dist of [8, 18, 60]) {
          const eye = new THREE.Vector3(Math.cos(pitch) * dist, 4.2 + Math.sin(pitch) * dist, 0);
          eye.y = Math.max(eye.y, 2.5);
          for (let x = -8; x <= eye.x + 10; x += 1.5) {
            for (let z = -10; z <= 10; z += 1.25) {
              const tree = treeOf(kind, x, z, { y: 0, scale });
              const left = scale * (1 - sinkShare(tree, eye, chest));
              if (left < 1e-3) continue;
              mesh.position.set(x, 0, z);
              mesh.scale.setScalar(left);
              mesh.updateMatrixWorld();
              const blocked = body.some((part) => {
                ray.set(eye, part.clone().sub(eye).normalize());
                ray.far = eye.distanceTo(part);
                return ray.intersectObject(mesh).length > 0;
              });
              if (blocked) hidden.push(`${kind} x${scale} at ${x},${z}, pitch ${pitch}, ${dist} off`);
            }
          }
        }
      }
    }
  }
  assert.equal(hidden.length, 0, `${hidden.slice(0, 5).join('; ')}: ${hidden.length} hide the explorer`);
});

/** The materials' own shaders, as three hands them over, and the uniforms put in. */
const compiled = (material, lib) => {
  const { vertexShader, fragmentShader } = THREE.ShaderLib[lib];
  const shader = { uniforms: {}, vertexShader, fragmentShader };
  material.onBeforeCompile(shader);
  return shader;
};

test('a crown keeps some of its colour in the shade', () => {
  const { fragmentShader } = compiled(treeMaterial(), 'standard');
  const glow = fragmentShader.indexOf('totalEmissiveRadiance += diffuseColor.rgb * 0.16;');
  assert.ok(glow > fragmentShader.indexOf('#include <color_fragment>'), 'once the colour is known');
  assert.ok(glow < fragmentShader.indexOf('#include <lights_fragment_begin>'));
});

test('the shader sinks by the same share as sinkShare, and not at all when it is off', () => {
  const { uniforms } = compiled(treeMaterial(), 'standard');
  for (const kind of ['jungleTall', 'giant', 'palm', 'pine', 'fern']) {
    const aCrown = [...kindGeometry(kind).attributes.aCrown.array.slice(0, 3)];
    for (const eye of [FAR, ME, { x: 120, y: 45, z: -30 }]) {
      for (const [on, up] of [[true, 0], [true, 11], [false, 0]]) {
        aimTrees({ on, eye, me: ME, up });
        const given = { aCrown, uSinkOn: uniforms.uSinkOn.value, uSinkEye: uniforms.uSinkEye.value.toArray(), uSinkMe: uniforms.uSinkMe.value.toArray(), uSinkUp: uniforms.uSinkUp.value };
        const gl = vectorFunctions(SINK_GLSL, ['sinkShare', 'treeSink'], given);
        for (let i = 0; i < 60; i++) {
          const foot = [90 + (i % 10) * 4, 18 + (i % 3), -48 + Math.floor(i / 10) * 8];
          const size = 0.7 + (i % 7) * 0.12;
          const [reach, crownFrom, top] = aCrown.map((v) => v * size);
          const want = on ? sinkShare({ x: foot[0], y: foot[1], z: foot[2], reach, crownFrom, top }, eye, ME, up) : 0;
          assert.ok(Math.abs(gl.treeSink(foot, size) - want) < 1e-6, `${kind} ${i} ${on}`);
        }
      }
    }
  }
});

test('the tree and its shadow shrink to the foot by one shared aim', () => {
  const lit = compiled(treeMaterial(), 'standard');
  const shadow = compiled(treeDepthMaterial(), 'depth');
  for (const shader of [lit, shadow]) {
    assert.ok(shader.vertexShader.includes(SINK_GLSL));
    const grown = shader.vertexShader.indexOf('#include <begin_vertex>');
    const sunk = shader.vertexShader.indexOf('transformed *= 1.0 - treeSink(');
    assert.ok(grown > 0 && sunk > grown && sunk < shader.vertexShader.indexOf('#include <project_vertex>'));
  }
  for (const name of ['uSinkOn', 'uSinkEye', 'uSinkMe', 'uSinkUp']) assert.equal(lit.uniforms[name], shadow.uniforms[name]);
  assert.equal(treeDepthMaterial(), treeDepthMaterial());
  assert.equal(treeDepthMaterial().depthPacking, THREE.RGBADepthPacking);
});

test("the ring's trees shrink to nothing over the last 8 units before their distance; the scatter's never", () => {
  assert.equal(fadeShare(120, 111.9), 1);
  assert.ok(Math.abs(fadeShare(120, 116) - 0.5) < 1e-9);
  assert.equal(fadeShare(120, 120), 0);
  const { uniforms } = compiled(treeMaterial(), 'standard');
  aimTrees({ on: true, eye: FAR, me: ME, up: 0 });
  for (const grown of [1, 0.4]) {
    growRing(grown);
    for (const d of [0, 50, 113, 117, 119, 130]) {
      for (const aFade of [0, 120]) {
        const gl = vectorFunctions(SINK_GLSL, ['treeFade'], { aFade, uGrown: uniforms.uGrown.value, uSinkMe: uniforms.uSinkMe.value.toArray() });
        const want = aFade ? grown * fadeShare(aFade, d) : 1;
        assert.ok(Math.abs(gl.treeFade([ME.x + d, 300, ME.z]) - want) < 1e-6, `${aFade} at ${d}`);
      }
    }
  }
  for (const shader of [compiled(treeMaterial(), 'standard'), compiled(treeDepthMaterial(), 'depth')]) {
    assert.match(shader.vertexShader, /transformed \*= treeFade\(treeAt\[3\]\.xyz\);/);
    assert.equal(shader.uniforms.uGrown, uniforms.uGrown);
  }
});
