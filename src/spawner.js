// Taft Rush: obstacles. Pattern library, solvable spawning, and obstacle art.
import {
  CAMERA, COLORS, LANE_WIDTH, OBSTACLES, POWERUPS, SKY, SPEED_TIERS, VIEW,
} from './config.js';
import { Mode, emit, on, state } from './state.js';
import { projectX, projectY, scaleAt } from './projection.js';

const LIGHT_FLOOR = 0.42; // obstacles stay readable at night
const HAZE_MAX = 0.72;

// ---------------------------------------------------------------------------
// Draw kit. Kept identical in world.js and spawner.js, because systems may not
// import each other. Everything is a projected polygon, clipped at NEAR.
// ---------------------------------------------------------------------------
const NEAR = VIEW.nearClip + 0.05;
const FRONT = 0, SIDE = 1, TOP = 2, UNDER = 3, GLOW = 4; // faces
const FACE_LIGHT = [1, 0.8, 1.12, 0.5, 1];
const HAZE_STEPS = 18;
const SHADES = 5 * HAZE_STEPS;

const lit = {
  version: -1, minute: -1, light: 1, night: 0,
  haze: [207, 234, 245], top: [63, 155, 224], tint: [1, 1, 1],
};

function parseHex(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
/** A base colour with a lazily filled table of lit and hazed CSS strings. */
function ink(hex) {
  const c = parseHex(hex);
  return { r: c[0], g: c[1], b: c[2], css: new Array(SHADES).fill(''), seen: new Int32Array(SHADES).fill(-2) };
}
const SKY_RGB = SKY.map((k) => ({ at: k.at, light: k.light, top: parseHex(k.top), bottom: parseHex(k.bottom) }));
const SKY_SPAN = SKY[SKY.length - 1].at;

/** Interpolate the sky for the current minute. Returns the 0..span minute. */
function skyAt(minutes, out) {
  const m = ((minutes % SKY_SPAN) + SKY_SPAN) % SKY_SPAN;
  let i = 0;
  while (i < SKY_RGB.length - 2 && m >= SKY_RGB[i + 1].at) i++;
  const a = SKY_RGB[i], b = SKY_RGB[i + 1];
  const t = (m - a.at) / (b.at - a.at);
  for (let c = 0; c < 3; c++) {
    out.top[c] = a.top[c] + (b.top[c] - a.top[c]) * t;
    out.haze[c] = a.bottom[c] + (b.bottom[c] - a.bottom[c]) * t;
  }
  out.light = a.light + (b.light - a.light) * t;
  return m;
}
/** Refresh the light every two Taft minutes; colour tables refill lazily. */
function syncLight() {
  const step = Math.floor(state.progressMinutes / 2);
  if (step === lit.version) return;
  lit.version = step;
  lit.minute = skyAt(step * 2, lit);
  lit.night = Math.min(1, Math.max(0, (0.82 - lit.light) / 0.27));
  const peak = Math.max(lit.haze[0], lit.haze[1], lit.haze[2], 1);
  const amount = 0.55 * Math.min(1, (1 - lit.light) * 2.2);
  for (let c = 0; c < 3; c++) lit.tint[c] = 1 + (lit.haze[c] / peak - 1) * amount;
}
function hazeOf(z) {
  const h = ((z - 12) / 6.2) | 0;
  return h < 0 ? 0 : h > HAZE_STEPS - 1 ? HAZE_STEPS - 1 : h;
}
function shade(c, face, haze) {
  const i = face * HAZE_STEPS + haze;
  if (c.seen[i] === lit.version) return c.css[i];
  c.seen[i] = lit.version;
  const t = (haze / (HAZE_STEPS - 1)) * HAZE_MAX * (face === GLOW ? 0.6 : 1);
  const l = face === GLOW ? 1 : FACE_LIGHT[face] * (LIGHT_FLOOR + (1 - LIGHT_FLOOR) * lit.light);
  const w = face === GLOW ? 0 : 1;
  const r = Math.min(255, c.r * l * (w ? lit.tint[0] : 1)) * (1 - t) + lit.haze[0] * t;
  const g = Math.min(255, c.g * l * (w ? lit.tint[1] : 1)) * (1 - t) + lit.haze[1] * t;
  const b = Math.min(255, c.b * l * (w ? lit.tint[2] : 1)) * (1 - t) + lit.haze[2] * t;
  return (c.css[i] = `rgb(${r | 0},${g | 0},${b | 0})`);
}

// Path builders: add one quad to the current path.
function quadX(ctx, x, z0, z1, y0, y1) { // plane facing left or right
  if (z1 <= NEAR) return;
  if (z0 < NEAR) z0 = NEAR;
  const a = projectX(x, z0), b = projectX(x, z1);
  ctx.moveTo(a, projectY(y0, z0)); ctx.lineTo(a, projectY(y1, z0));
  ctx.lineTo(b, projectY(y1, z1)); ctx.lineTo(b, projectY(y0, z1));
  ctx.closePath();
}
function quadY(ctx, x0, x1, z0, z1, y) { // horizontal plane
  if (z1 <= NEAR) return;
  if (z0 < NEAR) z0 = NEAR;
  const a = projectY(y, z0), b = projectY(y, z1);
  ctx.moveTo(projectX(x0, z0), a); ctx.lineTo(projectX(x1, z0), a);
  ctx.lineTo(projectX(x1, z1), b); ctx.lineTo(projectX(x0, z1), b);
  ctx.closePath();
}
function quadZ(ctx, x0, x1, y0, y1, z) { // plane facing the camera
  if (z < NEAR) return;
  const s = scaleAt(z), x = projectX(x0, z), y = projectY(y1, z);
  ctx.rect(x, y, (x1 - x0) * s, (y1 - y0) * s);
}
function fillX(ctx, x, z0, z1, y0, y1, css) { ctx.fillStyle = css; ctx.beginPath(); quadX(ctx, x, z0, z1, y0, y1); ctx.fill(); }
function fillY(ctx, x0, x1, z0, z1, y, css) { ctx.fillStyle = css; ctx.beginPath(); quadY(ctx, x0, x1, z0, z1, y); ctx.fill(); }
function fillZ(ctx, x0, x1, y0, y1, z, css) { ctx.fillStyle = css; ctx.beginPath(); quadZ(ctx, x0, x1, y0, y1, z); ctx.fill(); }

/** Only the faces the camera can see, far to near. */
function box(ctx, x0, x1, y0, y1, z0, z1, c, haze) {
  if (z1 <= NEAR) return;
  if (state.camera.x < x0) fillX(ctx, x0, z0, z1, y0, y1, shade(c, SIDE, haze));
  else if (state.camera.x > x1) fillX(ctx, x1, z0, z1, y0, y1, shade(c, SIDE, haze));
  if (y1 < CAMERA.height) fillY(ctx, x0, x1, z0, z1, y1, shade(c, TOP, haze));
  else if (y0 > CAMERA.height) fillY(ctx, x0, x1, z0, z1, y0, shade(c, UNDER, haze));
  fillZ(ctx, x0, x1, y0, y1, z0, shade(c, FRONT, haze));
}

/** Enter a camera-facing plane: metres, origin at (x, y, z), y grows DOWN. */
function enter(ctx, x, y, z) {
  if (z < NEAR) return 0;
  const s = scaleAt(z);
  ctx.save();
  ctx.translate(projectX(x, z), projectY(y, z));
  ctx.scale(s, s);
  return s;
}
function rect(ctx, x, y, w, h, css) { ctx.fillStyle = css; ctx.fillRect(x, y, w, h); }
function disc(ctx, x, y, r, css) { ctx.fillStyle = css; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); }
function roundPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function round(ctx, x, y, w, h, r, css) { ctx.fillStyle = css; roundPath(ctx, x, y, w, h, r); ctx.fill(); }

const FONT = "900 40px 'Arial Narrow', 'Helvetica Neue', Arial, sans-serif";
const textWidths = new Map();
/** Centred text inside an entered plane. Skipped while too small to read. */
function label(ctx, str, x, y, size, maxWidth, css, s) {
  if (size * s < 4.5) return;
  ctx.font = FONT;
  let w = textWidths.get(str);
  if (w === undefined) { w = ctx.measureText(str).width || str.length * 22; textWidths.set(str, w); }
  const k = size / 40;
  const squeeze = Math.min(1, maxWidth / (w * k));
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k * squeeze, k * Math.max(squeeze, 0.72));
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = css;
  ctx.fillText(str, 0, 2);
  ctx.restore();
}
function noise(a, b) { // stable 0..1 hash
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
}

// ---------------------------------------------------------------------------
// Pattern library
// Each row is [gapSeconds, 'left centre right'].
//   J jeepney  B bus  T tricycle  I pillar  b barrier  o overhead
//   c cone  p puddle  . empty.  Suffix < = oncoming, > = same way but slower.
// ---------------------------------------------------------------------------
const CODES = {
  J: 'jeepney', B: 'bus', T: 'tricycle', I: 'pillar', b: 'barrier', o: 'overhead', c: 'cone', p: 'puddle',
};
const ONCOMING = -5, SAME_WAY = 4;

function pattern(id, minTier, ...rows) {
  return {
    id, minTier,
    rows: rows.map(([gap, code]) => {
      const parts = code.trim().split(/\s+/);
      const row = { gap, cells: parts.map((p) => CODES[p[0]] || null) };
      if (/[<>]/.test(code)) {
        row.vz = parts.map((p) => (p[1] === '<' ? ONCOMING : p[1] === '>' ? SAME_WAY : 0));
      }
      return row;
    }),
  };
}

