// Taft Rush: main loop, run state, player physics, collisions, and the commuter.
import {
  CAMERA, COLORS, DPR_CAP, LANE_WIDTH, LANES, MAX_DT, NEAR_MISS_GAP, OBSTACLES, PLAYER,
  POWERUPS, SCORE, SPEED_TIERS, STATIONS, STORAGE, STUMBLE,
} from './config.js';
import {
  emit, Mode, on, resetRun, state, stationIndexAt, stationName,
} from './state.js';
import { projectX, projectY, scaleAt, setView, view } from './projection.js';

const MENU_SPEED = 6;
const TIER_EASE = 5;             // seconds to ease into a new tier's speed
const BOARD_INVULNERABLE = 1.5;
const HIT_SHRINK = 0.85;         // obstacle half width used for hits
const LATE_LANE = 0.45;          // leaving a lane this late is a near miss
const LATE_ROLL = 0.25;          // so is a roll started this late
const JUMP_MARGIN = 0.4;         // or clearing the top by less than this
const EDGE_LANE = LANES[LANES.length - 1];
const HALF_DEPTH = PLAYER.hitDepth / 2;
const LOW_FPS = 45;
const LOW_FPS_SECONDS = 1.5;     // two slow windows in a row, so one hiccup or a change of refresh rate is forgiven
const LOW_DPR = 1.25;
const CAP_FRAME = 1 / 30;        // iOS Low Power Mode holds every page at 30 fps
const CAP_JITTER = 0.005;
const CAP_BUSY_MS = 14;          // average work per frame that still leaves room to spare

// ---- run-local values that no other module needs ----
const run = {
  startX: 0,        // x where the current lane change began
  queuedLane: 0,    // -1 or 1, a swipe waiting for the current lane change
  queuedLaneT: 0,
  jumpBuffer: 0,
  rollOnLand: false,
  coyote: 0,
  rollAt: -9,       // runTime when the last roll began
  sideGrace: 0,     // a second side clip within this time is a crash
  boost: 1,         // eased skateboard speed factor
  scoreFraction: 0,
  wobble: 0,
  crashT: 0,        // seconds since the crash
  prevX: 0, prevY: 0, wasRolling: false,
  fresh: true,      // reset and not stepped yet
};
const leftLaneAt = new Float64Array(LANES.length); // runTime when each lane was last left

let sys = null;
let unsubscribe = [];

function resetLocals() {
  run.startX = 0;
  run.queuedLane = 0;
  run.queuedLaneT = 0;
  run.jumpBuffer = 0;
  run.rollOnLand = false;
  run.coyote = state.player.grounded ? PLAYER.coyoteTime : 0;
  run.rollAt = -9;
  run.sideGrace = 0;
  run.boost = 1;
  run.scoreFraction = 0;
  run.wobble = 0;
  run.crashT = 0;
  run.fresh = true;
  leftLaneAt.fill(-9);
}

// ---------------------------------------------------------------- modes

function setMode(mode) {
  const prev = state.mode;
  if (prev === mode) return;
  state.mode = mode;
  emit('mode', { mode, prev });
}

function resetAll() {
  resetRun();
  resetLocals();
  if (sys) {
    if (sys.world) sys.world.resetWorld();
    if (sys.spawner) sys.spawner.resetSpawner();
    if (sys.items) sys.items.resetItems();
  }
}

function startRun() {
  resetAll();
  setMode(Mode.PLAYING);
  emit('run:start');
}

function pause() { if (state.mode === Mode.PLAYING) setMode(Mode.PAUSED); }
function resume() {
  if (state.mode !== Mode.PAUSED) return;
  resetClock();
  setMode(Mode.PLAYING);
}
function toMenu() {
  if (state.mode === Mode.MENU) return;
  resetAll();
  setMode(Mode.MENU);
}

function onInput(action) {
  if (action === 'pause') { pause(); return; } // ui counts down before it requests a resume
  if (state.mode !== Mode.PLAYING) return;
  if (action === 'left') askLane(-1);
  else if (action === 'right') askLane(1);
  else if (action === 'up') askJump();
  else if (action === 'down') askRoll();
}

// ---------------------------------------------------------------- best record

function loadBest() {
  state.best = null;
  try {
    const b = JSON.parse(localStorage.getItem(STORAGE.best));
    if (b && Number.isFinite(b.minutes) && b.minutes >= 0
      && Number.isFinite(b.score) && b.score > 0 && STATIONS.includes(b.station)) {
      state.best = { minutes: b.minutes, station: b.station, score: b.score };
    }
  } catch { /* private mode or damaged data: play without a record */ }
}

function saveBest() {
  try { localStorage.setItem(STORAGE.best, JSON.stringify(state.best)); } catch { /* not stored */ }
}

// ---------------------------------------------------------------- player actions

function askLane(dir) {
  const p = state.player;
  const to = p.lane + dir;
  if (p.laneT < 1 && to !== p.fromLane) {
    if (to < -EDGE_LANE || to > EDGE_LANE) return;
    run.queuedLane = dir;
    run.queuedLaneT = PLAYER.bufferTime;
    return;
  }
  // free to move, or turning back at once in the middle of a change
  beginLane(dir);
}

function beginLane(dir) {
  const p = state.player;
  const to = p.lane + dir;
  run.queuedLane = 0;
  if (to < -EDGE_LANE || to > EDGE_LANE) return;
  // Only counts as leaving a lane if the player was really in it.
  if (Math.abs(p.x - p.lane * LANE_WIDTH) < LANE_WIDTH / 2) leftLaneAt[p.lane + 1] = state.runTime;
  const from = p.lane;
  p.fromLane = from;
  p.lane = to;
  p.laneT = 0;
  run.startX = p.x;
  emit('lane', { from, to });
}

function askJump() {
  const p = state.player;
  if (p.grounded || run.coyote > 0) {
    jump();
  } else {
    run.jumpBuffer = PLAYER.bufferTime;
    run.rollOnLand = false; // the latest swipe wins
  }
}

