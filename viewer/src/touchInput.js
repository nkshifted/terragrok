// Fingers and the mouse on the view, told apart by pointer id, and movement as an amount.

const SLOP_PX = 8; // a finger that has moved less than this is still
const TAP_MS = 350;

/**
 * Turns pointer events on the view into drags, pinches and taps. The mouse only drags, from its first
 * pixel; a finger drags once it has left its place. With two down, neither drags nor taps.
 * @param {{onDrag: (dx: number, dy: number, touch: boolean) => void,
 *          onPinch: (scale: number, turn: number, middle: {x: number, y: number, dx: number, dy: number}) => void,
 *          onTap: (x: number, y: number) => void}} on
 *        `scale` is how many times further apart the fingers are than at the last call, `turn` how far
 *        they turned since (radians, clockwise on the screen), `middle` the point halfway between them
 *        and how far it moved since; pixels are the page's
 */
export function createFingers({ onDrag, onPinch, onTap }) {
  const down = new Map(); // pointer id -> finger, in the order they came down

  function lift(e) {
    const finger = down.get(e.pointerId);
    down.delete(e.pointerId);
    return finger;
  }

  return {
    get count() {
      return down.size;
    },
    down(e) {
      const touch = e.pointerType !== 'mouse';
      down.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, since: e.timeStamp, touch, moved: !touch, paired: false });
      if (down.size > 1) for (const finger of down.values()) finger.paired = true;
    },
    move(e) {
      const finger = down.get(e.pointerId);
      if (!finger) return;
      const { x, y } = finger;
      if (!finger.moved && Math.hypot(e.clientX - finger.x0, e.clientY - finger.y0) > SLOP_PX) finger.moved = true;
      finger.x = e.clientX;
      finger.y = e.clientY;
      if (down.size === 1) {
        if (finger.moved || finger.paired) onDrag(finger.x - x, finger.y - y, finger.touch);
        return;
      }
      const [a, b] = down.values();
      if (finger !== a && finger !== b) return;
      const other = finger === a ? b : a;
      const before = Math.hypot(x - other.x, y - other.y);
      const now = Math.hypot(finger.x - other.x, finger.y - other.y);
      if (before < 1 || now < 1) return;
      const turn = Math.atan2(finger.y - other.y, finger.x - other.x) - Math.atan2(y - other.y, x - other.x);
      onPinch(now / before, Math.atan2(Math.sin(turn), Math.cos(turn)), {
        x: (finger.x + other.x) / 2,
        y: (finger.y + other.y) / 2,
        dx: (finger.x - x) / 2,
        dy: (finger.y - y) / 2,
      });
    },
    up(e) {
      const finger = lift(e);
      if (finger && !finger.moved && !finger.paired && e.timeStamp - finger.since < TAP_MS) onTap(e.clientX, e.clientY);
    },
    /** The browser took the pointer away: no tap. */
    cancel(e) {
      lift(e);
    },
  };
}

/**
 * How to move, from the keys held down, the touch controls and auto-walk. On each axis a key wins over
 * the joystick, and the joystick over auto-walk.
 * @param {Set<string>} keys
 * @param {{forward: number, right: number, sprint: boolean, jump: boolean} | null} touch amounts in -1..1
 * @param {boolean} autoWalk
 */
export function readMove(keys, touch, autoWalk) {
  const ahead = keys.has('w') || keys.has('arrowup');
  const back = keys.has('s') || keys.has('arrowdown');
  const right = keys.has('d') || keys.has('arrowright');
  const left = keys.has('a') || keys.has('arrowleft');
  return {
    forward: ahead || back ? Number(ahead) - Number(back) : touch?.forward || Number(autoWalk),
    right: right || left ? Number(right) - Number(left) : touch?.right || 0,
    sprint: keys.has('shift') || Boolean(touch?.sprint),
    jump: keys.has(' ') || Boolean(touch?.jump),
  };
}

/**
 * Does the ride come round to face where the view looks? Going ahead it does, unless steered by hand
 * (`right`). The glider only when `always`: with One hand there is nothing else to steer it by.
 */
export function steersByView(forward, right, medium, always) {
  if (right !== 0) return false;
  return medium === 'air' ? Boolean(always) : forward > 0;
}

/**
 * How far the isometric view's centre moves for a drag of (dx, dy) pixels, so that the ground stays
 * under the finger (exactly so at the middle of the screen).
 * @param {{yaw: number, dist: number, fov: number, pitch: number, height: number}} view
 *        yaw in radians; fov (up and down) and pitch in degrees; height of the view in pixels
 */
export function dragOverGround(dx, dy, { yaw, dist, fov, pitch, height }) {
  const RAD = Math.PI / 180;
  const unit = (2 * dist * Math.tan((fov / 2) * RAD)) / height;
  const right = -dx * unit;
  const ahead = (dy * unit) / Math.sin(pitch * RAD);
  return {
    x: right * Math.cos(yaw) - ahead * Math.sin(yaw),
    z: -right * Math.sin(yaw) - ahead * Math.cos(yaw),
  };
}

/**
 * Listen to the mouse alone: `handlers` is {event type: (ev) => …}. Fingers and pens are left out of
 * every type, pointerleave too: browsers send it whenever a finger lifts, right after a tap.
 */
export function onMouse(el, handlers) {
  for (const [type, act] of Object.entries(handlers)) {
    el.addEventListener(type, (ev) => {
      if (ev.pointerType === 'mouse') act(ev);
    });
  }
}
