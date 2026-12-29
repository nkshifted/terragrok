// The Earth view of the landing page: the real planet, as a globe or a flat map, to click on.
// Earth is baked, not generated (experiments/earth_bake.py), so this does not touch the
// tectonic globe: it opens the explorer on the tile that holds the place picked.
import * as THREE from 'three';
import { EARTH_GRID, EARTH_PLACES, earthTileAt, formatLatLon, lonLatToMerc, mercToLonLat } from './earthGrid.js';
import { earthTileFor, polarLonLatToXZ } from './earthFrame.js';
import { startTileFor, switchManifestOf } from './mapSwitch.js';
import { explorerUrl, returnUrl } from './globeTrip.js';
import { worldsUrl } from './worldsUrl.js';
import { flatBox, pinchFlat, pinchGlobe, GLOBE_FAR, GLOBE_NEAR } from './mapZoom.js';
import { createFingers, onMouse } from './touchInput.js';
import { createCloseupPins, flatSpot, globeSpot } from './closeupPins.js';
import { deleteLocal, listLocal, mergeCloseupLists } from './localCloseups.js';
import { pages } from './pages.js';
import { hostedGame, isOff } from './kit/hosted.js';

const VIEW_KEY = 'terragrok.earthView';
const DEG = Math.PI / 180;

// ---- Polar caps (pure: the tests run these under node) ----

/** Latitude at the middle of each edge of a polar overview image (earth_bake.OVERVIEW_POLAR_EDGE_DEG). */
export const CAP_EDGE_LAT_DEG = 84;
const CAP_HALF = Math.hypot(...Object.values(polarLonLatToXZ('n', 0, CAP_EDGE_LAT_DEG))); // world units
/**
 * The cap images' scale on the unit sphere: stereographic r = cos(lat) / (1 + sin|lat|), so the
 * image edge is at this value. The shader maps a direction n to n.x / (1 + |n.y|) / CAP_K.
 */
export const CAP_K = Math.cos(CAP_EDGE_LAT_DEG * DEG) / (1 + Math.sin(CAP_EDGE_LAT_DEG * DEG));

/**
 * Where (lat, lon) falls on earth_overview_<pole>.jpg (written by earth_bake.write_polar_overview):
 * u to the right, v down the image's rows, both 0..1 across the square, the pole at (0.5, 0.5).
 */
export function capUV(pole, lat, lon) {
  const { x, z } = polarLonLatToXZ(pole, lon, lat);
  return { u: (x / CAP_HALF + 1) / 2, v: (z / CAP_HALF + 1) / 2 };
}

/** How far the globe can be tipped: all the way to either pole. */
export function tipLat(lat) {
  return Math.min(Math.max(lat, -90), 90);
}

/**
 * The tile a click on the globe opens. Poleward of 83 degrees it is a polar tile
 * ({id, kind: 'n' | 's', i, j}); else the Mercator tile ({id, gi, gj}) with kind 'merc'.
 */
export function pickTile(lat, lon) {
  const t = earthTileFor(lat, lon);
  if (t.kind !== 'merc') return t;
  const { u, v } = lonLatToMerc(lon, lat);
  return { ...earthTileAt(Math.min(u, 0.999999), Math.min(v, 0.999999)), kind: 'merc' };
}