function jump() {
  const p = state.player;
  p.rolling = 0;
  p.grounded = false;
  p.vy = PLAYER.jumpVelocity;
  run.coyote = 0;
  run.jumpBuffer = 0;
  run.rollOnLand = false;
  emit('jump');
}

function askRoll() {
  const p = state.player;
  if (p.grounded) {
    roll();
  } else {
    p.vy = Math.min(p.vy, PLAYER.fastFallVelocity);
    run.rollOnLand = true;
    run.jumpBuffer = 0;
  }
}

function roll() {
  state.player.rolling = PLAYER.rollTime;
  run.rollAt = state.runTime;
  run.rollOnLand = false;
  emit('roll');
}

// ---------------------------------------------------------------- simulation

/** One simulation tick without rendering. */
export function step(dt, systems) {
  if (systems) sys = systems;
  if (state.mode === Mode.PLAYING) stepRun(dt);
  else if (state.mode === Mode.MENU) stepMenu(dt);
  else if (state.mode === Mode.GAME_OVER) stepCrash(dt);
}

function stepMenu(dt) {
  state.speed = MENU_SPEED;
  state.distance += MENU_SPEED * dt;
  state.player.runPhase += 11 * dt;
  if (sys && sys.world) sys.world.updateWorld(dt);
}

function stepCrash(dt) {
  const p = state.player;
  state.speed = 0;
  run.crashT += dt;
  if (p.y > 0) {
    p.vy -= PLAYER.gravity * dt;
    p.y = Math.max(0, p.y + p.vy * dt);
  }
  p.tilt *= Math.exp(-10 * dt);
}

function stepRun(dt) {
  if (state.runTime === 0 && !run.fresh) resetLocals(); // state was reset from outside
  run.fresh = false;
  const p = state.player;
  state.runTime += dt;
  updateSpeed(dt);
  updateClock(dt);
  updateMultiplier();
  run.scoreFraction += SCORE.perSecond * state.multiplier * dt;
  const whole = Math.floor(run.scoreFraction);
  state.score += whole;
  run.scoreFraction -= whole;

  run.prevX = p.x;
  run.prevY = p.y;
  run.wasRolling = p.rolling > 0;
  updatePlayer(dt);
  state.camera.x += (p.x * CAMERA.followX - state.camera.x) * (1 - Math.exp(-16 * dt));

  if (sys) {
    if (sys.spawner) sys.spawner.updateSpawner(dt);
    if (sys.items) sys.items.updateItems(dt);
    if (sys.world) sys.world.updateWorld(dt);
  }
  collide(dt);
  updateMultiplier();
}

function updateSpeed(dt) {
  let tier = 0;
  while (tier + 1 < SPEED_TIERS.length && state.runTime >= SPEED_TIERS[tier + 1].at) tier++;
  const now = SPEED_TIERS[tier];
  let speed = now.speed;
  if (tier > 0) {
    const t = Math.min(1, (state.runTime - now.at) / TIER_EASE);
    const before = SPEED_TIERS[tier - 1].speed;
    speed = before + (now.speed - before) * t * t * (3 - 2 * t);
  }
  const boost = state.power.board > 0 ? POWERUPS.board.speedBoost : 1;
  run.boost += (boost - run.boost) * (1 - Math.exp(-4 * dt));
  state.speed = speed * run.boost;
  state.distance += state.speed * dt;
  if (tier !== state.tier) {
    state.tier = tier;
    emit('tier', { index: tier, name: now.name });
  }
}

function updateClock(dt) {
  state.progressMinutes += SPEED_TIERS[state.tier].minutesPerSecond * dt;
  state.commuteMinutes = state.progressMinutes + state.delayMinutes;
  const reached = stationIndexAt(state.progressMinutes);
  while (state.stationIndex < reached) {
    const index = ++state.stationIndex;
    state.currentStation = stationName(index);
    emit('station', { index, name: state.currentStation, lap: Math.floor(index / STATIONS.length) });
  }
}

function updateMultiplier() {
  const combo = Math.min(SCORE.comboMax, 1 + Math.floor(state.combo / SCORE.comboStep));
  state.multiplier = combo * (state.power.double > 0 ? 2 : 1);
}

function updatePlayer(dt) {
  const p = state.player;
  p.stumble = Math.max(0, p.stumble - dt);
  p.invulnerable = Math.max(0, p.invulnerable - dt);
  p.rolling = Math.max(0, p.rolling - dt);
  run.sideGrace = Math.max(0, run.sideGrace - dt);
  run.wobble = Math.max(0, run.wobble - dt);

  // sideways
  if (p.laneT < 1) {
    let t = p.laneT + dt / PLAYER.laneTime;
    if (t >= 1 && run.queuedLane !== 0) {
      // carry the rest of the frame into the queued change
      p.x = p.lane * LANE_WIDTH;
      p.laneT = 1;
      beginLane(run.queuedLane);
      t = Math.min(1, t - 1);
    }
    p.laneT = Math.min(1, t);
  }
  const target = p.lane * LANE_WIDTH;
  if (p.laneT < 1) p.x = run.startX + (target - run.startX) * p.laneT * (1.5 - 0.5 * p.laneT);
  else p.x = target;
  if (run.queuedLane !== 0) {
    run.queuedLaneT -= dt;
    if (run.queuedLaneT <= 0) run.queuedLane = 0;
  }
  const vx = dt > 0 ? (p.x - run.prevX) / dt : 0;
  const lean = Math.max(-1, Math.min(1, vx / 12)) * PLAYER.maxTilt;
  p.tilt += (lean - p.tilt) * (1 - Math.exp(-22 * dt));

  // up and down
  if (p.grounded) {
    run.coyote = PLAYER.coyoteTime;
  } else {
    run.coyote = Math.max(0, run.coyote - dt);
    p.y += p.vy * dt - 0.5 * PLAYER.gravity * dt * dt;
    p.vy -= PLAYER.gravity * dt;
    if (p.y <= 0 && p.vy < 0) {
      p.y = 0;
      p.vy = 0;
      p.grounded = true;
      emit('land');
      if (run.jumpBuffer > 0) jump();
      else if (run.rollOnLand) roll();
    }
  }
  run.jumpBuffer = Math.max(0, run.jumpBuffer - dt);
  if (p.grounded) p.runPhase += (10 + state.speed * 0.45) * dt;
}

