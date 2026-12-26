import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { LOOKS } from '../src/landLooks.js';
import { aimTrees, clumpGeometry, FADE_GLSL, fadeShare, growRing, KINDS, kindGeometry, openWindow, treeDepthMaterial, treeMaterial, WINDOW_GLSL, windowShare } from '../src/treeKinds.js';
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
  mangrove: [5, 92, true],
  mangroveTall: [8.5, 100, true],
  nipa: [3.4, 70, true],
  fir: [16, 90, true],
  eucalyptus: [15, 92, true],
  baobab: [14, 150, true],
  longleaf: [14, 92, true],
  cloudTree: [7, 92, true],
  treeFern: [4.8, 60, true],
  teak: [11, 92, true],
  cactus: [4.5, 70, true],
  scrub: [1, 40, false],
  shrub: [0.6, 40, false],
  fern: [0.8, 40, false],
  bigLeaf: [1.6, 40, false],
  reed: [1.6, 40, false],
  rootPegs: [0.55, 40, false],
  bamboo: [2.6, 40, false],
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

test('no tree shows a hole from underneath', () => {
  const ray = new THREE.Raycaster();
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const up = new THREE.Vector3(0, 1, 0);
  for (const [kind, { reach, trunk, tall }] of Object.entries(KINDS)) {
    if (!tall || kind === 'cactus') continue; // (a cactus is open where its arms bend)
    const mesh = new THREE.Mesh(kindGeometry(kind), material);
    for (let x = -reach; x <= reach; x += reach / 12) {
      for (let z = -reach; z <= reach; z += reach / 12) {
        if (Math.hypot(x, z) < trunk / 0.8) continue; // inside the trunk
        ray.set(new THREE.Vector3(x + 0.013, 0, z + 0.017), up);
        const hit = ray.intersectObject(mesh)[0];
        assert.ok(!hit || hit.face.normal.y < 1e-6, `${kind} at ${x.toFixed(2)},${z.toFixed(2)}`);
      }
    }
  }
});

test('a mangrove is as wide as it is high and stands on roots; a fir is narrower and darker than a spruce', () => {
  const { mangrove, fir, spruce } = KINDS;
  assert.ok(Math.abs((2 * mangrove.reach) / mangrove.height - 1) < 0.1);
  // Nothing at its middle below a metre: the roots carry it
  const p = kindGeometry('mangrove').attributes.position;
  for (let i = 0; i < p.count; i++) assert.ok(p.getY(i) > 1 || Math.hypot(p.getX(i), p.getZ(i)) > 0.8);
  assert.ok(fir.reach / fir.height < spruce.reach / spruce.height);
  const light = (kind) => {
    const c = kindGeometry(kind).attributes.color;
    return c.array.reduce((sum, v) => sum + v, 0) / c.count;
  };
  assert.ok(light('fir') < 0.6 * light('spruce'));
});

test('the mangrove of the land stands on one trunk, taller than the one on stilts; a nipa palm has none', () => {
  assert.ok(KINDS.mangroveTall.height > 1.5 * KINDS.mangrove.height);
  const p = kindGeometry('mangroveTall').attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) < 3) assert.ok(Math.hypot(p.getX(i), p.getZ(i)) < 0.9);
  assert.ok(KINDS.nipa.height < KINDS.mangrove.height && KINDS.nipa.reach > 0.6 * KINDS.nipa.height);
});

test('a baobab is all trunk; a longleaf pine and a gum are bare for half their height', () => {
  assert.ok(KINDS.baobab.trunk > 1.5 * KINDS.giant.trunk);
  for (const kind of ['longleaf', 'eucalyptus']) {
    const p = kindGeometry(kind).attributes.position;
    for (let i = 0; i < p.count; i++) if (p.getY(i) < KINDS[kind].height / 2) assert.ok(Math.hypot(p.getX(i), p.getZ(i)) < 1, kind);
  }
});

