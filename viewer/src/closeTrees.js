// The ring of trees and plants round the explorer, which makes a forest close in: the ordinary scatter
// (props.js) stands about 30 units apart. What grows where is closeTreeCells.js's; this keeps the cells in
// reach and draws them, one mesh a kind.
import * as THREE from 'three';
import { CELL, cellItems, cellRandom, PLANT_RING, RING, ringShare } from './closeTreeCells.js';
import { tintOf } from './props.js';
import { growRing, KINDS, kindGeometry, treeDepthMaterial, treeMaterial } from './treeKinds.js';

const ROOM = 6000; // instances a kind, at first
// What a frame may spend on new cells: more in a slow one, or a rider outruns the ring
const MAKE_MS = 1.5;
const MAKE_MOST_MS = 4;
const MAKE_PART = 0.06;
const FILL_EVERY_MS = 100; // while cells are being made. A frame that fills the buffers makes none
const GROW_MS = 500; // from nothing to whole, or back
const LONGEST_MS = 50; // a frame counts as no longer than this, so that a pause makes no jump
const TREE_SINK = 0.3; // units into the ground, as in props.js
const PLANT_SINK = 0.08;

// The least distance between two cells di and dj apart: the explorer may stand anywhere in the one
const apart = (di, dj) => CELL * Math.hypot(Math.max(0, Math.abs(di) - 1), Math.max(0, Math.abs(dj) - 1));

/** The cells in reach, as steps from the explorer's, nearest first. */
const REACH = (() => {
  const n = Math.ceil(RING / CELL) + 1;
  const steps = [];
  for (let di = -n; di <= n; di++) for (let dj = -n; dj <= n; dj++) if (apart(di, dj) < RING) steps.push([di, dj]);
  return steps.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
})();

/** A kind's shape for the ring, to put aFade on: the corners are the shared shape's. */
function shapeOf(kind) {
  const shared = kindGeometry(kind);
  const geometry = new THREE.BufferGeometry();
  geometry.setIndex(shared.index);
  for (const [name, attribute] of Object.entries(shared.attributes)) geometry.setAttribute(name, attribute);
  return geometry;
}

const keyOf = (ci, cj) => ci * 2 ** 26 + cj;

/**
 * @param {THREE.Scene} scene
 * @param {(x: number, z: number) => object | null} ground  as for cellItems()
 * @param {() => number} [now]  the clock, in ms
 * @param {number} [room]  instances a kind at first
 */
