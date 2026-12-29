// Taft Rush: peso coins, power-ups, combo and power timers.
import { COLORS, LANE_WIDTH, OBSTACLES, PLAYER, POWERUPS, SCORE, VIEW } from './config.js';
import { Mode, emit, on, state } from './state.js';
import { projectX, projectY, scaleAt } from './projection.js';

// ---- tuning ----
const COIN_POOL = 180;
const COIN_R = 0.36;            // visual radius, units
const RUN_Y = 0.78;             // coin centre for a running player
const ROLL_Y = 0.42;            // coin centre under an overhead bar
const POWER_Y = 1.0;
const POWER_R = 0.62;
const STEP_TIME = 0.125;        // seconds of travel between coins
const MIN_STEP = 1.6;
const MAX_PER_PATTERN = 22;
const AIR_TIME = (2 * PLAYER.jumpVelocity) / PLAYER.gravity;
const ARC_COINS = 5;
const PICK_X = 0.88;            // generous, but never reaches the next lane's centre
const PICK_Y = 0.5;
const PICK_Z = 0.55;
const CHAIN_WINDOW = 0.9;       // seconds between coins that keeps the pitch climbing
const MAGNET_TIME = 0.22;       // longest flight of an attracted coin
const POWER_TYPES = ['board', 'magnet', 'double'];
const POWER_MIN = 18, POWER_SPREAD = 9; // the wait for the next pattern adds the rest
const RELEASE_Z = -5;
const NEAR_TEXTS = ['CLOSE CALL!', 'SINGIT!', 'MUNTIK NA!', 'SABIT!', 'KAPIT!', 'PARA PO!'];

// ---- module state ----
const freeCoins = [];
const powerItem = makeItem('board');
let coinsMade = 0;
let ready = false;
let animTime = 0;       // own clock, so nothing spins while paused
let chain = 0;
let chainTimer = 0;
let textIndex = 0;
let powerWait = 0;      // seconds until a power-up may be placed
let lastPower = '';
let earlierPower = '';
let skipped = false;    // the previous pattern had no coins
let tailZ = 0;          // where the last laid trail ends
let prevX = 0, prevY = 0;

function makeItem(kind) {
  return {
    kind, lane: 0, x: 0, y: 0, z: 0, len: 0.12, taken: false,
    draw: kind === 'coin' ? drawCoin : drawPower,
    phase: 0, pull: -1, pullTime: 0, sx: 0, sy: 0, sz: 0, live: false,
  };
}

function takeCoin() {
  if (freeCoins.length) return freeCoins.pop();
  if (coinsMade >= COIN_POOL) return null;
  coinsMade++;
  return makeItem('coin');
}

function release(item) {
  item.live = false;
  if (item.kind === 'coin') freeCoins.push(item);
}

function place(item, x, y, z) {
  item.x = x; item.y = y; item.z = z;
  item.lane = Math.max(-1, Math.min(1, Math.round(x / LANE_WIDTH)));
  item.taken = false;
  item.pull = -1;
  item.live = true;
  item.phase = z * 0.22;
  state.items.push(item);
}

function refreshMultiplier() {
  state.multiplier = Math.min(SCORE.comboMax, 1 + Math.floor(state.combo / SCORE.comboStep))
    * (state.power.double > 0 ? 2 : 1);
}

function rollPowerWait() { powerWait = POWER_MIN + Math.random() * POWER_SPREAD; }

// ---- public API ----
export function initItems() {
  if (!ready) {
    ready = true;
    on('pattern:spawned', onPattern);
    on('mode', (e) => { if (e && e.mode === Mode.MENU) resetItems(); });
  }
  resetItems();
}

export function resetItems() {
  for (let i = 0; i < state.items.length; i++) release(state.items[i]);
  state.items.length = 0;
  chain = 0; chainTimer = 0; textIndex = 0;
  lastPower = earlierPower = '';
  skipped = false;
  tailZ = 0;
  prevX = state.player.x || 0;
  prevY = state.player.y || 0;
  rollPowerWait();
}

export function collect(list) {
  const items = state.items;
  for (let i = 0; i < items.length; i++) {
    if (items[i].z <= VIEW.spawnZ) list.push(items[i]);
  }
}