// The map image is the Mercator square, so the sphere's shader finds each point's latitude and
// longitude and looks the colour up there. Longitude 0 faces +Z and east is +X. Poleward of 85
// degrees, where the square ends, it shows the cap images instead (capUV), blended in from 84.5 to
// 85.5 degrees so no seam shows.
const GLOBE_VERT = /* glsl */ `
  varying vec3 vLocal;
  varying vec3 vViewNormal;
  void main() {
    vLocal = position;
    vViewNormal = normalMatrix * normal;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const GLOBE_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  uniform sampler2D uCapN;
  uniform sampler2D uCapS;
  uniform vec2 uCapReady; // north, south: 1 once the image is in
  uniform float uCapK;    // capUV's scale: the image edge, cos(84) / (1 + sin(84))
  uniform float uGrid;
  uniform vec3 uHover;   // tile gi, gj and 0 none / 1 land / 2 open sea
  uniform vec4 uPin;     // unit direction of "you were here", w = 1 when shown
  uniform float uPinSize;
  varying vec3 vLocal;
  varying vec3 vViewNormal;
  const float PI = 3.141592653589793;
  const float MAX_LAT = 1.4844222297453324;  // 85.0511 degrees: where the Mercator square ends

  void main() {
    vec3 n = normalize(vLocal);
    float trueLat = asin(clamp(n.y, -1.0, 1.0));
    float lat = clamp(trueLat, -MAX_LAT, MAX_LAT);
    float uA = atan(n.x, n.z) / (2.0 * PI) + 0.5;
    float v = 0.5 - log(tan(PI / 4.0 + lat / 2.0)) / (2.0 * PI);
    // uA jumps from 1 to 0 at the 180th meridian, which would pick the blurriest copy of the
    // map along that line. The same longitude measured from the other side (uB) is smooth
    // there, so the rate of change is taken from whichever of the two is smaller.
    float uB = fract(uA + 0.5) - 0.5;
    float dudx = abs(dFdx(uA)) < abs(dFdx(uB)) ? dFdx(uA) : dFdx(uB);
    float dudy = abs(dFdy(uA)) < abs(dFdy(uB)) ? dFdy(uA) : dFdy(uB);
    vec3 col = textureGrad(uMap, vec2(uA, 1.0 - v), vec2(dudx, -dFdx(v)), vec2(dudy, -dFdy(v))).rgb;

    // The caps: stereographic from the pole, as capUV. Image rows run down the image and the
    // texture's v runs up it, so the texture's v is 1 - capUV's v.
    bool north = n.y > 0.0;
    vec2 cap = vec2(n.x, north ? n.z : -n.z) / ((1.0 + abs(n.y)) * uCapK);
    vec2 capTex = vec2(0.5 + 0.5 * cap.x, 0.5 - 0.5 * cap.y);
    // Sampled on every fragment, so the derivatives that pick the mip level stay defined
    vec3 capN = texture2D(uCapN, capTex).rgb;
    vec3 capS = texture2D(uCapS, capTex).rgb;
    float latDeg = abs(trueLat) / PI * 180.0;
    float wCap = smoothstep(84.5, 85.5, latDeg) * (north ? uCapReady.x : uCapReady.y);
    col = mix(col, north ? capN : capS, wCap);

    if (uHover.z > 0.5) {
      vec2 cell = vec2(uA, v) * uGrid;
      vec2 d = abs(floor(cell) - uHover.xy);
      if (d.x < 0.5 && d.y < 0.5) {
        vec2 f = fract(cell);
        vec2 w = fwidth(cell) * 1.5;
        float edge = 1.0 - min(min(smoothstep(0.0, w.x, f.x), smoothstep(0.0, w.x, 1.0 - f.x)),
                               min(smoothstep(0.0, w.y, f.y), smoothstep(0.0, w.y, 1.0 - f.y)));
        bool land = uHover.z < 1.5;
        vec3 tint = land ? vec3(1.0, 0.84, 0.42) : vec3(0.78, 0.86, 0.96);
        col = mix(col, tint, land ? 0.22 : 0.0);
        col = mix(col, tint, edge * (land ? 1.0 : 0.5));
      }
    }
    if (uPin.w > 0.5) {
      float ang = acos(clamp(dot(n, uPin.xyz), -1.0, 1.0));
      float aa = fwidth(ang);
      col = mix(col, vec3(1.0), 1.0 - smoothstep(uPinSize * 1.5 - aa, uPinSize * 1.5 + aa, ang));
      col = mix(col, vec3(1.0, 0.42, 0.29), 1.0 - smoothstep(uPinSize - aa, uPinSize + aa, ang));
    }
    // A little darker towards the limb, so it reads as a ball
    float facing = clamp(normalize(vViewNormal).z, 0.0, 1.0);
    col *= 0.55 + 0.45 * pow(facing, 0.6);
    gl_FragColor = vec4(col, 1.0);
  }
`;

function dirFromLatLon(lat, lon) {
  const c = Math.cos(lat * DEG);
  return new THREE.Vector3(c * Math.sin(lon * DEG), Math.sin(lat * DEG), c * Math.cos(lon * DEG));
}

/**
 * The draggable globe. `onHover(place | null)` and `onPick(place)` get {lat, lon, u, v, tile}. It
 * listens to the mouse; fingers come through pan, pinch and tap. `overPin(x, y)` and
 * `clickPin(x, y)` say whether a pin took the mouse there; `onFrame()` follows each drawing.
 */