export const PATTERNS = [
  // tier 0: one idea at a time
  pattern('cone-hello', 0, [1.3, '. c .'], [1.5, 'c . .']),
  pattern('first-hop', 0, [1.4, '. b .'], [1.6, '. . c']),
  pattern('first-duck', 0, [1.4, '. o .'], [1.6, 'c . .']),
  pattern('parked-jeep', 0, [1.3, '. J .'], [1.5, 'c . .']),
  pattern('curbside-jeep', 0, [1.3, '. . J'], [1.4, '. b .']),
  pattern('after-the-rain', 0, [1.3, 'p . .'], [1.3, '. p .'], [1.3, '. . p']),
  pattern('trike-stop', 0, [1.3, '. . T'], [1.5, 'T . .']),
  pattern('footing', 0, [1.3, 'I . .'], [1.5, '. . c']),
  pattern('two-wide-hop', 0, [1.4, 'b b .'], [1.6, '. . b']),
  // tier 1: two lanes closed, first full-width moves
  pattern('jeep-pair', 1, [1.2, 'J J .'], [1.4, '. . b']),
  pattern('terminal', 1, [1.2, 'J . J'], [1.2, '. b .'], [1.2, 'J . J']),
  pattern('hop-the-line', 1, [1.3, 'b b b'], [1.4, '. c .']),
  pattern('duck-the-line', 1, [1.3, 'o o o'], [1.4, 'c . c']),
  pattern('slalom-trikes', 1, [1.2, 'T . .'], [1.1, '. T .'], [1.1, '. . T']),
  pattern('bus-stop', 1, [1.2, '. . B'], [1.1, 'p c .']),
  pattern('column-squeeze', 1, [1.2, 'I . J'], [1.2, 'I b .']),
  pattern('slow-jeep', 1, [1.3, '. J> .'], [1.3, 'c . .']),
  // tier 2: chains, counterflow, longer vehicles
  pattern('counterflow', 2, [1.2, '. . J<'], [1.0, 'b . .']),
  pattern('zigzag-jeeps', 2, [1.1, 'J J .'], [1.1, '. J J'], [1.1, 'J J .']),
  pattern('bus-canyon', 2, [1.1, 'B . B'], [1.0, '. o .']),
  pattern('hop-then-duck', 2, [1.1, 'b b b'], [1.1, 'o o o']),
  pattern('duck-or-dodge', 2, [1.1, 'J o T'], [1.0, '. J .']),
  pattern('roadworks', 2, [1.0, 'c b c'], [0.95, 'b c b'], [0.95, 'c b c']),
  pattern('flooded', 2, [1.0, 'p . p'], [1.0, 'b p J'], [1.0, 'p J .']),
  pattern('trike-counterflow', 2, [1.1, '. T< .'], [1.0, 'J . .']),
  // tier 3: rush hour
  pattern('bus-weave', 3, [1.0, 'B B .'], [0.95, '. J J']),
  pattern('hop-gate', 3, [0.95, 'J b J'], [0.9, 'J o J'], [0.95, 'J b J']),
  pattern('express-lane', 3, [1.0, 'J< . B'], [0.95, '. b .']),
  pattern('column-row', 3, [0.95, 'I J .'], [0.9, 'I . J'], [0.9, 'I b J']),
  pattern('triple-hop', 3, [0.95, 'b b b'], [0.95, 'b b b'], [0.95, 'b b b']),
  pattern('split-choice', 3, [0.95, 'b J o'], [0.9, 'o J b'], [0.9, 'J . J']),
  pattern('overtake', 3, [1.0, 'J> . .'], [0.9, '. b T'], [0.9, '. J .']),
  // tier 4: payday Friday
  pattern('payday-crush', 4, [0.9, 'J J b'], [1.1, 'b J J'], [0.9, 'J o J']),
  pattern('bus-wall', 4, [0.9, 'B o B'], [0.9, 'B b J'], [0.9, 'o B B']),
  pattern('two-way-taft', 4, [0.95, 'J< b J'], [0.9, '. o J'], [0.9, '. J b']),
  pattern('gauntlet', 4, [0.9, 'b o b'], [0.85, 'J b J'], [0.85, 'o o J'], [0.85, 'J b b']),
  pattern('last-trip', 4, [0.9, 'I o B'], [0.9, 'b J c'], [1.1, 'J J o'], [0.9, 'o b J']),
  pattern('sardinas', 4, [0.9, 'J T .'], [0.85, 'T . J'], [0.85, '. J T'], [0.85, 'J b J']),
];
const FALLBACKS = [
  pattern('easy-left', 0, [1.2, 'c . .']),
  pattern('easy-centre', 0, [1.2, '. c .']),
  pattern('easy-right', 0, [1.2, '. . c']),
];

// ---------------------------------------------------------------------------
// Solvability
// ---------------------------------------------------------------------------
const NEED_ACTIONS = [0, 0.55, 0.8, 1.05]; // seconds for 0..3 inputs between rows
const RECOVERY = 0.2;                      // extra after landing a jump or a roll

const isMove = (t) => t === 'barrier' || t === 'overhead';
const isOpen = (t) => t === null || isMove(t);
const isDeadly = (t) => t !== null && OBSTACLES[t].hit === 'crash' && !isMove(t);

function secondsNeeded(prevType, nextType, laneDelta, strict) {
  const actions = Math.abs(laneDelta) + (isMove(nextType) ? 1 : 0);
  if (actions === 0) return 0;
  return NEED_ACTIONS[actions] + (strict && isMove(prevType) ? RECOVERY : 0);
}

/** Contract rule: every row has an open cell, and some path links them all. */
export function isPatternSolvable(p) {
  if (!p || !Array.isArray(p.rows) || p.rows.length === 0) return false;
  let prev = null, reach = [true, true, true];
  for (const row of p.rows) {
    if (!row || !(row.gap >= 0) || !Array.isArray(row.cells) || row.cells.length !== 3) return false;
    const now = [false, false, false];
    for (let b = 0; b < 3; b++) {
      const t = row.cells[b];
      if (t !== null && !OBSTACLES[t]) return false;
      if (t === 'pillar' && b !== 0) return false;
      if (!isOpen(t)) continue;
      for (let a = 0; a < 3 && !now[b]; a++) {
        now[b] = reach[a] && (prev === null || secondsNeeded(prev[a], t, a - b, false) <= row.gap + 1e-9);
      }
    }
    if (!now[0] && !now[1] && !now[2]) return false;
    reach = now;
    prev = row.cells;
  }
  return true;
}

/**
 * Seconds needed so that EVERY lane a player can survive in the previous row
 * still leads somewhere in the next one: no hidden dead ends.
 */
function rowSeconds(prev, next) {
  let worst = 0;
  for (let a = 0; a < 3; a++) {
    if (isDeadly(prev[a])) continue;
    let best = Infinity;
    for (let b = 0; b < 3; b++) {
      if (isOpen(next[b])) best = Math.min(best, secondsNeeded(prev[a], next[b], a - b, true));
    }
    worst = Math.max(worst, best);
  }
  return worst;
}

// Prebuilt candidates: each pattern plus its mirror image (never with a pillar).
function mirrored(p) {
  return {
    id: p.id, minTier: p.minTier,
    rows: p.rows.map((r) => {
      const m = { gap: r.gap, cells: [r.cells[2], r.cells[1], r.cells[0]] };
      if (r.vz) m.vz = [r.vz[2], r.vz[1], r.vz[0]];
      return m;
    }),
  };
}
const CANDIDATES = PATTERNS.filter(isPatternSolvable).map((p) => ({
  pattern: p,
  mirror: p.rows.some((r) => r.cells.includes('pillar')) ? null : mirrored(p),
}));

// ---------------------------------------------------------------------------
// Spawning. Positions here are absolute: metres travelled plus z.
//
// A moving vehicle meets the player at start * v / (v - vz). The speed v can
// change on the way (tiers, skateboard), so the solver treats it as a parked
// block covering every place it could meet the player for any speed in
// [vLow, vHigh], and keeps everything else out of the lane it drives through.
// ---------------------------------------------------------------------------
const REST = [0.55, 0.35, 0.2, 0.08, 0]; // extra breathing room before a pattern
const FIRST_ROW = 3.25;                  // seconds before the first obstacle
const LANE_CLEARANCE = 2.5;
const BOOST = POWERUPS.board.speedBoost;
const MAX_ROWS = 8;

const spawn = {
  travelled: 0, cursor: 0, baseSpeed: SPEED_TIERS[0].speed, fresh: true,
  pathLane: 1, prev: [null, null, null], recent: [-1, -1, -1, -1, -1], recentAt: 0,
};
const blocks = [];     // { lane, from, to, moving } reservations ahead of the player
const blockPool = [];
const plan = Array.from({ length: MAX_ROWS }, () => ({ start: 0, end: 0, gap: 0, speed: 0 }));
const startsAt = Array.from({ length: MAX_ROWS }, () => [0, 0, 0]);
const pool = [];
const weights = new Float64Array(CANDIDATES.length);

function reserve(lane, from, to, moving) {
  const b = blockPool.pop() || { lane: 0, from: 0, to: 0, moving: false };
  b.lane = lane; b.from = from; b.to = to; b.moving = moving;
  blocks.push(b);
}
function laneIsFree(lane, from, to, moving) {
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.lane === lane && (moving || b.moving)
      && from < b.to + LANE_CLEARANCE && to > b.from - LANE_CLEARANCE) return false;
  }
  return true;
}
function tierSpeedAt(seconds) {
  let v = SPEED_TIERS[0].speed;
  for (let i = 0; i < SPEED_TIERS.length; i++) if (seconds >= SPEED_TIERS[i].at) v = SPEED_TIERS[i].speed;
  return v;
}

/** Lay a pattern out from the cursor. Leaves no trace when it does not fit. */
function layOut(p, tier) {
  const mark = blocks.length;
  const cruise = spawn.baseSpeed;
  const vLow = Math.min(state.speed, cruise) / (BOOST * 1.02);
  const settled = state.runTime > SPEED_TIERS[SPEED_TIERS.length - 1].at + 5;
  const vHigh = Math.max(cruise * (settled ? 1.01 : 1.06), tierSpeedAt(state.runTime + 10)) * BOOST;
  const easeOff = 1 - 0.07 * Math.max(0, tier - p.minTier);
  let end = spawn.cursor, prev = spawn.prev;
  for (let i = 0; i < p.rows.length; i++) {
    const row = p.rows[i];
    const need = rowSeconds(prev, row.cells);
    if (need === Infinity) return undo(mark);
    const seconds = row.gap * easeOff + (i === 0 ? REST[tier] : 0);
    const gap = Math.max(seconds * cruise, need * vHigh);
    const start = spawn.fresh && i === 0 ? spawn.travelled + FIRST_ROW * vHigh / BOOST : end + gap;
    const ahead = start - spawn.travelled;
    let rowEnd = start;
    for (let lane = 0; lane < 3; lane++) {
      const type = row.cells[lane];
      if (type === null) continue;
      const len = OBSTACLES[type].len;
      const vz = row.vz ? row.vz[lane] : 0;
      let at = start, to = start + len, from = start, meetsUntil = to;
      if (vz !== 0) {
        const a = vLow / (vLow - vz), b = vHigh / (vHigh - vz);
        const near = Math.min(a, b), far = Math.max(a, b);
        at = spawn.travelled + ahead / near;
        meetsUntil = spawn.travelled + (ahead / near + len) * far;
        from = Math.min(at, start);
        to = Math.max(at + len, meetsUntil);
      }
      if (!laneIsFree(lane, from, to, vz !== 0)) return undo(mark);
      reserve(lane, from, to, vz !== 0);
      startsAt[i][lane] = at;
      rowEnd = Math.max(rowEnd, meetsUntil);
    }
    plan[i].start = start; plan[i].end = rowEnd; plan[i].gap = start - end;
    plan[i].speed = vHigh;
    end = rowEnd;
    prev = row.cells;
  }
  return true;
}
function undo(mark) {
  while (blocks.length > mark) blockPool.push(blocks.pop());
  return false;
}

