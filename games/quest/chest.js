import * as THREE from 'three';

// World units: the explorer stands about two tall
const WIDTH = 2.2;
const DEPTH = 1.4;
const BODY = 1.0;

const gold = () => new THREE.MeshStandardMaterial({ color: '#ffc531', metalness: 0.85, roughness: 0.25, emissive: '#7a4a00', emissiveIntensity: 0.55 });
const wood = () => new THREE.MeshStandardMaterial({ color: '#6b3a1c', roughness: 0.8 });

/** A box with its foot on y = 0 of what it is added to, unless moved. */
function box(w, h, d, material, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.position.set(x, y + h / 2, z);
  return mesh;
}

/**
 * The chest of gold: open, heaped with coins, banded and cornered in gold. On water it rides in a tube.
 * `group` is what is placed on the Earth, which sets its `visible` every frame; so `show(on)` switches
 * what is inside it, and `float(on)` puts the tube under the chest and lifts it.
 */
export function createChest() {
  const chest = new THREE.Group();
  chest.add(box(WIDTH, BODY, DEPTH, wood()));
  // Bands round the body and its rim, a lock at the front
  for (const x of [-WIDTH * 0.32, WIDTH * 0.32]) chest.add(box(0.2, BODY + 0.04, DEPTH + 0.08, gold(), x));
  chest.add(box(WIDTH + 0.08, 0.14, DEPTH + 0.08, gold(), 0, BODY - 0.1));
  chest.add(box(WIDTH + 0.08, 0.12, DEPTH + 0.08, gold()));
  chest.add(box(0.34, 0.4, 0.12, gold(), 0, BODY - 0.5, DEPTH / 2 + 0.05));

  // The coins: a heap over the rim, and a few that fell out
  const heap = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), gold());
  heap.scale.set(WIDTH * 0.44, 0.42, DEPTH * 0.42);
  heap.position.y = BODY;
  chest.add(heap);
  const coin = new THREE.CylinderGeometry(0.16, 0.16, 0.05, 14);
  const spilled = [[1.5, 0.9, 0.3], [1.75, 0.35, 1.1], [-1.45, 1.0, 2.0], [0.6, 1.25, 0.7], [-0.5, 1.4, 2.6], [1.2, -0.95, 1.9]];
  for (const [x, z, turn] of spilled) {
    const c = new THREE.Mesh(coin, gold());
    c.position.set(x, 0.03, z);
    c.rotation.y = turn;
    chest.add(c);
  }

  // The lid: half a barrel, thrown back on its hinge at the rear
  const lid = new THREE.Group();
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(DEPTH / 2, DEPTH / 2, WIDTH, 20, 1, false, 0, Math.PI), wood());
  barrel.rotation.z = Math.PI / 2;
  barrel.position.z = DEPTH / 2; // its flat side down, its rear edge on the hinge
  lid.add(barrel);
  for (const x of [-WIDTH * 0.32, WIDTH * 0.32]) {
    const band = new THREE.Mesh(new THREE.CylinderGeometry(DEPTH / 2 + 0.04, DEPTH / 2 + 0.04, 0.2, 20, 1, false, 0, Math.PI), gold());
    band.rotation.z = Math.PI / 2;
    band.position.set(x, 0, DEPTH / 2);
    lid.add(band);
  }
  lid.position.set(0, BODY, -DEPTH / 2);
  lid.rotation.x = -1.9; // open, leaning back
  chest.add(lid);

  // The tube it rides in on water
  const tube = new THREE.Mesh(new THREE.TorusGeometry(1.75, 0.55, 14, 32), new THREE.MeshStandardMaterial({ color: '#e5352b', roughness: 0.45 }));
  tube.rotation.x = Math.PI / 2;
  tube.position.y = 0.3;
  tube.visible = false;
  const stripes = new THREE.Group();
  for (let n = 0; n < 4; n += 1) {
    const stripe = new THREE.Mesh(new THREE.TorusGeometry(1.75, 0.57, 14, 6, Math.PI / 8), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.45 }));
    stripe.rotation.z = (n * Math.PI) / 2;
    stripes.add(stripe);
  }
  tube.add(stripes);

  const inside = new THREE.Group();
  inside.add(chest, tube);
  inside.visible = false;
  const group = new THREE.Group();
  group.add(inside);
  return {
    group,
    show(on) {
      inside.visible = on;
    },
    /** On water: in the tube, and up out of the wet. */
    float(on) {
      tube.visible = on;
      chest.position.y = on ? 0.45 : 0;
    },
  };
}
