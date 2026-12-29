// Taft Rush: every sound is synthesised here with Web Audio. Driven only by events.
import { LANE_WIDTH, STORAGE } from './config.js';
import { Mode, on, state } from './state.js';

// ---- levels ----
const SFX_LEVEL = 0.9;
const MUSIC_PLAY = 0.33;
const MUSIC_MENU = 0.18;
const MAX_SFX = 22;      // simultaneous sound-effect voices
const MAX_MUSIC = 20;
const LOOKAHEAD = 0.2;   // seconds of music scheduled in advance
const TICK_MS = 50;

let ready = false;
let G = null;            // everything tied to the current AudioContext
let ticker = 0;
let step = 0;            // 16th notes since the loop began
let nextTime = 0;
let lastGesture = -1e9;
let failedGestures = 0;
let asleep = false;      // we suspended the context because the page is hidden
let quiet = false;       // from the crash until the next run or the menu
const lastPlayed = {};   // per-sound rate limiting, in context time

const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);

// ---- lifecycle ----
export function initAudio() {
  if (ready) return;
  ready = true;
  try { state.settings.muted = localStorage.getItem(STORAGE.mute) === '1'; } catch { /* private mode */ }
  subscribe();
  if (typeof window === 'undefined' || !window.addEventListener) return;
  const opts = { capture: true, passive: true };
  // These are the events iOS accepts as a user gesture. They stay attached,
  // because a call or Siri can interrupt the context at any time.
  window.addEventListener('touchend', unlock, opts);
  window.addEventListener('pointerup', unlock, opts);
  window.addEventListener('click', unlock, opts);
  window.addEventListener('keydown', unlock, opts);
  window.addEventListener('pagehide', sleep);
  window.addEventListener('pageshow', wake);
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => { if (isHidden()) sleep(); else wake(); });
  }
}

export function setMuted(value) {
  const muted = !!value;
  state.settings.muted = muted;
  try { localStorage.setItem(STORAGE.mute, muted ? '1' : '0'); } catch { /* private mode */ }
  if (G) ramp(G.out.gain, muted ? 0 : 1, 0.04);
}

function isHidden() { return typeof document !== 'undefined' && !!document.hidden; }

function unlock() {
  if (G && G.ctx.state === 'running') { failedGestures = 0; return; }
  const now = Date.now();
  if (now - lastGesture > 500) { // one tap fires several of these events
    lastGesture = now;
    // iOS can leave a context stuck after an interruption: start over with a new one.
    if (G && ++failedGestures > 3) { discard(); failedGestures = 0; }
  }
  asleep = false;
  if (!G) build();
  if (!G) return;
  try {
    const kick = G.ctx.createBufferSource(); // silent buffer, wakes the iOS output
    kick.buffer = G.silence;
    kick.connect(G.ctx.destination);
    kick.onended = () => kick.disconnect();
    kick.start(0);
  } catch { /* the next gesture tries again */ }
  resume();
}

function resume() {
  if (!G || G.ctx.state === 'running' || G.ctx.state === 'closed') return;
  try {
    const p = G.ctx.resume();
    if (p && p.catch) p.catch(() => {});
  } catch { /* needs a gesture */ }
}

function sleep() {
  asleep = true;
  stopTicker();
  if (!G || G.ctx.state === 'closed') return;
  try {
    const p = G.ctx.suspend();
    if (p && p.catch) p.catch(() => {});
  } catch { /* already stopped */ }
}

function wake() {
  if (isHidden()) return;
  asleep = false;
  if (G && G.ctx.state === 'running') onStateChange(); else resume();
}

function discard() {
  const old = G;
  G = null;
  stopTicker();
  old.ctx.onstatechange = null;
  try {
    const p = old.ctx.close();
    if (p && p.catch) p.catch(() => {});
  } catch { /* gone already */ }
}