/** Create the obstacles of the pattern just laid out and announce it. */
function commit(p) {
  const rows = [], path = [];
  let prev = spawn.prev;
  for (let i = 0; i < p.rows.length; i++) {
    const row = p.rows[i], slot = plan[i];
    for (let lane = 0; lane < 3; lane++) {
      if (row.cells[lane] !== null) {
        place(row.cells[lane], lane - 1, startsAt[i][lane] - spawn.travelled, row.vz ? row.vz[lane] : 0);
      }
    }
    // Coin path: any open cell the player can comfortably reach from the last one.
    let pick = -1, best = -1;
    for (let lane = 0; lane < 3; lane++) {
      const type = row.cells[lane];
      if (!isOpen(type)) continue;
      const need = secondsNeeded(prev[spawn.pathLane], type, lane - spawn.pathLane, true);
      if (need * slot.speed > slot.gap + 1e-6 && !spawn.fresh) continue;
      const appeal = (isMove(type) ? 1.1 : 1) * (0.35 + Math.random());
      if (appeal > best) { best = appeal; pick = lane; }
    }
    if (pick < 0) pick = row.cells.findIndex(isOpen);
    spawn.fresh = false;
    spawn.pathLane = pick;
    const z = slot.start - spawn.travelled;
    const type = row.cells[pick];
    rows.push({ z, cells: row.cells.slice() });
    path.push({ z, lane: pick - 1, move: type === 'barrier' ? 'jump' : type === 'overhead' ? 'roll' : 'run' });
    prev = row.cells;
    spawn.cursor = slot.end;
  }
  for (let i = 0; i < 3; i++) spawn.prev[i] = prev[i];
  emit('pattern:spawned', { z: rows[0].z, rows, path });
}

function choose(tier) {
  let total = 0;
  for (let i = 0; i < CANDIDATES.length; i++) {
    const age = tier - CANDIDATES[i].pattern.minTier;
    let w = age < 0 ? 0 : age === 0 ? 3 : age === 1 ? 2.2 : age === 2 ? 1 : 0.35;
    for (let k = 0; k < spawn.recent.length; k++) if (spawn.recent[k] === i) w = 0;
    weights[i] = w; total += w;
  }
  let r = Math.random() * total;
  for (let i = 0; i < CANDIDATES.length; i++) {
    r -= weights[i];
    if (weights[i] > 0 && r <= 0) return i;
  }
  return 0;
}

function spawnNext() {
  const tier = Math.max(0, Math.min(state.tier, REST.length - 1));
  for (let attempt = 0; attempt < 10; attempt++) {
    const index = choose(tier);
    const c = CANDIDATES[index];
    const p = c.mirror && Math.random() < 0.5 ? c.mirror : c.pattern;
    if (layOut(p, tier)) {
      spawn.recent[spawn.recentAt++ % spawn.recent.length] = index;
      commit(p);
      return;
    }
  }
  const first = (Math.random() * 3) | 0;
  for (let i = 0; i < 3; i++) {
    const p = FALLBACKS[(first + i) % 3];
    if (layOut(p, tier)) { commit(p); return; }
  }
  spawn.cursor += 8; // every lane is reserved: leave a clear stretch and retry
}

// ---- obstacle pool ----
const lastVariant = { jeepney: 0, bus: 0, tricycle: 0, pillar: 0, barrier: 0, overhead: 0, cone: 0, puddle: 0 };
function drawProxy(ctx, proxy) { proxy.of.draw(ctx, proxy.of); }

function place(type, lane, z, vz) {
  const def = OBSTACLES[type];
  let o = pool.pop();
  if (!o) {
    o = { view: { z: 0, len: 0, draw: drawProxy, of: null } };
    o.view.of = o;
  }
  o.type = type; o.lane = lane; o.x = lane * LANE_WIDTH; o.z = z;
  o.len = def.len; o.w = def.w; o.y0 = def.y0; o.y1 = def.y1; o.vz = vz;
  o.hit = def.hit; o.passed = false; o.cleared = false;
  const kinds = VARIANTS[type]; // never the same look twice in a row
  o.variant = lastVariant[type] = (lastVariant[type] + 1 + ((Math.random() * (kinds - 1)) | 0)) % kinds;
  o.seed = (Math.random() * 997) | 0;
  o.fall = 0;   // seconds since it was knocked over
  o.side = Math.random() < 0.5 ? -1 : 1;
  o.draw = ART[type];
  state.obstacles.push(o);
  return o;
}

export function resetSpawner() {
  while (state.obstacles.length) pool.push(state.obstacles.pop());
  undo(0);
  spawn.travelled = 0; spawn.cursor = 0; spawn.fresh = true;
  spawn.baseSpeed = SPEED_TIERS[0].speed;
  spawn.pathLane = 1; spawn.prev.fill(null); spawn.recent.fill(-1); spawn.recentAt = 0;
}

let subscribed = false;
export function initSpawner() {
  if (!subscribed) {
    subscribed = true;
    on('mode', (e) => { if (e && e.mode === Mode.MENU) resetSpawner(); });
  }
  resetSpawner();
}

export function updateSpawner(dt) {
  const v = state.speed;
  if (!(v > 0) || !(dt > 0)) return;
  if (state.power.board > 0) spawn.baseSpeed = Math.max(spawn.baseSpeed, v / BOOST);
  else spawn.baseSpeed = v;
  spawn.travelled += v * dt;

  const list = state.obstacles;
  let keep = 0;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    o.z += (o.vz - v) * dt;
    if (o.cleared) o.fall += dt;
    if (o.z + o.len < VIEW.despawnZ) pool.push(o);
    else list[keep++] = o;
  }
  list.length = keep;

  keep = 0;
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].to < spawn.travelled - 5) blockPool.push(blocks[i]);
    else blocks[keep++] = blocks[i];
  }
  blocks.length = keep;

  for (let i = 0; i < 6 && spawn.cursor - spawn.travelled < VIEW.spawnZ; i++) spawnNext();
}

/**
 * Pushes one draw proxy per obstacle. The camera always sits inside the centre
 * lane, so centre-lane objects can hide side-lane ones but never the reverse:
 * side-lane vehicles sort by their FAR end, which keeps long buses correct.
 */
export function collect(list) {
  for (let i = 0; i < state.obstacles.length; i++) {
    const o = state.obstacles[i];
    o.view.z = o.lane === 0 ? o.z : o.z + o.len;
    o.view.len = o.len;
    list.push(o.view);
  }
}

// ---------------------------------------------------------------------------
// Obstacle art. Metres, drawn from the near face.
// ---------------------------------------------------------------------------
const K = {
  red: ink(COLORS.jeepRed), yellow: ink(COLORS.jeepYellow), blue: ink(COLORS.jeepBlue), green: ink(COLORS.jeepGreen),
  chrome: ink(COLORS.chrome), chromeDark: ink('#8d98a3'), white: ink('#f7f4ea'), cream: ink(COLORS.cream),
  water: ink(COLORS.puddle), maroon: ink('#8a1c33'), teal: ink('#0f8f96'), violet: ink('#5b3aa6'), sky: ink('#58b7e8'), pink: ink(COLORS.mmdaPink),
  orange: ink(COLORS.mmdaOrange), orangeDark: ink('#c94a05'), orangeLight: ink('#ff9a4a'),
  black: ink('#17181c'), cabin: ink('#2b2527'), seat: ink('#7c2433'), glass: ink('#33485a'), glassHi: ink('#7fa6bd'),
  rubber: ink('#22232a'), hub: ink('#b9bec4'), steel: ink('#9aa1aa'), steelDark: ink('#5c636d'),
  concrete: ink(COLORS.concrete), concreteDark: ink(COLORS.concreteDark), concreteLight: ink(COLORS.concreteLight),
  sign: ink('#0c6b3f'), signBlue: ink('#174fa3'), hazard: ink('#ffc81e'), wood: ink('#a8743f'), woodDark: ink('#74491f'),
  sack: ink('#cdb488'), skin: ink('#b97a50'), skinB: ink('#8f5a38'), hair: ink('#1d1716'),
  tarp: ink('#fff2c2'),
  tail: ink('#ff3b30'), lamp: ink('#fff3c4'), amber: ink('#ffab2e'), bulb: ink('#ffe27a'),
};
const SHIRTS = [K.white, K.sky, K.yellow, K.pink, K.green, K.cream, K.red];
const SKINS = [K.skin, K.skinB];

const VARIANTS = { jeepney: 6, bus: 4, tricycle: 4, pillar: 4, barrier: 3, overhead: 4, cone: 2, puddle: 3 };