export function activatePower(type) {
  const def = POWERUPS[type];
  if (!def) return;
  state.power[type] = def.duration;
  refreshMultiplier();
  emit('power:start', { type });
}

export function registerNearMiss(obstacle) {
  state.combo++;
  state.comboTimer = SCORE.comboTimeout;
  refreshMultiplier();
  const points = SCORE.nearMiss * state.multiplier;
  state.score += points;
  const text = NEAR_TEXTS[textIndex];
  textIndex = (textIndex + 1) % NEAR_TEXTS.length;
  emit('nearmiss', { combo: state.combo, points, text, x: obstacle ? obstacle.x : state.player.x });
}

export function updateItems(dt) {
  if (state.mode !== Mode.PLAYING) return;
  animTime += dt;
  tickTimers(dt);

  const items = state.items;
  const p = state.player;
  const move = state.speed * dt;
  tailZ -= move;
  const loX = Math.min(p.x, prevX) - PICK_X, hiX = Math.max(p.x, prevX) + PICK_X;
  const tall = p.rolling > 0 ? PLAYER.rollHeight : PLAYER.hitHeight;
  const loY = Math.min(p.y, prevY) - PICK_Y, hiY = Math.max(p.y, prevY) + tall + PICK_Y;
  const magnet = state.power.magnet > 0;
  const reach = POWERUPS.magnet.radius;

  let keep = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const before = it.z;
    let caught = false;

    if (it.pull >= 0) {
      // Attracted: flies in player space, so street speed can never outrun it.
      it.pull += dt / it.pullTime;
      const k = it.pull < 1 ? it.pull : 1;
      const e = k * k;
      it.x = it.sx + (p.x - it.sx) * e;
      it.y = it.sy + (p.y + tall * 0.5 - it.sy) * e;
      it.z = it.sz * (1 - k);
      caught = k >= 1;
    } else {
      it.z -= move;
      if (it.z <= PICK_Z && before >= -PICK_Z) {
        const extra = it.kind === 'coin' ? 0 : 0.1;
        caught = it.x > loX - extra && it.x < hiX + extra
          && it.y > loY - extra && it.y < hiY + extra;
      }
      if (!caught && magnet && it.kind === 'coin' && it.z > -1) {
        const dx = it.x - p.x;
        if (dx * dx + it.z * it.z < reach * reach) {
          it.pull = 0;
          it.sx = it.x; it.sy = it.y; it.sz = it.z;
          it.pullTime = Math.max(0.09, Math.min(MAGNET_TIME, it.z / (state.speed * 1.1 + 1)));
        }
      }
      if (!caught && it.pull < 0 && it.z > 0 && isBlocked(it)) {
        if (it.kind !== 'coin') { // swallowed by traffic: that offer never counted, try again soon
          powerWait = 1;
          lastPower = earlierPower;
        }
        release(it);
        continue;
      }
    }

    if (caught) {
      it.taken = true;
      const kind = it.kind;
      release(it);
      if (kind === 'coin') gainCoin(it); else activatePower(kind);
    } else if (it.z < RELEASE_Z) {
      release(it);
    } else {
      items[keep++] = it;
    }
  }
  items.length = keep;
  prevX = p.x; prevY = p.y;
}

function gainCoin(it) {
  chain = chainTimer > 0 ? chain + 1 : 1;
  chainTimer = CHAIN_WINDOW;
  state.coins++;
  state.score += SCORE.coin * state.multiplier;
  emit('coin', { x: it.x, y: it.y, chain });
}

function tickTimers(dt) {
  if (chainTimer > 0) chainTimer -= dt;
  if (powerWait > 0) powerWait -= dt;

  if (state.comboTimer > 0) {
    state.comboTimer -= dt;
    if (state.comboTimer <= 0) { state.comboTimer = 0; state.combo = 0; }
  }
  for (let i = 0; i < POWER_TYPES.length; i++) {
    const type = POWER_TYPES[i];
    if (state.power[type] > 0) {
      state.power[type] -= dt;
      if (state.power[type] <= 0) {
        state.power[type] = 0;
        refreshMultiplier();
        emit('power:end', { type });
      }
    }
  }
  refreshMultiplier();
}

