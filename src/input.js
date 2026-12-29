// Taft Rush: touch, mouse and keyboard, turned into
// 'left' 'right' 'up' 'down' 'pause' 'confirm'.
import { INPUT } from './config.js';
import { state, Mode } from './state.js';

const INTERACTIVE = 'button, a[href], input, select, textarea, label, summary, [role="button"], [data-no-swipe]';

const CHAIN_FACTOR = 1.25;    // a turn within one touch needs a little more travel than a fresh swipe
const REPEAT_FACTOR = 4;      // travelling on in the same direction counts again only after a long way
const REST_MS = 80;           // a finger that rested this long starts a fresh swipe
const DOUBLE_TAP_MS = 320;

let act = null;

// One gesture is tracked at a time, finger or mouse.
const g = { active: false, id: 0, ax: 0, ay: 0, lx: 0, ly: 0, lt: 0, dir: '', travel: 0 };

function begin(id, x, y, t) {
  g.active = true;
  g.id = id;
  g.ax = g.lx = x;
  g.ay = g.ly = y;
  g.lt = t;
  g.dir = '';
  g.travel = 0;
}

function direction(dx, dy) {
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? 'right' : 'left';
  return dy > 0 ? 'down' : 'up';
}

function track(x, y, t) {
  const mx = x - g.lx;
  const my = y - g.ly;
  if (mx === 0 && my === 0) return; // keep lt, so a resting finger is noticed
  const rested = t - g.lt > REST_MS;
  if (g.dir !== '') {
    if (rested) {
      // finger paused, then moved again: a fresh swipe from where it rested
      g.dir = '';
      g.travel = 0;
      g.ax = g.lx;
      g.ay = g.ly;
    } else if (direction(mx, my) === g.dir) {
      // Still the same stroke. The anchor rides along, so sideways drift never
      // adds up to a false turn and a reversal is measured from the turning point.
      g.travel += Math.max(Math.abs(mx), Math.abs(my));
      g.ax = x;
      g.ay = y;
    }
  }
  g.lx = x;
  g.ly = y;
  g.lt = t;

  const dx = x - g.ax;
  const dy = y - g.ay;
  const reach = Math.max(Math.abs(dx), Math.abs(dy));
  const need = INPUT.swipeThreshold * (g.dir === '' ? 1 : CHAIN_FACTOR);
  if (reach >= need) fire(direction(dx, dy), x, y);
  else if (g.dir !== '' && g.travel >= INPUT.swipeThreshold * REPEAT_FACTOR) fire(g.dir, x, y);
}

function fire(dir, x, y) {
  g.dir = dir;
  g.travel = 0;
  g.ax = x;
  g.ay = y;
  act(dir);
}

function isInteractive(target) {
  return !!(target && target.closest && target.closest(INTERACTIVE));
}

/** True inside a panel that really scrolls, so a small screen can still scroll it. */
function inScroller(target, root) {
  for (let n = target; n && n !== root && n.nodeType === 1; n = n.parentElement) {
    if (n.scrollHeight > n.clientHeight + 1) {
      const o = getComputedStyle(n).overflowY;
      if (o === 'auto' || o === 'scroll') return true;
    }
  }
  return false;
}

function findTouch(list, id) {
  for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i];
  return null;
}