// ---------------------------------------------------------------- collisions

// Result of the last slab() call: fractions of the frame, enter < 0 if already inside at the start.
let enter = 0;
let leave = 0;

/** When, within this frame, is v0 + dv * f inside lo..hi? */
function slab(v0, dv, lo, hi) {
  if (v0 > lo && v0 < hi) {
    enter = -1;
    leave = dv > 0 ? (hi - v0) / dv : dv < 0 ? (lo - v0) / dv : 1;
  } else {
    if (dv === 0) return false;
    enter = (dv > 0 ? lo - v0 : hi - v0) / dv;
    leave = (dv > 0 ? hi - v0 : lo - v0) / dv;
    if (enter < 0 || enter > 1) return false;
  }
  leave = Math.min(1, leave);
  return true;
}

function collide(dt) {
  const p = state.player;
  const list = state.obstacles;
  const x0 = run.prevX;
  const y0 = run.prevY;
  const dx = p.x - x0;
  const dy = p.y - y0;
  const tall = p.rolling > 0 || run.wasRolling ? PLAYER.rollHeight : PLAYER.hitHeight;

  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o.passed || o.z > HALF_DEPTH) continue;
    const deadly = OBSTACLES[o.type].hit === 'crash';
    const dz = ((o.vz || 0) - state.speed) * dt;
    const z0 = o.z - dz;

    // Its front has just drawn level: did the player get out of that lane late?
    if (z0 > HALF_DEPTH - 1e-6) {
      o.nearMiss = false;
      if (deadly && p.invulnerable <= 0) {
        const at = dz < 0 ? Math.max(0, (HALF_DEPTH - z0) / dz) : 0;
        const gap = Math.abs(x0 + dx * at - o.x) - (o.w + PLAYER.width) / 2;
        o.nearMiss = gap < NEAR_MISS_GAP && state.runTime - leftLaneAt[o.lane + 1] <= LATE_LANE;
      }
    }

    if (!o.cleared && slab(z0, dz, -HALF_DEPTH - o.len, HALF_DEPTH)) {
      const enterZ = enter;
      const leaveZ = leave;
      const reach = (o.w * HIT_SHRINK + PLAYER.hitWidth) / 2;
      if (slab(x0, dx, o.x - reach, o.x + reach)) {
        const enterX = enter;
        const a = Math.max(0, enterZ, enterX);
        const b = Math.min(leaveZ, leave);
        if (a <= b) {
          const ya = y0 + dy * a;
          const yb = y0 + dy * b;
          const low = Math.min(ya, yb);
          const high = Math.max(ya, yb) + tall;
          if (low < o.y1 && high > o.y0) {
            const side = dx !== 0 && enterX > enterZ;
            if (hit(o, deadly, side, reach)) return;
            // A side clip moved the player: judge the rest next frame.
            if (deadly && side) return;
          } else if (deadly && p.invulnerable <= 0) {
            if (low >= o.y1) {
              if (low - o.y1 < JUMP_MARGIN) o.nearMiss = true;
            } else if (state.runTime - run.rollAt <= LATE_ROLL) {
              o.nearMiss = true;
            }
          }
        }
      }
    }

    if (o.z + o.len < -HALF_DEPTH) {
      o.passed = true;
      if (deadly && o.nearMiss && !o.cleared && sys && sys.items) sys.items.registerNearMiss(o);
      o.nearMiss = false;
    }
  }
}

/** Returns true when the run is over. */
function hit(o, deadly, side, reach) {
  const p = state.player;
  if (!deadly) {
    o.cleared = true;
    if (p.stumble <= 0 && p.invulnerable <= 0) stumble(o.type);
    return false;
  }
  if (p.invulnerable > 0) {
    // Never let the protection run out inside a vehicle.
    p.invulnerable = Math.max(p.invulnerable, MAX_DT * 2);
    o.nearMiss = false;
    return false;
  }
  if (side && run.sideGrace <= 0) {
    bounce(o, reach);
    return false;
  }
  if (state.power.board > 0) {
    state.power.board = 0;
    p.invulnerable = BOARD_INVULNERABLE;
    o.cleared = true;
    emit('power:end', { type: 'board' });
    emit('board:save', { type: o.type, x: p.x });
    return false;
  }
  crash(o);
  return true;
}

function stumble(type) {
  const p = state.player;
  state.delayMinutes += STUMBLE.delayMinutes;
  state.commuteMinutes = state.progressMinutes + state.delayMinutes;
  state.combo = 0;
  state.comboTimer = 0;
  p.stumble = STUMBLE.invulnerable;
  run.wobble = STUMBLE.wobble;
  emit('popup', { text: `+${STUMBLE.delayMinutes} MINS DELAY`, tone: 'bad', x: p.x, y: 2.1, z: 0 });
  emit('stumble', { type, minutes: STUMBLE.delayMinutes });
}

function bounce(o, reach) {
  const p = state.player;
  const away = run.prevX < o.x ? -1 : 1;
  let back = Math.round(o.x / LANE_WIDTH) + away;
  if (back < -EDGE_LANE || back > EDGE_LANE) back = p.fromLane;
  p.x = o.x + away * (reach + 0.01);
  p.fromLane = p.lane;
  p.lane = back;
  p.laneT = 0;
  run.startX = p.x;
  run.queuedLane = 0;
  run.sideGrace = STUMBLE.invulnerable;
  o.nearMiss = false;
  stumble('side');
}