function createGlobe(canvas, imageUrl, capUrls, { canOpen, onHover, onPick, overPin, clickPin, onFrame }) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  const view = { lat: 25, lon: 10, dist: 4.3 };

  const map = new THREE.TextureLoader().setCrossOrigin('anonymous').load(imageUrl, () => (dirty = true));
  map.colorSpace = THREE.NoColorSpace; // shown as the flat map shows it: no conversion either way
  map.wrapS = THREE.RepeatWrapping;
  map.anisotropy = renderer.capabilities.getMaxAnisotropy();
  // The polar caps. Until one is in (or if it is missing), its pole shows the Mercator map's edge.
  const capReady = new THREE.Vector2(0, 0);
  const loadCap = (url, slot) => {
    const tex = new THREE.TextureLoader().setCrossOrigin('anonymous').load(url, () => {
      capReady.setComponent(slot, 1);
      dirty = true;
    });
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return tex;
  };
  const uniforms = {
    uMap: { value: map },
    uCapN: { value: loadCap(capUrls.n, 0) },
    uCapS: { value: loadCap(capUrls.s, 1) },
    uCapReady: { value: capReady },
    uCapK: { value: CAP_K },
    uGrid: { value: EARTH_GRID },
    uHover: { value: new THREE.Vector3(0, 0, 0) },
    uPin: { value: new THREE.Vector4(0, 0, 1, 0) },
    uPinSize: { value: 0.02 },
  };
  const globe = new THREE.Mesh(
    new THREE.SphereGeometry(1, 128, 96),
    new THREE.ShaderMaterial({ uniforms, vertexShader: GLOBE_VERT, fragmentShader: GLOBE_FRAG })
  );
  scene.add(globe);

  let dirty = true;
  let running = false;
  let rafId = 0;

  function resize() {
    const w = Math.max(canvas.clientWidth, 1);
    const h = Math.max(canvas.clientHeight, 1);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = (2 * Math.atan(Math.tan(15 * DEG) * Math.max(h / w, 1))) / DEG; // 30 degrees across the shorter side
    camera.updateProjectionMatrix();
    dirty = true;
  }

  function frame() {
    if (!running) return;
    rafId = requestAnimationFrame(frame);
    if (!dirty) return;
    dirty = false;
    // Turn the globe so (lat, lon) faces the camera: spin about the axis, then tip towards us
    globe.rotation.set(view.lat * DEG, -view.lon * DEG, 0, 'XYZ');
    camera.position.set(0, 0, view.dist);
    // The pin keeps its size on screen as the globe is zoomed
    uniforms.uPinSize.value = 0.0065 * (view.dist - 1);
    renderer.render(scene, camera);
    onFrame();
  }

  const raycaster = new THREE.Raycaster();
  function placeAt(ev) {
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    globe.updateMatrixWorld();
    camera.updateMatrixWorld();
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObject(globe)[0];
    if (!hit) return null;
    const n = globe.worldToLocal(hit.point.clone()).normalize();
    const lat = Math.asin(Math.min(Math.max(n.y, -1), 1)) / DEG;
    const lon = Math.atan2(n.x, n.z) / DEG;
    const { u, v } = lonLatToMerc(lon, lat);
    return { lat, lon, u, v, tile: pickTile(lat, lon) };
  }

  function hover(place) {
    const h = uniforms.uHover.value;
    // No outline on a polar tile: the shader's outlines follow the Mercator grid
    if (place && place.tile.kind === 'merc') h.set(place.tile.gi, place.tile.gj, canOpen(place) ? 1 : 2);
    else h.z = 0;
    dirty = true;
    onHover(place);
  }

  function pan(dx, dy) {
    // Degrees per pixel, so the ground follows the pointer at any zoom
    const k = ((view.dist - 1) * 2 * Math.tan(15 * DEG)) / Math.min(canvas.clientWidth, canvas.clientHeight) / DEG;
    view.lon = ((((view.lon - dx * k + 180) % 360) + 360) % 360) - 180;
    view.lat = tipLat(view.lat + dy * k);
    dirty = true;
  }

  let drag = null;
  onMouse(canvas, {
    pointerdown(ev) {
      drag = { x: ev.clientX, y: ev.clientY, moved: 0 };
      canvas.setPointerCapture(ev.pointerId);
    },
    pointermove(ev) {
      if (!drag) {
        hover(overPin(ev.clientX, ev.clientY) ? null : placeAt(ev));
        return;
      }
      const dx = ev.clientX - drag.x;
      const dy = ev.clientY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      drag.x = ev.clientX;
      drag.y = ev.clientY;
      pan(dx, dy);
    },
    pointerup(ev) {
      const wasClick = drag && drag.moved < 5;
      drag = null;
      canvas.releasePointerCapture(ev.pointerId);
      if (!wasClick || clickPin(ev.clientX, ev.clientY)) return;
      const place = placeAt(ev);
      if (place) onPick(place);
    },
    pointerleave() {
      if (drag) return;
      overPin(-1e6, -1e6);
      hover(null);
    },
  });
  canvas.addEventListener(
    'wheel',
    (ev) => {
      ev.preventDefault();
      view.dist = Math.min(Math.max(view.dist * Math.exp(ev.deltaY * 0.0012), GLOBE_NEAR), GLOBE_FAR);
      dirty = true;
    },
    { passive: false }
  );
  new ResizeObserver(resize).observe(canvas);

  return {
    view,
    start() {
      if (running) return;
      running = true;
      resize();
      frame();
    },
    stop() {
      running = false;
      cancelAnimationFrame(rafId);
    },
    lookAt(lat, lon) {
      view.lat = tipLat(lat);
      view.lon = lon;
      dirty = true;
    },
    pan,
    pinch(scale, { x, y, dx, dy }) {
      const r = canvas.getBoundingClientRect();
      const above = view.dist - 1;
      view.dist = pinchGlobe(view.dist, scale);
      // Growing about the middle of the view moves the ground under the fingers: move it back
      const grown = above / (view.dist - 1) - 1;
      pan(dx - (x - r.left - r.width / 2) * grown, dy - (y - r.top - r.height / 2) * grown);
    },
    tap(x, y) {
      const place = placeAt({ clientX: x, clientY: y });
      if (place) onPick(place);
    },
    // Back to the whole Earth, still facing (lat, lon)
    reset(lat = 25, lon = 10) {
      view.dist = 4.3;
      this.lookAt(lat, lon);
    },
    setPin(lat, lon) {
      const d = dirFromLatLon(lat, lon);
      uniforms.uPin.value.set(d.x, d.y, d.z, 1);
      dirty = true;
    },
  };
}

