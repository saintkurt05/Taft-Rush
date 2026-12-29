// Taft Rush: HUD, screens, floating text, particles, camera shake, VHS mode.
import {
  COLORS, LANE_WIDTH, POWERUPS, SPEED_TIERS, STATION_INTERVAL, STORAGE, STUMBLE,
} from './config.js';
import { Mode, emit, formatMinutes, on, state, stationName } from './state.js';
import { projectX, projectY, scaleAt, view } from './projection.js';

const OVER_DELAY = 0.35;    // let the crash read before the board drops in
const OVER_LOCK = 0.4;      // then ignore input so a late tap does not restart
const COUNT_STEP = 0.55;    // seconds per number of the resume countdown
const BANNER_TIME = 2.4;    // matches the CSS 'drop' animation
const HINT_TIME = 2.6;

const JOKES = {
  jeepney: ['Para po! Pero hindi ganyan ang pagpara.', 'Sa likod ang sakay, hindi sa harap.', 'Bayad muna bago bangga.'],
  bus: ['Lumuwag din sa loob. Sa labas ka kasi.', 'May upuan pa raw. Sa bumper.', 'Aircon bus, mainit na ulo.'],
  tricycle: ['Special trip ka tuloy, boss.', 'Isang tricycle lang pala ang tatapos sa iyo.', 'Hanggang kanto lang ang biyahe mo.'],
  pillar: ['Nauna pa ang poste ng LRT sa iyo.', '1984 pa nandiyan ang poste. Ngayon mo lang nakita?', 'Close ka na sa LRT. Sobrang close.'],
  barrier: ['No loading, no unloading, no jumping pala.', 'Under construction. Pati ikaw.', 'Ang harang, tinatalon. Hindi niyayakap.'],
  overhead: ['Yumuko ka kasi. Low clearance, high ego.', 'Tumama sa sign na may nakasulat na INGAT.', 'Matangkad ka pala. Congrats.'],
};
const JOKES_ANY = ['Text mo na si boss: "Sir, traffic po sa Taft."', 'On the way na raw siya. Nasa bahay pa.', 'Sana nag-LRT ka na lang.'];

const HINTS = [
  { touch: 'SWIPE LEFT / RIGHT', keys: 'LEFT / RIGHT KEYS', sub: 'Lipat lane, singit pa more' },
  { touch: 'SWIPE UP', keys: 'UP KEY', sub: 'Talon sa harang at baha' },
  { touch: 'SWIPE DOWN', keys: 'DOWN KEY', sub: 'Yuko sa ilalim ng sign' },
];

const POWER_KEYS = ['board', 'magnet', 'double'];

// ---- module state (no DOM until initUI) ----
let dom = null;
let reduced = false;
let coarse = true;
let shownMode = null;
let jokeTurn = 0;

const shown = { minute: -1, score: -1, coins: -1, station: -1, bar: -1, mult: 0, combo: -1, comboBar: -1, best: undefined, stamp: '' };
const shownPower = { board: -1, magnet: -1, double: -1 };

let overTimer = -1;      // counts down to showing the game over board
let overLock = 0;        // input stays locked while > 0
let countLeft = 0;       // resume countdown, seconds
let countShown = 0;
let hintStep = -1;
let hintTimer = 0;
let hintsDone = false;
let bannerTimer = 0;
const bannerQueue = [];

let swallowClickUntil = 0; // see confirm()

// ---- effects ----
let trauma = 0;          // 0..1, noisy shake
let wobble = 0;          // seconds of stumble wobble left
let flash = 0;           // seconds left
const FLASH_TIME = 0.16;
let fxTime = 0;

const MAX_PARTICLES = 90;
const particles = [];
for (let i = 0; i < MAX_PARTICLES; i++) {
  particles.push({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0, grav: 0, color: '#fff', shape: 0, spin: 0 });
}
let nextParticle = 0;

const MAX_POPUPS = 10;
const popups = [];
for (let i = 0; i < MAX_POPUPS; i++) {
  popups.push({ life: 0, max: 1, x: 0, y: 0, z: 0, text: '', sub: '', tone: 'info', lift: 0, big: false, born: 0, half: 0 });
}
let nextPopup = 0;

const LINES = 18;
const lineAngle = new Float32Array(LINES);
const linePhase = new Float32Array(LINES);
const lineRate = new Float32Array(LINES);
for (let i = 0; i < LINES; i++) {
  // Fan out to the sides only: the road ahead stays clear.
  const side = i % 2 ? 0 : Math.PI;
  lineAngle[i] = side + (((i * 0.618) % 1) - 0.5) * 1.5;
  linePhase[i] = (i * 0.381) % 1;
  lineRate[i] = 1.5 + ((i * 0.73) % 1);
}