function crash(o) {
  const p = state.player;
  p.dead = true;
  p.rolling = 0;
  p.vy = Math.min(0, p.vy);
  state.crashedInto = o.type;
  state.speed = 0;
  run.crashT = 0;
  run.wobble = 0;
  emit('crash', { type: o.type, x: p.x });

  const minutes = Math.floor(state.commuteMinutes);
  // The route loops after the last station, so a lapped run has still been all the way.
  const station = STATIONS[Math.min(state.stationIndex, STATIONS.length - 1)];
  const score = Math.floor(state.score);
  const isBest = score > (state.best ? state.best.score : 0);
  if (isBest) {
    state.best = { minutes, station, score };
    saveBest();
  }
  setMode(Mode.GAME_OVER);
  emit('run:over', { minutes, station, score, coins: state.coins, crashedInto: o.type, isBest });
}

// ---------------------------------------------------------------- loop and canvas

let canvas = null;
let ctx = null;
let running = false;
let lastTime = -1;       // -1: the next frame has no past, so nothing teleports
let sizeDirty = true;
let fpsTime = 0;
let fpsFrames = 0;
let fpsSteady = 0;       // frames that arrived right on the 30 fps beat
let fpsBusy = 0;         // milliseconds of our own work
let fpsSlow = 0;         // slow windows in a row
let fpsSettle = 1;       // ignore the first moments after loading or returning

function resetClock() {
  lastTime = -1;
  fpsTime = 0;
  fpsFrames = 0;
  fpsSteady = 0;
  fpsBusy = 0;
  fpsSlow = 0;
  fpsSettle = 1;
}

function markResize() { sizeDirty = true; }

function leaveApp() {
  pause();
  resetClock();
}

function resize() {
  sizeDirty = false;
  const w = canvas.clientWidth || window.innerWidth;
  const h = canvas.clientHeight || window.innerHeight;
  if (!w || !h) return;
  const cap = state.settings.lowFps ? LOW_DPR : DPR_CAP;
  const dpr = Math.max(1, Math.min(cap, window.devicePixelRatio || 1));
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  setView(w, h, dpr);
}

function watchFps(raw) {
  if (state.settings.lowFps || raw > 0.25) return;
  if (fpsSettle > 0) { fpsSettle -= raw; return; }
  fpsTime += raw;
  fpsFrames++;
  if (Math.abs(raw - CAP_FRAME) < CAP_JITTER) fpsSteady++;
  if (fpsTime < LOW_FPS_SECONDS) return;
  // A steady 30 with time to spare is a system cap: a blurrier picture would not speed it up.
  const capped = fpsSteady > fpsFrames * 0.9 && fpsBusy / fpsFrames < CAP_BUSY_MS;
  fpsSlow = fpsFrames / fpsTime < LOW_FPS && !capped ? fpsSlow + 1 : 0;
  if (fpsSlow >= 2) {
    state.settings.lowFps = true;
    sizeDirty = true;
    emit('fps:low');
  }
  fpsTime = 0;
  fpsFrames = 0;
  fpsSteady = 0;
  fpsBusy = 0;
}

function frame(now) {
  if (!running) return;
  requestAnimationFrame(frame);
  const began = performance.now();
  const raw = lastTime < 0 ? 0 : Math.max(0, (now - lastTime) / 1000);
  lastTime = now;
  if (raw > 0) watchFps(raw);
  const dt = Math.min(raw, MAX_DT);
  state.time += dt;
  if (dt > 0) step(dt, sys);
  sys.ui.updateUI(dt);
  if (sizeDirty) resize();
  render();
  if (fpsSettle <= 0) fpsBusy += performance.now() - began;
}

const renderList = [];
const playerSprite = { z: 0, len: 0, draw: drawPlayer };

/** Far to near, in place. Insertion sort: the list is short and mostly ordered already. */
function sortByDepth(list) {
  for (let i = 1; i < list.length; i++) {
    const item = list[i];
    let j = i - 1;
    while (j >= 0 && list[j].z < item.z) {
      list[j + 1] = list[j];
      j--;
    }
    list[j + 1] = item;
  }
}

function render() {
  const cam = state.camera;
  ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = COLORS.ink;
  ctx.fillRect(0, 0, view.w, view.h);

  ctx.save();
  if (cam.shakeX !== 0 || cam.shakeY !== 0 || cam.roll !== 0) {
    // zoom in just enough to keep the edges covered
    const cover = 1 + 2 * (Math.abs(cam.shakeX) + Math.abs(cam.shakeY)) / Math.min(view.w, view.h)
      + Math.abs(cam.roll) * Math.max(view.w, view.h) / Math.min(view.w, view.h);
    ctx.translate(view.w / 2 + cam.shakeX, view.h / 2 + cam.shakeY);
    ctx.rotate(cam.roll);
    ctx.scale(cover, cover);
    ctx.translate(-view.w / 2, -view.h / 2);
  }
  sys.world.drawBackground(ctx);
  renderList.length = 0;
  sys.world.collect(renderList);
  sys.spawner.collect(renderList);
  sys.items.collect(renderList);
  // After a crash the player stays visible in front of whatever was hit.
  playerSprite.z = state.player.dead ? -100 : 0;
  renderList.push(playerSprite);
  sortByDepth(renderList);
  for (let i = 0; i < renderList.length; i++) renderList[i].draw(ctx, renderList[i]);
  sys.world.drawForeground(ctx);
  ctx.restore();

  sys.ui.drawOverlay(ctx);
}

export function initEngine(canvasEl, systems) {
  sys = systems;
  canvas = canvasEl;
  ctx = canvas && canvas.getContext ? canvas.getContext('2d', { alpha: false }) : null;
  for (const off of unsubscribe) off();
  unsubscribe = [
    on('input', onInput),
    on('request:start', () => { if (state.mode !== Mode.PLAYING) startRun(); }),
    on('request:restart', startRun),
    on('request:pause', pause),
    on('request:resume', resume),
    on('request:menu', toMenu),
  ];
  resetLocals();
  loadBest();
  if (typeof window === 'undefined' || !window.addEventListener) return;
  window.addEventListener('resize', markResize);
  window.addEventListener('orientationchange', markResize);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', markResize);
  if (typeof ResizeObserver !== 'undefined' && canvas) new ResizeObserver(markResize).observe(canvas);
  window.addEventListener('blur', leaveApp);
  window.addEventListener('pagehide', leaveApp);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) leaveApp();
    else { resetClock(); markResize(); }
  });
}

