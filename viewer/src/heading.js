/**
 * The compass heading, kept while the explorer's page is left for the globe (or reloaded) and taken
 * up again on return. For this tab only, and only for as long as it is open. Pure: runs under node.
 *
 * It is the true heading that is kept, in degrees clockwise from north, not the camera's yaw: on a
 * polar map north turns with the longitude, and the place picked on the globe may be on another map.
 */
const KEY = 'terragrok.heading';

const wrap = (deg) => ((deg % 360) + 360) % 360;

/** The heading of a camera at `yaw` where true north is at `north` (both radians). */
export const headingOf = (yaw, north) => wrap(((north - yaw) * 180) / Math.PI);

/** The camera yaw that has this heading, where true north is at `north`. */
export const yawFor = (heading, north) => north - (heading * Math.PI) / 180;

export function saveHeading(heading, storage = globalThis.sessionStorage) {
  if (!Number.isFinite(heading)) return;
  try {
    storage?.setItem(KEY, heading.toFixed(1));
  } catch {
    // Private mode or storage full: the heading is not kept
  }
}

/** The heading last kept in this tab, or null. */
export function loadHeading(storage = globalThis.sessionStorage) {
  try {
    const kept = storage?.getItem(KEY);
    return kept != null && kept !== '' && Number.isFinite(Number(kept)) ? wrap(Number(kept)) : null;
  } catch {
    return null;
  }
}
