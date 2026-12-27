// The Show box button of Create Close-up (main.js). Pure: no three.js, no DOM.

const RAD = Math.PI / 180;
const ROOM = 1.12; // of the box's own size, so that its edges are clear of the screen's

/** Is the box wanted after a press? One that is not on screen is shown, even if it was on before. */
export function aimAfterPress({ aiming, onMap }) {
  return !(aiming && onMap);
}

/**
 * How far off the isometric camera shows a whole square `span` wide around its centre, however turned.
 * @param {{fov: number, aspect: number, pitch: number}} view degrees; fov is up and down
 */
export function boxViewDist(span, { fov, aspect, pitch }) {
  const reach = (span / 2) * Math.SQRT2 * ROOM; // to a corner
  const slope = Math.tan((fov / 2) * RAD);
  const nearer = reach * Math.cos(pitch * RAD); // a corner towards the camera is this much closer
  return nearer + Math.max(reach / (slope * aspect), (reach * Math.sin(pitch * RAD)) / slope);
}