// ---- keeping items out of traffic ----

/** Top of an obstacle for item purposes: never tempt the player into a cone or puddle. */
function topOf(def) { return def.hit === 'stumble' ? Math.max(def.y1, 0.9) : def.y1; }

/** True if traffic covers the item now, or will when the item reaches the player. */
function isBlocked(it) {
  const list = state.obstacles;
  const r = it.kind === 'coin' ? COIN_R : POWER_R;
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o.cleared) continue;
    const def = OBSTACLES[o.type];
    if (!def) continue;
    const dx = it.x - o.x;
    const wide = def.w / 2 + r;
    if (dx >= wide || dx <= -wide) continue;
    if (it.y - r >= topOf(def) || it.y + r <= def.y0) continue;
    const near = o.z - it.z;
    if (near < r && near + o.len > -r) return true;
    if (o.vz) {
      const then = near + o.vz * (it.z / Math.max(state.speed, 1));
      if (then < r && then + o.len > -r) return true;
    }
  }
  return false;
}

/** Same test against the rows of a pattern that is being laid out. */
function blockedByRows(rows, x, y, z, r) {
  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i].cells;
    for (let c = 0; c < 3; c++) {
      const def = cells[c] && OBSTACLES[cells[c]];
      if (!def) continue;
      if (Math.abs(x - (c - 1) * LANE_WIDTH) >= def.w / 2 + r) continue;
      if (y - r >= topOf(def) || y + r <= def.y0) continue;
      if (z > rows[i].z - r && z < rows[i].z + def.len + r) return true;
    }
  }
  return false;
}

// ---- laying coins along a pattern's path ----
// Scratch columns, one entry per path node, reused for every pattern.
const nZ = [], nLane = [], nMove = [], nLen = [], nMid = [], nKeep = [], tFrom = [], tTo = [];
let nodes = 0;
let laySpeed = 14;

function onPattern(e) {
  if (!e || !e.path || !e.path.length || !e.rows) return;
  readPath(e.path, e.rows);
  const power = powerWait <= 0 && !powerItem.live && placePower(e.rows);
  if (!skipped && Math.random() < 0.24) { skipped = true; return; }
  skipped = false;
  layCoins(e.rows, power);
}

function readPath(path, rows) {
  nodes = path.length;
  laySpeed = Math.max(state.speed, 8);
  const half = AIR_TIME * laySpeed / 2;
  for (let i = 0; i < nodes; i++) {
    const n = path[i];
    let len = 0;
    const cells = rows[i] ? rows[i].cells : null;
    if (cells) for (let c = 0; c < 3; c++) if (cells[c]) len = Math.max(len, OBSTACLES[cells[c]].len);
    nZ[i] = n.z; nLane[i] = n.lane; nMove[i] = n.move; nLen[i] = len;
    const own = cells && cells[n.lane + 1] ? OBSTACLES[cells[n.lane + 1]].len : 0;
    nMid[i] = n.z + own / 2;
  }
  // Two hops closer together than one air time: take the first early, the second late.
  for (let i = 1; i < nodes; i++) {
    if (nMove[i] !== 'jump' || nMove[i - 1] !== 'jump') continue;
    const lack = 2 * half - (nMid[i] - nMid[i - 1]);
    if (lack > 0) {
      const shift = Math.min(lack / 2, 0.13 * laySpeed);
      nMid[i - 1] -= shift; nMid[i] += shift;
    }
  }
  // Lane changes happen in the clear stretch between rows, outside hops when there is room.
  for (let i = 0; i + 1 < nodes; i++) {
    let a = nZ[i] + nLen[i] + 0.6, b = nZ[i + 1] - 0.6;
    if (b < a) a = b = (a + b) / 2;
    const want = Math.max(2.4, laySpeed * PLAYER.laneTime * 1.4) * Math.abs(nLane[i + 1] - nLane[i]);
    if (nMove[i] === 'jump') { const s = nMid[i] + half; if (s > a && b - s >= want) a = s; }
    if (nMove[i + 1] === 'jump') { const s = nMid[i + 1] - half; if (s < b && s - a >= want) b = s; }
    const len = Math.min(want, b - a);
    tFrom[i] = a + (b - a - len) / 2;
    tTo[i] = tFrom[i] + len;
  }
}