const JEEPS = [
  { body: K.red, stripe: K.yellow, trim: K.blue, route: 'TAFT / VITO CRUZ', motto: 'BARYA LANG PO SA UMAGA' },
  { body: K.blue, stripe: K.white, trim: K.red, route: 'BACLARAN', motto: 'BASTA DRIVER SWEET LOVER' },
  { body: K.green, stripe: K.yellow, trim: K.red, route: 'QUIAPO', motto: 'KATAS NG PASADA' },
  { body: K.chrome, stripe: K.red, trim: K.blue, route: 'LRT BUENDIA', motto: 'GOD BLESS OUR TRIP' },
  { body: K.yellow, stripe: K.red, trim: K.green, route: 'PEDRO GIL', motto: 'HUDAS NOT PAY' },
  { body: K.violet, stripe: K.pink, trim: K.yellow, route: 'PASAY ROTONDA', motto: 'KNOCK KNOCK, WHO\u2019S FARE?' },
];
const BUSES = [
  { body: K.white, stripe: K.red, trim: K.yellow, route: 'BACLARAN', tail: 'HOW\u2019S MY DRIVING? HUWAG NA ITANONG' },
  { body: K.teal, stripe: K.white, trim: K.yellow, route: 'LAWTON VIA TAFT', tail: 'PLEASE PAY BEFORE YOU SLEEP' },
  { body: K.yellow, stripe: K.maroon, trim: K.white, route: 'PITX', tail: 'AIRCON (MINSAN)' },
  { body: K.maroon, stripe: K.cream, trim: K.yellow, route: 'SM NORTH / TAFT', tail: 'KEEP DISTANCE, MAY JOWA' },
];
const TRIKES = [
  { body: K.blue, stripe: K.yellow, name: 'JUN-JUN' }, { body: K.red, stripe: K.white, name: 'BOSSING' },
  { body: K.green, stripe: K.yellow, name: 'TODA 1983' }, { body: K.pink, stripe: K.blue, name: 'PRINCESS' },
];

function shadow(ctx, x, half, z0, z1) {
  fillY(ctx, x - half, x + half, z0 - 0.15, z1 + 0.1, 0.01, 'rgba(12,12,20,0.34)');
}
/** Visible side of an object: -1 left face, 1 right face, 0 neither. */
function sideOf(x0, x1) { return state.camera.x < x0 ? -1 : state.camera.x > x1 ? 1 : 0; }

function wheelSide(ctx, x, zc, r, h) {
  if (zc - r < NEAR) return;
  const rx = Math.abs(projectX(x, zc - r) - projectX(x, zc + r)) / 2;
  const ry = r * scaleAt(zc), cx = projectX(x, zc), cy = projectY(r, zc);
  ctx.fillStyle = shade(K.rubber, FRONT, h);
  ctx.beginPath(); ctx.ellipse(cx, cy, Math.max(rx, 0.2), ry, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = shade(K.hub, SIDE, h);
  ctx.beginPath(); ctx.ellipse(cx, cy, Math.max(rx * 0.5, 0.1), ry * 0.5, 0, 0, Math.PI * 2); ctx.fill();
}
const halos = new Map();
/** Soft lamp halo: one cached unit gradient per colour, scaled by the transform. */
function glowDisc(ctx, x, y, r, tone) {
  let g = halos.get(tone);
  if (g === undefined) {
    g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    if (g && g.addColorStop) {
      const c = `${tone.r},${tone.g},${tone.b}`;
      g.addColorStop(0, `rgba(${c},0.75)`); g.addColorStop(0.3, `rgba(${c},0.32)`); g.addColorStop(1, `rgba(${c},0)`);
    } else g = 'rgba(0,0,0,0)';
    halos.set(tone, g);
  }
  ctx.save();
  ctx.translate(x, y); ctx.scale(r * 4, r * 4);
  ctx.fillStyle = g; ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}
function star(ctx, x, y, r, css) {
  ctx.fillStyle = css; ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, q = i & 1 ? r * 0.42 : r;
    if (i) ctx.lineTo(x + Math.cos(a) * q, y + Math.sin(a) * q); else ctx.moveTo(x + Math.cos(a) * q, y + Math.sin(a) * q);
  }
  ctx.closePath(); ctx.fill();
}
function horse(ctx, x, y, d, css) { // little chrome stallion for the hood
  ctx.fillStyle = css; ctx.beginPath();
  ctx.moveTo(x - 0.1 * d, y); ctx.lineTo(x - 0.09 * d, y - 0.13); ctx.lineTo(x - 0.16 * d, y - 0.1);
  ctx.lineTo(x - 0.1 * d, y - 0.2); ctx.lineTo(x + 0.04 * d, y - 0.21); ctx.lineTo(x + 0.09 * d, y - 0.34);
  ctx.lineTo(x + 0.2 * d, y - 0.27); ctx.lineTo(x + 0.12 * d, y - 0.24); ctx.lineTo(x + 0.1 * d, y - 0.1);
  ctx.lineTo(x + 0.17 * d, y - 0.03); ctx.lineTo(x + 0.08 * d, y - 0.07); ctx.lineTo(x - 0.03 * d, y - 0.09);
  ctx.lineTo(x - 0.04 * d, y); ctx.closePath(); ctx.fill();
}
function passenger(ctx, x, y, k, seed, h) { // seated bust, seen from behind
  round(ctx, x - 0.15 * k, y - 0.3 * k, 0.3 * k, 0.32 * k, 0.07 * k, shade(SHIRTS[seed % 7], FRONT, h));
  disc(ctx, x, y - 0.4 * k, 0.115 * k, shade(SKINS[seed & 1], FRONT, h));
  ctx.fillStyle = shade(K.hair, FRONT, h);
  ctx.beginPath(); ctx.arc(x, y - 0.42 * k, 0.12 * k, Math.PI * 0.95, Math.PI * 2.05); ctx.fill();
}

// ---- jeepney ----
function drawJeepney(ctx, o) {
  const j = JEEPS[o.variant % JEEPS.length];
  const h = hazeOf(o.z), front = o.vz < 0;
  const w = 0.87, x0 = o.x - w, x1 = o.x + w, z0 = o.z, z1 = o.z + o.len;
  const fade = o.cleared && o.fall < 9 ? 0.45 : 1;
  ctx.save();
  ctx.globalAlpha = fade;
  shadow(ctx, o.x, 0.98, z0, z1);
  const body0 = front ? z0 + 1.25 : z0; // passenger cabin starts behind the hood
  const side = sideOf(x0, x1);
  if (side) {
    const x = side < 0 ? x0 : x1;
    const cab1 = front ? z1 : z1 - 1.25;
    fillX(ctx, x, body0, cab1, 0.42, 2.2, shade(j.body, SIDE, h));
    fillX(ctx, x, front ? z0 : cab1, front ? body0 : z1, 0.42, 1.22, shade(K.chrome, SIDE, h));
    fillX(ctx, x, z0, z1, 0.5, 0.62, shade(j.trim, SIDE, h));
    fillX(ctx, x, z0, z1, 0.8, 0.94, shade(j.stripe, SIDE, h));
    fillX(ctx, x, z0, z1, 0.98, 1.03, shade(j.trim, SIDE, h));
    // open window band with passengers behind it
    fillX(ctx, x, body0 + 0.18, cab1 - 0.15, 1.24, 1.84, shade(K.cabin, SIDE, h));
    const span = cab1 - body0;
    for (let i = 0; i < 5; i++) {
      const zp = body0 + 0.35 + (span - 0.9) * (i / 4.4);
      if ((o.seed >> i) & 3) {
        fillX(ctx, x, zp, zp + 0.36, 1.24, 1.52, shade(SHIRTS[(o.seed + i) % 7], SIDE, h));
        fillX(ctx, x, zp + 0.08, zp + 0.28, 1.52, 1.75, shade(K.hair, SIDE, h));
      }
    }
    for (let i = 0; i <= 5; i++) {
      const zp = body0 + 0.12 + (span - 0.3) * (i / 5);
      fillX(ctx, x, zp, zp + 0.07, 1.22, 1.88, shade(K.chrome, SIDE, h));
    }
    fillX(ctx, x, body0, cab1, 1.86, 1.94, shade(K.chrome, FRONT, h));
    fillX(ctx, x, body0, cab1, 1.98, 2.1, shade(j.stripe, SIDE, h));
    wheelSide(ctx, x, z0 + 0.95, 0.38, h);
    wheelSide(ctx, x, z1 - 0.8, 0.38, h);
  }
  // roof: ribbed, with a luggage rack
  const r0 = body0, r1 = front ? z1 : z1 - 1.2;
  if (!front) {
    fillY(ctx, x0, x1, r1, z1, 1.22, shade(j.body, TOP, h)); // hood beyond the cabin
  }
  fillY(ctx, x0 - 0.05, x1 + 0.05, r0 - 0.1, r1, 2.22, shade(j.body, TOP, h));
  fillY(ctx, o.x - 0.62, o.x - 0.4, r0 - 0.1, r1, 2.225, shade(j.stripe, TOP, h));
  fillY(ctx, o.x + 0.4, o.x + 0.62, r0 - 0.1, r1, 2.225, shade(j.stripe, TOP, h));
  if (h < 9) {
    for (let i = 0; i < 4; i++) {
      const zr = r1 - 0.45 - i * 0.8;
      if (zr > r0) fillY(ctx, x0, x1, zr, zr + 0.07, 2.24, shade(K.chrome, TOP, h));
    }
    if (o.seed % 3 === 0) { // spare tyre
      if (r0 + 1 > NEAR) {
        const zt = r0 + 1.5, s = scaleAt(zt), cx = projectX(o.x, zt), cy = projectY(2.3, zt);
        const ry = Math.abs(projectY(2.3, zt - 0.42) - projectY(2.3, zt + 0.42)) / 2;
        ctx.fillStyle = shade(K.rubber, TOP, h); ctx.beginPath(); ctx.ellipse(cx, cy, 0.42 * s, ry, 0, 0, 7); ctx.fill();
        ctx.fillStyle = shade(j.body, SIDE, h); ctx.beginPath(); ctx.ellipse(cx, cy, 0.2 * s, ry * 0.48, 0, 0, 7); ctx.fill();
      }
    } else if (o.seed % 3 === 1) { // rice sacks
      box(ctx, o.x - 0.55, o.x + 0.05, 2.24, 2.5, r0 + 1.2, r0 + 2.1, K.sack, h);
      box(ctx, o.x + 0.02, o.x + 0.55, 2.24, 2.44, r0 + 0.9, r0 + 1.7, K.wood, h);
    }
  }
  if (front) jeepFront(ctx, o, j, h, x0, x1, z0, body0);
  else jeepRear(ctx, o, j, h, z0);
  ctx.restore();
}