export function createCloseTrees(scene, ground, now = () => performance.now(), room = ROOM) {
  const group = new THREE.Group();
  group.visible = false;
  scene.add(group);
  const meshes = new Map(); // by kind
  const cells = new Map(); // key -> { ci, cj, made, items }
  let turn = 0; // cells made in an earlier turn are out of date
  let [ci, cj] = [NaN, NaN]; // the explorer's cell
  let next = 0; // the first of REACH that may need making
  let resting = false;
  let grown = 0; // the share of its size the whole ring has
  let last = null; // when update was called before
  let drawnScale = NaN;
  let stale = false; // the buffers are behind the cells
  let filledAt = -Infinity;

  function meshOf(kind) {
    let mesh = meshes.get(kind);
    if (!mesh) {
      mesh = new THREE.InstancedMesh(shapeOf(kind), treeMaterial(), 0);
      mesh.name = kind;
      mesh.customDepthMaterial = treeDepthMaterial();
      mesh.castShadow = KINDS[kind].tall;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      setRoom(mesh, room);
      meshes.set(kind, mesh);
      group.add(mesh);
    }
    return mesh;
  }

  function setRoom(mesh, size) {
    const buffer = (width, old) => {
      const array = new Float32Array(size * width);
      if (old) array.set(old.array);
      return new THREE.InstancedBufferAttribute(array, width).setUsage(THREE.DynamicDrawUsage);
    };
    const { instanceMatrix, instanceColor, geometry } = mesh;
    const grows = Boolean(instanceColor);
    if (grows) {
      // Free the graphics card's copies. The old shape must let go of the shared corners first, or
      // theirs would go too
      mesh.dispose();
      mesh.geometry = shapeOf(mesh.name);
      geometry.setIndex(null);
      for (const name of Object.keys(geometry.attributes)) if (name !== 'aFade') geometry.deleteAttribute(name);
      geometry.dispose();
    }
    mesh.instanceMatrix = buffer(16, grows && instanceMatrix);
    mesh.instanceColor = buffer(3, instanceColor);
    mesh.geometry.setAttribute('aFade', buffer(1, geometry.attributes.aFade));
  }

  function makeCell(i, j) {
    const items = cellItems(i, j, ground);
    const rand = cellRandom(i, j, 1);
    for (const p of items) p.tint = tintOf(p.kind, p, rand).toArray();
    return { ci: i, cj: j, made: turn, items };
  }

  /** Makes the cells that are missing or out of date, nearest first, while there is time. */
  function makeCells(t0, ms) {
    for (; next < REACH.length && now() - t0 < ms; next++) {
      const i = ci + REACH[next][0];
      const j = cj + REACH[next][1];
      const key = keyOf(i, j);
      if (cells.get(key)?.made === turn) continue;
      cells.set(key, makeCell(i, j));
      stale = true;
    }
  }

  /** Writes every instance again, from the cells. */
  function fill(vScale) {
    for (const mesh of meshes.values()) mesh.count = 0;
    // In the order of REACH, so that the same cells give the same buffers; and near trees hide far ones
    for (const [di, dj] of REACH) {
      const cell = cells.get(keyOf(ci + di, cj + dj));
      if (!cell) continue;
      const plants = apart(di, dj) < PLANT_RING;
      for (const p of cell.items) {
        if (!plants && p.fadeAt <= PLANT_RING) continue;
        // Wholly faded, wherever in their cell the explorer stands
        const dx = Math.max(0, Math.abs(p.x - (ci + 0.5) * CELL) - CELL / 2);
        const dz = Math.max(0, Math.abs(p.z - (cj + 0.5) * CELL) - CELL / 2);
        if (dx * dx + dz * dz >= p.fadeAt * p.fadeAt) continue;
        const mesh = meshOf(p.kind);
        const i = mesh.count++;
        if (i >= mesh.instanceMatrix.count) setRoom(mesh, mesh.instanceMatrix.count * 2);
        const m = mesh.instanceMatrix.array;
        const o = i * 16;
        const c = Math.cos(p.rotY) * p.scale;
        const s = Math.sin(p.rotY) * p.scale;
        m[o] = c;
        m[o + 2] = -s;
        m[o + 5] = p.scale;
        m[o + 8] = s;
        m[o + 10] = c;
        m[o + 12] = p.x;
        m[o + 13] = p.y * vScale - (KINDS[p.kind].tall ? TREE_SINK : PLANT_SINK);
        m[o + 14] = p.z;
        m[o + 15] = 1;
        mesh.instanceColor.array.set(p.tint, i * 3);
        mesh.geometry.attributes.aFade.array[i] = p.fadeAt;
      }
    }
    for (const mesh of meshes.values()) {
      mesh.visible = mesh.count > 0;
      for (const buffer of [mesh.instanceMatrix, mesh.instanceColor, mesh.geometry.attributes.aFade]) {
        buffer.clearUpdateRanges();
        buffer.addUpdateRange(0, mesh.count * buffer.itemSize);
        buffer.needsUpdate = true;
      }
    }
    drawnScale = vScale;
    stale = false;
  }

  return {
    group,

    /** Call before each frame. (x, z) is the explorer's place and `height` how far above the ground. The ring
     *  grows and shrinks with it, but goes at once in the isometric view and the topographic style. */
    update({ x, z, vScale, isometric, topographic, height }) {
      const t0 = now();
      const frame = t0 - (last ?? t0);
      const step = Math.min(frame, LONGEST_MS) / GROW_MS;
      last = t0;
      const wanted = ringShare({ isometric, topographic, height });
      if (isometric || topographic) grown = 0;
      else grown += THREE.MathUtils.clamp(wanted - grown, -step, step);
      growRing(grown);
      group.visible = grown > 0 || wanted > 0;
      if (!group.visible) return;

      const i = Math.floor(x / CELL);
      const j = Math.floor(z / CELL);
      if (i !== ci || j !== cj) {
        [ci, cj] = [i, j];
        next = 0;
        for (const [key, cell] of cells) if (apart(cell.ci - i, cell.cj - j) >= RING) cells.delete(key);
        stale = true;
      }
      if (vScale !== drawnScale || (stale && !resting && (next >= REACH.length || t0 - filledAt >= FILL_EVERY_MS))) {
        fill(vScale);
        filledAt = t0;
      } else if (!resting) makeCells(t0, THREE.MathUtils.clamp(frame * MAKE_PART, MAKE_MS, MAKE_MOST_MS));
      resting = false;
    },

    /** Adds to `out`, as { x, z, r }, the trunks within `reach` of (x, z) that go up past the height y. */
    trunksNear(x, z, reach, y, vScale, out) {
      if (!group.visible) return;
      for (let i = Math.floor((x - reach) / CELL); i <= Math.floor((x + reach) / CELL); i++) {
        for (let j = Math.floor((z - reach) / CELL); j <= Math.floor((z + reach) / CELL); j++) {
          for (const p of cells.get(keyOf(i, j))?.items ?? []) {
            const { trunk, height, tall } = KINDS[p.kind];
            if (tall && p.y * vScale + height * p.scale > y) out.push({ x: p.x, z: p.z, r: trunk * p.scale });
          }
        }
      }
    },

    /** The ground may have moved a little: make every cell again, each drawn as it was until then. */
    refresh() {
      turn++;
      next = 0;
      resting = true; // this frame has the ground to pay for already
    },

    /** The ground is another: drop everything now. */
    clear() {
      cells.clear();
      next = 0;
      grown = 0;
      filledAt = -Infinity;
      for (const mesh of meshes.values()) mesh.count = 0;
    },
  };
}