/** The lowest point of each separate part of a shape. Parts that touch are one. */
function parts(g) {
  const p = g.attributes.position;
  const at = (i) => new THREE.Vector3().fromBufferAttribute(p, i);
  const to = Array.from({ length: p.count }, (_, i) => i);
  const root = (i) => (to[i] === i ? i : (to[i] = root(to[i])));
  const faces = Array.from({ length: g.index.count / 3 }, (_, f) => [0, 1, 2].map((k) => g.index.getX(f * 3 + k)));
  for (const [a, b, c] of faces) {
    to[root(a)] = root(b);
    to[root(b)] = root(c);
  }
  // Two parts touch where an edge of one goes through a face of the other, or ends on it
  const ray = new THREE.Ray();
  const [hit, near] = [new THREE.Vector3(), new THREE.Vector3()];
  for (const face of faces) {
    const tri = new THREE.Triangle(...face.map(at));
    for (const other of faces) {
      for (let k = 0; k < 3; k++) {
        const [i, j] = [other[k], other[(k + 1) % 3]];
        if (root(i) === root(face[0])) continue;
        const [from, end] = [at(i), at(j)];
        const long = from.distanceTo(end);
        ray.set(from, end.sub(from).normalize());
        const through = ray.intersectTriangle(tri.a, tri.b, tri.c, false, hit) && hit.distanceTo(from) <= long;
        if (through || tri.closestPointToPoint(from, near).distanceTo(from) < 0.02) to[root(i)] = root(face[0]);
      }
    }
  }
  const low = new Map();
  for (let i = 0; i < p.count; i++) low.set(root(i), Math.min(low.get(root(i)) ?? Infinity, p.getY(i)));
  return [...low.values()];
}

test('no part of a tree floats: each touches another, back to the trunk', () => {
  for (const kind of Object.keys(KINDS).filter((k) => KINDS[k].tall)) {
    assert.equal(parts(kindGeometry(kind)).length, 1, kind);
    // In a clump, back to one of the trunks, which go below the ground
    const clump = clumpGeometry(kind);
    if (clump) assert.deepEqual(parts(clump).filter((low) => low > -1), [], `${kind} clump`);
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
  const dense = new Set(LOOKS.filter((l) => l?.dense).flatMap((l) => [...l.trees, ...Object.values(l.tide ?? {}).flat()].map(([kind]) => kind)));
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
    for (const [kind] of [...look.trees, ...(look.treesAmericas ?? []), ...Object.values(look.tide ?? {}).flat(), ...look.plants]) assert.ok(KINDS[kind], kind);
  }
});

test('every corner says whether it is a tree\'s, single or in a clump, or a low plant\'s', () => {
  for (const [kind, { tall }] of Object.entries(KINDS)) {
    for (const g of [kindGeometry(kind), clumpGeometry(kind)].filter(Boolean)) {
      assert.equal(g.attributes.aTall.count, g.attributes.position.count);
      assert.ok(g.attributes.aTall.array.every((v) => v === (tall ? 1 : 0)), kind);
    }
  }
});

test("a tree's trunk is as thick as its shape's at the explorer's knees", () => {
  for (const [kind, { trunk, tall }] of Object.entries(KINDS)) {
    if (!tall) {
      assert.equal(trunk, undefined, kind);
      continue;
    }
    const p = kindGeometry(kind).attributes.position;
    const out = Math.max(...Array.from({ length: p.count }, (_, i) => (p.getY(i) <= 1 ? Math.hypot(p.getX(i), p.getZ(i)) : 0)));
    // The cypress is leaves nearly to the ground
    if (kind === 'cypress') assert.ok(trunk > out && trunk < KINDS.cypress.reach);
    else assert.ok(trunk <= out && trunk > out * 0.8, `${kind}: ${trunk} of ${out}`);
  }
});

// ---------- The window before the explorer ----------
const ME = { x: 100, y: 21.65, z: -40 }; // the explorer's middle, on ground at 20
const FAR = { x: 100, y: 26, z: -10 }; // a camera 30 units off, a little above
const TALL = Object.keys(KINDS).filter((kind) => KINDS[kind].tall);
const between = (t, dx = 0) => ({ x: ME.x + dx, y: FAR.y + (ME.y - FAR.y) * t, z: FAR.z + (ME.z - FAR.z) * t });