function build() {
  const Ctor = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
  if (!Ctor) return;
  let ctx;
  try { ctx = new Ctor({ latencyHint: 'interactive' }); } catch { return; }
  try {
    const out = gainNode(ctx, state.settings.muted ? 0 : 1, ctx.destination); // mute
    const trim = gainNode(ctx, 0.95, out); // takes back the compressor's make-up gain
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -15;
    comp.knee.value = 10;
    comp.ratio.value = 8;
    comp.attack.value = 0.003;
    comp.release.value = 0.18;
    comp.connect(trim);

    const sfx = gainNode(ctx, SFX_LEVEL, comp);
    const duck = gainNode(ctx, 1, comp);   // dips under big sound effects
    const music = gainNode(ctx, 0, duck);  // follows the game mode
    const tone = filterNode(ctx, 'lowpass', 12000, 0.3, music);

    // Fixed channel strips, so each note only needs a source and an envelope.
    const pluck = filterNode(ctx, 'lowpass', 2600, 1.2, tone);
    const echo = ctx.createDelay(1);
    echo.delayTime.value = 0.33;
    const echoGain = gainNode(ctx, 0.2, tone);
    pluck.connect(echo); echo.connect(echoGain);

    const rate = ctx.sampleRate;
    const noise = ctx.createBuffer(1, rate, rate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    G = {
      ctx, out, sfx, duck, music, tone, pluck, echo, noise,
      drums: gainNode(ctx, 1, tone),
      bass: filterNode(ctx, 'lowpass', 620, 3, tone),
      hat: filterNode(ctx, 'highpass', 7500, 0.5, tone),
      clap: filterNode(ctx, 'bandpass', 1700, 0.9, tone),
      silence: ctx.createBuffer(1, 1, rate),
      canPan: typeof ctx.createStereoPanner === 'function',
      voices: 0, notes: 0,
    };
    for (const k in lastPlayed) delete lastPlayed[k];
    ctx.onstatechange = onStateChange;
    onStateChange();
  } catch {
    G = null;
    try { ctx.close(); } catch { /* nothing to close */ }
  }
}

function onStateChange() {
  if (!G) return;
  if (G.ctx.state === 'running' && !isHidden()) {
    failedGestures = 0;
    applyMode();
    startTicker();
  } else {
    stopTicker(); // suspended, or 'interrupted' on iOS; the next gesture resumes it
    if (!asleep && !isHidden()) resume(); // e.g. a quick hide and return
  }
}

// ---- node helpers ----
function gainNode(ctx, value, dest) {
  const g = ctx.createGain();
  g.gain.value = value;
  g.connect(dest);
  return g;
}
function filterNode(ctx, type, freq, q, dest) {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  f.connect(dest);
  return f;
}
function ramp(param, value, time) {
  const now = G.ctx.currentTime;
  const from = param.value;
  param.cancelScheduledValues(now);
  param.setValueAtTime(from, now);
  param.linearRampToValueAtTime(value, now + time);
}

/** Play a prepared source through an envelope, and free every node when it ends. */
function voice(src, bus, t, dur, vol, attack, extra, isMusic) {
  const g = G; // a rebuilt context must not receive this voice's countdown
  const env = g.ctx.createGain();
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(vol, t + attack);
  env.gain.exponentialRampToValueAtTime(vol * 0.001, t + Math.max(dur, attack + 0.01));
  env.gain.linearRampToValueAtTime(0, t + Math.max(dur, attack + 0.01) + 0.01);
  if (extra) { src.connect(extra); extra.connect(env); } else src.connect(env);
  env.connect(bus);
  if (isMusic) g.notes++; else g.voices++;
  src.onended = () => {
    src.disconnect(); env.disconnect();
    if (extra) extra.disconnect();
    if (isMusic) g.notes--; else g.voices--;
  };
  src.start(t);
  src.stop(t + Math.max(dur, attack + 0.01) + 0.02);
}

/** Oscillator voice, sliding from f0 to f1. */
function tone(bus, type, f0, f1, t, dur, vol, attack = 0.004, isMusic = false) {
  if (isMusic ? G.notes >= MAX_MUSIC : G.voices >= MAX_SFX) return;
  const o = G.ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.8);
  voice(o, bus, t, dur, vol, attack, null, isMusic);
}

/** Filtered noise voice, its filter sliding from f0 to f1. */
function hiss(bus, type, f0, f1, q, t, dur, vol, attack = 0.004) {
  if (G.voices >= MAX_SFX) return;
  const s = G.ctx.createBufferSource();
  s.buffer = G.noise;
  s.loop = true;
  s.loopStart = Math.random() * 0.5;
  const f = G.ctx.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(f0, t);
  if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  voice(s, bus, t, dur, vol, attack, f, false);
}