function jeepRear(ctx, o, j, h, z) {
  const s = enter(ctx, o.x, 0, z);
  if (!s) return;
  rect(ctx, -0.74, -0.42, 0.3, 0.42, shade(K.rubber, FRONT, h)); // tyres and mudguards
  rect(ctx, 0.44, -0.42, 0.3, 0.42, shade(K.rubber, FRONT, h));
  rect(ctx, -0.78, -0.55, 0.4, 0.38, shade(j.trim, SIDE, h));
  rect(ctx, 0.38, -0.55, 0.4, 0.38, shade(j.trim, SIDE, h));
  star(ctx, -0.58, -0.36, 0.11, shade(j.stripe, FRONT, h));
  star(ctx, 0.58, -0.36, 0.11, shade(j.stripe, FRONT, h));
  round(ctx, -0.87, -2.3, 1.74, 1.88, 0.09, shade(j.body, FRONT, h)); // body
  // the open rear: benches down both sides, aisle in the middle
  round(ctx, -0.74, -1.86, 1.48, 0.74, 0.06, shade(K.cabin, FRONT, h));
  rect(ctx, -0.3, -1.86, 0.6, 1.3, shade(K.cabin, SIDE, h));
  if (s > 9) {
    rect(ctx, -0.2, -1.55, 0.4, 0.34, shade(K.glassHi, FRONT, h)); // windshield far ahead
    rect(ctx, -0.02, -1.55, 0.04, 0.34, shade(K.cabin, FRONT, h));
    rect(ctx, -0.3, -0.98, 0.09, 0.4, shade(K.seat, FRONT, h));
    rect(ctx, 0.21, -0.98, 0.09, 0.4, shade(K.seat, FRONT, h));
    passenger(ctx, -0.17, -1.12, 0.62, o.seed + 3, h); // deeper inside, so smaller
    passenger(ctx, 0.18, -1.12, 0.62, o.seed + 5, h);
    passenger(ctx, -0.53, -1.12, 1.05, o.seed, h);
    passenger(ctx, 0.53, -1.12, 1.05, o.seed + 1, h);
    rect(ctx, -0.74, -1.8, 1.48, 0.035, shade(K.chrome, TOP, h)); // hand rail
  }
  rect(ctx, -0.33, -1.88, 0.06, 1.34, shade(K.chrome, FRONT, h)); // door posts
  rect(ctx, 0.27, -1.88, 0.06, 1.34, shade(K.chrome, FRONT, h));
  for (let k = -1; k <= 1; k += 2) { // painted lower panels
    const px = k < 0 ? -0.83 : 0.35;
    rect(ctx, px, -1.12, 0.48, 0.07, shade(K.chrome, TOP, h));
    rect(ctx, px, -0.98, 0.48, 0.12, shade(j.stripe, FRONT, h));
    rect(ctx, px, -0.84, 0.48, 0.05, shade(j.trim, FRONT, h));
    round(ctx, k * 0.68 - 0.1, -0.76, 0.2, 0.13, 0.05, shade(K.tail, GLOW, h));
    round(ctx, k * 0.45 - 0.07, -0.75, 0.14, 0.11, 0.05, shade(K.amber, GLOW, h));
    if (lit.night > 0.3) glowDisc(ctx, k * 0.68, -0.7, 0.1, K.tail);
  }
  round(ctx, -0.8, -0.53, 1.6, 0.13, 0.05, shade(K.chrome, TOP, h)); // step bumper
  rect(ctx, -0.8, -0.45, 1.6, 0.035, shade(K.chromeDark, FRONT, h));
  if (s > 12) {
    round(ctx, -0.2, -0.42, 0.4, 0.17, 0.02, shade(K.white, FRONT, h));
    label(ctx, PLATES[o.seed % PLATES.length], 0, -0.335, 0.13, 0.36, shade(K.green, FRONT, h), s);
  }
  round(ctx, -0.8, -2.24, 1.6, 0.31, 0.05, shade(j.trim, FRONT, h)); // motto board
  round(ctx, -0.76, -2.21, 1.52, 0.25, 0.04, shade(j.stripe, FRONT, h));
  label(ctx, j.motto, 0, -2.085, 0.2, 1.44, shade(j.stripe === K.yellow || j.stripe === K.white ? K.maroon : K.white, FRONT, h), s);
  signboard(ctx, j.route, -2.56, 1.24, 0.28, h, s);
  ctx.restore();
}
const PLATES = ['TXV 143', 'PUJ 808', 'NYE 069', 'TFT 500', 'UVB 711'];

function signboard(ctx, text, y, w, hgt, h, s) {
  round(ctx, -w / 2 - 0.04, y - 0.04, w + 0.08, hgt + 0.08, 0.05, shade(K.black, FRONT, h));
  round(ctx, -w / 2, y, w, hgt, 0.03, shade(K.cream, lit.night > 0.4 ? GLOW : TOP, h));
  label(ctx, text, 0, y + hgt / 2, hgt * 0.86, w - 0.08, shade(K.red, FRONT, h), s);
}

function jeepFront(ctx, o, j, h, x0, x1, z, cab) {
  let s = enter(ctx, o.x, 0, cab); // windshield wall
  if (s) {
    round(ctx, -0.87, -2.3, 1.74, 1.8, 0.09, shade(j.body, FRONT, h));
    round(ctx, -0.76, -1.88, 0.73, 0.62, 0.05, shade(K.glass, FRONT, h));
    round(ctx, 0.03, -1.88, 0.73, 0.62, 0.05, shade(K.glass, FRONT, h));
    ctx.fillStyle = shade(K.glassHi, FRONT, h);
    ctx.beginPath(); ctx.moveTo(-0.7, -1.3); ctx.lineTo(-0.45, -1.86); ctx.lineTo(-0.28, -1.86); ctx.lineTo(-0.53, -1.3); ctx.closePath(); ctx.fill();
    if (s > 9) passenger(ctx, 0.38, -1.28, 0.95, o.seed, h);
    rect(ctx, -0.82, -1.98, 1.64, 0.1, shade(j.stripe, FRONT, h)); // sun visor
    for (let i = 0; i < 7; i++) { // fringe
      disc(ctx, -0.72 + i * 0.24, -1.88, 0.06, shade(i & 1 ? j.trim : j.stripe, FRONT, h));
    }
    rect(ctx, -1.0, -1.72, 0.13, 0.26, shade(K.chrome, FRONT, h)); // mirrors
    rect(ctx, 0.87, -1.72, 0.13, 0.26, shade(K.chrome, FRONT, h));
    signboard(ctx, j.route, -2.5, 1.5, 0.42, h, s);
    ctx.restore();
  }
  fillY(ctx, x0 + 0.1, x1 - 0.1, z, cab, 1.24, shade(j.body, TOP, h)); // hood
  fillY(ctx, o.x - 0.12, o.x + 0.12, z, cab, 1.245, shade(j.stripe, TOP, h));
  s = enter(ctx, o.x, 0, z);
  if (!s) return;
  rect(ctx, -0.82, -0.42, 0.26, 0.42, shade(K.rubber, FRONT, h));
  rect(ctx, 0.56, -0.42, 0.26, 0.42, shade(K.rubber, FRONT, h));
  round(ctx, -0.87, -1.0, 1.74, 0.62, 0.12, shade(j.body, FRONT, h)); // fenders
  rect(ctx, -0.85, -0.66, 1.7, 0.07, shade(j.stripe, FRONT, h));
  round(ctx, -0.5, -1.26, 1.0, 0.86, 0.07, shade(K.chrome, FRONT, h)); // grille
  round(ctx, -0.43, -1.18, 0.86, 0.62, 0.04, shade(K.black, FRONT, h));
  for (let i = 0; i < 7; i++) rect(ctx, -0.4 + i * 0.125, -1.18, 0.055, 0.62, shade(K.chrome, TOP, h));
  star(ctx, 0, -0.87, 0.17, shade(j.trim, FRONT, h));
  star(ctx, 0, -0.87, 0.1, shade(K.yellow, FRONT, h));
  for (let k = -1; k <= 1; k += 2) {
    disc(ctx, k * 0.66, -0.87, 0.17, shade(K.chrome, TOP, h));
    disc(ctx, k * 0.66, -0.87, 0.13, shade(K.lamp, GLOW, h));
    glowDisc(ctx, k * 0.66, -0.87, 0.13 + 0.1 * lit.night, K.lamp);
    disc(ctx, k * 0.66, -0.56, 0.06, shade(K.amber, GLOW, h));
    horse(ctx, k * 0.4, -1.24, k, shade(j.stripe, FRONT, h));
  }
  round(ctx, -0.92, -0.5, 1.84, 0.16, 0.06, shade(K.chrome, TOP, h)); // bumper
  rect(ctx, -0.92, -0.4, 1.84, 0.04, shade(K.chromeDark, FRONT, h));
  rect(ctx, -0.02, -1.62, 0.03, 0.38, shade(K.chrome, FRONT, h)); // hood pennant
  ctx.fillStyle = shade(j.stripe, FRONT, h);
  ctx.beginPath(); ctx.moveTo(0.01, -1.62); ctx.lineTo(0.2, -1.55); ctx.lineTo(0.01, -1.48); ctx.closePath(); ctx.fill();
  ctx.restore();
}