function bindTouch(el) {
  let lastTap = -1e9;
  let free = false; // this touch belongs to a button or a scrolling panel

  el.addEventListener('touchstart', (e) => {
    // The tracked finger may have ended on an element that was removed meanwhile.
    if (g.active && !findTouch(e.touches, g.id)) g.active = false;
    // Extra fingers are ignored, except the other thumb taking over once this one has swiped.
    if (g.active && g.dir === '') return;
    if (e.touches.length === 1) free = false;
    if (isInteractive(e.target) || inScroller(e.target, el)) {
      if (!g.active) free = true;
      return;
    }
    const t = e.changedTouches[0];
    free = false;
    begin(t.identifier, t.clientX, t.clientY, e.timeStamp);
  }, { passive: false });

  el.addEventListener('touchmove', (e) => {
    if (e.cancelable && (!free || e.touches.length > 1)) e.preventDefault();
    if (!g.active) return;
    const t = findTouch(e.changedTouches, g.id);
    if (t) track(t.clientX, t.clientY, e.timeStamp);
  }, { passive: false });

  el.addEventListener('touchend', (e) => {
    const t = g.active ? findTouch(e.changedTouches, g.id) : null;
    if (t) {
      track(t.clientX, t.clientY, e.timeStamp);
      g.active = false;
    }
    if (!isInteractive(e.target)) {
      // A quick second tap on the street would zoom the page.
      if (e.cancelable && e.timeStamp - lastTap < DOUBLE_TAP_MS) e.preventDefault();
      lastTap = e.timeStamp;
    }
  }, { passive: false });

  el.addEventListener('touchcancel', (e) => {
    if (g.active && findTouch(e.changedTouches, g.id)) g.active = false;
  });
}

function bindMouse(el) {
  const MOUSE = -1;
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || g.active || isInteractive(e.target)) return;
    begin(MOUSE, e.clientX, e.clientY, e.timeStamp);
  });
  window.addEventListener('mousemove', (e) => {
    if (!g.active || g.id !== MOUSE) return;
    if ((e.buttons & 1) === 0) { g.active = false; return; } // released outside the window
    track(e.clientX, e.clientY, e.timeStamp);
  });
  window.addEventListener('mouseup', () => {
    if (g.active && g.id === MOUSE) g.active = false;
  });
}

function keyAction(key) {
  switch (key) {
    case 'ArrowLeft': case 'a': case 'A': return 'left';
    case 'ArrowRight': case 'd': case 'D': return 'right';
    case 'ArrowUp': case 'w': case 'W': return 'up';
    case 'ArrowDown': case 's': case 'S': return 'down';
    case 'p': case 'P': case 'Escape': return 'pause';
    case 'Enter': return 'confirm';
    case ' ': case 'Spacebar': return state.mode === Mode.PLAYING ? 'up' : 'confirm';
    default: return '';
  }
}

function bindKeys() {
  let swallowSpaceUp = false;

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const action = keyAction(e.key);
    if (action === '') return;
    const playing = state.mode === Mode.PLAYING;
    const space = e.key === ' ' || e.key === 'Spacebar';
    const activates = space || e.key === 'Enter';
    const target = e.target;

    // Form fields keep their own keys outside a run.
    if (!playing && e.key !== 'Escape' && target && target.closest
      && target.closest('input, select, textarea')) return;

    // A focused button presses itself; emitting 'confirm' too would act twice.
    // During a run Space always jumps, even if a button kept the focus.
    if (activates && isInteractive(target) && !(playing && space)) {
      if (e.repeat) e.preventDefault();
      return;
    }

    if (activates || e.key.startsWith('Arrow')) e.preventDefault();
    if (e.repeat) return;
    if (space) swallowSpaceUp = true;
    act(action);
  });

  // Browsers press a focused button on Space keyup, so that half is stopped as well.
  window.addEventListener('keyup', (e) => {
    if (swallowSpaceUp && (e.key === ' ' || e.key === 'Spacebar')) {
      swallowSpaceUp = false;
      e.preventDefault();
    }
  });
}

/** el: the element that receives swipes. onAction: called with the action string. */
export function initInput(el, onAction) {
  act = onAction;
  g.active = false;
  bindTouch(el);
  bindMouse(el);
  bindKeys();

  const stop = (e) => { if (e.cancelable && !isInteractive(e.target)) e.preventDefault(); };
  el.addEventListener('contextmenu', stop);
  el.addEventListener('selectstart', stop);
  el.addEventListener('dragstart', stop);
  el.addEventListener('gesturestart', (e) => e.preventDefault()); // iOS pinch
  window.addEventListener('blur', () => { g.active = false; });

  // No double-tap zoom. Panning is stopped in touchmove, so inner panels can still scroll.
  if (getComputedStyle(el).touchAction === 'auto') el.style.touchAction = 'manipulation';
}