/** Noise through one of the fixed drum strips. */
function tick(bus, t, dur, vol) {
  if (G.notes >= MAX_MUSIC) return;
  const s = G.ctx.createBufferSource();
  s.buffer = G.noise;
  s.loop = true;
  s.loopStart = Math.random() * 0.5;
  voice(s, bus, t, dur, vol, 0.002, null, true);
}

/** Bus panned to a world x, released after `life` seconds of audio. */
function panned(x, t, life) {
  if (!G.canPan || !x) return G.sfx;
  const p = G.ctx.createStereoPanner();
  p.pan.value = Math.max(-0.7, Math.min(0.7, x / (LANE_WIDTH * 2)));
  p.connect(G.sfx);
  // A silent source ends with the sound, and frees the panner on the audio clock.
  const s = G.ctx.createBufferSource();
  s.buffer = G.silence;
  s.loop = true;
  s.connect(p);
  s.onended = () => { s.disconnect(); p.disconnect(); };
  s.start(t);
  s.stop(t + life);
  return p;
}

function dip(level, hold) {
  const p = G.duck.gain, now = G.ctx.currentTime, from = p.value;
  p.cancelScheduledValues(now);
  p.setValueAtTime(from, now);
  p.linearRampToValueAtTime(level, now + 0.03);
  p.setValueAtTime(level, now + 0.03 + hold);
  p.linearRampToValueAtTime(1, now + 0.33 + hold);
}

/** Start time for a sound, or -1 when it must not play. `gap` = min seconds between repeats. */
function begin(name, gap) {
  if (!G || state.settings.muted || isHidden()) return -1;
  const st = G.ctx.state;
  // A context that is just waking up in this very gesture may queue its first click.
  if (st !== 'running' && !(st === 'suspended' && Date.now() - lastGesture < 300)) return -1;
  const now = G.ctx.currentTime;
  if (lastPlayed[name] !== undefined && now - lastPlayed[name] < gap) return -1;
  lastPlayed[name] = now;
  return now + 0.005;
}

// ---- sound effects ----
const COIN_NOTES = [76, 79, 81, 84, 86, 88, 91, 93, 96, 98]; // A minor pentatonic, like the music

function sfxCoin(e) {
  const t = begin('coin', 0.045);
  if (t < 0) return;
  const n = COIN_NOTES[Math.min(COIN_NOTES.length, Math.max(1, (e && e.chain) || 1)) - 1];
  tone(G.sfx, 'triangle', midi(n), midi(n), t, 0.09, 0.2, 0.002);
  tone(G.sfx, 'sine', midi(n + 7), midi(n + 7), t + 0.045, 0.24, 0.17, 0.003);
}

function sfxLane(e) {
  const t = begin('lane', 0.05);
  if (t < 0) return;
  const dir = e ? e.to - e.from : 0;
  hiss(panned(dir * 1.6, t, 0.25), 'bandpass', 500, 1900, 1.1, t, 0.15, 0.5, 0.03);
}

function sfxJump() {
  const t = begin('jump', 0.08);
  if (t < 0) return;
  tone(G.sfx, 'triangle', 250, 590, t, 0.18, 0.3, 0.006);
  hiss(G.sfx, 'bandpass', 700, 2200, 0.8, t, 0.13, 0.12, 0.015);
}

function sfxLand() {
  const t = begin('land', 0.08);
  if (t < 0) return;
  tone(G.sfx, 'sine', 165, 62, t, 0.12, 0.42, 0.003);
  hiss(G.sfx, 'lowpass', 1300, 350, 0.6, t, 0.08, 0.24);
}

function sfxRoll() {
  const t = begin('roll', 0.1);
  if (t < 0) return;
  for (let i = 0; i < 3; i++) hiss(G.sfx, 'bandpass', 420 + i * 90, 950 - i * 160, 1, t + i * 0.085, 0.13, 0.34 - i * 0.07, 0.03);
  tone(G.sfx, 'sine', 210, 95, t, 0.26, 0.2, 0.02);
}