export function start() {
  if (running) return;
  running = true;
  resetClock();
  resize();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- the commuter
//
// Drawn from behind in world units: origin between the feet, y up, so every
// number below reads as roughly metres. Forward steps move a foot up the
// screen, because the camera looks down at the road.

const LINE = 0.045; // outline
const SKIN = '#c98a5e';
const SKIN_DARK = '#a96c44';
const HAIR = '#2b1d1a';
const HAIR_LIGHT = '#5a3d33';
const SHIRT = '#fbf7ea';
const SHIRT_DARK = '#d5d3cc';
const PANTS = '#3a66b8';
const PANTS_DARK = '#294c91';
const PACK = '#14a08c';
const PACK_DARK = '#0c7567';
const PACK_LIGHT = '#3cc7b0';
const SHOE = '#ee3e38';
const SOLE = '#fffdf4';
const LACE = '#ffc61a';
const TAU = Math.PI * 2;

function limb(c, x1, y1, x2, y2, x3, y3, width, color) {
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(x2, y2);
  c.lineTo(x3, y3);
  c.strokeStyle = COLORS.ink;
  c.lineWidth = width + LINE * 2;
  c.stroke();
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}

function outlined(c, fill) {
  c.strokeStyle = COLORS.ink;
  c.lineWidth = LINE * 2;
  c.stroke();
  c.fillStyle = fill;
  c.fill();
}

function oval(c, x, y, rx, ry, turn, fill) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
  outlined(c, fill);
}

function dab(c, x, y, rx, ry, turn, fill) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
  c.fillStyle = fill;
  c.fill();
}

