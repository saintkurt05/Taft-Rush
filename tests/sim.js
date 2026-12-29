// Shared test harness: event recorder, controlled obstacles, and an INDEPENDENT
// time-stepped solver. Nothing in here uses the spawner's own solvability helper.
import * as C from '../src/config.js';
import { state, on, emit, Mode, resetRun } from '../src/state.js';
import { installDom, FakeElement } from './fakes.js';

export { C, state, on, emit, Mode, resetRun };
export const DT = 1 / 60;

export function seedRandom(seed) {
  let a = seed >>> 0;
  Math.random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- event contract ----
const num = Number.isFinite;
const str = (s) => typeof s === 'string' && s.length > 0;
const bool = (b) => typeof b === 'boolean';
const none = (p) => p === undefined || p === null;
const obstacle = (t) => Object.hasOwn(C.OBSTACLES, t);
const power = (t) => Object.hasOwn(C.POWERUPS, t);
const MOVES = ['run', 'jump', 'roll'];
export const EVENTS = {
  'input': str,
  'request:start': none, 'request:pause': none, 'request:resume': none, 'request:restart': none, 'request:menu': none,
  'setting:mute': bool, 'setting:vhs': bool, 'fps:low': () => true,
  'mode': (p) => p.mode in Mode && p.prev in Mode && p.mode !== p.prev,
  'run:start': none,
  'run:over': (p) => num(p.minutes) && C.STATIONS.includes(p.station) && num(p.score) && Number.isInteger(p.coins) && obstacle(p.crashedInto) && bool(p.isBest),
  'station': (p) => Number.isInteger(p.index) && p.name === C.STATIONS[p.index % C.STATIONS.length] && Number.isInteger(p.lap),
  'tier': (p) => Number.isInteger(p.index) && p.name === C.SPEED_TIERS[p.index]?.name,
  'lane': (p) => C.LANES.includes(p.from) && C.LANES.includes(p.to) && Math.abs(p.from - p.to) === 1,
  'jump': none, 'land': none, 'roll': none,
  'stumble': (p) => ['cone', 'puddle', 'side'].includes(p.type) && p.minutes === C.STUMBLE.delayMinutes,
  'crash': (p) => obstacle(p.type) && num(p.x),
  'board:save': (p) => obstacle(p.type) && num(p.x),
  'nearmiss': (p) => Number.isInteger(p.combo) && p.combo >= 1 && num(p.points) && p.points > 0 && str(p.text) && num(p.x),
  'coin': (p) => num(p.x) && num(p.y) && num(p.chain),
  'power:start': (p) => power(p.type), 'power:end': (p) => power(p.type),
  'popup': (p) => str(p.text) && ['good', 'bad', 'info'].includes(p.tone) && num(p.x) && num(p.y) && num(p.z),
  'pattern:spawned': (p) => num(p.z) && p.rows.length > 0 && p.path.length === p.rows.length
    && p.rows.every((r) => num(r.z) && r.cells.length === 3 && r.cells.every((c) => c === null || obstacle(c)))
    && p.path.every((s) => num(s.z) && C.LANES.includes(s.lane) && MOVES.includes(s.move)),
};

/** Logs every contract event with a cloned payload; malformed payloads land in `invalid`. */
export function record() {
  const log = []; const invalid = [];
  for (const [type, valid] of Object.entries(EVENTS)) {
    on(type, (p) => {
      let ok = false;
      try { ok = valid(p); } catch { /* wrong shape */ }
      const payload = p && typeof p === 'object' ? structuredClone(p) : p;
      if (!ok) invalid.push({ type, payload });
      log.push({ type, payload, t: state.runTime });
    });
  }
  return {
    log, invalid,
    of: (type) => log.filter((e) => e.type === type).map((e) => e.payload),
    count: (type) => log.reduce((n, e) => n + (e.type === type), 0),
    clear() { log.length = 0; },
  };
}

/** Boot the real engine, spawner, items and world with a stub ui. Call once per test file. */
export async function boot() {
  const dom = installDom();
  const [engine, spawner, items, world] = await Promise.all(
    ['engine', 'spawner', 'items', 'world'].map((m) => import(`../src/${m}.js`)));
  const ui = { initUI() {}, updateUI() {}, drawOverlay() {} };
  const systems = { world, spawner, items, ui };
  const rec = record();
  world.initWorld(); spawner.initSpawner(); items.initItems();
  const canvas = new FakeElement('canvas', 'game');
  engine.initEngine(canvas, systems);

  // A spawner that only moves what a test placed.
  const quiet = {
    ...systems,
    spawner: {
      initSpawner() {}, resetSpawner() { state.obstacles.length = 0; }, collect() {},
      updateSpawner(dt) {
        for (const o of state.obstacles) o.z += (o.vz - state.speed) * dt;
        for (let i = state.obstacles.length - 1; i >= 0; i--) {
          const o = state.obstacles[i];
          if (o.z + o.len < C.VIEW.despawnZ) state.obstacles.splice(i, 1);
        }
      },
    },
  };
  const G = {
    dom, engine, spawner, items, world, systems, quiet, rec, canvas,
    tick(dt = DT, sys = systems) { state.time += dt; engine.step(dt, sys); },
    /** Advance `seconds` with only the test's own obstacles. */
    run(seconds, dt = DT, sys = quiet) { for (let i = Math.round(seconds / dt); i > 0; i--) G.tick(dt, sys); },
    start() {
      if (state.mode !== Mode.MENU) emit('request:menu');
      emit('request:start');
      if (state.mode !== Mode.PLAYING) throw new Error(`request:start left mode at ${state.mode}`);
      rec.clear();
    },
    place(type, lane, z, extra = {}) {
      const d = C.OBSTACLES[type];
      const o = { type, lane, x: lane * C.LANE_WIDTH, z, len: d.len, w: d.w, y0: d.y0, y1: d.y1, vz: 0, hit: d.hit, passed: false, cleared: false, variant: 0, draw() {}, ...extra };
      state.obstacles.push(o);
      return o;
    },
    /** Start a quiet run and let speed settle at a tier (0..4). */
    startAtTier(tier) {
      G.start();
      state.runTime = C.SPEED_TIERS[tier].at + (tier === 4 ? 60 : 0);
      G.run(tier === 0 ? 0.1 : 3);
      state.obstacles.length = 0;
      rec.clear();
    },
  };
  return G;
}

// ---- independent solver ----
// A deliberately conservative human: one action at a time, no air steering, no fast
// fall, no roll cancel, at least CADENCE between inputs, both lanes must be clear for
// the whole of a lane change, and every obstacle is padded by a reaction margin.
const P = C.PLAYER;
const LANE_TICKS = Math.ceil(P.laneTime / DT);
const CADENCE_TICKS = Math.round(0.25 / DT);
const ROLL_TICKS = Math.ceil(P.rollTime / DT);
const JUMP_TICKS = Math.ceil((2 * P.jumpVelocity / P.gravity) / DT);
const JUMP_Y = Array.from({ length: JUMP_TICKS + 1 }, (_, i) => Math.max(0, P.jumpVelocity * i * DT - (P.gravity / 2) * (i * DT) ** 2));

export class Timeline {
  constructor(n) {
    this.n = n;
    this.need = new Float32Array(n * 3);              // tallest ground obstacle at the player
    this.over = new Float32Array(n * 3).fill(Infinity); // lowest overhead at the player
    this.free = new Int32Array((n + 1) * 3);          // ticks of clear road from here
    this.low = new Int32Array((n + 1) * 3);           // ticks a rolling player survives
  }
  reset(n) { this.n = n; this.need.fill(0); this.over.fill(Infinity); }
  mark(k, o, z, closing, marginSec) {
    const pad = P.hitDepth / 2 + Math.abs(closing) * marginSec;
    if (z - pad > 0 || z + o.len + pad < 0) return;
    const i = k * 3 + o.lane + 1;
    if (o.y0 > 0) this.over[i] = Math.min(this.over[i], o.y0);
    else this.need[i] = Math.max(this.need[i], o.y1);
  }
  finish() {
    const { n, need, over, free, low } = this;
    for (let l = 0; l < 3; l++) { free[n * 3 + l] = 1e6; low[n * 3 + l] = 1e6; }
    for (let i = n * 3 - 1; i >= 0; i--) {
      free[i] = need[i] === 0 && over[i] === Infinity ? free[i + 3] + 1 : 0;
      low[i] = need[i] === 0 && over[i] >= P.rollHeight + 0.05 ? low[i + 3] + 1 : 0;
    }
  }
  canJump(k, l) {
    if (this.free[k * 3 + l] >= JUMP_TICKS) return true;
    for (let j = 0; j < JUMP_TICKS && k + j < this.n; j++) {
      const i = (k + j) * 3 + l;
      if (this.need[i] > 0 && JUMP_Y[j] < this.need[i] + 0.04) return false;
      if (JUMP_Y[j] + P.hitHeight > this.over[i]) return false;
    }
    return true;
  }
  canRoll(k, l) { return this.low[k * 3 + l] >= ROLL_TICKS; }
  canMove(k, from, to) { return this.free[k * 3 + from] >= LANE_TICKS && this.free[k * 3 + to] >= CADENCE_TICKS; }

  /** Forward reachability from the middle lane. Returns the ticks at which nobody could be alive. */
  deadEnds() {
    const { n, free } = this;
    const reach = new Uint8Array((n + 200) * 3);
    const dead = [];
    let furthest = 0;
    reach[1] = 1;
    const go = (k, l) => { reach[k * 3 + l] = 1; if (k > furthest) furthest = k; };
    for (let k = 0; k < n; k++) {
      if (k > furthest) {
        dead.push(k);
        k += Math.round(3 / DT); // give up on this stretch, resume beyond it in any clear lane
        furthest = k;
        for (let l = 0; l < 3; l++) reach[k * 3 + l] = 1;
        if (k >= n) break;
      }
      for (let l = 0; l < 3; l++) {
        if (!reach[k * 3 + l]) continue;
        if (free[k * 3 + l] > 0) go(k + 1, l);
        if (l > 0 && this.canMove(k, l, l - 1)) go(k + CADENCE_TICKS, l - 1);
        if (l < 2 && this.canMove(k, l, l + 1)) go(k + CADENCE_TICKS, l + 1);
        if (this.canJump(k, l)) go(k + JUMP_TICKS, l);
        if (this.canRoll(k, l)) go(k + ROLL_TICKS, l);
      }
    }
    return dead;
  }

  /** Cheapest surviving first move from `lane`: 'wait' | 'left' | 'right' | 'up' | 'down', or null if doomed. */
  plan(lane) {
    const { n, free } = this;
    const cost = (this.cost ??= new Float64Array(1200));
    const at = (k, l) => (k >= n ? 0 : cost[k * 3 + l]);
    let first = null;
    for (let k = n - 1; k >= 0; k--) {
      for (let l = 0; l < 3; l++) {
        const act = 1 + k * 1e-4; // same number of moves: act early, like a person
        let best = Infinity; let move = null;
        const consider = (c, m) => { if (c < best) { best = c; move = m; } };
        if (l > 0 && this.canMove(k, l, l - 1)) consider(act + at(k + CADENCE_TICKS, l - 1), 'left');
        if (l < 2 && this.canMove(k, l, l + 1)) consider(act + at(k + CADENCE_TICKS, l + 1), 'right');
        if (free[k * 3 + l] === 0 || free[k * 3 + l] < n - k) {
          if (this.canJump(k, l)) consider(act + at(k + JUMP_TICKS, l), 'up');
          if (this.canRoll(k, l)) consider(act + at(k + ROLL_TICKS, l), 'down');
        }
        if (free[k * 3 + l] > 0) consider(at(k + 1, l), 'wait');
        cost[k * 3 + l] = best;
        if (k === 0 && l === lane + 1) first = move;
      }
    }
    return first;
  }
}

export function describe(obstacles) {
  return obstacles.filter((o) => o.z < 60).sort((a, b) => a.z - b.z)
    .map((o) => `${o.type}@lane${o.lane} z=${o.z.toFixed(1)}..${(o.z + o.len).toFixed(1)} vz=${o.vz}`).join('\n    ');
}

/** Plays through input events only, seeing only obstacles that exist right now. */
export class Bot {
  constructor({ margin = 0.06, maxDelay = 0 } = {}) {
    this.margin = margin; this.maxDelay = maxDelay;
    this.timeline = new Timeline(360);
    this.cooldown = 0; this.pending = null; this.delay = 0;
  }
  think(margin, dodgeStumbles) {
    const t = this.timeline;
    t.reset(Math.min(360, Math.floor(90 / state.speed / DT)));
    for (const o of state.obstacles) {
      if (o.cleared || (!dodgeStumbles && o.hit === 'stumble')) continue;
      const closing = o.vz - state.speed;
      for (let k = 0; k < t.n; k++) t.mark(k, o, o.z + closing * k * DT, closing, margin);
    }
    t.finish();
    return t.plan(state.player.lane);
  }
  act(dt) {
    this.cooldown -= dt;
    if (this.pending) {
      this.delay -= dt;
      if (this.delay <= 0) { emit('input', this.pending); this.pending = null; this.cooldown = 0.25; }
      return;
    }
    const p = state.player;
    if (this.cooldown > 0 || p.laneT < 1 || !p.grounded || p.rolling > 0) return;
    const move = this.think(this.margin, true) ?? this.think(0.02, true) ?? this.think(this.margin, false) ?? this.think(0, false);
    if (!move || move === 'wait') { this.cooldown = 0.05; return; }
    if (this.maxDelay > 0) { this.pending = move; this.delay = Math.random() * this.maxDelay; return; }
    emit('input', move);
    this.cooldown = 0.25;
  }
}