function sfxStumble(e) {
  const t = begin('stumble', 0.1);
  if (t < 0) return;
  const type = e && e.type;
  dip(0.6, 0.12);
  if (type === 'puddle') {
    hiss(G.sfx, 'bandpass', 2600, 520, 0.7, t, 0.36, 0.55, 0.008);
    hiss(G.sfx, 'highpass', 3200, 5200, 0.5, t + 0.03, 0.24, 0.15, 0.03);
    for (let i = 0; i < 3; i++) tone(G.sfx, 'sine', 380 + i * 130, 880 + i * 210, t + 0.09 + i * 0.07, 0.07, 0.18, 0.006);
  } else if (type === 'cone') {
    tone(G.sfx, 'square', 330, 150, t, 0.13, 0.17, 0.003);
    tone(G.sfx, 'triangle', 520, 240, t, 0.2, 0.36, 0.003);
    tone(G.sfx, 'triangle', 410, 210, t + 0.15, 0.13, 0.2, 0.003);
    hiss(G.sfx, 'bandpass', 1300, 700, 1.5, t, 0.06, 0.3, 0.002);
  } else {
    tone(G.sfx, 'sine', 190, 72, t, 0.18, 0.5, 0.003);
    tone(G.sfx, 'triangle', 742, 716, t, 0.22, 0.13, 0.002);
    tone(G.sfx, 'triangle', 1187, 1150, t, 0.15, 0.08, 0.002);
    hiss(G.sfx, 'bandpass', 1500, 600, 1, t, 0.1, 0.34, 0.002);
  }
}

// Little jeepney horn licks: [semitones above A4, start, length] in 16ths of a beat grid.
const HORNS = [
  [[0, 0, 1], [0, 1.4, 1], [7, 2.8, 2.6]],
  [[7, 0, 1], [3, 1.2, 1], [7, 2.4, 1], [10, 3.6, 2.4]],
  [[0, 0, 0.9], [5, 1.1, 0.9], [3, 2.2, 0.9], [7, 3.3, 2.6]],
];
let hornIndex = 0;

function sfxHorn(e) {
  const t = begin('horn', 0.45);
  if (t < 0) return;
  dip(0.5, 0.35);
  const bus = panned(e && e.x ? e.x - state.player.x : 0, t, 1.1);
  const lick = HORNS[hornIndex++ % HORNS.length];
  for (const [n, at, len] of lick) {
    const f = midi(69 + n), s = t + at * 0.072, d = len * 0.072 + 0.05;
    brass(bus, f, s, d, 0.34);
    brass(bus, f * 1.26, s, d, 0.22); // the second trumpet, a third above
  }
}

/** Held note with a soft edge: a sawtooth trumpet behind a nasal filter. */
function brass(bus, f, t, dur, vol) {
  if (G.voices >= MAX_SFX) return;
  const g = G, ctx = g.ctx;
  const o = ctx.createOscillator();
  o.type = 'sawtooth';
  o.frequency.setValueAtTime(f * 0.965, t);
  o.frequency.linearRampToValueAtTime(f, t + 0.025);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 1350;
  filter.Q.value = 0.7;
  const env = ctx.createGain();
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(vol, t + 0.012);
  env.gain.setValueAtTime(vol, t + dur - 0.03);
  env.gain.linearRampToValueAtTime(0, t + dur);
  o.connect(filter); filter.connect(env); env.connect(bus);
  g.voices++;
  o.onended = () => { o.disconnect(); filter.disconnect(); env.disconnect(); g.voices--; };
  o.start(t);
  o.stop(t + dur + 0.01);
}

function bell(n, t, vol, dur) {
  tone(G.sfx, 'sine', midi(n), midi(n), t, dur, vol, 0.005);
  tone(G.sfx, 'sine', midi(n) * 2.76, midi(n) * 2.76, t, dur * 0.35, vol * 0.22, 0.003);
  tone(G.sfx, 'triangle', midi(n - 12), midi(n - 12), t, dur * 0.8, vol * 0.35, 0.01);
}

function sfxStation() {
  const t = begin('station', 1);
  if (t < 0) return;
  dip(0.4, 0.8);
  bell(76, t, 0.19, 0.55);
  bell(83, t + 0.19, 0.19, 0.55);
  bell(81, t + 0.4, 0.2, 1.1);
}

