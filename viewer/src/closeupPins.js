// The close-ups' pins on the globe page, over both of its maps. The pins take no pointer events:
// earthPicker.js asks which one is nearest, so a drag that starts on a pin still turns the globe.
import { flatBox } from './mapZoom.js';
import { lonLatToMerc } from './earthGrid.js';

const DEG = Math.PI / 180;
const FLAT_EDGE_LAT_DEG = 85.05; // where the flat map ends
const HEAD = 15; // from a pin's tip up to the middle of its head, px (.earth-closeup-pin in planet.html)
const LABEL_MARGIN = 6;
const PINS_KEY = 'terragrok.closeupPins';
const REACH = { mouse: 13, touch: 24 }; // px

/**
 * Where a place is on the globe's canvas, as createGlobe turns and draws it.
 * @param {{lat: number, lon: number}} place
 * @param {{lat: number, lon: number, dist: number}} view what faces the camera, and from how far
 * @param {{w: number, h: number}} box the canvas, px
 */
export function globeSpot(place, view, box) {
  const c = Math.cos(place.lat * DEG);
  const east = c * Math.sin((place.lon - view.lon) * DEG);
  const out = c * Math.cos((place.lon - view.lon) * DEG);
  const up = Math.sin(place.lat * DEG);
  const y = up * Math.cos(view.lat * DEG) - out * Math.sin(view.lat * DEG);
  const z = up * Math.sin(view.lat * DEG) + out * Math.cos(view.lat * DEG);
  const k = Math.min(box.w, box.h) / 2 / Math.tan(15 * DEG) / (view.dist - z); // 30 degrees across the shorter side
  return { x: box.w / 2 + east * k, y: box.h / 2 - y * k, seen: z * view.dist > 1 };
}

/** Where a place is on the flat map's box; `view` as in mapZoom.js. */
export function flatSpot(place, view, box) {
  const { left, top, side } = flatBox(view, box);
  const { u, v } = lonLatToMerc(place.lon, place.lat);
  return { x: left + u * side, y: top + v * side, seen: Math.abs(place.lat) <= FLAT_EDGE_LAT_DEG };
}

/** The pin whose head is nearest (x, y), within `reach` px; null when there is none. */
export function nearestPin(pins, x, y, reach) {
  let best = null;
  let bestD = reach;
  for (const p of pins) {
    const d = Math.hypot(p.x - x, p.y - HEAD - y);
    if (p.seen && d <= bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

/** A finger's tap on pin `id` while `named` shows its name (null: none does). */
export function tapPin(named, id) {
  return { named: id, open: named === id };
}

/** Whether to show the pins, by what was stored: yes until the visitor hides them. */
export function pinsWanted(stored) {
  return stored !== 'hidden';
}

/** The left edge of a name `width` wide over x, kept on a map `mapWidth` wide. */
export function labelLeft(x, width, mapWidth) {
  return Math.max(LABEL_MARGIN, Math.min(x - width / 2, mapWidth - width - LABEL_MARGIN));
}

const PIN_ICON =
  '<svg viewBox="0 0 18 24" width="18" height="24" aria-hidden="true" focusable="false">' +
  '<path d="M9 23C9 23 1.2 14.2 1.2 8.8a7.8 7.8 0 0 1 15.6 0C16.8 14.2 9 23 9 23z"/><circle cx="9" cy="8.8" r="3.1"/></svg>';

/**
 * The pins in the map's box, and the button that shows and hides them. `spotOf(place)` says where
 * a place is now; `onChange()` is called when another pin (or none) is named.
 */
export function createCloseupPins({ map, button, spotOf, onChange }) {
  const layer = document.createElement('div');
  layer.id = 'earth-closeup-pins';
  layer.setAttribute('aria-hidden', 'true'); // the row of links is there for the keyboard and screen readers
  const label = document.createElement('div');
  label.id = 'earth-closeup-name';
  layer.append(label);
  map.append(layer);
  let pins = [];
  let named = null;
  let shown = true;
  try {
    shown = pinsWanted(localStorage.getItem(PINS_KEY));
  } catch {
    // no storage: shown
  }

  function lay() {
    if (!shown) return;
    for (const p of pins) {
      Object.assign(p, spotOf(p));
      p.el.hidden = !p.seen;
      p.el.style.transform = `translate(${p.x}px, ${p.y}px)`;
    }
    const p = pins.find((q) => q.id === named);
    label.hidden = !p?.seen;
    if (!label.hidden) {
      const below = p.y < 90; // no room over it, or the readout is there
      label.style.transform = `translate(${labelLeft(p.x, label.offsetWidth, map.clientWidth)}px, ${below ? p.y + 8 : p.y - 30 - label.offsetHeight}px)`;
    }
  }
  function name(id) {
    if (id === named) return;
    named = id;
    const p = pins.find((q) => q.id === id);
    label.textContent = p ? p.name : '';
    for (const q of pins) q.el.classList.toggle('named', q === p);
    lay();
    onChange();
  }
  function sync() {
    layer.hidden = !shown;
    button.hidden = !pins.length;
    button.classList.toggle('active', shown);
    button.setAttribute('aria-pressed', String(shown));
    lay();
  }
  button.insertAdjacentHTML('afterbegin', PIN_ICON);
  button.setAttribute('aria-label', 'Close-up pins');
  button.addEventListener('click', () => {
    shown = !shown;
    try {
      localStorage.setItem(PINS_KEY, shown ? 'shown' : 'hidden');
    } catch {
      // no storage: for this visit only
    }
    name(null);
    sync();
  });
  sync();

  const local = (x, y) => {
    const r = map.getBoundingClientRect();
    return [x - r.left, y - r.top];
  };
  const at = (x, y, reach) => (shown ? nearestPin(pins, ...local(x, y), reach) : null);
  const onLabel = (x, y) => {
    if (label.hidden || !named) return false;
    const r = label.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };

  return {
    lay,
    /** `list`: {id, name, lat, lon, href, own}. */
    set(list) {
      for (const p of pins) p.el.remove();
      pins = list.map((c) => {
        const el = document.createElement('div');
        el.className = c.own ? 'earth-closeup-pin own' : 'earth-closeup-pin';
        el.innerHTML = PIN_ICON;
        layer.insertBefore(el, label);
        return { ...c, el, x: 0, y: 0, seen: false };
      });
      sync();
    },
    remove(id) {
      if (named === id) name(null);
      pins.find((p) => p.id === id)?.el.remove();
      pins = pins.filter((p) => p.id !== id);
      sync();
    },
    /** The name shown, or null. */
    named: () => pins.find((p) => p.id === named)?.name ?? null,
    /** The mouse is at (x, y): name the pin there. Says whether there is one. */
    hover(x, y) {
      const p = at(x, y, REACH.mouse);
      name(p?.id ?? null);
      map.classList.toggle('on-pin', Boolean(p));
      return Boolean(p);
    },
    leave() {
      name(null);
      map.classList.remove('on-pin');
    },
    /** The page a mouse click at (x, y) opens, or null. */
    click: (x, y) => at(x, y, REACH.mouse)?.href ?? null,
    /** A finger's tap: whether it was on a pin or its name, and the page to open, if any. */
    tap(x, y) {
      const p = onLabel(x, y) ? pins.find((q) => q.id === named) : at(x, y, REACH.touch);
      if (!p) {
        name(null);
        return { taken: false, href: null };
      }
      const next = tapPin(named, p.id);
      name(next.named);
      return { taken: true, href: next.open ? p.href : null };
    },
  };
}