function box(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/** heel: 0 flat on the road, 1 kicked up so the whole sole faces the camera */
function shoe(c, x, y, heel, turn) {
  const ry = 0.095 + heel * 0.075;
  oval(c, x, y + ry * 0.75, 0.13, ry, turn, SHOE);
  if (heel > 0.35) {
    dab(c, x, y + ry * 0.75, 0.1, ry * 0.8, turn, SOLE);
    dab(c, x, y + ry * 1.1, 0.065, 0.02, turn, SHIRT_DARK);
    dab(c, x, y + ry * 0.45, 0.065, 0.02, turn, SHIRT_DARK);
  } else {
    // thick white rubber sole and heel tab
    box(c, x - 0.135, y - 0.02, 0.27, 0.075, 0.035);
    c.fillStyle = SOLE;
    c.fill();
    dab(c, x, y + 0.115, 0.03, 0.035, 0, SOLE);
  }
}

function leg(c, side, footX, footY, heel, hipY, kneeOut, near) {
  const hipX = side * 0.12;
  const kneeX = (hipX + footX) / 2 + side * kneeOut;
  const kneeY = (hipY + footY + 0.12) / 2 + 0.04;
  limb(c, hipX, hipY, kneeX, kneeY, footX, footY + 0.17, 0.17, near ? PANTS : PANTS_DARK);
  shoe(c, footX, footY, heel, -side * 0.08);
}

function arm(c, side, elbowX, elbowY, handX, handY, shoulderY) {
  const sx = side * 0.27;
  limb(c, sx, shoulderY, elbowX, elbowY, handX, handY, 0.105, SKIN);
  // short sleeve to just above the elbow
  const mx = sx + (elbowX - sx) * 0.62;
  const my = shoulderY + (elbowY - shoulderY) * 0.62;
  limb(c, sx, shoulderY, (sx + mx) / 2, (shoulderY + my) / 2, mx, my, 0.165, SHIRT);
  oval(c, handX, handY, 0.07, 0.07, 0, SKIN);
}

function magnet(c, x, y, turn) {
  c.save();
  c.translate(x, y);
  c.rotate(turn);
  c.lineCap = 'butt';
  c.beginPath();
  c.moveTo(-0.13, 0.26);
  c.lineTo(-0.13, 0.12);
  c.arc(0, 0.12, 0.13, Math.PI, TAU);
  c.lineTo(0.13, 0.26);
  c.strokeStyle = COLORS.ink;
  c.lineWidth = 0.19;
  c.stroke();
  c.strokeStyle = COLORS.jeepRed;
  c.lineWidth = 0.1;
  c.stroke();
  c.fillStyle = COLORS.ink;
  c.fillRect(-0.225, 0.24, 0.19, 0.13);
  c.fillRect(0.035, 0.24, 0.19, 0.13);
  c.fillStyle = COLORS.chrome;
  c.fillRect(-0.18, 0.25, 0.1, 0.08);
  c.fillRect(0.08, 0.25, 0.1, 0.08);
  c.restore();
}

function skateboard(c, turn) {
  c.save();
  c.rotate(turn);
  c.fillStyle = COLORS.ink;
  box(c, -0.27, -0.34, 0.14, 0.17, 0.05); c.fill();
  box(c, 0.13, -0.34, 0.14, 0.17, 0.05); c.fill();
  c.fillStyle = COLORS.cream;
  box(c, -0.24, -0.31, 0.08, 0.1, 0.03); c.fill();
  box(c, 0.16, -0.31, 0.08, 0.1, 0.03); c.fill();
  // deck running away from the camera
  c.beginPath();
  c.moveTo(-0.27, -0.2);
  c.quadraticCurveTo(0, -0.33, 0.27, -0.2);
  c.lineTo(0.2, 0.33);
  c.quadraticCurveTo(0, 0.45, -0.2, 0.33);
  c.closePath();
  outlined(c, COLORS.mmdaPink);
  c.beginPath();
  c.moveTo(-0.045, -0.24);
  c.lineTo(0.045, -0.24);
  c.lineTo(0.035, 0.37);
  c.lineTo(-0.035, 0.37);
  c.closePath();
  c.fillStyle = COLORS.jeepYellow;
  c.fill();
  c.restore();
}

/** Shirt, backpack, towel, ID lace. y is the hip height; swing moves the loose bits. */
function torso(c, y, swing, bounce) {
  c.beginPath();
  c.moveTo(-0.23, y - 0.06);
  c.lineTo(-0.3, y + 0.46);
  c.quadraticCurveTo(-0.28, y + 0.6, -0.1, y + 0.62);
  c.lineTo(0.1, y + 0.62);
  c.quadraticCurveTo(0.28, y + 0.6, 0.3, y + 0.46);
  c.lineTo(0.23, y - 0.06);
  c.quadraticCurveTo(0, y - 0.12, -0.23, y - 0.06);
  c.closePath();
  outlined(c, SHIRT);
  dab(c, 0, y - 0.04, 0.2, 0.035, 0, SHIRT_DARK);

  const b = y + 0.02 + bounce;
  // folding umbrella in the side pocket
  limb(c, 0.27, b + 0.08, 0.285, b + 0.2, 0.295, b + 0.34, 0.075, COLORS.mmdaPink);
  dab(c, 0.297, b + 0.37, 0.03, 0.035, 0, COLORS.cream);
  // pack
  box(c, -0.245, b, 0.49, 0.53, 0.13);
  outlined(c, PACK);
  dab(c, 0, b + 0.45, 0.16, 0.035, 0, PACK_LIGHT);
  box(c, -0.18, b + 0.05, 0.36, 0.22, 0.06);
  c.fillStyle = PACK_DARK;
  c.fill();
  c.fillStyle = COLORS.jeepYellow; // reflective strip
  c.fillRect(-0.18, b + 0.205, 0.36, 0.04);
  c.beginPath(); // carry loop
  c.arc(0, b + 0.53, 0.055, 0, Math.PI);
  c.strokeStyle = COLORS.ink;
  c.lineWidth = 0.04;
  c.stroke();
  // jeepney-red pompom on the zip
  c.beginPath();
  c.moveTo(-0.1, b + 0.22);
  c.lineTo(-0.1 + swing * 0.07, b + 0.1);
  c.lineWidth = 0.025;
  c.stroke();
  oval(c, -0.1 + swing * 0.07, b + 0.08, 0.035, 0.035, 0, COLORS.jeepRed);
}

/** The ID card has blown over the shoulder and flaps beside the pack. */
function idLace(c, shoulderY, swing) {
  const cx = -0.4 - swing * 0.05;
  const cy = shoulderY - 0.17 + swing * 0.07;
  c.beginPath();
  c.moveTo(-0.08, shoulderY + 0.09);
  c.quadraticCurveTo(-0.3, shoulderY + 0.14, cx, cy + 0.08);
  c.strokeStyle = COLORS.ink;
  c.lineWidth = 0.085;
  c.stroke();
  c.strokeStyle = LACE;
  c.lineWidth = 0.045;
  c.stroke();
  c.save();
  c.translate(cx, cy);
  c.rotate(-0.25 - swing * 0.3);
  box(c, -0.075, -0.11, 0.15, 0.2, 0.025);
  outlined(c, '#ffffff');
  c.fillStyle = COLORS.jeepBlue;
  c.fillRect(-0.075, 0.035, 0.15, 0.05);
  c.fillStyle = SKIN;
  c.fillRect(-0.035, -0.06, 0.07, 0.07);
  c.restore();
}

function head(c, y, turn, lift) {
  c.save();
  c.translate(0, y);
  c.rotate(turn);
  // neck, then the white towel every commuter needs by noon
  limb(c, 0, -0.3, 0, -0.26, 0, -0.2, 0.14, SKIN_DARK);
  box(c, -0.17, -0.335, 0.34, 0.1, 0.05);
  outlined(c, '#ffffff');
  c.fillStyle = COLORS.jeepRed;
  c.fillRect(-0.125, -0.325, 0.03, 0.08);
  c.fillRect(0.095, -0.325, 0.03, 0.08);
  // ears
  oval(c, -0.255, -0.03, 0.05, 0.07, 0, SKIN);
  oval(c, 0.255, -0.03, 0.05, 0.07, 0, SKIN);
  // nape
  oval(c, 0, -0.07, 0.2, 0.16, 0, SKIN);
  // tousled hair
  const l = lift * 0.06;
  c.beginPath();
  c.moveTo(-0.2, -0.13);
  c.quadraticCurveTo(-0.29, -0.02, -0.27, 0.08);
  c.lineTo(-0.34, 0.13 + l);
  c.lineTo(-0.25, 0.18);
  c.lineTo(-0.27, 0.28 + l);
  c.lineTo(-0.15, 0.255);
  c.lineTo(-0.1, 0.36 + l);
  c.lineTo(0, 0.28);
  c.lineTo(0.1, 0.375 + l);
  c.lineTo(0.14, 0.26);
  c.lineTo(0.27, 0.29 + l);
  c.lineTo(0.25, 0.17);
  c.lineTo(0.34, 0.12 + l);
  c.lineTo(0.27, 0.06);
  c.quadraticCurveTo(0.29, -0.02, 0.2, -0.13);
  c.lineTo(0.13, -0.09);
  c.lineTo(0.07, -0.17);
  c.lineTo(0, -0.1);
  c.lineTo(-0.07, -0.17);
  c.lineTo(-0.13, -0.09);
  c.closePath();
  outlined(c, HAIR);
  // crown swirl
  c.beginPath();
  c.arc(0.03, 0.1, 0.09, 0.5, 3.6);
  c.moveTo(-0.17, 0.12);
  c.quadraticCurveTo(-0.15, 0.19, -0.08, 0.215);
  c.strokeStyle = HAIR_LIGHT;
  c.lineWidth = 0.035;
  c.stroke();
  c.restore();
}

function poseRun(c, p, off) {
  const ph = p.runPhase;
  const s = Math.sin(ph);
  const bob = Math.abs(Math.cos(ph)) * 0.07;
  const hip = 0.6 + bob;
  const holding = state.power.magnet > 0;
  // off: 0 steady .. 1 just stumbled
  const flail = off * Math.sin(state.time * 27);

  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? -1 : 1;
    const a = i === 0 ? s : -s;               // foot forward (+) or back (-)
    const lift = Math.max(0, (i === 0 ? 1 : -1) * Math.cos(ph));
    const heel = lift * Math.max(0, Math.min(1, 0.75 - a));
    leg(c, side, side * (0.13 + off * 0.12), a * 0.17 + lift * 0.27, heel, hip, 0.03 + lift * 0.05, a < 0.2);
  }
  // arms swing against the legs; the forward one is hidden by the body
  for (let pass = 0; pass < 2; pass++) {
    if (pass === 1) torso(c, hip, s, Math.abs(s) * 0.03);
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      const a = i === 0 ? -s : s;
      if ((a > 0 ? 0 : 1) !== pass) continue;
      const sh = hip + 0.5;
      if (i === 1 && holding) {
        arm(c, 1, 0.5, sh - 0.02, 0.56, sh + 0.24 + bob, sh);
        magnet(c, 0.57, sh + 0.26 + bob, 0.12 * s);
      } else {
        const wild = off * (0.42 + side * flail * 0.2);
        arm(c, side, side * (0.44 + off * 0.1), sh - 0.24 + a * 0.08 + wild,
          side * (0.42 - a * 0.1 + off * 0.24), sh - 0.36 + a * 0.27 + wild * 1.6, sh);
      }
    }
  }
  idLace(c, hip + 0.5, s);
  head(c, hip + 0.87, s * 0.05 + flail * 0.18, bob * 6);
}