const TONES = { good: COLORS.jeepYellow, bad: '#ff5a4f', info: COLORS.cream };
const FONT = "Impact, Haettenschweiler, 'HelveticaNeue-CondensedBlack', 'Avenir Next Condensed', 'Roboto Condensed', sans-serif-condensed, 'Arial Narrow', Arial, sans-serif";
let fontW = 0;
let fontBig = '';
let fontMid = '';
let fontSmall = '';
let fontPx = 24;

const rnd = (a, b) => a + Math.random() * (b - a);

function spawnParticle(x, y, z, vx, vy, vz, size, life, grav, color, shape) {
  const p = particles[nextParticle];
  nextParticle = (nextParticle + 1) % MAX_PARTICLES;
  p.x = x; p.y = y; p.z = z; p.vx = vx; p.vy = vy; p.vz = vz;
  p.size = size; p.life = p.max = life; p.grav = grav; p.color = color; p.shape = shape;
  p.spin = Math.random() * 6;
}

function amount(n) {
  return state.settings.lowFps || reduced ? Math.ceil(n / 2) : n;
}

function dust(n, x, spread) {
  for (let i = amount(n); i > 0; i--) {
    spawnParticle(x + rnd(-0.3, 0.3), 0.08, rnd(-0.3, 0.2), rnd(-spread, spread), rnd(0.4, 1.7), 0, rnd(0.13, 0.27), rnd(0.25, 0.5), 2, COLORS.curb, 0);
  }
}
function splash(x) {
  for (let i = amount(18); i > 0; i--) {
    spawnParticle(x + rnd(-0.4, 0.4), 0.1, rnd(-0.2, 0.5), rnd(-3.4, 3.4), rnd(2.5, 6), rnd(0, 3), rnd(0.09, 0.2), rnd(0.4, 0.7), 16, i % 3 ? COLORS.puddle : '#d9eef8', 0);
  }
}
function sparkle(x, y) {
  for (let i = amount(4); i > 0; i--) {
    spawnParticle(x, y, 0.1, rnd(-2.2, 2.2), rnd(0.5, 3.6), 0, rnd(0.12, 0.2), rnd(0.22, 0.4), 6, i % 2 ? COLORS.coin : '#fffbe6', 2);
  }
}
const DEBRIS = [COLORS.jeepRed, COLORS.jeepYellow, COLORS.chrome, COLORS.jeepBlue, COLORS.cream];
function debris(x, n) {
  for (let i = amount(n); i > 0; i--) {
    spawnParticle(x + rnd(-0.4, 0.4), rnd(0.4, 1.5), 0.3, rnd(-5, 5), rnd(2, 8.5), rnd(-3.5, 1.5), rnd(0.12, 0.3), rnd(0.6, 1.1), 17, DEBRIS[i % DEBRIS.length], 1);
  }
}

function addPopup(text, sub, tone, x, y, z, big) {
  // Two systems may announce the same thing in one frame: show it once.
  let lift = 0;
  for (let i = 0; i < MAX_POPUPS; i++) {
    const q = popups[i];
    if (q.life <= 0) continue;
    const age = fxTime - q.born;
    if (q.text === text && age < 0.12) return;
    if (age < 0.4 && Math.abs(q.x - x) < 2) lift = Math.max(lift, q.lift + (q.sub ? 2 : 1.15));
  }
  const p = popups[nextPopup];
  nextPopup = (nextPopup + 1) % MAX_POPUPS;
  p.text = text; p.sub = sub; p.tone = TONES[tone] || TONES.info;
  p.x = x; p.y = y; p.z = z; p.big = big; p.lift = lift; p.born = fxTime; p.half = 0;
  p.life = p.max = big ? 1.05 : 0.85;
}

function addTrauma(v) { trauma = Math.min(1, Math.max(trauma, v)); }

function vibrate(pattern) {
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* not allowed, no problem */ }
}

function clearEffects() {
  for (let i = 0; i < MAX_PARTICLES; i++) particles[i].life = 0;
  for (let i = 0; i < MAX_POPUPS; i++) popups[i].life = 0;
  trauma = 0; wobble = 0; flash = 0;
  state.camera.shakeX = 0; state.camera.shakeY = 0; state.camera.roll = 0;
}

