import * as THREE from 'three';
import { BEACON_BRIGHT as BRIGHT, beaconStrength as strengthAt } from './round.js';

// World units, of about 100 m of ground each: seen over the hills from 30 km away
const HEIGHT = 600;
const WIDTH = 6;


/**
 * The column of light over the chest. `group` is what is placed on the Earth, which sets its `visible`
 * every frame; so `show(on)` switches the column inside it.
 */
export function createBeacon() {
  const column = new THREE.Mesh(
    new THREE.CylinderGeometry(WIDTH / 2, WIDTH / 2, HEIGHT, 24, 1, true),
    new THREE.MeshBasicMaterial({
      color: '#ff8a1c', // deep, as the sky behind is added to it
      blending: THREE.AdditiveBlending,
      transparent: true,
      opacity: BRIGHT,
      depthWrite: false,
      fog: false, // it shows through the haze
    })
  );
  column.position.y = HEIGHT / 2; // it stands on the group's origin
  column.renderOrder = 4; // over the rivers and the sea, which would cover its foot
  column.visible = false;
  const group = new THREE.Group();
  group.add(column);
  return {
    group,
    show(on) {
      column.visible = on;
    },
    /** Dim for a player standing in the light, `metres` from the chest; null for full strength. */
    seenFrom(metres) {
      column.material.opacity = metres === null ? BRIGHT : strengthAt(metres);
    },
  };
}
