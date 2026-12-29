// The Earth with nothing of the explorer on it: a camera circles a point, and the arrow keys move the point.
import * as THREE from 'three';
import { createEarth } from './earth/index.js';

const HOME_TILE = 'earth_x41_y28'; // the tile that holds 46.5° N, 8.0° E: the Swiss Alps
const RADIUS = 600; // how far out the camera circles, in world units (a tile is 4800 across)
const HEIGHT = 250; // how far above the ground: peaks stand up to 143, and this low the sky stays in view
const TURN = 0.05; // radians a second: a full circle in about two minutes
const PAN = 300; // units a second that an arrow key moves the middle

const box = document.getElementById('box');
const say = (text) => (document.getElementById('message').textContent = text);
const camera = new THREE.PerspectiveCamera(56, 1, 5, 20000); // near 5: nothing comes close to this camera
const middle = { x: 0, z: 0 };
let latLon = null; // where the middle is on the globe, to find it again on another map
let earth;
try {
  const onMapSwitch = () => (Object.assign(middle, earth.positionAt(latLon.lat, latLon.lon)), earth.setFocus(middle.x, middle.z), 0); // near a pole; 0: not turned, so the heading jumps
  earth = createEarth({ canvas: document.getElementById('scene'), camera, host: { say, onMapSwitch, onBusy: (busy) => say(busy ? 'Loading…' : 'Arrow keys move the view') } });
} catch (err) {
  say(err.message);
  throw err;
}

new ResizeObserver(() => {
  earth.resize(box.clientWidth, box.clientHeight, Math.min(window.devicePixelRatio, 2));
  camera.aspect = box.clientWidth / box.clientHeight;
  camera.updateProjectionMatrix();
}).observe(box);
const keys = new Set();
window.addEventListener('keydown', (e) => keys.add(e.key));
window.addEventListener('keyup', (e) => keys.delete(e.key));
window.addEventListener('blur', () => keys.clear()); // a key let go elsewhere sends no keyup
const ground = (x, z) => Math.max(earth.ground.height(x, z), 0); // the sea's surface, not its bed
const pressed = (plus, minus) => (keys.has(plus) ? 1 : 0) - (keys.has(minus) ? 1 : 0);
const clock = new THREE.Clock();
let [angle, eye] = [0, null]; // eye: the camera's height, eased so that it does not jump over ridges
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  earth.setFocus(middle.x, middle.z);
  earth.frame(dt, clock.elapsedTime);
  angle += TURN * dt;
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  const [ahead, right] = [pressed('ArrowUp', 'ArrowDown') * PAN * dt, pressed('ArrowRight', 'ArrowLeft') * PAN * dt];
  const bounds = earth.ground.bounds();
  middle.x = THREE.MathUtils.clamp(middle.x - sin * ahead + cos * right, bounds.minX, bounds.maxX);
  middle.z = THREE.MathUtils.clamp(middle.z - cos * ahead - sin * right, bounds.minZ, bounds.maxZ);
  const [x, z] = [middle.x + sin * RADIUS, middle.z + cos * RADIUS];
  const above = ground(x, z) + HEIGHT;
  eye = eye === null ? above : eye + (above - eye) * Math.min(dt, 1);
  camera.position.set(x, eye, z);
  camera.lookAt(middle.x, ground(middle.x, middle.z), middle.z);
  earth.setFocus(middle.x, middle.z);
  earth.afterMove(dt, clock.elapsedTime);
  latLon = earth.latLonAt(middle.x, middle.z);
  earth.render();
}
earth.load(HOME_TILE).then(animate, () => {}); // a failure has been said