// ---- storage ----
function readVhs() {
  try {
    const v = localStorage.getItem(STORAGE.vhs);
    return v === '1' || v === 'true';
  } catch { return false; }
}
function writeVhs(v) {
  try { localStorage.setItem(STORAGE.vhs, v ? '1' : '0'); } catch { /* private mode */ }
}

// ---- DOM helpers ----
const $ = (id) => document.getElementById(id);
const fmt = (n) => Math.floor(n).toLocaleString('en-US');

/** "1 HR 07 MINS" into the four spans of a .time element, so numbers can be bigger than units. */
function setTime(el, minutes) {
  const parts = formatMinutes(minutes).split(' ');
  for (let i = 0; i < 4; i++) {
    const span = el.children[i];
    span.textContent = parts[i] || '';
    span.hidden = !parts[i];
  }
  el.classList.toggle('long', parts.length > 2);
}

function replay(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

function syncToggles() {
  const { muted, vhs } = state.settings;
  for (const b of dom.muteBtns) b.setAttribute('aria-pressed', String(!!muted));
  for (const b of dom.vhsBtns) b.setAttribute('aria-pressed', String(!!vhs));
  dom.muteLabel.textContent = muted ? 'TUNOG OFF' : 'TUNOG ON';
  dom.vhsLabel.textContent = vhs ? 'VHS ON' : 'VHS OFF';
  dom.vhs.hidden = !vhs;
  dom.ui.classList.toggle('has-vhs', !!vhs);
}

function setVhs(value, persist) {
  state.settings.vhs = value;
  if (persist) writeVhs(value);
  shown.stamp = '';
  syncToggles();
  emit('setting:vhs', value);
}

function setMute(value) {
  state.settings.muted = value;
  emit('setting:mute', value);
  syncToggles();
}

// ---- banners ----
function pushBanner(kind, small, text) {
  // Only the newest of each kind is worth reading.
  for (let i = bannerQueue.length - 1; i >= 0; i--) if (bannerQueue[i].kind === kind) bannerQueue.splice(i, 1);
  bannerQueue.push({ kind, small, text });
}
function clearBanners() {
  bannerQueue.length = 0;
  bannerTimer = 0;
  dom.banner.hidden = true;
}
function updateBanner(dt) {
  if (bannerTimer > 0) {
    bannerTimer -= dt;
    if (bannerTimer <= 0) dom.banner.hidden = true;
  }
  if (bannerTimer <= 0 && bannerQueue.length) {
    const b = bannerQueue.shift();
    dom.bannerSmall.textContent = b.small;
    dom.bannerSmall.hidden = !b.small;
    dom.bannerText.textContent = b.text;
    dom.banner.className = `banner ${b.kind}`;
    dom.banner.hidden = false; // display none -> flex restarts the CSS animation
    bannerTimer = BANNER_TIME;
  }
}

// ---- hints ----
function showHint(step) {
  hintStep = step;
  hintTimer = HINT_TIME;
  if (step < 0 || step >= HINTS.length) {
    if (step >= HINTS.length) hintsDone = true;
    hintStep = -1;
    dom.hint.hidden = true;
    return;
  }
  const h = HINTS[step];
  dom.hint.hidden = true;
  void dom.hint.offsetWidth;
  dom.hint.dataset.k = String(step);
  dom.hintT.textContent = coarse ? h.touch : h.keys;
  dom.hintS.textContent = h.sub;
  dom.hint.hidden = false;
}
function hintAction(action) {
  if (hintStep < 0 || state.mode !== Mode.PLAYING) return;
  const did = (hintStep === 0 && (action === 'left' || action === 'right'))
    || (hintStep === 1 && action === 'up') || (hintStep === 2 && action === 'down');
  if (did) hintTimer = Math.min(hintTimer, 0.5);
}

// ---- countdown ----
function startCountdown() {
  if (state.mode !== Mode.PAUSED || countLeft > 0) return;
  countLeft = COUNT_STEP * 3;
  countShown = 0;
  dom.pause.hidden = true;
  dom.banner.hidden = true;
  bannerTimer = 0;
  dom.count.hidden = false;
  dom.live.textContent = 'Resuming';
}
function cancelCountdown() {
  if (countLeft <= 0) return;
  countLeft = 0;
  dom.count.hidden = true;
  if (state.mode === Mode.PAUSED) {
    dom.pause.hidden = false;
    focusPrimary(dom.pause);
  }
}
function updateCountdown(dt) {
  if (countLeft <= 0) return;
  countLeft -= dt;
  if (countLeft <= 0) {
    countLeft = 0;
    dom.count.hidden = true;
    emit('request:resume');
    return;
  }
  const n = Math.ceil(countLeft / COUNT_STEP);
  if (n !== countShown) {
    countShown = n;
    dom.countN.textContent = String(n);
    replay(dom.countN, 'tick');
  }
}

// ---- screens ----
function focusPrimary(screen) {
  const b = screen.querySelector('.go');
  if (b) b.focus({ preventScroll: true });
}

function syncMode() {
  const mode = state.mode;
  if (mode === shownMode) return;
  shownMode = mode;
  countLeft = 0;
  dom.count.hidden = true;
  dom.start.hidden = mode !== Mode.MENU;
  dom.pause.hidden = mode !== Mode.PAUSED;
  dom.hud.hidden = mode === Mode.MENU;
  dom.hud.inert = mode !== Mode.PLAYING; // no tabbing to buttons behind a dialog
  dom.ui.classList.toggle('at-start', mode === Mode.MENU);
  if (mode !== Mode.GAME_OVER) { dom.over.hidden = true; overTimer = -1; }
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  if (mode === Mode.PAUSED) focusPrimary(dom.pause);
  if (mode === Mode.MENU) { clearEffects(); clearBanners(); showHint(-1); }
  if (mode === Mode.GAME_OVER) { clearBanners(); showHint(-1); }
}

function onRunStart() {
  clearEffects();
  clearBanners();
  dom.live.textContent = '';
  // First timers only: once a record exists they know how to run.
  showHint(!hintsDone && !state.best ? 0 : -1);
}

function onRunOver(r) {
  const type = r.crashedInto || state.crashedInto;
  const pool = JOKES[type] && jokeTurn % 4 !== 3 ? JOKES[type] : JOKES_ANY;
  const joke = pool[jokeTurn++ % pool.length];
  setTime(dom.overTime, r.minutes);
  dom.overStation.textContent = r.station;
  dom.overScore.textContent = fmt(r.score);
  dom.overCoins.textContent = fmt(r.coins);
  dom.overRec.textContent = fmt(Math.max(r.score, state.best ? state.best.score : 0));
  dom.overBest.hidden = !r.isBest;
  dom.overJoke.textContent = joke;
  dom.live.textContent = `Game over. Stuck in Taft for ${formatMinutes(r.minutes).toLowerCase()}. Furthest station: ${r.station}. Score ${fmt(r.score)}.${r.isBest ? ' New best!' : ''} ${joke}`;
  overTimer = OVER_DELAY;
  overLock = OVER_DELAY + OVER_LOCK;
  dom.over.classList.add('wait');
}

function updateOver(dt) {
  if (state.mode !== Mode.GAME_OVER) return;
  if (overLock > 0) {
    overLock -= dt;
    if (overLock <= 0) dom.over.classList.remove('wait');
  }
  if (overTimer >= 0) {
    overTimer -= dt;
    if (overTimer < 0) {
      dom.hud.hidden = true;
      dom.over.hidden = false;
      focusPrimary(dom.over);
    }
  }
}

// ---- input ----
function act(name) {
  switch (name) {
    case 'mute': setMute(!state.settings.muted); break;
    case 'vhs': setVhs(!state.settings.vhs, true); break;
    case 'pause': if (state.mode === Mode.PLAYING) emit('request:pause'); break;
    case 'play': if (state.mode === Mode.MENU) emit('request:start'); break;
    case 'resume': startCountdown(); break;
    case 'restart': if (state.mode === Mode.PAUSED) emit('request:restart'); break;
    case 'replay': if (state.mode === Mode.GAME_OVER && overLock <= 0) emit('request:restart'); break;
    case 'menu':
      if (state.mode === Mode.PAUSED || (state.mode === Mode.GAME_OVER && overLock <= 0)) emit('request:menu');
      break;
    default:
  }
}

function onClick(e) {
  const b = e.target.closest ? e.target.closest('button[data-act]') : null;
  if (!b) return;
  // detail 0 = made by Enter/Space. confirm() already ran this button for the same key press.
  if (e.detail === 0 && performance.now() < swallowClickUntil) {
    swallowClickUntil = 0;
    return;
  }
  act(b.dataset.act);
  // Toggles by touch or mouse must not keep focus, or Space would press them mid-run.
  if (e.detail !== 0 || state.mode === Mode.PLAYING) b.blur();
}

/** Enter/Space from input.js. A focused button wins, and its own click event is then swallowed. */
function confirm() {
  const el = document.activeElement;
  const focused = el && el.dataset && el.dataset.act && dom.ui.contains(el) && el.offsetParent !== null ? el.dataset.act : '';
  if (focused) swallowClickUntil = performance.now() + 1000;
  if (focused) act(focused);
  else if (state.mode === Mode.MENU) act('play');
  else if (state.mode === Mode.PAUSED) act('resume');
  else if (state.mode === Mode.GAME_OVER) act('replay');
}

export function initUI() {
  dom = {
    ui: $('ui'), hud: $('hud'), start: $('s-start'), pause: $('s-pause'), over: $('s-over'),
    time: $('hud-time'), score: $('hud-score'), coins: $('hud-coins'),
    stNow: $('st-now'), stNext: $('st-next'), stBar: $('st-bar'), stTrain: $('st-train'), line: $('line'),
    combo: $('combo'), comboX: $('combo-x'), comboN: $('combo-n'), comboBar: $('combo-bar'),
    pill: {}, pillBar: {},
    hint: $('hint'), hintT: $('hint-t'), hintS: $('hint-s'),
    banner: $('banner'), bannerSmall: $('banner-s'), bannerText: $('banner-t'),
    best: $('best'), count: $('count'), countN: $('count-n'), live: $('live'),
    overTime: $('over-time'), overStation: $('over-st'), overScore: $('over-score'), overCoins: $('over-coins'),
    overRec: $('over-rec'), overBest: $('over-best'), overJoke: $('over-joke'),
    vhs: $('vhs'), vhsTime: $('vhs-time'),
    muteBtns: document.querySelectorAll('[data-act=mute]'), vhsBtns: document.querySelectorAll('[data-act=vhs]'),
    muteLabel: document.querySelector('[data-label=mute]'), vhsLabel: document.querySelector('[data-label=vhs]'),
  };
  for (const k of POWER_KEYS) {
    dom.pill[k] = $(`p-${k}`);
    dom.pillBar[k] = dom.pill[k].querySelector('u');
  }

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  reduced = motion.matches;
  if (motion.addEventListener) motion.addEventListener('change', (e) => { reduced = e.matches; });
  coarse = window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;

  if (!coarse) $('guide-how').textContent = 'KEYS:';

  dom.ui.addEventListener('click', onClick);
  window.addEventListener('keydown', () => { swallowClickUntil = 0; }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelCountdown(); });
  window.addEventListener('blur', cancelCountdown);
  // iOS ignores user-scalable=no, so pinch and long-press menus are stopped by hand.
  const stop = (e) => { if (e.cancelable) e.preventDefault(); };
  document.addEventListener('gesturestart', stop);
  document.addEventListener('dblclick', stop);
  document.addEventListener('contextmenu', stop);
  document.addEventListener('touchmove', stop, { passive: false });

  state.settings.vhs = readVhs();
  syncToggles();
  syncMode();

  on('mode', syncMode);
  on('setting:mute', () => syncToggles());
  on('input', (a) => {
    if (a === 'confirm') confirm();
    else if (a !== 'pause') hintAction(a);
    // initUI runs before initEngine, so the press that pauses is still PLAYING here.
    else if (state.mode === Mode.PAUSED) { if (countLeft > 0) cancelCountdown(); else startCountdown(); }
  });
  on('run:start', onRunStart);
  on('run:over', onRunOver);
  on('station', (s) => { pushBanner('station', 'NOW ARRIVING:', s.name); });
  on('tier', (t) => { if (t.index > 0) pushBanner('tier', 'TRAFFIC ALERT:', t.name); });
  on('fps:low', () => {
    if (!state.settings.vhs) return;
    setVhs(false, false); // the saved choice stays, this phone just needs a break today
    pushBanner('note', '', 'VHS OFF MUNA, HINIHINGAL NA');
  });

  on('land', () => dust(7, state.player.x, 2.2));
  on('roll', () => dust(5, state.player.x, 1.5));
  on('lane', () => { if (state.player.grounded) dust(3, state.player.x, 1); });
  on('coin', (c) => sparkle(c.x, c.y));
  on('nearmiss', (n) => {
    addTrauma(0.2);
    addPopup(n.text, `+${n.points}`, 'good', n.x, 1.9, 0, true);
  });
  on('popup', (p) => addPopup(p.text, '', p.tone, p.x, p.y, p.z, false));
  on('stumble', (s) => {
    wobble = STUMBLE.wobble;
    addTrauma(0.3);
    if (s.type === 'puddle') splash(state.player.x);
    else if (s.type === 'side') sparkle(state.player.x, 0.9);
    else dust(9, state.player.x, 2.6);
    vibrate(45);
  });
  on('board:save', (b) => {
    addTrauma(0.6);
    debris(b.x, 14);
    vibrate([40, 30, 40]);
  });
  on('crash', (c) => {
    addTrauma(1);
    flash = FLASH_TIME;
    debris(Number.isFinite(c.x) ? c.x : state.player.x, 30);
    dust(8, state.player.x, 3.5);
    vibrate([90, 40, 160]);
  });
  on('power:start', (p) => { if (p.type === 'board') dust(6, state.player.x, 2); });
}