test('the line from the camera to the explorer is clear, and what stands beside it is whole', () => {
  for (const t of [0.05, 0.3, 0.6, 0.9, 0.97]) {
    assert.equal(windowShare(between(t), FAR, ME), 1, `${t}`);
    const half = t > 0.7 ? 0.65 : 2.9;
    assert.equal(windowShare(between(t, half * t), FAR, ME), 1, `${t}, at the edge`);
  }
    assert.equal(windowShare(between(0.9, 5.5), FAR, ME), 0);
  assert.equal(windowShare(between(0.5, 2.5), FAR, ME), 0);
});

test('a tree one stands at is whole: beside, a little before them too, behind and above', () => {
  for (const [dx, dy, dz] of [[1.2, 0, 0.6], [-1.2, 0, 0.6], [1.2, -1.6, -0.5], [0, 0, -1], [0, 0, -6], [0, 12, 0], [0, 12, -5], [5.6, 0, 1]]) {
    assert.equal(windowShare({ x: ME.x + dx, y: ME.y + dy, z: ME.z + dz }, FAR, ME), 0, `${dx},${dy},${dz}`);
  }
});

test('a rider and their mount are seen too', () => {
  const middle = { ...ME, y: 22.5 };
  for (const [dx, y] of [[0, 25], [4, 21.5], [-4, 21.5], [0, 20.2]]) { // their head, the ends of a car, its wheels
    for (const ahead of [1, 2, 4]) {
      const spot = { x: ME.x + dx, y, z: ME.z };
      const t = 1 - ahead / 30;
      const p = { x: FAR.x + (spot.x - FAR.x) * t, y: FAR.y + (spot.y - FAR.y) * t, z: FAR.z + (spot.z - FAR.z) * t };
      assert.ok(windowShare(p, FAR, middle, true) > 0.95, `${dx},${y}, ${ahead} ahead`);
    }
  }
});

test('leaves that the camera stands in are clear', () => {
  assert.equal(windowShare({ ...FAR, z: FAR.z + 1 }, FAR, ME), 1);
  assert.equal(windowShare({ ...FAR, z: FAR.z + 6 }, FAR, ME), 0);
});

test('the window has a soft edge, and moves without a jump', () => {
  for (let dx = 0; dx < 6; dx += 0.02) {
    const step = Math.abs(windowShare(between(0.8, dx + 0.02), FAR, ME) - windowShare(between(0.8, dx), FAR, ME));
    assert.ok(step < 0.05, `${dx}`);
  }
});