function pathX(z) {
  let lane = nLane[0];
  for (let i = 0; i + 1 < nodes; i++) {
    if (z >= tTo[i]) { lane = nLane[i + 1]; continue; }
    if (z > tFrom[i]) {
      const k = (z - tFrom[i]) / (tTo[i] - tFrom[i]);
      lane = nLane[i] + (nLane[i + 1] - nLane[i]) * k * k * (3 - 2 * k);
    }
    break;
  }
  return lane * LANE_WIDTH;
}

function pathNode(z) {
  let i = 0;
  while (i + 1 < nodes && z > (nZ[i] + nLen[i] + nZ[i + 1]) / 2) i++;
  return i;
}

function isLow(z) {
  const m = 0.22 * laySpeed;
  for (let i = 0; i < nodes; i++) {
    if (nMove[i] === 'roll' && z > nZ[i] - m && z < nMid[i] * 2 - nZ[i] + m) return true;
  }
  return false;
}

function dropCoin(rows, x, y, z, avoidPower) {
  if (avoidPower && Math.abs(z - powerItem.z) < 1.9) return 0;
  if (blockedByRows(rows, x, y, z, COIN_R)) return 0;
  const c = takeCoin();
  if (!c) return 0;
  place(c, x, y, z);
  return 1;
}

function layCoins(rows, avoidPower) {
  const step = Math.max(MIN_STEP, laySpeed * STEP_TIME);
  const half = AIR_TIME * laySpeed / 2;
  let any = false;
  for (let i = 0; i < nodes; i++) {
    nKeep[i] = Math.random() < (nMove[i] === 'run' ? 0.6 : 0.88);
    any = any || nKeep[i];
  }
  if (!any) nKeep[Math.floor(Math.random() * nodes)] = true;

  const last = nodes - 1;
  const end = nZ[last] + nLen[last] + 0.3 * laySpeed;
  let z = Math.max(nZ[0] - 0.45 * laySpeed, tailZ + step * 1.5);
  let count = 0;
  let hop = 0; // next jump node to consider
  while (z < end && count < MAX_PER_PATTERN) {
    while (hop < nodes && (nMove[hop] !== 'jump' || nMid[hop] + half <= z)) hop++;
    const start = hop < nodes ? nMid[hop] - half : Infinity;
    if (z > start - step * 0.6) {
      if (nKeep[hop]) {
        for (let i = 0; i < ARC_COINS; i++) {
          const t = AIR_TIME * (0.1 + 0.8 * i / (ARC_COINS - 1));
          const cz = start + t * laySpeed;
          if (cz < z - step * 0.6) continue;
          const y = RUN_Y + PLAYER.jumpVelocity * t - PLAYER.gravity * t * t / 2;
          count += dropCoin(rows, pathX(cz), y, cz, avoidPower);
        }
      }
      z = start + 2 * half + step * 0.5;
      hop++;
      continue;
    }
    if (nKeep[pathNode(z)]) {
      count += dropCoin(rows, pathX(z), isLow(z) ? ROLL_Y : RUN_Y, z, avoidPower);
    }
    z += step;
  }
  tailZ = Math.max(tailZ, z - step);
}

function placePower(rows) {
  const first = Math.floor(Math.random() * nodes);
  for (let k = 0; k <= nodes; k++) {
    let z, x;
    if (k < nodes) {
      const i = (first + k) % nodes;
      if (nMove[i] !== 'run') continue;
      z = nZ[i] + nLen[i] / 2;
      x = nLane[i] * LANE_WIDTH;
    } else {
      z = nZ[0] - 0.55 * laySpeed; // nothing but hops and rolls: just ahead of them
      x = nLane[0] * LANE_WIDTH;
    }
    if (blockedByRows(rows, x, POWER_Y, z, POWER_R)) continue;
    powerItem.kind = pickPower();
    powerItem.x = x; powerItem.y = POWER_Y; powerItem.z = z;
    if (isBlocked(powerItem)) continue;
    earlierPower = lastPower;
    lastPower = powerItem.kind;
    place(powerItem, x, POWER_Y, z);
    rollPowerWait();
    return true;
  }
  return false;
}

