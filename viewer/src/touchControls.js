// The controls on a touch screen: one or two buttons under the right thumb, and a round menu that a held
// button opens. To move there is a joystick under the left thumb, or, with One hand, three paces above
// the buttons, a drag then steering. The panels made for a desktop are hidden there
// (touchControls.css); what the round menu does not have opens from its "More".
//
// Everything acts on pointer events, never on click: while one finger is down (on the stick) a phone's
// browser sends no click for another.

export const STICK_PX = 58; // the stick's ring, middle to edge
const RUN_PX = 68; // pushed out past the ring: run
const DEAD = 0.15; // of the way out: nothing yet
const HOLD_MS = 320;
const SLID_PX = 20; // a held finger that has moved less chooses nothing
const HINT_KEY = 'terragrok.menuFound';
const LAYOUT_KEY = 'terragrok.touchLayout';

/**
 * For what acts as soon as it is touched and opens or closes something: Android sends the tap's click to
 * whatever is under the finger by then (a tap on More pressed a teleport button in the panel it opened).
 */
export function noClickAfter(el) {
  el.addEventListener('touchend', (e) => e.preventDefault());
}

/** Is this a page for fingers? `coarse`: the device's main pointer is one. ?touch=1 or 0 overrides. */
export function wantsTouch(search, coarse) {
  const asked = new URLSearchParams(search).get('touch');
  return asked === null ? coarse : asked === '1';
}

/** Where a finger coming down takes the stick: the lower left of the view. */
export function inStickArea(x, y, width, height) {
  return x < width * 0.45 && y > height * 0.35;
}

/**
 * What a push of the stick asks for, from its middle to (dx, dy) in pixels.
 * @param {'land' | 'water' | 'air' | null} medium what is being ridden; null on foot
 * @returns {{forward: number, right: number, sprint: boolean}} amounts in -1..1
 */
export function stickMove(dx, dy, medium) {
  const far = Math.hypot(dx, dy);
  const push = (Math.min(1, far / STICK_PX) - DEAD) / (1 - DEAD);
  if (push <= 0) return { forward: 0, right: 0, sprint: false };
  let forward = (-dy / far) * push;
  let right = (dx / far) * push;
  if (medium === 'air') {
    // Ahead is a dive: only for a firm push, or every "go on" would end in the ground
    forward = Math.sign(forward) * Math.max(0, Math.abs(forward) - 0.55) / 0.45;
    if (Math.abs(right) < 0.12) right = 0;
  } else if (medium) {
    // Pushed roughly ahead, a ride comes round to where you look; only a sideways push steers by itself
    right = Math.sign(right) * Math.max(0, Math.abs(right) - 0.45 * Math.abs(forward));
  }
  return { forward: forward || 0, right: right || 0, sprint: far > RUN_PX };
}

/** Which layout to show, 'one' hand or 'two' thumbs: a phone held sideways takes both hands anyway. */
export function layoutFor(chosen, sideways) {
  return chosen === 'one' && !sideways ? 'one' : 'two';
}

/** One hand's three paces, by the medium ridden (null on foot). A stopped ride's Stop backs it up. */
export function paceLabels(pace, medium) {
  if (medium === 'air') return ['Slow', 'Cruise', 'Dive'];
  if (medium) return [pace === 0 ? 'Back' : 'Stop', 'Slow', 'Fast'];
  return ['Stop', 'Walk', 'Run'];
}

/** What a pace asks for, as stickMove; `back` while Back is held. */
export function paceMove(pace, medium, back = false) {
  if (medium === 'air') return { forward: pace - 1, right: 0, sprint: false };
  if (back) return { forward: -1, right: 0, sprint: false };
  return { forward: [0, medium ? 0.5 : 1, 1][pace], right: 0, sprint: pace === 2 };
}

/** Is (x, y) within `pad` pixels of the smallest upright box around `points`, [x, y] each? */
export function aroundPoints(points, x, y, pad) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return x >= Math.min(...xs) - pad && x <= Math.max(...xs) + pad && y >= Math.min(...ys) - pad && y <= Math.max(...ys) + pad;
}

/**
 * How to be rid of the address bar: 'none' to do as an app has none, 'ask' the browser for the full
 * screen, or, on an iPhone, whose browser gives a page none, open the site from the 'home-screen'.
 */
export function fullScreenWay({ asApp, canAsk }) {
  return asApp ? 'none' : canAsk ? 'ask' : 'home-screen';
}

