// Zooming the globe page's two maps with two fingers (earthPicker.js puts the answers on screen).

export const FLAT_MAX_ZOOM = 10; // the picture has about 1 pixel for each of a phone's by then
export const GLOBE_NEAR = 1.25; // globe radii from its middle to the camera
export const GLOBE_FAR = 6;

const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

/** The map point at the middle of the box, held so that no edge comes further in than on the whole map. */
const middle = (u, zoom) => clamp(u, 0.5 / zoom, 1 - 0.5 / zoom);

/**
 * Where the square flat map lies in its box, in pixels.
 * @param {{zoom: number, u: number, v: number}} view zoom 1 is the whole map; (u, v), 0..1 across the
 *        map, is at the middle of the box
 * @param {{w: number, h: number}} box
 */
export function flatBox(view, box) {
  const side = Math.min(box.w, box.h) * view.zoom;
  return { left: box.w / 2 - view.u * side, top: box.h / 2 - view.v * side, side };
}

/**
 * The view after the fingers spread `scale` times about (x, y) in the box and moved by (dx, dy)
 * together: the ground stays under them. A drag is a pinch of scale 1.
 */
export function pinchFlat(view, box, scale, { x, y, dx, dy }) {
  const from = flatBox(view, box);
  const zoom = clamp(view.zoom * scale, 1, FLAT_MAX_ZOOM);
  const side = (from.side / view.zoom) * zoom;
  const u = (x - dx - from.left) / from.side + (box.w / 2 - x) / side;
  const v = (y - dy - from.top) / from.side + (box.h / 2 - y) / side;
  return { zoom, u: middle(u, zoom), v: middle(v, zoom) };
}

/** The globe's camera distance after a pinch: its height over the ground sets the size of things there. */
export function pinchGlobe(dist, scale) {
  return clamp(1 + (dist - 1) / scale, GLOBE_NEAR, GLOBE_FAR);
}
