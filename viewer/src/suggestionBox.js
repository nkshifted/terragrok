// The suggestion box: the envelope button in the bottom-right panel opens an envelope, a sheet
// of notebook paper rises out of it, and what the visitor writes is posted to /api/suggestions
// (a Cloudflare Pages Function on the hosted site, the dev server's own stand-in locally). The
// rules it shares with the server are in suggestionRules.js.

import { LIMITS, MESSAGES, SUGGESTIONS_PATH, buildPayload, checkText, cleanText, messageFor } from './suggestionRules.js';

const OPEN_MS = 1150; // the opening animation, as in style.css
const SEND_MS = 1050; // the send-off

/** "1,988 left", and whether that is running out. */
export function countLabel(raw) {
  const left = LIMITS.maxText - cleanText(raw).length;
  return { text: left >= 0 ? `${left.toLocaleString('en-US')} left` : `${(-left).toLocaleString('en-US')} too many`, low: left < 100 };
}

/** Post a note; resolves to a MESSAGES key ('ok' when it was taken). Never throws. */
export async function sendSuggestion(payload, fetchFn = globalThis.fetch) {
  try {
    const res = await fetchFn(SUGGESTIONS_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    // A host with no endpoint answers with a page, not JSON: that is "not available", not a fault
    const isJson = (res.headers.get('content-type') || '').includes('json');
    if (!isJson && res.ok) return 'unavailable';
    const body = isJson ? await res.json().catch(() => null) : null;
    return messageFor(res.status, body);
  } catch {
    return 'failed';
  }
}

const ENVELOPE_ICON =
  '<svg viewBox="0 0 20 14" width="15" height="11" aria-hidden="true" focusable="false">' +
  '<rect x="0.75" y="0.75" width="18.5" height="12.5" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.5"/>' +
  '<path d="M1.2 1.4 10 8.2l8.8-6.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>';

function build() {
  const el = (tag, cls, txt) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt) e.textContent = txt;
    return e;
  };
  const root = el('div', 'suggest-screen');
  root.id = 'suggest-screen';
  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'suggest-title');

  const stage = el('div', 'suggest-stage');
  const envelope = el('div', 'suggest-envelope');
  envelope.setAttribute('aria-hidden', 'true');
  envelope.append(el('div', 'suggest-env-back'), el('div', 'suggest-env-flap'));
  const front = el('div', 'suggest-env-front');
  front.append(el('span', 'suggest-env-stamp'), el('span', 'suggest-env-address', 'TerraGrok'));

  const paper = el('form', 'suggest-paper');
  paper.noValidate = true;
  const title = el('h2', null, 'A note for the mapmaker');
  title.id = 'suggest-title';
  const text = el('textarea');
  text.name = 'text';
  text.rows = 9;
  text.spellcheck = true;
  text.placeholder = 'An idea, something that went wrong, a place worth a visit…';
  text.setAttribute('aria-label', 'Your suggestion or comment');
  // The trap: off the page and out of the tab order, so only a script fills it in
  const trap = el('input', 'suggest-trap');
  trap.type = 'text';
  trap.name = 'website';
  trap.tabIndex = -1;
  trap.autocomplete = 'off';
  trap.setAttribute('aria-hidden', 'true');
  const foot = el('div', 'suggest-foot');
  const count = el('span', 'suggest-count');
  const status = el('span', 'suggest-status');
  status.setAttribute('role', 'status');
  const cancel = el('button', 'suggest-cancel', 'Cancel');
  cancel.type = 'button';
  const send = el('button', 'suggest-send', 'Send');
  send.type = 'submit';
  foot.append(count, status, cancel, send);
  paper.append(el('span', 'suggest-holes'), title, text, trap, foot);

  stage.append(envelope, paper, front);
  root.append(stage);
  return { root, paper, text, trap, count, status, cancel, send };
}

/** A short message at the bottom of the screen, in the explorer's #toast (made here on a page without one). */
function toast(text) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.textContent = text;
  el.classList.add('show');
  window.setTimeout(() => el.classList.remove('show'), 2600);
}