/** May latitudes and longitudes be shown? Yes, unless a game that runs this page says not. */
const showsLatLon = () => hostedGame()?.latLon ?? true;

/** The words under the map for a place pointed at; `canStart`: there is ground (or ice) to land on. */
export function placeText(place, canStart, touch) {
  const what = canStart ? (touch ? 'opening…' : 'click to explore') : 'open sea';
  return showsLatLon() ? `${formatLatLon(place.lat, place.lon)} · ${what}` : what;
}

/**
 * The Earth view: the main view of the landing page in place of the generated planet (see
 * #earth-view and the REAL PLANET section in planet.html). Showing it sets body.earth-view, which
 * swaps the planet's canvas and panel sections for the map; planet.js pauses while it is set.
 * `onBack` (mode full only) is called after "Back to my planet" or Escape has hidden the view;
 * without it there is nothing to go back to, and Escape does nothing. `touch`: the page is for fingers
 * (body.touch), with a bar at the bottom and the panel as a sheet (touchMap.css).
 */
export function setupEarthView({ onBack = null, developerHints = true, serverCloseups = false, touch = false } = {}) {
  const button = document.getElementById('btn-earth');
  const map = document.getElementById('earth-map');
  const flat = document.getElementById('earth-flat');
  const overview = flat.querySelector('img');
  overview.crossOrigin = 'anonymous';
  overview.src = worldsUrl('earth_overview.jpg');
  const canvas = document.getElementById('earth-globe');
  const marker = document.getElementById('earth-marker');
  const readout = document.getElementById('earth-readout');
  const places = document.getElementById('earth-places');

  // (place) => the id of the tile to open the explorer on, or null: set once the manifest is in
  let startIdOf = null;
  const PICK = `${touch ? 'Tap' : 'Click on'} land, or ${touch ? '' : 'on '}the polar seas, to explore.`;
  let idleText = PICK;
  const describe = (place) => {
    const closeup = pins.named();
    if (closeup) {
      readout.textContent = `${closeup}, a close-up · ${touch ? 'tap its name' : 'click'} to open`;
      return;
    }
    readout.textContent = place && startIdOf ? placeText(place, Boolean(startIdOf(place)), touch) : idleText;
  };
  const go = (place) => {
    const id = startIdOf?.(place);
    if (touch) describe(place); // no pointer has hovered there first
    if (id) window.location.href = explorerUrl(id, place.lat, place.lon);
  };

  // ---- Globe (made the first time it is shown) ----
  let globe = null;
  let pinAt = null;
  let shown = false;
  let mode = localStorage.getItem(VIEW_KEY) === 'flat' ? 'flat' : 'globe';

  // ---- The close-ups' pins, on either map ----
  let flatView = { zoom: 1, u: 0.5, v: 0.5 };
  const pins = createCloseupPins({
    map,
    button: document.getElementById('earth-pins-toggle'),
    spotOf(place) {
      const box = { w: map.clientWidth, h: map.clientHeight };
      if (mode === 'flat') return flatSpot(place, flatView, box);
      return globe ? globeSpot(place, globe.view, box) : { x: 0, y: 0, seen: false };
    },
    onChange: () => describe(null),
  });
  const clickPin = (x, y) => {
    const href = pins.click(x, y);
    if (href) window.location.href = href;
    return Boolean(href);
  };

  function syncMap() {
    pins.leave();
    map.classList.toggle('globe', mode === 'globe');
    document.querySelectorAll('[data-earth-view]').forEach((b) => b.classList.toggle('active', b.dataset.earthView === mode));
    describe(null);
    if (mode === 'globe' && shown && startIdOf) {
      if (!globe) {
        const caps = { n: worldsUrl('earth_overview_n.jpg'), s: worldsUrl('earth_overview_s.jpg') };
        globe = createGlobe(canvas, overview.src, caps, { canOpen: startIdOf, onHover: describe, onPick: go, overPin: pins.hover, clickPin, onFrame: pins.lay });
        if (pinAt) {
          globe.setPin(pinAt.lat, pinAt.lon);
          globe.lookAt(pinAt.lat, pinAt.lon);
        }
      }
      globe.start();
    } else if (globe) {
      globe.stop();
    }
    pins.lay();
  }
  document.querySelectorAll('[data-earth-view]').forEach((b) =>
    b.addEventListener('click', () => {
      mode = b.dataset.earthView;
      localStorage.setItem(VIEW_KEY, mode);
      syncMap();
    })
  );

  // ---- Fingers, on whichever of the two is shown, and the flat map's zoom ----
  function layFlat() {
    const box = { w: map.clientWidth, h: map.clientHeight };
    if (!box.w || !box.h) return;
    const { left, top, side } = flatBox(flatView, box);
    Object.assign(flat.style, { left: `${left}px`, top: `${top}px`, width: `${side}px`, height: `${side}px`, right: 'auto', bottom: 'auto' });
    pins.lay();
  }
  new ResizeObserver(layFlat).observe(map);
  function moveFlat(scale, { x, y, dx, dy }) {
    const r = map.getBoundingClientRect();
    flatView = pinchFlat(flatView, { w: r.width, h: r.height }, scale, { x: x - r.left, y: y - r.top, dx, dy });
    layFlat();
  }
  function flatPlace(x, y) {
    const r = flat.getBoundingClientRect();
    const u = Math.min(Math.max((x - r.left) / r.width, 0), 0.999999);
    const v = Math.min(Math.max((y - r.top) / r.height, 0), 0.999999);
    return { u, v, tile: earthTileAt(u, v), ...mercToLonLat(u, v) };
  }
  const fingers = createFingers({
    onDrag: (dx, dy) => (mode === 'globe' ? globe?.pan(dx, dy) : moveFlat(1, { x: 0, y: 0, dx, dy })),
    onPinch: (scale, turn, middle) => (mode === 'globe' ? globe?.pinch(scale, middle) : moveFlat(scale, middle)),
    onTap: (x, y) => {
      const pin = pins.tap(x, y);
      if (pin.href) window.location.href = pin.href;
      if (pin.taken) return;
      if (mode === 'globe') {
        globe?.tap(x, y);
        return;
      }
      const r = flat.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) go(flatPlace(x, y));
    },
  });
  for (const [type, act] of [['pointerdown', 'down'], ['pointermove', 'move'], ['pointerup', 'up'], ['pointercancel', 'cancel']]) {
    map.addEventListener(type, (ev) => {
      if (ev.pointerType !== 'mouse') fingers[act](ev);
    });
  }
  // A finger's tap is taken above: no mouse events or click made up from it
  map.addEventListener('touchend', (ev) => ev.preventDefault(), { passive: false });

  if (touch) {
    const make = (tag, id, text = '') => Object.assign(document.createElement(tag), { id, textContent: text });
    const sheet = (open) => () => document.body.classList.toggle('earth-sheet', open);
    const bar = make('div', 'earth-bar');
    const open = make('button', 'earth-open-places', 'Places');
    const close = make('button', 'earth-sheet-close', '×');
    const shade = make('div', 'earth-shade');
    close.setAttribute('aria-label', 'Close');
    open.addEventListener('click', sheet(true));
    close.addEventListener('click', sheet(false));
    shade.addEventListener('click', sheet(false));
    bar.append(document.getElementById('earth-view-toggle'), open, document.getElementById('earth-pins-toggle'));
    if (isOff('places') && isOff('closeups')) open.remove(); // the sheet would have no places in it
    document.getElementById('hud-left').append(close);
    document.body.append(bar, shade);
  }

  function show() {
    shown = true;
    document.body.classList.add('earth-view');
    syncMap();
  }
  function hide() {
    shown = false;
    document.body.classList.remove('earth-view');
    if (globe) globe.stop();
    // Left on purpose: a reload should show the generated planet, not the map again
    const url = new URL(window.location.href);
    if (url.searchParams.has('earth')) {
      url.searchParams.delete('earth');
      const rest = url.searchParams.toString();
      window.history.replaceState(null, '', rest ? `${url.pathname}?${rest}` : url.pathname);
    }
  }

  // Explore Earth: shows Earth, or when it is already shown, the whole globe again
  button.addEventListener('click', () => {
    if (!shown) {
      show();
      return;
    }
    if (globe) globe.reset(pinAt?.lat, pinAt?.lon);
    flatView = { zoom: 1, u: 0.5, v: 0.5 };
    layFlat();
    describe(null);
  });
  if (onBack) {
    const back = () => {
      hide();
      onBack();
    };
    document.getElementById('btn-planet-back').addEventListener('click', back);
    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && shown) back();
    });
  }

  // Coming back from exploring Earth (?earth=lat,lon): a pin where the explorer was
  const backAt = new URLSearchParams(window.location.search).get('earth');
  if (backAt != null) {
    const [lat, lon] = backAt.split(',').map(Number);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      pinAt = { lat, lon };
      const { u, v } = lonLatToMerc(lon, lat);
      const pin = document.getElementById('earth-pin');
      pin.style.left = `${u * 100}%`;
      pin.style.top = `${v * 100}%`;
      pin.style.display = 'block';
      if (showsLatLon()) idleText = `You were at ${formatLatLon(lat, lon)}. ${PICK}`;
    }
  }
  describe(null);

  loadEarth();

  async function loadEarth() {
    const manifest = await fetch(worldsUrl('earth_manifest.json'), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!manifest?.tiles?.length) {
      idleText = developerHints
        ? 'Earth has not been baked here yet (experiments/earth_bake.py).'
        : "Earth's map could not be loaded.";
      describe(null);
      if (!shown) {
        button.disabled = true;
        button.title = idleText;
      }
      return;
    }
    const starts = switchManifestOf(manifest);
    startIdOf = (place) => startTileFor(place.lat, place.lon, starts);
    syncMap(); // the globe can be made now

    // The way back to the spot the explorer was at
    const resume = document.getElementById('earth-resume');
    const back = returnUrl(window.location.search, startIdOf);
    if (resume && back) {
      resume.href = back;
      resume.hidden = false;
    }

    // ---- Flat map ----
    flat.addEventListener('mousemove', (ev) => {
      if (pins.hover(ev.clientX, ev.clientY)) {
        marker.style.display = 'none';
        return;
      }
      const p = flatPlace(ev.clientX, ev.clientY);
      const cell = 100 / EARTH_GRID;
      marker.style.display = 'block';
      marker.style.left = `${p.tile.gi * cell}%`;
      marker.style.top = `${p.tile.gj * cell}%`;
      marker.classList.toggle('sea', !startIdOf(p));
      describe(p);
    });
    flat.addEventListener('mouseleave', () => {
      marker.style.display = 'none';
      pins.leave();
      describe(null);
    });
    flat.addEventListener('click', (ev) => {
      if (!clickPin(ev.clientX, ev.clientY)) go(flatPlace(ev.clientX, ev.clientY));
    });

    for (const [name, lat, lon] of isOff('places') ? [] : EARTH_PLACES) {
      const id = startIdOf({ lat, lon });
      if (!id) continue;
      const a = document.createElement('a');
      a.className = 'earth-place';
      a.textContent = name;
      a.href = explorerUrl(id, lat, lon);
      places.appendChild(a);
    }

    // Nothing below this but the close-ups: with them off there are no links, no pins and no button for pins
    if (isOff('closeups')) return;

    // Close-ups: single places baked far finer than the planet's tiles (earth_closeup.py)
    const remote = await fetch(worldsUrl('earth_closeups.json'), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : []))
      .catch(() => []);
    const local = await listLocal().catch(() => []);
    const closeups = mergeCloseupLists(remote, local);
    const hrefOf = (c) => `${pages.ground}?world=${encodeURIComponent(c.id)}`;
    const isOwn = (c) => Boolean(c.local || (serverCloseups && !c.kept));
    pins.set(closeups.map((c) => ({ id: c.id, name: c.name, lat: c.lat, lon: c.lon, href: hrefOf(c), own: isOwn(c) })));
    const closeupRow = document.getElementById('earth-closeups');
    if (closeupRow && closeups.length) {
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = 'Close-ups';
      closeupRow.appendChild(label);
      for (const c of closeups) {
        const a = document.createElement('a');
        a.className = 'earth-place closeup';
        a.textContent = c.name;
        a.title = `${c.name}: ${Math.round(c.km)} km across, in far more detail than the map's tiles`;
        a.href = hrefOf(c);
        if (!isOwn(c)) {
          closeupRow.appendChild(a);
          continue;
        }
        if (!c.local) {
          // Made from the explorer by the local terrain server: it deletes the files
          const tag = document.createElement('span');
          tag.className = 'local-tag';
          tag.textContent = 'made here';
          const del = document.createElement('button');
          del.className = 'local-delete';
          del.textContent = 'Delete';
          del.addEventListener('click', async () => {
            if (!confirm(`Delete the close-up “${c.name}”? Its files are deleted from viewer/public/worlds.`)) return;
            const resp = await fetch(`/api/earth/closeup/${encodeURIComponent(c.id)}`, { method: 'DELETE' }).catch(() => null);
            const body = await resp?.json().catch(() => null);
            if (!resp?.ok || !body?.ok) {
              alert(`Could not delete “${c.name}”: ${body?.error ?? 'the terrain server did not answer'}`);
              return;
            }
            entry.remove();
            pins.remove(c.id);
            if (!closeupRow.querySelector('.earth-place')) closeupRow.replaceChildren();
          });
          const entry = document.createElement('span');
          entry.className = 'closeup-entry';
          entry.append(a, tag, del);
          closeupRow.append(entry);
          continue;
        }
        // Made in this browser: tagged, and the reader can delete it
        const tag = document.createElement('span');
        tag.className = 'local-tag';
        tag.textContent = touch ? 'on this device' : 'on this computer';
        const del = document.createElement('button');
        del.className = 'local-delete';
        del.textContent = 'Delete';
        del.addEventListener('click', async () => {
          if (!confirm(`Delete the close-up “${c.name}” from this ${touch ? 'device' : 'computer'}?`)) return;
          await deleteLocal(c.id);
          entry.remove();
          pins.remove(c.id);
          if (!closeupRow.querySelector('.earth-place')) closeupRow.replaceChildren();
        });
        // The name, its tag and its Delete wrap as one
        const entry = document.createElement('span');
        entry.className = 'closeup-entry';
        entry.append(a, tag, del);
        closeupRow.append(entry);
      }
    }
  }

  return { show, hide };
}