const POWER_ROOT = { board: 69, magnet: 72, double: 74 };
function sfxPowerStart(e) {
  const t = begin('powerup', 0.1);
  if (t < 0) return;
  dip(0.6, 0.25);
  const root = POWER_ROOT[e && e.type] || 69;
  for (let i = 0; i < 4; i++) {
    const f = midi(root + (i === 0 ? 0 : i === 1 ? 5 : i === 2 ? 7 : 12));
    tone(G.sfx, 'square', f, f, t + i * 0.065, i === 3 ? 0.32 : 0.1, 0.1, 0.004);
    tone(G.sfx, 'triangle', f * 2, f * 2, t + i * 0.065, i === 3 ? 0.36 : 0.12, 0.13, 0.004);
  }
  hiss(G.sfx, 'bandpass', 900, 5200, 1.2, t, 0.34, 0.12, 0.1);
}

function sfxPowerEnd() {
  const t = begin('powerdown', 0.1);
  if (t < 0) return;
  tone(G.sfx, 'triangle', midi(76), midi(75.5), t, 0.13, 0.24, 0.005);
  tone(G.sfx, 'triangle', midi(69), midi(64), t + 0.12, 0.28, 0.26, 0.005);
}

function sfxBoardSave(e) {
  const t = begin('save', 0.2);
  if (t < 0) return;
  dip(0.5, 0.25);
  const bus = panned(e && e.x ? e.x - state.player.x : 0, t, 0.6);
  hiss(bus, 'bandpass', 2100, 500, 1.2, t, 0.16, 0.5, 0.002); // the deck snaps
  tone(bus, 'square', 210, 88, t, 0.12, 0.16, 0.002);
  tone(bus, 'sine', 150, 52, t, 0.24, 0.45, 0.003);
  tone(bus, 'triangle', 640, 1280, t + 0.09, 0.2, 0.18, 0.01);
}

const CLATTER = [523, 811, 1187, 1493, 1979, 2411]; // inharmonic, like loose sheet metal
function sfxCrash() {
  const t = begin('crash', 0.3);
  quiet = true;
  if (G) applyMode(0.06);
  if (t < 0) return;
  tone(G.sfx, 'sine', 135, 36, t, 0.5, 0.8, 0.003);
  hiss(G.sfx, 'lowpass', 3400, 240, 0.7, t, 0.42, 0.7, 0.002);
  for (let i = 0; i < 7; i++) {
    const at = t + 0.05 + i * 0.075 + Math.random() * 0.035;
    const f = CLATTER[(i * 5 + 2) % CLATTER.length] * (0.94 + Math.random() * 0.12);
    const v = 0.17 * (1 - i * 0.11);
    tone(G.sfx, 'triangle', f, f * 0.985, at, 0.2, v, 0.002);
    tone(G.sfx, 'square', f * 1.51, f * 1.5, at, 0.07, v * 0.3, 0.002);
  }
  // one hubcap settling
  for (let i = 0; i < 4; i++) tone(G.sfx, 'triangle', 1640, 1610, t + 0.68 + 0.11 * i * (1 - i * 0.1), 0.09, 0.07 - i * 0.012, 0.002);
}

function sfxClick() {
  const t = begin('click', 0.05);
  if (t < 0) return;
  tone(G.sfx, 'triangle', 880, 1320, t, 0.06, 0.24, 0.002);
  hiss(G.sfx, 'highpass', 3500, 3500, 0.5, t, 0.02, 0.1, 0.002);
}

// ---- music: an original eight-bar budots/disco loop in A minor ----
const REST = 0;
// One bass root per bar; the bass bounces between it and its octave.
const ROOTS = [45, 45, 41, 43, 45, 45, 50, 52];
// Plucked hook, 16ths, MIDI notes. A B A C, so it answers itself instead of nagging.
const HOOK_A = [81, 0, 0, 84, 0, 0, 81, 0, 79, 0, 81, 0, 0, 0, 76, 0];
const HOOK_B = [76, 0, 0, 79, 0, 0, 81, 0, 0, 0, 79, 0, 76, 0, 74, 0];
const HOOK_C = [81, 0, 0, 84, 0, 0, 86, 0, 84, 0, 81, 0, 79, 0, 0, 0];
const HOOK_D = [76, 0, 76, 0, 0, 79, 0, 0, 80, 0, 0, 0, 83, 0, 0, 0];
const EMPTY = new Array(16).fill(REST);
const HOOKS = [HOOK_A, HOOK_B, HOOK_A, HOOK_C, EMPTY, HOOK_B, HOOK_C, HOOK_D];
const BASS = [1, 0, 2, 0, 1, 0, 2, 1, 0, 0, 2, 0, 1, 0, 2, 2]; // 1 root, 2 octave
const CLAPS = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0];
const BELL = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]; // cowbell-ish block, tier 2 up
const LOOP = ROOTS.length * 16;