// ---- per frame ----
function updateHud() {
  const minute = Math.floor(state.commuteMinutes);
  if (minute !== shown.minute) {
    // A jump of 2 or more is a delay, not the clock: make the board flinch.
    const delayed = shown.minute >= 0 && minute - shown.minute >= 2;
    shown.minute = minute;
    setTime(dom.time, minute);
    if (delayed) replay(dom.time, 'bump');
  }
  const score = Math.floor(state.score);
  if (score !== shown.score) { shown.score = score; dom.score.textContent = fmt(score); }
  if (state.coins !== shown.coins) { shown.coins = state.coins; dom.coins.textContent = fmt(state.coins); }

  if (state.stationIndex !== shown.station) {
    shown.station = state.stationIndex;
    dom.stNow.textContent = state.currentStation;
    dom.stNext.textContent = stationName(state.stationIndex + 1);
  }
  const bar = Math.floor(((state.progressMinutes % STATION_INTERVAL) / STATION_INTERVAL) * 200) / 2;
  if (bar !== shown.bar) {
    shown.bar = bar;
    dom.stBar.style.transform = `scaleX(${bar / 100})`;
    dom.stTrain.style.transform = `translateX(${bar}%)`;
  }

  for (let i = 0; i < POWER_KEYS.length; i++) {
    const k = POWER_KEYS[i];
    const left = state.power[k];
    const pct = left > 0 ? Math.min(100, Math.ceil((left / POWERUPS[k].duration) * 100)) : 0;
    if (pct === shownPower[k]) continue;
    if ((pct > 0) !== (shownPower[k] > 0)) dom.pill[k].hidden = pct === 0;
    if (pct <= 25 !== shownPower[k] <= 25) dom.pill[k].classList.toggle('low', pct <= 25);
    shownPower[k] = pct;
    dom.pillBar[k].style.transform = `scaleX(${pct / 100})`;
  }

  if (state.multiplier !== shown.mult || state.combo !== shown.combo) {
    const up = state.multiplier > shown.mult;
    shown.mult = state.multiplier;
    shown.combo = state.combo;
    dom.combo.hidden = state.multiplier <= 1 && state.combo <= 0;
    dom.comboX.textContent = `x${state.multiplier}`;
    dom.comboN.textContent = state.combo > 0 ? `${state.combo} SINGIT` : 'POINTS';
    if (up) replay(dom.comboX, 'bump');
  }
  const cb = state.combo > 0 ? Math.min(50, Math.ceil(state.comboTimer * 10)) : 0; // tenths of a second
  if (cb !== shown.comboBar) {
    shown.comboBar = cb;
    dom.comboBar.style.transform = `scaleX(${cb / 50})`;
  }
}