test('the camera sees all or nearly all of the explorer past every tree, whatever its kind, size and place', () => {
  const ray = new THREE.Raycaster();
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const middle = new THREE.Vector3(0, 1.65, 0);
  const body = [[0.3, 0], [1.6, 0.5], [1.6, -0.5], [3.3, 0]].map(([y, z]) => new THREE.Vector3(0, y, z)); // 3.3 tall as drawn
  const hidden = [];
  for (const kind of TALL) {
    const mesh = new THREE.Mesh(kindGeometry(kind), material);
    for (const scale of [0.75, 1.5]) {
      mesh.scale.setScalar(scale);
      for (const pitch of [-0.1, 0.09, 0.35, 0.7, 1.25]) {
        for (const dist of [8, 18, 60]) {
          const eye = new THREE.Vector3(Math.cos(pitch) * dist, Math.max(2.5, 4.2 + Math.sin(pitch) * dist), 0);
          for (let x = -8; x <= eye.x + 10; x += 1.5) {
            for (let z = -10; z <= 10; z += 1.25) {
              if (Math.hypot(x, z) < KINDS[kind].trunk * scale + 0.6) continue; // one cannot stand in a trunk
              mesh.position.set(x, 0, z);
              mesh.updateMatrixWorld();
              const blocked = body.filter((part) => {
                ray.set(eye, part.clone().sub(eye).normalize());
                ray.far = eye.distanceTo(part) - 0.6; // leaves may touch them
                return ray.intersectObject(mesh).some((hit) => windowShare(hit.point, eye, middle) < 0.99);
              });
              if (blocked.length > 1) hidden.push(`${kind} x${scale} at ${x},${z}, pitch ${pitch}, ${dist} off`);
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

test('the shader opens the window as windowShare does, for trees only, and only when it is on', () => {
  const { uniforms, fragmentShader, vertexShader } = compiled(treeMaterial(), 'standard');
  assert.ok(fragmentShader.includes(WINDOW_GLSL));
  // Each corner's place in the world, once it has its size
  const steps = ['mat4 treeAt = modelMatrix * instanceMatrix;', 'transformed *= treeFade(', '#include <project_vertex>', 'vTreeAt = (treeAt * vec4(transformed, 1.0)).xyz;', 'vTall = aTall;'];
  steps.map((line) => vertexShader.indexOf(line)).reduce((was, at, i) => (assert.ok(at > was, steps[i]), at), 0);
  for (const eye of [FAR, { x: 120, y: 45, z: -30 }]) {
   for (const riding of [false, true]) {
    aimTrees({ on: true, eye, me: ME, riding });
    const given = { uWindowRiding: uniforms.uWindowRiding.value, uWindowEye: uniforms.uWindowEye.value.toArray(), uWindowMe: uniforms.uWindowMe.value.toArray() };
    const gl = vectorFunctions(WINDOW_GLSL, ['windowShare'], given);
    for (let i = 0; i < 400; i++) {
      const p = { x: 92 + (i % 10) * 2.7, y: 19 + (i % 7) * 3, z: -44 + Math.floor(i / 10) };
      assert.ok(Math.abs(gl.windowShare([p.x, p.y, p.z]) - windowShare(p, eye, ME, riding)) < 1e-6, `${i}`);
    }
   }
  }
  assert.match(fragmentShader, /if \(uWindowOn > 0\.5 && vTall > 0\.5 && windowShare\(vTreeAt\) > /);
  assert.equal(uniforms.uWindowOn.value, 1);
  openWindow(false);
  assert.equal(uniforms.uWindowOn.value, 0);
  aimTrees({ on: false, eye: FAR, me: ME });
  assert.equal(uniforms.uWindowOn.value, 0);
});

test('a tree seen through keeps its whole shadow', () => {
  const { fragmentShader } = compiled(treeDepthMaterial(), 'depth');
  assert.equal(fragmentShader, THREE.ShaderLib.depth.fragmentShader);
  assert.equal(treeDepthMaterial(), treeDepthMaterial());
  assert.equal(treeDepthMaterial().depthPacking, THREE.RGBADepthPacking);
});

test("the ring's trees grow over the last 30 % of their distance, their shadows alike; the scatter's stand", () => {
  assert.equal(fadeShare(400, 279.9), 1);
  assert.ok(Math.abs(fadeShare(400, 340) - 0.5) < 1e-9);
  assert.equal(fadeShare(400, 400), 0);
  const { uniforms } = compiled(treeMaterial(), 'standard');
  aimTrees({ on: true, eye: FAR, me: ME });
  for (const grown of [1, 0.4]) {
    growRing(grown);
    for (const d of [0, 50, 86, 103, 119, 130]) {
      for (const aFade of [0, 120]) {
        const gl = vectorFunctions(FADE_GLSL, ['treeFade'], { aFade, uGrown: uniforms.uGrown.value, uWindowMe: uniforms.uWindowMe.value.toArray() });
        const want = aFade ? grown * fadeShare(aFade, d) : 1;
        // Seen from the air, a tree straight below is as far off as one across level ground
        for (const [x, y, z] of [[d, 0, 0], [0, -d, 0], [d * 0.6, -d * 0.8, 0]]) {
          assert.ok(Math.abs(gl.treeFade([ME.x + x, ME.y + y, ME.z + z]) - want) < 1e-6, `${aFade} at ${d}`);
        }
      }
    }
  }
  for (const shader of [compiled(treeMaterial(), 'standard'), compiled(treeDepthMaterial(), 'depth')]) {
    const [begun, grown, drawn] = ['#include <begin_vertex>', 'transformed *= treeFade(treeAt[3].xyz);', '#include <project_vertex>'].map((t) => shader.vertexShader.indexOf(t));
    assert.ok(begun > 0 && grown > begun && drawn > grown);
    assert.equal(shader.uniforms.uGrown, uniforms.uGrown);
  }
});
