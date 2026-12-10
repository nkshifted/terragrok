// The minimap: a small isometric view around the explorer, in a round window at the top right
// that is also the compass. M turns it on and off; its + and − buttons zoom it. It is drawn from
// the same scene as the main view, by a second camera looking down at the isometric angle, into
// an offscreen target that is then pasted, cut round, into the corner of the screen.

import * as THREE from 'three';

/** How much ground the map shows from edge to edge, in metres, nearest first. */
export const MINIMAP_WIDTHS_M = [200, 500, 1200, 3000];
export const MINIMAP_DEFAULT_ZOOM = 1;
const FOV_DEG = 24; // the isometric view's own
const PITCH_DEG = 40;

/** Clamp a stored or stepped zoom level into range. */
export function clampZoom(level) {
  const n = Number.isFinite(level) ? Math.round(level) : MINIMAP_DEFAULT_ZOOM;
  return Math.min(Math.max(n, 0), MINIMAP_WIDTHS_M.length - 1);
}

/** Which zoom buttons still do something at this level. */
export function zoomButtons(level) {
  return { zoomIn: level > 0, zoomOut: level < MINIMAP_WIDTHS_M.length - 1 };
}

/**
 * Where the minimap camera sits to show `widthM` of ground across, looking at `target` from the
 * isometric pitch with the camera's back towards `yaw` (the main camera's, so the map turns as
 * you do and up is the way you face).
 */
export function minimapPose(target, yaw, widthM) {
  const dist = widthM / (2 * Math.tan(THREE.MathUtils.degToRad(FOV_DEG / 2)));
  const pitch = THREE.MathUtils.degToRad(PITCH_DEG);
  const h = Math.cos(pitch) * dist;
  return {
    x: target.x + Math.sin(yaw) * h,
    y: target.y + Math.sin(pitch) * dist,
    z: target.z + Math.cos(yaw) * h,
    dist,
    // Nothing is ever near this camera: a far near plane keeps coasts from flickering
    near: Math.min(Math.max(dist * 0.06, 0.4), 30),
  };
}

const STORE_KEY = 'terragrok.minimap';

export function loadMinimapSettings(storage = globalThis.localStorage) {
  try {
    const s = JSON.parse(storage?.getItem(STORE_KEY) || '{}');
    return { on: s.on === true, zoom: clampZoom(s.zoom ?? MINIMAP_DEFAULT_ZOOM) };
  } catch {
    return { on: false, zoom: MINIMAP_DEFAULT_ZOOM };
  }
}

export function saveMinimapSettings(settings, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORE_KEY, JSON.stringify({ on: settings.on, zoom: settings.zoom }));
  } catch {
    // Private mode or storage full: the setting just lasts this visit
  }
}

/**
 * The minimap's drawing. `el` is the element the map shows in: the map is drawn onto the canvas
 * under its box. Call render() once per frame, after the main view is drawn.
 *
 * It is drawn straight onto the screen, the same way as the main view, so every material comes
 * out the same (the terrain's shaders write finished colours; three's own tone map and convert
 * theirs only on the way to the screen). It comes out round because the square's corners are
 * first filled in the depth buffer as nearer than anything, so nothing is drawn over them there.
 */
export function createMinimap(renderer, el) {
  const camera = new THREE.PerspectiveCamera(FOV_DEG, 1, 0.4, 20000);

  const cornerScene = new THREE.Scene();
  const cornerMat = new THREE.ShaderMaterial({
    vertexShader: `varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, -1.0, 1.0); }`,
    fragmentShader: `varying vec2 vUv;
      void main() { if (length(vUv - 0.5) < 0.5) discard; gl_FragColor = vec4(0.0); }`,
    colorWrite: false,
    depthWrite: true,
    depthFunc: THREE.AlwaysDepth,
  });
  const corners = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), cornerMat);
  corners.frustumCulled = false;
  cornerScene.add(corners);
  const cornerCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const size = new THREE.Vector2();
  return {
    camera,
    /**
     * Draw the map. `look` places the camera ({ target, yaw, widthM }); `around(draw)` sets the
     * scene up for the map's look, calls draw, then puts it back.
     */
    render(scene, look, around) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return;

      const p = minimapPose(look.target, look.yaw, look.widthM);
      camera.position.set(p.x, p.y, p.z);
      camera.lookAt(look.target.x, look.target.y, look.target.z);
      if (camera.near !== p.near) {
        camera.near = p.near;
        camera.updateProjectionMatrix();
      }

      // The viewport counts from the bottom of the canvas
      renderer.getSize(size);
      const x = rect.left;
      const y = size.y - rect.bottom;
      const autoClear = renderer.autoClear;
      const shadowsWere = renderer.shadowMap.autoUpdate;
      around(() => {
        renderer.autoClear = false;
        renderer.shadowMap.autoUpdate = false; // the main view's shadows serve
        renderer.setViewport(x, y, rect.width, rect.height);
        renderer.setScissor(x, y, rect.width, rect.height);
        renderer.setScissorTest(true);
        renderer.clearDepth();
        renderer.render(cornerScene, cornerCam);
        renderer.render(scene, camera);
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, size.x, size.y);
        renderer.shadowMap.autoUpdate = shadowsWere;
        renderer.autoClear = autoClear;
      });
    },
  };
}