/**
 * The buttons for the moment: `main`, always there, and `near`, for getting on and off.
 * @param {{view: string, riding: string | null, medium: string | null, jumps: boolean,
 *          near: string | null, sitting: boolean, climbing: boolean}} s
 */
export function buttonsFor(s) {
  if (s.view === 'diorama') return { main: { id: 'explore', label: 'Explore' }, near: null };
  if (s.riding && s.medium === 'air') return { main: { id: 'climb', label: s.climbing ? 'Glide' : 'Climb' }, near: { id: 'mount', label: 'Let go' } };
  if (s.riding && !s.jumps) return { main: { id: 'mount', label: 'Get off' }, near: null };
  if (s.riding) return { main: { id: 'jump', label: 'Jump' }, near: { id: 'mount', label: 'Get off' } };
  if (s.sitting) return { main: { id: 'sit', label: 'Stand' }, near: null };
  return { main: { id: 'jump', label: 'Jump' }, near: s.near ? { id: 'mount', label: 'Get on' } : null };
}

/**
 * The round menu's choices; `ring` 0 is the nearest to the thumb, `group` its color. The last is the other layout, but
 * sideways, where there is only the one.
 */
export function menuItems({ view, riding, layout = 'two', sideways = false }) {
  const items = [
    { id: 'view', label: 'View', ring: 0, group: 'view' },
    { id: 'more', label: 'More', ring: 0 },
    { id: 'sit', label: 'Sit', ring: 0 },
    { id: 'horse', label: 'Horse', ring: 1, group: 'ride' },
    { id: 'jeep', label: 'Car', ring: 1, group: 'ride' },
    { id: 'boat', label: 'Boat', ring: 1, group: 'ride' },
    { id: 'canoe', label: 'Canoe', ring: 1, group: 'ride' },
    { id: 'glider', label: 'Glider', ring: 1, group: 'ride' },
    { id: 'explorer', label: 'Explorer', ring: 2 },
    { id: 'globe', label: 'Globe', ring: 2 },
    { id: 'layout', label: layout === 'one' ? 'Two thumbs' : 'One hand', ring: 2, group: 'layout' },
  ];
  const lacks = { sit: view === 'diorama' || riding, layout: sideways };
  return items.filter((i) => !lacks[i.id]);
}

const RINGS = [
  { r: 104, from: 2, step: 43 },
  { r: 186, from: 1, step: 22 },
  { r: 256, from: 4, step: 16 },
];

/** Each choice's middle, in pixels from the main button's: up and to the left of it. */
export function menuPlaces(items) {
  const placed = [0, 0, 0];
  return items.map((item) => {
    const { r, from, step } = RINGS[item.ring];
    const angle = ((from + step * placed[item.ring]++) * Math.PI) / 180;
    return { ...item, x: -r * Math.cos(angle), y: -r * Math.sin(angle) };
  });
}

/**
 * A finger on one of the right-hand buttons: a tap presses it, holding opens the menu, and from there
 * sliding to a choice and letting go chooses it. A button that is `sustained` when the finger comes down
 * has no menu: it acts for as long as it is held.
 * @param {{after?: (fn: () => void) => () => void, onPress: () => void, onOpen: () => void,
 *          onSlide: (x: number, y: number) => void, onChoose: (x: number, y: number) => void,
 *          sustained?: () => boolean, onSustain?: (on: boolean, tapped: boolean) => void}} on
 *        `after` calls back once the finger has been held long enough, and returns a way to call that off
 */
export function createThumb({ after = laterBy(HOLD_MS), onPress, onOpen, onSlide, onChoose, sustained = () => false, onSustain }) {
  let phase = 'up'; // 'down', then 'held' once the menu is open; or 'brief', then 'long', if sustained
  let start = null;
  let slid = false;
  let callOff = () => {};
  return {
    down(x, y) {
      phase = sustained() ? 'brief' : 'down';
      start = [x, y];
      slid = false;
      if (phase === 'brief') onSustain(true, false);
      callOff = after(() => {
        if (phase === 'brief') phase = 'long';
        if (phase !== 'down') return;
        phase = 'held';
        onOpen();
      });
    },
    move(x, y) {
      if (phase !== 'held') return;
      if (Math.hypot(x - start[0], y - start[1]) > SLID_PX) slid = true;
      if (slid) onSlide(x, y);
    },
    up(x, y) {
      callOff();
      const was = phase;
      phase = 'up';
      if (was === 'down') onPress();
      else if (was === 'brief' || was === 'long') onSustain(false, was === 'brief');
      else if (was === 'held' && slid) onChoose(x, y);
    },
    cancel() {
      callOff();
      if (phase === 'brief' || phase === 'long') onSustain(false, false);
      phase = 'up';
    },
  };
}

