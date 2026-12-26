// The flag at each geographic pole of the Earth world. Built from three.js primitives (the sign's
// lettering is drawn on a canvas); no assets. Both are planted in the ice; but while the ice on the
// sea is not known (seaIce.js), the north one stands on a floating buoy.
import * as THREE from 'three';
import { POLE_TILE } from './earthFrame.js';

const TILE_SPAN = 4800; // world units; the Earth tiles' worldSpan
const POLE_HEIGHT = 18;
const SIGN_TEXT = { n: 'North Pole · 90°N', s: 'South Pole · 90°S' };

/**
 * Where the pole is in the home tile's coordinates, when the home is a polar tile: the pole is
 * the middle of tile (POLE_TILE, POLE_TILE), whole tiles from any other. null on Mercator and on
 * any world that is not Earth. `onWater`: the sea's surface is there, not ground: the North Pole,
 * unless there is `ice` on it.
 */
export function poleMarkerPlacement(meta, { ice = false } = {}) {
  const e = meta?.earth;
  if (!e?.polar) return null;
  const span = meta.worldSpan || TILE_SPAN;
  return { x: (POLE_TILE - e.pi) * span, z: (POLE_TILE - e.pj) * span, onWater: e.polar === 'n' && !ice };
}

function signTexture(text) {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const g = c.getContext('2d');
  g.fillStyle = '#f4efe2';
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#22303c';
  g.lineWidth = 6;
  g.strokeRect(3, 3, c.width - 6, c.height - 6);
  g.fillStyle = '#22303c';
  g.font = 'bold 44px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, c.width / 2, c.height / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * @param {'n'|'s'} pole
 * @param {{onIce?: boolean}} [opts]  onIce: the north one stands on ice, not on its buoy
 */
export function createPoleMarker(pole, { onIce = false } = {}) {
  if (pole !== 'n' && pole !== 's') throw new Error(`pole must be 'n' or 's', not ${pole}`);
  const north = pole === 'n';
  const afloat = north && !onIce;
  const group = new THREE.Group();
  group.name = `pole-marker-${pole}`;
  group.userData.sign = SIGN_TEXT[pole];
  const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, ...extra });

  // The part that bobs on the sea: pole, flag, sign and buoy move together
  const body = new THREE.Group();
  body.name = 'body';
  group.add(body);
  const base = afloat ? 1.2 : 0; // the buoy's deck
  if (afloat) {
    const buoy = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.2, 2.4, 16), mat(0xd9482b));
    buoy.name = 'buoy';
    buoy.position.y = 0.4;
    body.add(buoy);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(2.62, 2.62, 0.5, 16), mat(0xf4efe2));
    band.position.y = 0.6;
    body.add(band);
  }

  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, POLE_HEIGHT, 8), mat(0xe8e4d8, { metalness: 0.2 }));
  post.name = 'pole';
  post.position.y = base + POLE_HEIGHT / 2;
  body.add(post);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), mat(0xe9c46a));
  knob.position.y = base + POLE_HEIGHT + 0.2;
  body.add(knob);

  const flag = new THREE.Mesh(
    new THREE.PlaneGeometry(6.4, 3.8),
    new THREE.MeshStandardMaterial({ color: north ? 0xd9482b : 0x2a6fb0, roughness: 0.8, side: THREE.DoubleSide }),
  );
  flag.name = 'flag';
  flag.position.set(3.4, base + POLE_HEIGHT - 2.2, 0);
  body.add(flag);

  // Lettered on both faces (a double-sided plane would read backwards from behind)
  const tex = signTexture(SIGN_TEXT[pole]);
  const signMat = tex ? new THREE.MeshBasicMaterial({ map: tex }) : new THREE.MeshBasicMaterial({ color: 0xf4efe2 });
  const sign = new THREE.Group();
  sign.name = 'sign';
  for (const back of [false, true]) {
    const face = new THREE.Mesh(new THREE.PlaneGeometry(6.6, 1.24), signMat);
    face.position.z = back ? -0.06 : 0.06;
    if (back) face.rotation.y = Math.PI;
    sign.add(face);
  }
  const board = new THREE.Mesh(new THREE.BoxGeometry(6.7, 1.3, 0.1), mat(0x22303c));
  sign.add(board);
  sign.position.set(0, base + 5.2, 0);
  body.add(sign);

  /** Sway the flag and, on the sea, bob: `t` seconds. Sets the group's own y from `baseY`. */
  group.userData.update = (t, baseY) => {
    flag.rotation.y = Math.sin(t * 1.7) * 0.18;
    flag.rotation.z = Math.sin(t * 2.3 + 1) * 0.04;
    group.position.y = baseY;
    if (afloat) {
      body.position.y = Math.sin(t * 0.9) * 0.22;
      body.rotation.z = Math.sin(t * 0.7) * 0.03;
      body.rotation.x = Math.sin(t * 0.8 + 2) * 0.03;
    }
  };
  return group;
}

/** Free a marker's GPU resources: every geometry, material and the sign's texture. */
export function disposePoleMarker(group) {
  const seen = new Set();
  const free = (o) => {
    if (o && !seen.has(o)) {
      seen.add(o);
      o.dispose();
    }
  };
  group.traverse((o) => {
    free(o.geometry);
    for (const m of [].concat(o.material || [])) {
      free(m.map);
      free(m);
    }
  });
}