function poseJump(c, p) {
  const up = Math.max(-1, Math.min(1, p.vy / PLAYER.jumpVelocity)); // 1 rising .. -1 falling
  const hip = 0.68;
  const sh = hip + 0.5;
  const riding = state.power.board > 0;
  if (riding) {
    skateboard(c, up * 0.12);
    leg(c, -1, -0.17, 0.02, 0, hip - 0.08, 0.12, true);
    leg(c, 1, 0.17, 0.12, 0, hip - 0.08, 0.12, true);
  } else {
    leg(c, -1, -0.2, 0.27 + up * 0.06, 0.3, hip, 0.12, false);
    leg(c, 1, 0.17, 0.08 - up * 0.08, 0.9, hip, 0.06, true);
  }
  const reach = 0.12 - up * 0.14;
  arm(c, -1, -0.49, sh + 0.02 + reach, -0.6, sh + 0.25 + reach, sh);
  arm(c, 1, 0.49, sh + 0.02 + reach, 0.6, sh + 0.25 + reach, sh);
  if (state.power.magnet > 0) magnet(c, 0.61, sh + 0.27 + reach, -0.2);
  torso(c, hip, up, -up * 0.05);
  idLace(c, sh, 0.8 - up * 0.6);
  head(c, hip + 0.87, 0, 0.5 - up);
}

function poseRide(c, off) {
  const sway = Math.sin(state.time * 5);
  const flail = off * Math.sin(state.time * 27);
  const hip = 0.6 + sway * 0.015;
  const sh = hip + 0.5;
  skateboard(c, sway * 0.03);
  leg(c, 1, 0.15, 0.14, 0, hip, 0.1, false);
  leg(c, -1, -0.16, -0.12, 0, hip, 0.12, true);
  const lift = off * 0.3;
  arm(c, -1, -0.5, sh - 0.08 + lift, -0.66, sh - 0.12 + sway * 0.04 + lift + flail * 0.1, sh);
  if (state.power.magnet > 0) {
    arm(c, 1, 0.5, sh - 0.02, 0.56, sh + 0.24, sh);
    magnet(c, 0.57, sh + 0.26, 0.08 * sway);
  } else {
    arm(c, 1, 0.5, sh - 0.06 + lift, 0.66, sh - 0.02 - sway * 0.04 + lift - flail * 0.1, sh);
  }
  torso(c, hip, sway, 0);
  idLace(c, sh, 0.5 + sway * 0.4);
  head(c, hip + 0.86, -sway * 0.04 + flail * 0.18, 0.6);
}

/**
 * One side of the tucked body, turned to angle t; visible while it faces the camera.
 * part: 0 backpack, 1 hair, 2 shoe soles, 3 trousers
 */
function rollPart(c, part, t, r) {
  const facing = Math.cos(t);
  if (facing <= 0.08) return;
  c.save();
  c.translate(0, Math.sin(t) * r * 0.8);
  c.scale(1, facing);
  if (part === 0) {
    box(c, -0.25, -0.27, 0.5, 0.54, 0.13);
    outlined(c, PACK);
    box(c, -0.18, -0.21, 0.36, 0.22, 0.06);
    c.fillStyle = PACK_DARK;
    c.fill();
    c.fillStyle = COLORS.jeepYellow;
    c.fillRect(-0.18, -0.05, 0.36, 0.05);
    dab(c, 0, 0.18, 0.16, 0.035, 0, PACK_LIGHT);
  } else if (part === 2) {
    for (let side = -1; side < 2; side += 2) {
      oval(c, side * 0.14, 0, 0.115, 0.17, 0, SHOE);
      dab(c, side * 0.14, 0, 0.085, 0.135, 0, SOLE);
      dab(c, side * 0.14, 0.06, 0.055, 0.02, 0, SHIRT_DARK);
      dab(c, side * 0.14, -0.05, 0.055, 0.02, 0, SHIRT_DARK);
    }
  } else if (part === 3) {
    oval(c, -0.15, 0, 0.14, 0.25, 0, PANTS);
    oval(c, 0.15, 0, 0.14, 0.25, 0, PANTS);
  } else {
    oval(c, -0.27, 0, 0.05, 0.07, 0, SKIN);
    oval(c, 0.27, 0, 0.05, 0.07, 0, SKIN);
    c.beginPath();
    for (let i = 0; i < 18; i++) {
      const a = i * TAU / 18;
      const q = i % 2 === 0 ? 0.33 : 0.25;
      if (i === 0) c.moveTo(q, 0);
      else c.lineTo(Math.cos(a) * q, Math.sin(a) * q);
    }
    c.closePath();
    outlined(c, HAIR);
    c.beginPath();
    c.arc(0.02, 0.02, 0.1, 0.5, 3.6);
    c.strokeStyle = HAIR_LIGHT;
    c.lineWidth = 0.035;
    c.stroke();
  }
  c.restore();
}