/** The glider's Climb: on while held, as with the space bar; a tap leaves it on until the next press. */
export function createClimb() {
  let stayed = false; // when this press began
  return {
    on: false,
    stays: false,
    press(down, tapped = false) {
      if (down) stayed = this.stays;
      this.stays = !down && tapped && !stayed;
      this.on = down || this.stays;
    },
    stop() {
      this.on = this.stays = false;
    },
  };
}

const laterBy = (ms) => (fn) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

/**
 * Put the controls on the page (it has body.touch already).
 * @param {{canvas: HTMLCanvasElement, move: {forward: number, right: number, sprint: boolean, jump: boolean, byView: boolean},
 *          status: () => Parameters<typeof buttonsFor>[0], act: Record<string, () => void>,
 *          ride: (kind: string) => void, toast: (text: string) => void}} host
 *        `move` is filled in for the game to read (`byView`: a drag steers, the glider too); `act` has
 *        explore, mount, sit, view, explorer, globe and minimap
 */
export function installTouchControls({ canvas, move, status, act, ride, toast }) {
  const make = (tag, id, cls, text) => {
    const el = document.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    if (tag === 'button') el.type = 'button';
    return el;
  };
  const root = make('div', 'touch-controls');
  const ring = make('div', 'touch-ring');
  const knob = make('div', 'touch-knob');
  const wheel = make('div', 'touch-wheel');
  const nearButton = make('button', 'touch-near', 'touch-button');
  const mainButton = make('button', 'touch-main', 'touch-button');
  ring.append(knob);
  wheel.hidden = true;
  const paces = make('div', 'touch-pace');
  const paceButtons = [0, 1, 2].map(() => make('button'));
  paces.append(...paceButtons);
  root.append(ring, paces, nearButton, mainButton, wheel);
  document.body.append(root);

  // ---- The stick ----
  let stick = null; // {id, x, y} of the finger that has it
  function restStick() {
    stick = null;
    Object.assign(move, { forward: 0, right: 0, sprint: false });
    ring.classList.remove('held', 'run');
    ring.style.left = ring.style.top = ring.style.bottom = knob.style.transform = '';
  }
  function pushStick(x, y) {
    const [dx, dy] = [x - stick.x, y - stick.y];
    const { riding, medium } = status();
    Object.assign(move, stickMove(dx, dy, riding ? medium : null));
    const k = Math.min(1, STICK_PX / (Math.hypot(dx, dy) || 1));
    knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
    ring.classList.toggle('run', move.sprint);
  }

  // ---- One hand: a pace that lasts, and the view to steer by ----
  let chosen = null;
  try {
    chosen = localStorage.getItem(LAYOUT_KEY);
  } catch {
    // private browsing: two thumbs, until chosen otherwise
  }
  let sideways = window.innerWidth > window.innerHeight;
  let layout = layoutFor(chosen, sideways);
  let pace = 0;
  let back = null; // the pointer that holds Back
  const medium = () => (status().riding ? status().medium : null);
  /** Stop; the glider cannot, and cruises. */
  function rest() {
    restStick();
    pace = medium() === 'air' ? 1 : 0;
    back = null;
  }
  function relayout() {
    const next = layoutFor(chosen, sideways);
    if (next === layout) return;
    layout = next;
    rest();
  }
  function switchLayout() {
    chosen = layout === 'one' ? 'two' : 'one';
    try {
      localStorage.setItem(LAYOUT_KEY, chosen);
    } catch {
      // private browsing: for this visit only
    }
    relayout();
    if (layout === 'two') toast('Two thumbs: the joystick is on the left');
    else toast(`One hand: ${medium() === 'air' ? '' : `tap ${paceLabels(0, medium())[1]} to go, `}drag to steer`, 4000);
  }
  paceButtons.forEach((b, i) => {
    const press = () => {
      pace = i;
    };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (i === 0 && pace === 0 && medium() && medium() !== 'air') {
        b.setPointerCapture(e.pointerId);
        back = e.pointerId;
      } else press();
    });
    for (const type of ['pointerup', 'pointercancel']) {
      b.addEventListener(type, (e) => {
        if (back === e.pointerId) back = null;
      });
    }
    b.addEventListener('click', (e) => {
      if (e.detail === 0) press();
    });
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  });

  // ---- What the buttons do ----
  let jumpFrames = 0; // a tap must be seen by the game's next frame, however short it was
  const climb = createClimb();
  const deeds = {
    ...act,
    layout: switchLayout,
    jump: () => (jumpFrames = 2),
    climb() { // from a keyboard: as a tap
      climb.press(true);
      climb.press(false, true);
    },
  };
  const now = () => buttonsFor({ ...status(), climbing: climb.stays });

  // ---- The round menu ----
  const items = new Map(); // element -> choice
  function openMenu() {
    items.clear();
    wheel.replaceChildren(
      ...menuPlaces(menuItems({ ...status(), layout, sideways })).map((p) => {
        const b = make('button', null, null, p.label);
        if (p.group) b.dataset.group = p.group;
        b.style.left = `${p.x}px`;
        b.style.top = `${p.y}px`;
        items.set(b, p.id);
        return b;
      })
    );
    wheel.hidden = false;
    root.classList.add('menu-open');
    try {
      localStorage.setItem(HINT_KEY, '1');
    } catch {
      // private browsing: the hint comes again next time
    }
  }
  function closeMenu() {
    wheel.hidden = true;
    root.classList.remove('menu-open');
  }
  function choose(id) {
    closeMenu();
    if (id === 'more') openMore();
    else if (deeds[id]) deeds[id]();
    else ride(id);
  }
  const itemAt = (x, y) => {
    const b = document.elementFromPoint(x, y)?.closest?.('#touch-wheel button');
    for (const el of items.keys()) el.classList.toggle('on', el === b);
    return items.get(b);
  };
  wheel.addEventListener('pointerdown', (e) => {
    const id = items.get(e.target.closest('button'));
    if (!id) return;
    e.preventDefault();
    choose(id);
  });
  noClickAfter(wheel);

  for (const [button, which] of [[mainButton, 'main'], [nearButton, 'near']]) {
    const thumb = createThumb({
      sustained: () => now()[which]?.id === 'climb',
      onSustain: (on, tapped) => climb.press(on, tapped),
      onPress: () => deeds[now()[which]?.id]?.(),
      onOpen: openMenu,
      onSlide: itemAt,
      onChoose: (x, y) => {
        const id = itemAt(x, y);
        if (id) choose(id);
      },
    });
    button.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (!wheel.hidden) {
        closeMenu();
        return;
      }
      button.setPointerCapture(e.pointerId);
      thumb.down(e.clientX, e.clientY);
    });
    button.addEventListener('pointermove', (e) => thumb.move(e.clientX, e.clientY));
    button.addEventListener('pointerup', (e) => thumb.up(e.clientX, e.clientY));
    button.addEventListener('pointercancel', () => thumb.cancel());
    // A keyboard or a screen reader sends a click with no pointer before it
    button.addEventListener('click', (e) => {
      if (e.detail === 0) deeds[now()[which]?.id]?.();
    });
    button.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  // ---- Where you are: under the readout, and a tap opens the box to copy it or go elsewhere ----
  const geo = document.getElementById('geo');
  const here = document.getElementById('geo-here');
  const place = make('button', 'touch-place', null);
  root.append(place);
  const copy = make('button', 'touch-copy', 'mini', 'Copy');
  copy.addEventListener('click', () => here.click());
  here.after(copy);
  here.addEventListener('click', () => setTimeout(closeSheets, 900)); // once "Copied" has been seen
  function openPlace() {
    rest(); // no walking on behind it
    document.body.classList.add('touch-geo');
    shade.hidden = false;
  }
  place.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    openPlace();
  });
  noClickAfter(place);
  place.addEventListener('click', (e) => {
    if (e.detail === 0) openPlace();
  });

  // ---- "More": the side panel as a sheet, with what the round menu lacks ----
  const sheet = document.getElementById('hud-left');
  const shade = make('div', 'touch-shade');
  shade.hidden = true;
  document.body.append(shade);
  const row = make('div', 'touch-more-row');
  const full = make('button', null, 'mini', 'Full screen');
  full.addEventListener('click', goFullScreen);
  const minimap = make('button', null, 'mini', 'Minimap');
  minimap.addEventListener('click', () => act.minimap());
  row.append(minimap, full, ...document.querySelectorAll('#controls-help .help-open-btn'));
  const done = make('button', 'touch-more-close', null, '×');
  done.setAttribute('aria-label', 'Close');
  sheet.prepend(done);
  sheet.querySelector('.brand').after(row);
  function openMore() {
    rest();
    document.body.classList.add('touch-more');
    shade.hidden = false;
    sheet.scrollTop = 0;
  }
  function closeSheets() {
    document.body.classList.remove('touch-more', 'touch-geo');
    shade.hidden = true;
  }
  shade.addEventListener('pointerdown', closeSheets);
  noClickAfter(shade);
  // It goes away on a choice, but for making a close-up, which reports there
  const STAYS = '#btn-closeup-create, #btn-closeup-cancel';
  sheet.addEventListener('click', (e) => {
    if (e.target.closest('button, a') && !e.target.closest(STAYS)) closeSheets();
  });

  function goFullScreen() {
    const page = document.documentElement;
    const ask = page.requestFullscreen ?? page.webkitRequestFullscreen;
    if (document.fullscreenElement) {
      document.exitFullscreen();
      return;
    }
    const asApp = navigator.standalone === true || ['standalone', 'fullscreen'].some((m) => window.matchMedia(`(display-mode: ${m})`).matches);
    const way = fullScreenWay({ asApp, canAsk: Boolean(ask) });
    if (way === 'ask') Promise.resolve(ask.call(page)).catch(() => toast('This browser would not go full screen'));
    else if (way === 'home-screen') toast('Safari: Share, then Add to Home Screen. Opened from its icon, there is no address bar', 7000);
    else toast('Already without an address bar');
  }

  let found = false;
  try {
    found = Boolean(localStorage.getItem(HINT_KEY));
  } catch {
    // private browsing: show the hint
  }

  let shown = '';
  let aboard = null; // the ride at the last frame
  let sat = false;
  return {
    /** The canvas's pointer events come here first; true: the stick has this finger. */
    down(e) {
      if (!wheel.hidden) closeMenu();
      if (layout === 'one' || stick || e.pointerType === 'mouse' || status().view === 'diorama') return false;
      if (!inStickArea(e.clientX, e.clientY, canvas.clientWidth, canvas.clientHeight)) return false;
      stick = { id: e.pointerId, x: e.clientX, y: e.clientY };
      ring.classList.add('held');
      ring.style.left = `${e.clientX}px`;
      ring.style.top = `${e.clientY}px`;
      ring.style.bottom = 'auto';
      return true;
    },
    move(e) {
      if (stick?.id !== e.pointerId) return false;
      pushStick(e.clientX, e.clientY);
      return true;
    },
    up(e) {
      if (stick?.id !== e.pointerId) return false;
      restStick();
      return true;
    },
    closeSheets,
    get oneHand() {
      return layout === 'one';
    },
    /** Once a frame, before the game reads `move`. */
    update() {
      const s = status();
      // A phone's keyboard can leave a view wider than high: that is not the phone turned
      if (!document.activeElement?.matches('input, textarea')) sideways = window.innerWidth > window.innerHeight;
      relayout();
      // Getting on or off, sitting down and the map all end a pace
      if (s.riding !== aboard || (s.sitting && !sat) || (s.view === 'diorama' && (stick || pace))) rest();
      aboard = s.riding;
      sat = s.sitting;
      move.byView = layout === 'one';
      const on = s.riding ? s.medium : null;
      if (layout === 'one') Object.assign(move, s.view === 'diorama' ? paceMove(0, null) : paceMove(pace, on, back !== null));
      if (s.medium !== 'air' || !s.riding) climb.stop();
      move.jump = climb.on || jumpFrames > 0;
      if (jumpFrames > 0) jumpFrames--;
      const where = geo.hidden ? '' : here.textContent;
      if (place.textContent !== where) place.textContent = where;
      place.hidden = !where;
      const { main, near } = now();
      const labels = paceLabels(pace, on);
      const next = [s.view === 'diorama', layout, pace, labels, main.label, near?.label].join('|');
      if (next === shown) return;
      shown = next;
      ring.hidden = s.view === 'diorama' || layout === 'one';
      paces.hidden = s.view === 'diorama' || layout !== 'one';
      paceButtons.forEach((b, i) => {
        b.textContent = labels[i];
        b.setAttribute('aria-pressed', i === pace && labels[i] !== 'Back');
      });
      mainButton.textContent = main.label;
      mainButton.classList.toggle('hot', main.id === 'mount');
      nearButton.hidden = !near;
      nearButton.textContent = near?.label ?? '';
    },
    /** Tell a new visitor of the menu, until it has been opened once. */
    hint() {
      if (!found) toast('Hold the button on the right for views, rides and more');
    },
  };
}