// ---- bus ----
function drawBus(ctx, o) {
  const b = BUSES[o.variant % BUSES.length];
  const h = hazeOf(o.z), w = 0.93, x0 = o.x - w, x1 = o.x + w, z0 = o.z, z1 = o.z + o.len;
  const front = o.vz < 0, side = sideOf(x0, x1);
  ctx.save();
  ctx.globalAlpha = o.cleared && o.fall < 9 ? 0.45 : 1;
  shadow(ctx, o.x, 1.02, z0, z1);
  if (side) {
    const x = side < 0 ? x0 : x1;
    fillX(ctx, x, z0, z1, 0.35, 3.1, shade(b.body, SIDE, h));
    fillX(ctx, x, z0, z1, 0.7, 1.15, shade(b.stripe, SIDE, h));
    fillX(ctx, x, z0, z1, 1.2, 1.28, shade(b.trim, SIDE, h));
    fillX(ctx, x, z0 + 0.3, z1 - 0.3, 1.6, 2.55, shade(lit.night > 0.4 ? K.bulb : K.glass, SIDE, h));
    for (let i = 1; i < 6; i++) {
      const zp = z0 + 0.3 + (o.len - 0.6) * (i / 6);
      fillX(ctx, x, zp - 0.06, zp + 0.06, 1.55, 2.6, shade(b.body, SIDE, h));
    }
    fillX(ctx, x, z0, z1, 2.8, 2.92, shade(b.stripe, SIDE, h));
    wheelSide(ctx, x, z0 + 1.8, 0.48, h);
    wheelSide(ctx, x, z1 - 1.7, 0.48, h);
  }
  fillY(ctx, x0, x1, z0, z1, 3.1, shade(b.body, TOP, h));
  fillY(ctx, x0 + 0.1, x0 + 0.24, z0, z1, 3.105, shade(b.stripe, TOP, h));
  fillY(ctx, x1 - 0.24, x1 - 0.1, z0, z1, 3.105, shade(b.stripe, TOP, h));
  box(ctx, o.x - 0.52, o.x + 0.52, 3.1, 3.32, z0 + 5.4, z0 + 7.6, K.steel, h); // aircon
  box(ctx, o.x - 0.52, o.x + 0.52, 3.1, 3.32, z0 + 1.3, z0 + 3.3, K.steel, h);
  if (h < 7) {
    for (let i = 0; i < 4; i++) {
      fillY(ctx, o.x - 0.44, o.x + 0.44, z0 + 1.5 + i * 0.42, z0 + 1.68 + i * 0.42, 3.325, shade(K.steelDark, TOP, h));
    }
  }
  const s = enter(ctx, o.x, 0, z0);
  if (s) {
    rect(ctx, -0.8, -0.48, 0.32, 0.48, shade(K.rubber, FRONT, h));
    rect(ctx, 0.48, -0.48, 0.32, 0.48, shade(K.rubber, FRONT, h));
    round(ctx, -w, -3.12, w * 2, 2.8, 0.14, shade(b.body, FRONT, h));
    rect(ctx, -w, -1.15, w * 2, 0.45, shade(b.stripe, FRONT, h));
    rect(ctx, -w, -1.27, w * 2, 0.07, shade(b.trim, FRONT, h));
    // glass
    round(ctx, -0.78, -2.62, 1.56, front ? 1.22 : 0.98, 0.12, shade(K.glass, FRONT, h));
    ctx.fillStyle = shade(K.glassHi, FRONT, h);
    ctx.beginPath(); ctx.moveTo(-0.62, -1.72); ctx.lineTo(-0.28, -2.6); ctx.lineTo(-0.02, -2.6); ctx.lineTo(-0.36, -1.72); ctx.closePath(); ctx.fill();
    if (front) { rect(ctx, -0.02, -2.62, 0.04, 1.22, shade(b.body, FRONT, h)); if (s > 9) passenger(ctx, 0.4, -1.42, 1.2, o.seed, h); }
    round(ctx, -0.68, -3.04, 1.36, 0.34, 0.05, shade(K.black, FRONT, h)); // destination roll
    label(ctx, b.route, 0, -2.87, 0.27, 1.28, shade(K.amber, GLOW, h), s);
    for (let k = -1; k <= 1; k += 2) {
      if (front) {
        round(ctx, k * 0.68 - 0.17, -0.98, 0.34, 0.2, 0.08, shade(K.lamp, GLOW, h));
        glowDisc(ctx, k * 0.68, -0.88, 0.15, K.lamp);
      } else {
        round(ctx, k * 0.76 - 0.1, -1.1, 0.2, 0.2, 0.04, shade(K.tail, GLOW, h));
        round(ctx, k * 0.76 - 0.1, -0.86, 0.2, 0.14, 0.04, shade(K.amber, GLOW, h));
        if (lit.night > 0.3) glowDisc(ctx, k * 0.76, -1.0, 0.13, K.tail);
      }
    }
    if (!front && s > 9) {
      round(ctx, -0.5, -1.1, 1.0, 0.32, 0.03, shade(K.steelDark, FRONT, h)); // engine louvres
      for (let i = 0; i < 4; i++) rect(ctx, -0.46, -1.06 + i * 0.075, 0.92, 0.03, shade(K.black, FRONT, h));
      round(ctx, -0.72, -1.57, 1.44, 0.24, 0.03, shade(K.yellow, FRONT, h));
      label(ctx, b.tail, 0, -1.45, 0.17, 1.38, shade(K.black, FRONT, h), s);
    }
    round(ctx, -0.95, -0.52, 1.9, 0.2, 0.05, shade(K.steelDark, FRONT, h));
    round(ctx, -0.21, -0.5, 0.42, 0.17, 0.02, shade(K.white, FRONT, h));
    label(ctx, PLATES[o.seed % PLATES.length], 0, -0.41, 0.13, 0.38, shade(K.green, FRONT, h), s);
    ctx.restore();
  }
  ctx.restore();
}

// ---- tricycle: motorcycle left, painted sidecar right ----
function drawTricycle(ctx, o) {
  const t = TRIKES[o.variant % TRIKES.length], h = hazeOf(o.z), front = o.vz < 0;
  const z0 = o.z, z1 = o.z + o.len;
  const car = front ? -1 : 1; // the sidecar is on the right of the direction of travel
  ctx.save();
  if (o.cleared) ctx.globalAlpha = 0.45;
  shadow(ctx, o.x, 0.82, z0, z1);
  const sx0 = car > 0 ? o.x - 0.2 : o.x - 0.76, sx1 = car > 0 ? o.x + 0.76 : o.x + 0.2;
  // sidecar body
  const side = sideOf(sx0, sx1);
  if (side) {
    const x = side < 0 ? sx0 : sx1;
    fillX(ctx, x, z0 + 0.15, z1, 0.28, 1.68, shade(t.body, SIDE, h));
    fillX(ctx, x, z0 + 0.5, z1 - 0.35, 0.95, 1.5, shade(K.cabin, SIDE, h));
    fillX(ctx, x, z0 + 0.15, z1, 0.6, 0.74, shade(t.stripe, SIDE, h));
    wheelSide(ctx, x, z0 + 1.1, 0.27, h);
  }
  fillY(ctx, sx0 - 0.06, sx1 + 0.06, z0 + 0.1, z1, 1.72, shade(t.body, TOP, h));
  fillY(ctx, (sx0 + sx1) / 2 - 0.12, (sx0 + sx1) / 2 + 0.12, z0 + 0.1, z1, 1.725, shade(t.stripe, TOP, h));
  // motorcycle and driver
  let s = enter(ctx, o.x - car * 0.48, 0, z0 + 0.7);
  if (s) {
    round(ctx, -0.07, -0.56, 0.14, 0.56, 0.06, shade(K.rubber, FRONT, h));
    round(ctx, -0.12, -0.82, 0.24, 0.36, 0.06, shade(t.body, FRONT, h));
    rect(ctx, -0.27, -0.98, 0.54, 0.045, shade(K.chrome, FRONT, h));
    round(ctx, -0.21, -0.72, 0.12, 0.44, 0.05, shade(K.glass, FRONT, h)); // legs
    round(ctx, 0.09, -0.72, 0.12, 0.44, 0.05, shade(K.glass, FRONT, h));
    round(ctx, -0.2, -1.26, 0.4, 0.6, 0.11, shade(SHIRTS[o.seed % 7], FRONT, h));
    disc(ctx, 0, -1.41, 0.15, shade(front ? K.skin : K.hair, FRONT, h));
    ctx.fillStyle = shade(t.stripe, FRONT, h); // cap
    ctx.beginPath(); ctx.arc(0, -1.43, 0.16, Math.PI, 0); ctx.closePath(); ctx.fill();
    if (front) glowDisc(ctx, 0, -0.78, 0.09, K.lamp);
    disc(ctx, 0, -0.76, front ? 0.09 : 0.055, shade(front ? K.lamp : K.tail, GLOW, h));
    ctx.restore();
  }
  // sidecar near end
  s = enter(ctx, (sx0 + sx1) / 2, 0, z0 + 0.12);
  if (s) {
    round(ctx, -0.07, -0.34, 0.14, 0.34, 0.05, shade(K.rubber, FRONT, h));
    ctx.fillStyle = shade(t.body, FRONT, h);
    ctx.beginPath(); ctx.moveTo(-0.44, -0.24); ctx.lineTo(-0.48, -1.5); ctx.quadraticCurveTo(-0.46, -1.76, -0.26, -1.76);
    ctx.lineTo(0.26, -1.76); ctx.quadraticCurveTo(0.46, -1.76, 0.48, -1.5); ctx.lineTo(0.44, -0.24); ctx.closePath(); ctx.fill();
    round(ctx, -0.36, -1.42, 0.72, 0.5, 0.08, shade(front ? K.glass : K.cabin, FRONT, h));
    if (s > 9) { passenger(ctx, -0.15, -0.92, 0.85, o.seed + 2, h); if (o.seed & 1) passenger(ctx, 0.17, -0.92, 0.85, o.seed + 4, h); }
    rect(ctx, -0.45, -0.84, 0.9, 0.12, shade(t.stripe, FRONT, h));
    rect(ctx, -0.45, -0.35, 0.9, 0.07, shade(K.chrome, TOP, h));
    label(ctx, t.name, 0, -0.55, 0.2, 0.8, shade(t.stripe, FRONT, h), s);
    label(ctx, 'TODA', 0, -1.58, 0.17, 0.6, shade(t.stripe, FRONT, h), s);
    disc(ctx, -0.36, -0.25, 0.05, shade(K.tail, GLOW, h)); disc(ctx, 0.36, -0.25, 0.05, shade(K.tail, GLOW, h));
    ctx.restore();
  }
  ctx.restore();
}