function updateBest() {
  if (state.best === shown.best) return;
  shown.best = state.best;
  const b = state.best;
  if (b) {
    dom.best.innerHTML = 'BEST <b></b> &middot; <span></span> &middot; <span></span>';
    dom.best.children[0].textContent = `${fmt(b.score)} PTS`;
    dom.best.children[1].textContent = formatMinutes(b.minutes);
    dom.best.children[2].textContent = b.station;
  } else {
    dom.best.textContent = 'WALA PANG RECORD. IKAW NA!';
  }
}

let stampTimer = 0;
function updateStamp(dt) {
  if (!state.settings.vhs) return;
  stampTimer -= dt;
  if (stampTimer > 0 && shown.stamp) return;
  stampTimer = 0.5;
  const d = new Date();
  const s = d.toLocaleString('en-US', { month: 'short', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' }).toUpperCase().replace(/,/g, '');
  if (s !== shown.stamp) { shown.stamp = s; dom.vhsTime.textContent = s; }
}

function updateEffects(dt) {
  fxTime += dt;
  const scroll = state.mode === Mode.PLAYING ? state.speed : 0;
  for (let i = 0; i < MAX_PARTICLES; i++) {
    const p = particles[i];
    if (p.life <= 0) continue;
    p.life -= dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += (p.vz - scroll * 0.35) * dt; // partly carried along so it stays readable
    p.vy -= p.grav * dt;
    if (p.y < 0.03) { p.y = 0.03; p.vy *= -0.3; p.vx *= 0.7; }
    if (p.z < -3.5) p.life = 0;
  }
  for (let i = 0; i < MAX_POPUPS; i++) if (popups[i].life > 0) popups[i].life -= dt;
  if (flash > 0) flash -= dt;

  const cam = state.camera;
  if (trauma > 0 || wobble > 0) {
    trauma = Math.max(0, trauma - dt * (trauma > 0.5 ? 1.5 : 1.1));
    wobble = Math.max(0, wobble - dt);
    const k = trauma * trauma * (reduced ? 0.15 : 1);
    const w = (wobble / STUMBLE.wobble) * (reduced ? 0 : 1);
    cam.shakeX = (Math.sin(fxTime * 71) * 11 + Math.sin(fxTime * 113) * 7) * k + Math.sin(fxTime * 22) * 5 * w;
    cam.shakeY = (Math.sin(fxTime * 83 + 1) * 11 + Math.sin(fxTime * 131) * 6) * k;
    cam.roll = Math.sin(fxTime * 47) * 0.028 * k + Math.sin(fxTime * 22 + 0.6) * 0.016 * w;
  } else if (cam.shakeX !== 0 || cam.shakeY !== 0 || cam.roll !== 0) {
    cam.shakeX = 0; cam.shakeY = 0; cam.roll = 0;
  }
}

export function updateUI(dt) {
  if (!dom) return;
  syncMode();
  updateStamp(dt);
  if (state.mode === Mode.PAUSED) { updateCountdown(dt); return; }
  updateEffects(dt);
  if (state.mode === Mode.MENU) { updateBest(); updateBanner(dt); return; }
  updateHud();
  updateBanner(dt);
  if (state.mode === Mode.PLAYING && hintStep >= 0) {
    hintTimer -= dt;
    if (hintTimer <= 0) showHint(hintStep + 1);
  }
  updateOver(dt);
}

// ---- canvas overlay ----
function drawSpeedLines(ctx) {
  const top = SPEED_TIERS[SPEED_TIERS.length - 1].speed;
  const k = (state.speed - 18) / (top - 18);
  if (k <= 0 || reduced || state.mode !== Mode.PLAYING) return;
  const amt = Math.min(1, k);
  const n = state.settings.lowFps ? LINES >> 1 : LINES;
  const cx = view.cx;
  const cy = view.horizonY + view.h * 0.08;
  const reach = Math.hypot(view.w, view.h) * 0.62;
  const inner = view.w * 0.4;
  const t = state.runTime;
  ctx.globalAlpha = 0.12 + 0.24 * amt;
  ctx.fillStyle = COLORS.cream;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const f = (linePhase[i] + t * lineRate[i]) % 1;
    const r0 = inner + (reach - inner) * f * f;
    const r1 = r0 + 26 + 100 * f * amt;
    const c = Math.cos(lineAngle[i]);
    const s = Math.sin(lineAngle[i]);
    const hw = 0.6 + 1.7 * f;
    ctx.moveTo(cx + c * r0, cy + s * r0);
    ctx.lineTo(cx + c * r1 - s * hw, cy + s * r1 + c * hw);
    ctx.lineTo(cx + c * r1 + s * hw, cy + s * r1 - c * hw);
    ctx.closePath();
  }
  ctx.fill();
  ctx.globalAlpha = 1;
}

function drawParticles(ctx) {
  for (let i = 0; i < MAX_PARTICLES; i++) {
    const p = particles[i];
    if (p.life <= 0) continue;
    const s = scaleAt(p.z);
    const x = projectX(p.x, p.z);
    const y = projectY(p.y, p.z);
    const f = p.life / p.max;
    ctx.fillStyle = p.color;
    if (p.shape === 0) { // soft blob: grows and fades
      ctx.globalAlpha = Math.min(1, f * 1.4) * 0.85;
      ctx.beginPath();
      ctx.arc(x, y, p.size * s * (1.35 - f * 0.5), 0, 6.2832);
      ctx.fill();
    } else if (p.shape === 1) { // tumbling chip with an ink edge
      const r = p.size * s;
      const a = p.spin + p.life * 9;
      const c = Math.cos(a) * r;
      const d = Math.sin(a) * r;
      ctx.globalAlpha = Math.min(1, f * 3);
      ctx.beginPath();
      ctx.moveTo(x + c, y + d);
      ctx.lineTo(x - d * 0.6, y + c * 0.6);
      ctx.lineTo(x - c, y - d);
      ctx.lineTo(x + d * 0.6, y - c * 0.6);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = COLORS.ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else { // four-point glint
      const r = p.size * s * (0.5 + f);
      const q = r * 0.24;
      ctx.globalAlpha = Math.min(1, f * 2);
      ctx.beginPath();
      ctx.moveTo(x, y - r); ctx.lineTo(x + q, y - q); ctx.lineTo(x + r, y); ctx.lineTo(x + q, y + q);
      ctx.lineTo(x, y + r); ctx.lineTo(x - q, y + q); ctx.lineTo(x - r, y); ctx.lineTo(x - q, y - q);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

function setFonts() {
  if (fontW === view.w + view.h * 10000) return;
  fontW = view.w + view.h * 10000;
  fontPx = Math.round(Math.max(17, Math.min(34, Math.min(view.w / 390, view.h / 720) * 26)));
  fontBig = `900 ${fontPx}px ${FONT}`;
  fontMid = `900 ${Math.round(fontPx * 0.86)}px ${FONT}`;
  fontSmall = `900 ${Math.round(fontPx * 0.72)}px ${FONT}`;
}

function drawPopups(ctx) {
  let ready = false;
  for (let i = 0; i < MAX_POPUPS; i++) {
    const p = popups[i];
    if (p.life <= 0) continue;
    if (!ready) {
      ready = true;
      setFonts();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = COLORS.ink;
    }
    const f = 1 - p.life / p.max;
    ctx.font = p.big ? fontBig : fontMid;
    if (!p.half) p.half = ctx.measureText(p.text).width / 2 + 10;
    let x = projectX(p.x, p.z);
    // Text belongs beside the runner, not on top: push it clear of the player.
    if (Math.abs(p.x - state.player.x) < LANE_WIDTH * 0.5) x = projectX(state.player.x, 0) + (state.player.x > 0.6 ? -1 : 1) * (p.half + scaleAt(0) * 0.55);
    const half = Math.min(p.half, view.w / 2);
    x = Math.max(half, Math.min(view.w - half, x));
    const y = Math.max(view.horizonY + fontPx, projectY(p.y, p.z) - (reduced ? 0 : f * fontPx * 2) - p.lift * fontPx);
    const pop = reduced ? 1 : f < 0.12 ? 0.6 + f * 4.2 : f < 0.22 ? 1.1 - (f - 0.12) : 1;
    ctx.save();
    ctx.globalAlpha = f > 0.72 ? (1 - f) / 0.28 : 1;
    ctx.translate(x, y);
    ctx.scale(pop, pop);
    ctx.lineWidth = fontPx * 0.26;
    ctx.strokeText(p.text, 0, 0);
    ctx.fillStyle = p.tone;
    ctx.fillText(p.text, 0, 0);
    if (p.sub) {
      ctx.font = fontSmall;
      ctx.lineWidth = fontPx * 0.2;
      ctx.strokeText(p.sub, 0, fontPx * 0.95);
      ctx.fillStyle = COLORS.cream;
      ctx.fillText(p.sub, 0, fontPx * 0.95);
    }
    ctx.restore();
  }
}

export function drawOverlay(ctx) {
  ctx.save();
  drawSpeedLines(ctx);
  drawParticles(ctx);
  if (state.mode === Mode.PLAYING || state.mode === Mode.PAUSED) drawPopups(ctx);
  // Board sparks: a cheap flicker behind the wheels, no pool needed.
  if (state.mode === Mode.PLAYING && state.power.board > 0 && state.player.grounded) {
    const s = scaleAt(-0.4);
    const x = projectX(state.player.x, -0.4);
    const y = projectY(0.05, -0.4);
    ctx.strokeStyle = COLORS.jeepYellow;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = Math.sin(state.runTime * (37 + i * 11) + i * 2);
      const b = Math.abs(Math.sin(state.runTime * (29 + i * 7) + i));
      const sx = x + (i - 2) * s * 0.14;
      ctx.moveTo(sx, y);
      ctx.lineTo(sx + a * s * 0.25, y + (0.08 + b * 0.24) * s);
    }
    ctx.stroke();
  }
  if (flash > 0 && !reduced) {
    ctx.globalAlpha = (flash / FLASH_TIME) * 0.65;
    ctx.fillStyle = COLORS.cream;
    ctx.fillRect(0, 0, view.w, view.h);
  }
  ctx.restore();
}
