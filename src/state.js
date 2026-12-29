// Taft Rush: single source of truth + event bus. Owned by the lead.
import { SPEED_TIERS, STATIONS, STATION_INTERVAL } from './config.js';

export const Mode = Object.freeze({
  MENU: 'MENU', PLAYING: 'PLAYING', PAUSED: 'PAUSED', GAME_OVER: 'GAME_OVER',
});

// ---- event bus ----
const listeners = new Map();
export function on(type, fn) {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(fn);
  return () => listeners.get(type).delete(fn);
}
export function emit(type, payload) {
  const set = listeners.get(type);
  if (set) for (const fn of set) fn(payload);
}

// ---- state ----
export const state = {
  mode: Mode.MENU,
  time: 0,              // seconds since load, always advances (idle animation)
  runTime: 0,           // seconds in this run
  speed: SPEED_TIERS[0].speed, // current units/s, 0 when not PLAYING
  tier: 0,
  distance: 0,          // units travelled, for scrolling textures; never shown
  progressMinutes: 0,   // Taft minutes from running; drives stations and sky
  delayMinutes: 0,      // minutes added by stumbles
  commuteMinutes: 0,    // progress + delay; this is what the HUD shows
  stationIndex: 0,      // counts up without wrapping
  currentStation: STATIONS[0],
  score: 0,
  coins: 0,
  combo: 0,             // near misses in the current chain
  comboTimer: 0,
  multiplier: 1,        // combo multiplier x (2 if 'double' is active)
  power: { board: 0, magnet: 0, double: 0 }, // seconds left
  player: {},
  camera: { x: 0, shakeX: 0, shakeY: 0, roll: 0 },
  obstacles: [],        // active, owned by spawner.js
  items: [],            // active coins and power-ups, owned by items.js
  settings: { muted: false, vhs: false, lowFps: false },
  best: null,           // { minutes, station, score } or null
  crashedInto: null,    // obstacle type
};

export function resetPlayer() {
  Object.assign(state.player, {
    lane: 0, fromLane: 0, laneT: 1, // laneT 0..1 progress of the current lane change
    x: 0, y: 0, vy: 0, tilt: 0,
    grounded: true, rolling: 0,     // rolling = seconds left
    stumble: 0,                     // seconds of stumble invulnerability left
    invulnerable: 0,                // seconds of full invulnerability (after a board save)
    runPhase: 0,                    // radians, for the leg cycle
    dead: false,
  });
}

/** Restore everything a run touches. Settings and best survive. Emits nothing. */
export function resetRun() {
  state.runTime = 0;
  state.speed = SPEED_TIERS[0].speed;
  state.tier = 0;
  state.distance = 0;
  state.progressMinutes = 0;
  state.delayMinutes = 0;
  state.commuteMinutes = 0;
  state.stationIndex = 0;
  state.currentStation = STATIONS[0];
  state.score = 0;
  state.coins = 0;
  state.combo = 0;
  state.comboTimer = 0;
  state.multiplier = 1;
  state.power.board = state.power.magnet = state.power.double = 0;
  Object.assign(state.camera, { x: 0, shakeX: 0, shakeY: 0, roll: 0 });
  state.crashedInto = null;
  resetPlayer();
}
resetPlayer();

export function stationIndexAt(progressMinutes) {
  return Math.floor(progressMinutes / STATION_INTERVAL);
}
export function stationName(index) {
  return STATIONS[index % STATIONS.length];
}

/** 0 -> "0 MINS", 1 -> "1 MIN", 59.9 -> "59 MINS", 60 -> "1 HR 00 MINS" */
export function formatMinutes(minutes) {
  const m = Math.max(0, Math.floor(minutes));
  if (m < 60) return `${m} ${m === 1 ? 'MIN' : 'MINS'}`;
  const h = Math.floor(m / 60);
  return `${h} ${h === 1 ? 'HR' : 'HRS'} ${String(m % 60).padStart(2, '0')} MINS`;
}
