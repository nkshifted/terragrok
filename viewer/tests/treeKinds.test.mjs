import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { LOOKS } from '../src/landLooks.js';
import { aimTrees, clumpGeometry, KINDS, kindGeometry, SINK_GLSL, sinkShare, treeDepthMaterial, treeMaterial } from '../src/treeKinds.js';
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
  return { x, y, z, scale, reach: reach * scale, crownFrom: crownFrom * scale, top: top * scale };
};
const TALL = Object.keys(KINDS).filter((kind) => KINDS[kind].tall);
const smooth = (a, b, x) => THREE.MathUtils.smoothstep(x, a, b);

test('no tall tree stands within 4 units of the explorer, whatever the view', () => {
  for (const kind of TALL) {
    for (const eye of [FAR, ME, { x: 104, y: 60, z: -36 }]) {
      assert.equal(sinkShare(treeOf(kind, ME.x, ME.z), eye, ME), 1);
      for (let a = 0; a < 6; a += 0.5) {
        const tree = treeOf(kind, ME.x + 3.9 * Math.cos(a), ME.z + 3.9 * Math.sin(a), { scale: 0.7 });
        assert.equal(sinkShare(tree, eye, ME), 1, kind);
      }
    }
  }
});

test('a crown in the line from the camera to the explorer sinks by its own radius', () => {
  const broadleaf = (d) => sinkShare(treeOf('broadleaf', ME.x + d, -22, { y: 19, scale: 1.4 }), FAR, ME);
  assert.equal(broadleaf(4.7), 1);
  assert.equal(broadleaf(1.4 * KINDS.broadleaf.reach + 4), 0);
  const palm = (d) => sinkShare(treeOf('palm', ME.x + d, -22, { y: 16 }), FAR, ME);
  assert.equal(palm(6), 1);
  assert.ok(Math.abs(palm(7.5) - 0.5) < 1e-6);
  assert.equal(palm(9), 0);
});

test('under a high crown only the trunk is in the way', () => {
  const at = (d) => sinkShare(treeOf('jungleTall', ME.x + d, -22), FAR, ME);
  assert.equal(at(3.9), 1);
  assert.ok(Math.abs(at(5.5) - 0.5) < 1e-6);
  assert.equal(at(7), 0);
});

test('a tree whose top is well under the line stays', () => {
  const eye = { x: 100, y: 60, z: -10 };
  assert.equal(sinkShare(treeOf('broadleaf', 100, -22), eye, ME), 0);
  // a glider over a wood
  const pilot = { x: 100, y: 80, z: -40 };
  for (const kind of TALL) assert.equal(sinkShare(treeOf(kind, 101, -40), { x: 100, y: 88, z: -10 }, pilot), 0, kind);
});

test('a tree stays beyond the explorer, and behind the camera', () => {
  for (const kind of TALL) {
    const r = Math.max(4, KINDS[kind].reach + 1);
    assert.equal(sinkShare(treeOf(kind, 100, ME.z - r - 3), FAR, ME), 0, kind);
    assert.equal(sinkShare(treeOf(kind, 100, FAR.z + r + 3), FAR, ME), 0, kind);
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
      assert.ok(Math.abs(got - (1 - smooth(4, 7, d))) < 1e-9, `${kind} at ${d}: ${got}`);
    }
  }
});

test('a low plant never sinks', () => {
  assert.equal(sinkShare({ x: ME.x, y: 20, z: ME.z, scale: 1, reach: 0, crownFrom: 0, top: 0 }, FAR, ME), 0);
});

test('nothing pops: a small move of the camera, the explorer or the height changes a tree by little', () => {
  const step = 0.05;
  for (const kind of TALL) {
    for (let i = 0; i < 400; i++) {
      const n = (k) => (Math.sin(i * 12.9 + k * 78.2) + 1) / 2;
      const yaw = n(1) * 6.28;
      const pitch = -0.3 + 1.5 * n(2);
      const dist = 8 + 60 * n(3);
      const eye = { x: ME.x + Math.sin(yaw) * Math.cos(pitch) * dist, y: ME.y + 2.7 + Math.sin(pitch) * dist, z: ME.z + Math.cos(yaw) * Math.cos(pitch) * dist };
      const along = n(4);
      const tree = treeOf(kind, ME.x + (eye.x - ME.x) * along + 16 * n(5) - 8, ME.z + (eye.z - ME.z) * along + 16 * n(6) - 8, { y: 14 + 12 * n(7), scale: 0.7 + 0.8 * n(8) });
      const was = sinkShare(tree, eye, ME);
      assert.ok(was >= 0 && was <= 1);
      for (const axis of ['x', 'y', 'z']) {
        const moved = [
          sinkShare(tree, { ...eye, [axis]: eye[axis] + step }, ME),
          sinkShare(tree, { ...eye, [axis]: eye[axis] + step }, { ...ME, [axis]: ME[axis] + step }),
        ];
        for (const now of moved) assert.ok(Math.abs(now - was) < 0.12, `${kind} ${axis}: ${was} to ${now}`);
      }
    }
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

/** The materials' own vertex shaders, as three hands them over, and the uniforms put in. */
const compiled = (material, lib) => {
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib[lib].vertexShader };
  material.onBeforeCompile(shader);
  return shader;
};

test('the shader sinks by the same share as sinkShare, and not at all when it is off', () => {
  const { uniforms } = compiled(treeMaterial(), 'standard');
  for (const kind of ['jungleTall', 'giant', 'palm', 'pine', 'fern']) {
    const aCrown = [...kindGeometry(kind).attributes.aCrown.array.slice(0, 3)];
    for (const eye of [FAR, ME, { x: 120, y: 45, z: -30 }]) {
      for (const on of [true, false]) {
        aimTrees({ on, eye, me: ME });
        const given = { aCrown, uSinkOn: uniforms.uSinkOn.value, uSinkEye: uniforms.uSinkEye.value.toArray(), uSinkMe: uniforms.uSinkMe.value.toArray() };
        const gl = vectorFunctions(SINK_GLSL, ['sinkShare', 'treeSink'], given);
        for (let i = 0; i < 60; i++) {
          const foot = [90 + (i % 10) * 4, 18 + (i % 3), -48 + Math.floor(i / 10) * 8];
          const size = 0.7 + (i % 7) * 0.12;
          const [reach, crownFrom, top] = aCrown.map((v) => v * size);
          const want = on ? sinkShare({ x: foot[0], y: foot[1], z: foot[2], scale: size, reach, crownFrom, top }, eye, ME) : 0;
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
  for (const name of ['uSinkOn', 'uSinkEye', 'uSinkMe']) assert.equal(lit.uniforms[name], shadow.uniforms[name]);
  assert.equal(treeDepthMaterial(), treeDepthMaterial());
  assert.equal(treeDepthMaterial().depthPacking, THREE.RGBADepthPacking);
});