/**
 * Put the suggestion box on the page: every element marked data-suggest-open opens it (and gets
 * the envelope drawn in it). `getPlace` says where the visitor is, kept with the note;
 * `onSent(message)` is told when a note has gone (by default it shows the message itself).
 */
export function installSuggestionBox({ getPlace = () => '', onSent = toast, fetchFn } = {}) {
  const ui = build();
  document.body.append(ui.root);
  let openedAt = 0;
  let busy = false;
  let lastFocus = null;
  let timer = 0;
  const isOpen = () => !ui.root.hidden;

  const say = (key) => {
    ui.status.textContent = key ? MESSAGES[key] : '';
    ui.status.classList.toggle('bad', Boolean(key) && key !== 'ok');
  };
  const syncCount = () => {
    const c = countLabel(ui.text.value);
    ui.count.textContent = c.text;
    ui.count.classList.toggle('low', c.low);
  };

  const open = () => {
    if (isOpen()) return;
    lastFocus = document.activeElement;
    window.clearTimeout(timer);
    openedAt = performance.now();
    say(null);
    syncCount();
    ui.root.hidden = false;
    ui.root.className = 'suggest-screen opening';
    // Focus once the paper has landed, so the caret is not seen sliding out of the envelope
    timer = window.setTimeout(() => {
      ui.root.className = 'suggest-screen open';
      ui.text.focus();
    }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : OPEN_MS);
  };
  const shut = () => {
    window.clearTimeout(timer);
    ui.root.hidden = true;
    ui.root.className = 'suggest-screen';
    busy = false;
    ui.send.disabled = false;
    if (lastFocus && typeof lastFocus.blur === 'function') lastFocus.blur(); // so Space jumps again
  };

  const submit = async () => {
    if (busy) return;
    const problem = checkText(ui.text.value);
    if (problem) {
      say(problem);
      ui.text.focus();
      return;
    }
    busy = true;
    ui.send.disabled = true;
    ui.status.textContent = 'Sending…';
    ui.status.classList.remove('bad');
    const result = await sendSuggestion(
      buildPayload({ text: ui.text.value, place: getPlace(), openMs: performance.now() - openedAt, website: ui.trap.value }),
      fetchFn
    );
    if (!isOpen()) return; // closed while it was on its way
    if (result !== 'ok') {
      busy = false;
      ui.send.disabled = false;
      say(result);
      return;
    }
    ui.text.value = '';
    say(null);
    ui.root.className = 'suggest-screen sending';
    timer = window.setTimeout(() => {
      shut();
      onSent(MESSAGES.ok);
    }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : SEND_MS);
  };

  ui.paper.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  // Cancel throws the note away. Esc and a click outside only put it down: what was written is
  // still there when the box is opened again, so a slip of the hand loses nothing
  ui.cancel.addEventListener('click', () => {
    ui.text.value = '';
    ui.trap.value = '';
    shut();
  });
  ui.text.addEventListener('input', () => {
    syncCount();
    if (ui.status.classList.contains('bad')) say(null);
  });
  ui.root.addEventListener('pointerdown', (e) => {
    if (e.target === ui.root && !busy) shut(); // a click outside the paper
  });
  for (const b of document.querySelectorAll('[data-suggest-open]')) {
    if (!b.querySelector('svg')) b.insertAdjacentHTML('afterbegin', ENVELOPE_ICON);
    b.addEventListener('click', open);
  }
  // Capture, as the help screen does: while the note is open, keys are writing, not walking
  for (const type of ['keydown', 'keyup']) {
    window.addEventListener(
      type,
      (e) => {
        if (!isOpen()) return;
        if (type === 'keyup') return; // let key-ups through, so a key held on opening is not stuck
        if (e.key === 'Escape') {
          e.preventDefault();
          shut();
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          submit();
        }
        e.stopImmediatePropagation();
      },
      true
    );
  }
  return { open, close: shut, isOpen };
}