function poseRoll(c, p) {
  const riding = state.power.board > 0;
  const done = 1 - p.rolling / PLAYER.rollTime;
  const turn = done * TAU; // ends as it began, pack towards the camera
  const r = 0.37;
  if (riding) skateboard(c, 0);
  c.save();
  c.translate(0, r + (riding ? 0.08 : 0.02));
  // dust kicked up on both sides
  if (!riding) {
    c.globalAlpha *= 0.5 * (1 - done);
    dab(c, -0.5 - done * 0.25, -0.28 + done * 0.1, 0.14, 0.09, 0, COLORS.concreteLight);
    dab(c, 0.5 + done * 0.25, -0.28 + done * 0.1, 0.14, 0.09, 0, COLORS.concreteLight);
    c.globalAlpha = playerAlpha;
  }
  // elbows hugging the knees
  oval(c, -0.37, -0.02, 0.09, 0.15, 0.2, SKIN);
  oval(c, 0.37, -0.02, 0.09, 0.15, -0.2, SKIN);
  oval(c, 0, 0, 0.38, r, 0, PANTS_DARK);
  // pack, trousers, shoes and hair come round in turn, going over the top;
  // the parts nearest the edge first, so the one facing the camera is on top
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < 4; i++) {
      let t = turn + i * TAU / 4;
      t -= Math.floor(t / TAU + 0.5) * TAU; // -PI..PI
      if ((Math.cos(t) > 0.707 ? 1 : 0) === pass) rollPart(c, i, t, r);
    }
  }
  // motion arcs
  c.beginPath();
  c.arc(0, 0, 0.5, 0.75, 1.25);
  c.moveTo(Math.cos(1.9) * 0.5, Math.sin(1.9) * 0.5);
  c.arc(0, 0, 0.5, 1.9, 2.4);
  c.strokeStyle = SOLE;
  c.lineWidth = 0.04;
  c.stroke();
  c.restore();
}

function star(c, x, y, r) {
  c.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = i * Math.PI / 5 + Math.PI / 2;
    const q = i % 2 === 0 ? r : r * 0.45;
    if (i === 0) c.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
    else c.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
  }
  c.closePath();
  outlined(c, COLORS.coin);
}

/** Knocked onto the seat of the pants, seeing stars. */
function poseCrash(c) {
  const t = run.crashT;
  const fall = Math.min(1, t / 0.28);
  const hop = Math.sin(fall * Math.PI) * 0.35;
  const settle = fall * fall;
  const hip = 0.6 - settle * 0.44 + hop;
  const sh = hip + 0.48;
  const daze = Math.sin(t * 3.2) * settle;

  // one shoe always gets away
  const fly = Math.min(1, t / 0.55);
  c.save();
  c.translate(0.45 + fly * 0.38, 0.1 + Math.sin(fly * Math.PI) * 1.1);
  c.rotate(-fly * 7.4);
  shoe(c, 0, -0.08, 0, 0);
  c.restore();

  // legs stick out ahead, toes up
  limb(c, -0.12, hip, -0.3, hip + 0.1, -0.46, hip + 0.2 * settle, 0.17, PANTS);
  shoe(c, -0.5, hip + 0.17 * settle, 0.8, 0.4);
  limb(c, 0.12, hip, 0.3, hip + 0.1, 0.44, hip + 0.2 * settle, 0.17, PANTS);
  oval(c, 0.49, hip + 0.26 * settle, 0.075, 0.1, -0.4, '#ffffff'); // sock
  // hands on the road
  arm(c, -1, -0.5, sh - 0.2, -0.55, sh - 0.44 + (1 - settle) * 0.7, sh);
  arm(c, 1, 0.5, sh - 0.2, 0.55, sh - 0.44 + (1 - settle) * 0.7, sh);
  torso(c, hip, daze, hop * 0.2);
  idLace(c, sh, daze);
  head(c, hip + 0.84, daze * 0.16, hop * 3);

  if (t > 0.25) {
    const ey = hip + 1.24;
    for (let i = 0; i < 3; i++) {
      const a = t * 3.4 + i * TAU / 3;
      star(c, Math.cos(a) * 0.42, ey + Math.sin(a) * 0.1, 0.085 - Math.sin(a) * 0.02);
    }
  }
}

let playerAlpha = 1;

function drawPlayer(c) {
  const p = state.player;
  const s = scaleAt(0);
  const px = projectX(p.x, 0);

  c.save();
  // shadow: smaller and fainter with height
  const near = Math.max(0.35, 1 - p.y * 0.38);
  c.globalAlpha = 0.34 * near;
  c.fillStyle = '#000000';
  c.beginPath();
  c.ellipse(px, projectY(0, 0), s * 0.5 * near, s * 0.2 * near, 0, 0, TAU);
  c.fill();

  // soft blink while protected
  playerAlpha = p.invulnerable > 0 && Math.sin(p.invulnerable * 38) > 0 ? 0.35 : 1;
  c.globalAlpha = playerAlpha;
  c.translate(px, projectY(p.y, 0));
  c.scale(s, -s);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const off = run.wobble / STUMBLE.wobble;
  if (!p.dead) c.rotate(-p.tilt - off * Math.sin(state.time * 20) * 0.13);

  if (p.dead) poseCrash(c);
  else if (p.rolling > 0) poseRoll(c, p);
  else if (!p.grounded) poseJump(c, p);
  else if (state.power.board > 0) poseRide(c, off);
  else poseRun(c, p, off);
  c.restore();
}