// ---- plastic barrier: low and orange, so jump it ----
function drawBarrier(ctx, o) {
  const h = hazeOf(o.z), z0 = o.z, z1 = o.z + o.len, w = 0.9;
  ctx.save();
  if (o.cleared) ctx.globalAlpha = 0.4;
  shadow(ctx, o.x, 0.95, z0, z1);
  const split = o.variant === 1; // two short units instead of one long one
  for (let u = 0; u < (split ? 2 : 1); u++) {
    const x0 = o.x - w + (split ? u * 0.92 : 0), x1 = split ? x0 + 0.88 : o.x + w;
    const c = split && u ? K.white : K.orange, alt = split && u ? K.orange : K.white;
    const side = sideOf(x0, x1);
    if (side) {
      const x = side < 0 ? x0 : x1;
      fillX(ctx, x, z0, z1, 0, 0.3, shade(c === K.orange ? K.orangeDark : K.chromeDark, FRONT, h));
      fillX(ctx, x, z0 + 0.12, z1 - 0.12, 0.3, 0.9, shade(c === K.orange ? K.orangeDark : K.chromeDark, FRONT, h));
    }
    fillY(ctx, x0, x1, z0, z1, 0.3, shade(c, TOP, h));
    fillY(ctx, x0 + 0.05, x1 - 0.05, z0, z1 - 0.12, 0.9, shade(c === K.orange ? K.orangeLight : K.white, TOP, h));
    const s = enter(ctx, (x0 + x1) / 2, 0, z0);
    if (!s) continue;
    const half = (x1 - x0) / 2;
    round(ctx, -half, -0.31, half * 2, 0.31, 0.05, shade(c, SIDE, h)); // foot
    ctx.fillStyle = shade(c, FRONT, h);
    ctx.beginPath(); ctx.moveTo(-half + 0.02, -0.28); ctx.lineTo(-half + 0.07, -0.9); ctx.lineTo(half - 0.07, -0.9); ctx.lineTo(half - 0.02, -0.28); ctx.closePath(); ctx.fill();
    rect(ctx, -half + 0.07, -0.9, half * 2 - 0.14, 0.05, shade(c === K.orange ? K.orangeLight : K.white, TOP, h));
    // reflective chevrons pointing up
    rect(ctx, -half + 0.08, -0.72, half * 2 - 0.16, 0.24, shade(alt, FRONT, h));
    ctx.fillStyle = shade(c === K.orange ? K.red : K.orange, FRONT, h);
    const n = split ? 3 : 6, step = (half * 2 - 0.16) / n;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const cx = -half + 0.08 + step * (i + 0.5);
      ctx.moveTo(cx - step * 0.42, -0.48); ctx.lineTo(cx, -0.68); ctx.lineTo(cx + step * 0.42, -0.48);
      ctx.lineTo(cx + step * 0.14, -0.48); ctx.lineTo(cx, -0.57); ctx.lineTo(cx - step * 0.14, -0.48); ctx.closePath();
    }
    ctx.fill();
    if (!split) label(ctx, o.variant === 2 ? 'TALON!' : 'MMDA', 0, -0.375, 0.2, 0.9, shade(K.white, FRONT, h), s);
    rect(ctx, -half + 0.16, -0.12, 0.26, 0.12, shade(K.black, FRONT, h)); // forklift slots
    rect(ctx, half - 0.42, -0.12, 0.26, 0.12, shade(K.black, FRONT, h));
    if (!split && o.variant === 0) { // blinker
      const onNow = Math.sin(state.time * 9 + o.seed) > 0;
      rect(ctx, half - 0.32, -1.02, 0.1, 0.13, shade(K.black, FRONT, h));
      disc(ctx, half - 0.27, -1.08, 0.085, shade(onNow ? K.amber : K.orangeDark, onNow ? GLOW : FRONT, h));
      if (onNow) glowDisc(ctx, half - 0.27, -1.08, 0.08, K.amber);
    }
    ctx.restore();
  }
  ctx.restore();
}

// ---- overhead: high panel on two legs, so roll under it ----
function hazardBar(ctx, x, y, w, hgt, h) {
  rect(ctx, x, y, w, hgt, shade(K.hazard, FRONT, h));
  ctx.fillStyle = shade(K.black, FRONT, h);
  const n = Math.round(w / 0.32), step = w / n;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const a = x + i * step;
    ctx.moveTo(a, y + hgt); ctx.lineTo(a + step * 0.5, y); ctx.lineTo(a + step, y); ctx.lineTo(a + step * 0.5, y + hgt); ctx.closePath();
  }
  ctx.fill();
}
const OVERHEADS = [
  { c: K.sign, big: 'TAFT AVE', small: 'YUKO PO!' },
  { c: K.signBlue, big: 'LRT STATION', small: 'MIND YOUR HEAD' },
  null, // scaffolding
  { c: K.tarp, big: 'CONGRATS PASSERS!', small: 'FROM: KAGAWAD' },
];
function drawOverhead(ctx, o) {
  const h = hazeOf(o.z), z0 = o.z, z1 = o.z + o.len, w = 0.97;
  const v = OVERHEADS[o.variant % 4];
  ctx.save();
  if (o.cleared) ctx.globalAlpha = 0.4;
  fillY(ctx, o.x - 0.95, o.x + 0.95, z0 - 0.2, z1 + 0.7, 0.01, 'rgba(12,12,20,0.26)');
  const leg = v ? K.steel : K.steelDark;
  box(ctx, o.x - w, o.x - w + 0.11, 0, 3.3, z1 - 0.1, z1, leg, h);
  box(ctx, o.x + w - 0.11, o.x + w, 0, 3.3, z1 - 0.1, z1, leg, h);
  if (sideOf(o.x - w, o.x + w)) box(ctx, o.x - w, o.x + w, 1.1, 3.3, z0 + 0.02, z1, v ? K.steelDark : K.woodDark, h);
  else fillY(ctx, o.x - w, o.x + w, z0, z1, 3.3, shade(v ? K.steel : K.wood, TOP, h));
  const s = enter(ctx, o.x, 0, z0);
  if (s) {
    for (let k = -1; k <= 1; k += 2) { // legs with hazard sleeves and feet
      const lx = k < 0 ? -w : w - 0.12;
      rect(ctx, lx, -3.36, 0.12, 3.36, shade(leg, FRONT, h));
      rect(ctx, lx, -0.95, 0.12, 0.22, shade(K.hazard, FRONT, h));
      rect(ctx, lx, -0.5, 0.12, 0.22, shade(K.hazard, FRONT, h));
      round(ctx, lx - 0.06, -0.1, 0.24, 0.1, 0.02, shade(K.steelDark, FRONT, h));
    }
    if (v) {
      const light = v.c === K.tarp;
      round(ctx, -w, -3.3, w * 2, 1.95, 0.08, shade(light ? K.red : K.white, FRONT, h));
      round(ctx, -w + 0.06, -3.24, w * 2 - 0.12, 1.8, 0.06, shade(v.c, FRONT, h));
      label(ctx, v.big, 0, -2.86, 0.46, 1.68, shade(light ? K.maroon : K.white, FRONT, h), s);
      if (light) { // smiling graduates on the tarp
        for (let i = 0; i < 3; i++) {
          const gx = -0.52 + i * 0.52;
          round(ctx, gx - 0.17, -2.2, 0.34, 0.26, 0.08, shade(K.signBlue, FRONT, h));
          disc(ctx, gx, -2.32, 0.13, shade(SKINS[i & 1], FRONT, h));
          rect(ctx, gx - 0.18, -2.49, 0.36, 0.06, shade(K.black, FRONT, h));
        }
      } else { // down arrows: go low
        ctx.fillStyle = shade(K.hazard, FRONT, h);
        for (let i = -1; i <= 1; i++) {
          const ax = i * 0.5;
          ctx.beginPath(); ctx.moveTo(ax - 0.07, -2.55); ctx.lineTo(ax + 0.07, -2.55); ctx.lineTo(ax + 0.07, -2.3);
          ctx.lineTo(ax + 0.18, -2.3); ctx.lineTo(ax, -2.05); ctx.lineTo(ax - 0.18, -2.3); ctx.lineTo(ax - 0.07, -2.3); ctx.closePath(); ctx.fill();
        }
      }
      label(ctx, v.small, 0, -1.76, 0.3, 1.6, shade(light ? K.red : K.hazard, FRONT, h), s);
    } else { // scaffolding with planks, braces and a resting worker
      ctx.strokeStyle = shade(K.steel, FRONT, h); ctx.lineWidth = 0.07;
      ctx.beginPath(); ctx.moveTo(-w + 0.1, -1.5); ctx.lineTo(w - 0.1, -3.2); ctx.moveTo(w - 0.1, -1.5); ctx.lineTo(-w + 0.1, -3.2);
      ctx.moveTo(-w, -3.25); ctx.lineTo(w, -3.25); ctx.moveTo(-w, -2.4); ctx.lineTo(w, -2.4); ctx.stroke();
      rect(ctx, -w - 0.04, -1.66, w * 2 + 0.08, 0.1, shade(K.wood, TOP, h));
      rect(ctx, -w - 0.04, -1.56, w * 2 + 0.08, 0.12, shade(K.wood, FRONT, h));
      round(ctx, -0.55, -2.22, 0.36, 0.56, 0.1, shade(K.orange, FRONT, h));
      disc(ctx, -0.37, -2.36, 0.14, shade(K.skin, FRONT, h));
      ctx.fillStyle = shade(K.yellow, FRONT, h); ctx.beginPath(); ctx.arc(-0.37, -2.39, 0.17, Math.PI, 0); ctx.closePath(); ctx.fill();
      round(ctx, 0.0, -2.12, 0.78, 0.44, 0.03, shade(K.hazard, FRONT, h));
      label(ctx, 'YUKO!', 0.39, -1.9, 0.32, 0.7, shade(K.black, FRONT, h), s);
    }
    hazardBar(ctx, -w, -1.42, w * 2, 0.34, h);
    ctx.restore();
  }
  ctx.restore();
}