function musicLevel() {
  if (quiet) return 0;
  if (state.mode === Mode.PLAYING) return MUSIC_PLAY;
  if (state.mode === Mode.MENU) return MUSIC_MENU;
  return 0; // paused, game over
}

function applyMode(time = 0.12) {
  if (!G) return;
  const level = musicLevel();
  ramp(G.music.gain, level, level > 0 ? 0.3 : time);
  ramp(G.tone.frequency, state.mode === Mode.MENU ? 1500 : 12000, 0.3);
}

function startTicker() {
  if (ticker) return;
  nextTime = G.ctx.currentTime + 0.06;
  ticker = setInterval(pump, TICK_MS);
  if (ticker && ticker.unref) ticker.unref(); // Node tests may exit
}
function stopTicker() {
  if (ticker) clearInterval(ticker);
  ticker = 0;
}

function pump() {
  if (!G || G.ctx.state !== 'running') return;
  const now = G.ctx.currentTime;
  if (nextTime < now) nextTime = now + 0.03; // after a stall, carry on instead of catching up
  if (musicLevel() === 0 || state.settings.muted) return;
  const bpm = state.mode === Mode.MENU ? 118 : 126 + Math.min(4, state.tier) * 4;
  const sixteenth = 15 / bpm;
  while (nextTime < now + LOOKAHEAD) {
    playStep(step, nextTime, sixteenth);
    nextTime += sixteenth;
    step = (step + 1) % LOOP;
  }
}

function playStep(s, t, len) {
  const bar = s >> 4, i = s & 15;
  const menu = state.mode === Mode.MENU;
  const tier = menu ? 0 : state.tier;
  const swing = i & 1 ? len * 0.1 : 0;
  const at = t + swing;

  if ((i & 3) === 0) tone(G.drums, 'sine', 150, 46, t, 0.2, menu ? 0.4 : 0.72, 0.003, true);
  if (CLAPS[i]) tick(G.clap, t, 0.14, 0.42);
  if ((i & 3) === 2) tick(G.hat, t, 0.07, 0.26);
  else if (tier >= 1) tick(G.hat, at, 0.025, 0.1);
  if (bar === 7 && i >= 12) tick(G.clap, t, 0.07, 0.14 + (i - 12) * 0.06); // fill

  if (BASS[i]) {
    const f = midi(ROOTS[bar] + (BASS[i] === 2 ? 12 : 0));
    tone(G.bass, 'sawtooth', f, f, at, len * 1.5, 0.42, 0.005, true);
  }
  const n = HOOKS[bar][i];
  if (n) {
    const f = midi(n);
    // The quick upward chirp is the budots part.
    tone(G.pluck, 'square', f * 0.84, f, at, 0.17, 0.15, 0.004, true);
    tone(G.pluck, 'triangle', f, f, at, 0.24, 0.17, 0.004, true);
  }
  if (tier >= 2 && BELL[i] && (bar & 1)) tone(G.pluck, 'square', 812, 806, at, 0.05, 0.07, 0.002, true);
}

// ---- wiring ----
function safe(fn) {
  return (e) => { try { fn(e); } catch { /* sound must never break the game */ } };
}

function subscribe() {
  on('coin', safe(sfxCoin));
  on('lane', safe(sfxLane));
  on('jump', safe(sfxJump));
  on('land', safe(sfxLand));
  on('roll', safe(sfxRoll));
  on('stumble', safe(sfxStumble));
  on('nearmiss', safe(sfxHorn));
  on('station', safe(sfxStation));
  on('power:start', safe(sfxPowerStart));
  on('power:end', safe(sfxPowerEnd));
  on('board:save', safe(sfxBoardSave));
  on('crash', safe(sfxCrash));
  for (const r of ['start', 'pause', 'resume', 'restart', 'menu']) on('request:' + r, safe(sfxClick));
  on('setting:mute', safe(setMuted));
  on('run:start', safe(() => { quiet = false; step = 0; applyMode(); }));
  on('mode', safe((e) => {
    if (e && e.mode === Mode.MENU) quiet = false;
    applyMode();
  }));
}