function pickPower() {
  let i = Math.floor(Math.random() * POWER_TYPES.length);
  if (POWER_TYPES[i] === lastPower) i = (i + 1 + Math.floor(Math.random() * 2)) % POWER_TYPES.length;
  return POWER_TYPES[i];
}

// ---- drawing ----
const TAU = Math.PI * 2;
const SHADOW = 'rgba(16,18,28,0.28)';
const GLINT = '#fff3b8';

function shadow(ctx, it, s, r) {
  if (state.settings.lowFps || s < 12) return;
  ctx.fillStyle = SHADOW;
  ctx.beginPath();
  ctx.ellipse(projectX(it.x, it.z), projectY(0.02, it.z), r * s, r * s * 0.3, 0, 0, TAU);
  ctx.fill();
}

function drawCoin(ctx, it) {
  const s = scaleAt(it.z);
  const r = COIN_R * s;
  if (r < 0.8) return;
  const x = projectX(it.x, it.z);
  const y = projectY(it.y + Math.sin(animTime * 4 + it.phase) * 0.04, it.z);
  const turn = Math.cos(animTime * 5 + it.phase);
  const face = Math.max(0.16, Math.abs(turn));
  const line = Math.max(1, r * 0.17);

  shadow(ctx, it, s, COIN_R * 0.8);
  // bold ink outline, then the rim, then the face
  ctx.fillStyle = COLORS.ink;
  ctx.beginPath();
  ctx.ellipse(x, y, r * face + line, r + line, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = r < 4 ? COLORS.coin : COLORS.coinDark;
  ctx.beginPath();
  ctx.ellipse(x, y, r * face, r, 0, 0, TAU);
  ctx.fill();
  if (r < 4) return;
  ctx.fillStyle = COLORS.coin;
  ctx.beginPath();
  ctx.ellipse(x - r * 0.07 * turn, y - r * 0.04, r * face * 0.82, r * 0.84, 0, 0, TAU);
  ctx.fill();
  if (face < 0.4 || r < 6) {
    ctx.strokeStyle = GLINT;
    ctx.lineWidth = Math.max(1, r * 0.1);
    ctx.beginPath();
    ctx.moveTo(x, y - r * 0.5);
    ctx.lineTo(x, y + r * 0.4);
    ctx.stroke();
    return;
  }
  // peso mark, drawn as strokes so it never depends on a font
  const w = r * face;
  ctx.strokeStyle = COLORS.ink;
  ctx.lineWidth = Math.max(1, r * 0.11);
  ctx.beginPath();
  ctx.moveTo(x - w * 0.24, y + r * 0.52);
  ctx.lineTo(x - w * 0.24, y - r * 0.48);
  ctx.lineTo(x, y - r * 0.48);
  ctx.ellipse(x, y - r * 0.2, w * 0.32, r * 0.28, 0, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x - w * 0.24, y + r * 0.08);
  ctx.moveTo(x - w * 0.46, y - r * 0.3);
  ctx.lineTo(x + w * 0.48, y - r * 0.3);
  ctx.moveTo(x - w * 0.46, y - r * 0.09);
  ctx.lineTo(x + w * 0.48, y - r * 0.09);
  ctx.stroke();
}

const GLOW = { board: 'rgba(255,95,162,0.32)', magnet: 'rgba(122,200,255,0.34)', double: 'rgba(120,240,150,0.32)' };
const DISC = { board: '#ffe3f0', magnet: '#e2f3ff', double: '#e3ffe6' };
const RING = { board: COLORS.mmdaPink, magnet: COLORS.mmdaBlue, double: COLORS.jeepGreen };

function drawPower(ctx, it) {
  const s = scaleAt(it.z);
  const bob = Math.sin(animTime * 3.2) * 0.1;
  const pulse = 1 + Math.sin(animTime * 6) * 0.07;
  shadow(ctx, it, s, 0.6);
  ctx.save();
  ctx.translate(projectX(it.x, it.z), projectY(it.y + bob, it.z));
  ctx.scale(s / 100, s / 100); // 100 drawing units = 1 world unit
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.fillStyle = GLOW[it.kind];
  ctx.beginPath(); ctx.arc(0, 0, 92 * pulse, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.arc(0, 0, 76 * pulse, 0, TAU); ctx.fill();
  ctx.fillStyle = DISC[it.kind];
  ctx.strokeStyle = COLORS.ink;
  ctx.lineWidth = 15;
  ctx.beginPath(); ctx.arc(0, 0, 60, 0, TAU); ctx.stroke(); ctx.fill();
  ctx.strokeStyle = RING[it.kind];
  ctx.lineWidth = 7;
  ctx.beginPath(); ctx.arc(0, 0, 56, 0, TAU); ctx.stroke();
  ctx.rotate(Math.sin(animTime * 2.4) * 0.14);
  if (it.kind === 'board') drawBoard(ctx);
  else if (it.kind === 'magnet') drawMagnet(ctx);
  else drawTicket(ctx);
  ctx.restore();
}

function drawBoard(ctx) {
  ctx.rotate(-0.38);
  ctx.beginPath(); // deck with kicked-up nose and tail
  ctx.moveTo(-54, -17); ctx.quadraticCurveTo(-42, 1, -28, 1);
  ctx.lineTo(28, 1); ctx.quadraticCurveTo(42, 1, 54, -17);
  ctx.strokeStyle = COLORS.ink; ctx.lineWidth = 23; ctx.stroke();
  ctx.strokeStyle = COLORS.jeepRed; ctx.lineWidth = 12; ctx.stroke();
  ctx.fillStyle = COLORS.jeepYellow;
  ctx.strokeStyle = COLORS.ink; ctx.lineWidth = 7;
  ctx.beginPath(); ctx.arc(-25, 21, 10, 0, TAU); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.arc(25, 21, 10, 0, TAU); ctx.fill(); ctx.stroke();
}

function magnetPath(ctx) {
  ctx.beginPath();
  ctx.moveTo(-22, -30); ctx.lineTo(-22, 4);
  ctx.arc(0, 4, 22, Math.PI, 0, true);
  ctx.lineTo(22, -30);
}
function drawMagnet(ctx) {
  ctx.lineCap = 'butt';
  ctx.strokeStyle = COLORS.ink; ctx.lineWidth = 31;
  magnetPath(ctx); ctx.stroke();
  ctx.fillStyle = COLORS.ink;
  ctx.fillRect(-37.5, -37, 31, 9); ctx.fillRect(6.5, -37, 31, 9);
  ctx.strokeStyle = COLORS.jeepRed; ctx.lineWidth = 18;
  magnetPath(ctx); ctx.stroke();
  ctx.fillStyle = COLORS.lrtWhite;
  ctx.fillRect(-31, -31, 18, 14); ctx.fillRect(13, -31, 18, 14);
}

function drawTicket(ctx) {
  ctx.beginPath(); // fare ticket with punched ends
  ctx.moveTo(-46, -27); ctx.lineTo(46, -27); ctx.lineTo(46, -9);
  ctx.arc(46, 0, 9, -Math.PI / 2, Math.PI / 2, true);
  ctx.lineTo(46, 27); ctx.lineTo(-46, 27); ctx.lineTo(-46, 9);
  ctx.arc(-46, 0, 9, Math.PI / 2, -Math.PI / 2, true);
  ctx.closePath();
  ctx.strokeStyle = COLORS.ink; ctx.lineWidth = 13; ctx.stroke();
  ctx.fillStyle = COLORS.jeepYellow; ctx.fill();
  // "x2" in strokes
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.moveTo(-26, -5); ctx.lineTo(-8, 15);
  ctx.moveTo(-8, -5); ctx.lineTo(-26, 15);
  ctx.moveTo(6, -8); ctx.quadraticCurveTo(8, -18, 17, -18);
  ctx.quadraticCurveTo(28, -17, 26, -7);
  ctx.quadraticCurveTo(24, 1, 6, 16);
  ctx.lineTo(28, 16);
  ctx.stroke();
}