// ---- cone ----
function drawCone(ctx, o) {
  const t = o.cleared ? Math.min(1, o.fall / 0.45) : 0;
  const z = o.z + 0.3 + t * 0.9;
  const x = o.x + o.side * t * 0.55, hop = Math.sin(t * Math.PI) * 0.7;
  const h = hazeOf(z);
  if (!t) shadow(ctx, o.x, 0.36, o.z, o.z + 0.62);
  if (!t) fillY(ctx, x - 0.32, x + 0.32, o.z, o.z + 0.6, 0.05, shade(K.orangeDark, TOP, h));
  const s = enter(ctx, x, hop + t * 0.16, z);
  if (!s) return;
  ctx.rotate(o.side * t * (Math.PI / 2 + Math.PI * 2 * (t < 1 ? 1 : 0)));
  if (t) round(ctx, -0.32, -0.08, 0.64, 0.08, 0.02, shade(K.orangeDark, FRONT, h));
  ctx.fillStyle = shade(K.orange, FRONT, h);
  ctx.beginPath(); ctx.moveTo(-0.23, -0.04); ctx.lineTo(-0.055, -0.78); ctx.lineTo(0.055, -0.78); ctx.lineTo(0.23, -0.04);
  ctx.quadraticCurveTo(0, 0.05, -0.23, -0.04); ctx.fill();
  ctx.fillStyle = shade(K.white, FRONT, h);
  ctx.beginPath(); ctx.moveTo(-0.178, -0.26); ctx.lineTo(-0.137, -0.43); ctx.lineTo(0.137, -0.43); ctx.lineTo(0.178, -0.26); ctx.closePath(); ctx.fill();
  if (o.variant) { ctx.beginPath(); ctx.moveTo(-0.115, -0.53); ctx.lineTo(-0.088, -0.64); ctx.lineTo(0.088, -0.64); ctx.lineTo(0.115, -0.53); ctx.closePath(); ctx.fill(); }
  ctx.fillStyle = 'rgba(80,20,0,0.22)'; // shaded side
  ctx.beginPath(); ctx.moveTo(0.05, -0.02); ctx.lineTo(0.02, -0.78); ctx.lineTo(0.055, -0.78); ctx.lineTo(0.23, -0.04); ctx.closePath(); ctx.fill();
  ctx.restore();
}

// ---- puddle ----
const BLOB = 10;
function puddleX(o, i, grow) { const a = (i / BLOB) * Math.PI * 2; return o.x + Math.cos(a) * grow * (0.62 + 0.48 * noise(o.variant + 1, i % BLOB)) * o.w * 0.56; }
function puddleZ(o, i, grow) { const a = (i / BLOB) * Math.PI * 2; return Math.max(NEAR, o.z + o.len / 2 + Math.sin(a) * grow * (0.62 + 0.48 * noise(o.variant + 1, i % BLOB)) * o.len * 0.52); }
/** Wobbly outline smoothed through edge midpoints, lying flat on the road. */
function puddlePath(ctx, o, grow) {
  let x0 = puddleX(o, 0, grow), z0 = puddleZ(o, 0, grow);
  let ax = projectX(x0, z0), ay = projectY(0.01, z0);
  ctx.beginPath();
  for (let i = 1; i <= BLOB + 1; i++) {
    const x1 = puddleX(o, i, grow), z1 = puddleZ(o, i, grow);
    const bx = projectX(x1, z1), by = projectY(0.01, z1), mx = (ax + bx) / 2, my = (ay + by) / 2;
    if (i === 1) ctx.moveTo(mx, my); else ctx.quadraticCurveTo(ax, ay, mx, my);
    ax = bx; ay = by;
  }
  ctx.closePath();
}
const reflection = { version: -9, near: null, far: null };
/** The sky upside down: horizon colour at the far edge, zenith at the near one. */
function reflectionPaint(ctx, h) {
  if (reflection.version !== lit.version) {
    reflection.version = lit.version;
    for (let k = 0; k < 2; k++) {
      const g = ctx.createLinearGradient(0, 0, 0, 1);
      if (!g || !g.addColorStop) return shade(K.water, FRONT, h);
      const t = k ? 0.5 : 0, w = lit.haze, u = lit.top;
      for (let i = 0; i < 4; i++) {
        const m = [0.85, 0.5, 0.2, 0][i], cool = 6;
        const r = (w[0] * m + u[0] * (1 - m)) * 0.86 + cool, gr = (w[1] * m + u[1] * (1 - m)) * 0.88 + 14, bl = (w[2] * m + u[2] * (1 - m)) * 0.88 + 24;
        g.addColorStop([0, 0.35, 0.7, 1][i], `rgb(${(r * (1 - t) + w[0] * t) | 0},${(gr * (1 - t) + w[1] * t) | 0},${(bl * (1 - t) + w[2] * t) | 0})`);
      }
      if (k) reflection.far = g; else reflection.near = g;
    }
  }
  return h > 6 ? reflection.far : reflection.near;
}
function drawPuddle(ctx, o) {
  if (o.z + o.len <= NEAR) return;
  const h = hazeOf(o.z);
  puddlePath(ctx, o, 1.24); ctx.fillStyle = 'rgba(14,16,24,0.3)'; ctx.fill(); // damp asphalt
  puddlePath(ctx, o, 1.08);
  const fillFar = projectY(0, Math.max(NEAR, o.z + o.len)), fillNear = projectY(0, Math.max(NEAR, o.z));
  ctx.save();
  ctx.translate(0, fillFar); ctx.scale(1, Math.max(1, fillNear - fillFar));
  ctx.fillStyle = reflectionPaint(ctx, h); ctx.fill();
  ctx.restore();
  const zc = o.z + o.len / 2, s = scaleAt(Math.max(zc, NEAR));
  if (zc < NEAR || s < 8) return;
  const cx = projectX(o.x, zc), cy = projectY(0.01, zc), flat = 0.32;
  ctx.save();
  ctx.translate(cx, cy); ctx.scale(s, s * flat);
  ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.lineWidth = 0.05;
  for (let i = 0; i < 2; i++) { // rain rings
    const p = (state.time * 0.7 + i * 0.5 + o.seed * 0.13) % 1;
    ctx.globalAlpha = (1 - p) * 0.8;
    ctx.beginPath(); ctx.arc(i ? 0.24 : -0.26, i ? 0.35 : -0.3, 0.06 + p * 0.3, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.globalAlpha = 0.55; // glint
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.ellipse(-0.22, 0.42, 0.2, 0.07, 0, 0, 7); ctx.moveTo(0.23, 0.62); ctx.ellipse(0.12, 0.62, 0.11, 0.05, 0, 0, 7); ctx.moveTo(0.36, -0.75); ctx.ellipse(0.2, -0.75, 0.16, 0.05, 0, 0, 7); ctx.fill();
  ctx.restore();
  if (o.cleared && o.fall < 0.5) { // splash
    const t = o.fall / 0.5;
    ctx.save(); ctx.globalAlpha = 1 - t; ctx.fillStyle = '#dff1fb';
    for (let i = 0; i < 9; i++) {
      const a = (i / 8) * Math.PI, v = 0.7 + 0.5 * noise(i, o.seed);
      ctx.beginPath(); ctx.arc(cx + Math.cos(a) * s * 1.1 * t * v, cy - (Math.sin(a) * 1.5 * v * t - 1.4 * t * t) * s, s * 0.07 * (1.3 - t), 0, 7); ctx.fill();
    }
    ctx.restore();
  }
}

// ---- LRT footing that juts into the left lane ----
const NOTICES = [['BAWAL', 'UMIHI DITO'], ['POST', 'NO BILLS'], ['BAWAL', 'MAGTAPON'], ['TUBERO', '0917 TUBO']];
const TARPS = [K.sky, K.pink, K.yellow, K.green];
function drawPillar(ctx, o) {
  const h = hazeOf(o.z), x = o.x, z0 = o.z, z1 = o.z + o.len;
  ctx.save();
  if (o.cleared) ctx.globalAlpha = 0.45;
  shadow(ctx, x, 0.85, z0, z1);
  box(ctx, x - 0.5, x + 0.5, 1.9, 8.4, z0 + 0.2, z1 - 0.2, K.concrete, h);
  // cap that meets the deck
  if (z0 > NEAR) {
    const s = enter(ctx, x, 0, z0 + 0.15);
    ctx.fillStyle = shade(K.concreteLight, FRONT, h);
    ctx.beginPath(); ctx.moveTo(-0.5, -7.6); ctx.lineTo(-1.3, -9.05); ctx.lineTo(0.75, -9.05); ctx.lineTo(0.5, -7.6); ctx.closePath(); ctx.fill();
    if (s > 8) {
      rect(ctx, -0.5, -4.6, 1, 0.05, shade(K.concreteDark, FRONT, h)); rect(ctx, -0.5, -6.6, 1, 0.05, shade(K.concreteDark, FRONT, h));
      rect(ctx, 0.2, -7.6, 0.14, 3.6, shade(K.concreteDark, TOP, h)); // rain stain
      rect(ctx, -0.42, -3.9, 0.84, 1.3, shade(TARPS[o.variant % 4], FRONT, h)); // tarp
      rect(ctx, -0.37, -3.85, 0.74, 1.2, shade(K.white, FRONT, h));
      disc(ctx, 0, -3.42, 0.2, shade(K.skin, FRONT, h));
      round(ctx, -0.24, -3.2, 0.48, 0.24, 0.08, shade(K.signBlue, FRONT, h));
      label(ctx, 'KAGAWAD', 0, -2.8, 0.17, 0.66, shade(K.red, FRONT, h), s);
    }
    ctx.restore();
  }
  // wide footing with hazard paint
  box(ctx, x - 0.7, x + 0.7, 0, 1.95, z0, z1, K.concreteLight, h);
  const side = sideOf(x - 0.7, x + 0.7);
  if (side) {
    const sx = side < 0 ? x - 0.7 : x + 0.7;
    fillX(ctx, sx, z0, z1, 0.15, 0.7, shade(K.hazard, SIDE, h));
    fillX(ctx, sx, z0 + 0.2, z0 + 0.5, 0.15, 0.7, shade(K.black, SIDE, h));
    fillX(ctx, sx, z0 + 0.85, z0 + 1.15, 0.15, 0.7, shade(K.black, SIDE, h));
  }
  const s = enter(ctx, x, 0, z0);
  if (s) {
    hazardBar(ctx, -0.7, -0.72, 1.4, 0.57, h);
    round(ctx, -0.52, -1.72, 1.04, 0.82, 0.04, shade(K.white, FRONT, h));
    const n = NOTICES[o.variant % 4];
    label(ctx, n[0], 0, -1.5, 0.32, 0.92, shade(K.red, FRONT, h), s);
    label(ctx, n[1], 0, -1.14, 0.27, 0.92, shade(K.black, FRONT, h), s);
    ctx.restore();
  }
  ctx.restore();
}

function lightThen(draw) { return (ctx, o) => { syncLight(); draw(ctx, o); }; }
const ART = {
  jeepney: lightThen(drawJeepney), bus: lightThen(drawBus), tricycle: lightThen(drawTricycle),
  pillar: lightThen(drawPillar), barrier: lightThen(drawBarrier), overhead: lightThen(drawOverhead),
  cone: lightThen(drawCone), puddle: lightThen(drawPuddle),
};
