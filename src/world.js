// Taft Rush: everything that is Taft Avenue but not an obstacle.
// Sky, skyline, road, LRT-1 viaduct, opposite traffic and the right sidewalk.
//
// Draw order needs no engine sorting. The camera always stays inside the
// carriageway (|x| < 3.2), so nothing outside it can hide something inside it.
// All scenery is therefore painted in drawBackground, outermost layer first.
import { CAMERA, COLORS, SKY, VIEW } from './config.js';
import { on, state } from './state.js';
import { projectX, projectY, scaleAt, view } from './projection.js';

const LIGHT_FLOOR = 0.12; // scenery goes properly dark at night
const HAZE_MAX = 0.86;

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

const FAR = 165;       // metres of visible street
const DECK = { x0: -8.2, x1: -1.6, y0: 9, y1: 9.6, rail: 10.2 };

const K = {
  concrete: ink(COLORS.concrete), concreteDark: ink(COLORS.concreteDark), concreteLight: ink(COLORS.concreteLight),
  white: ink('#f5f1e6'), cream: ink('#efe0bd'), black: ink('#1a1b20'), ink: ink('#2a2c33'),
  line: ink(COLORS.laneLine), patch: ink('#3e4048'), patchNew: ink('#33353c'), iron: ink('#2b2c31'), ironHi: ink('#6b6d73'),
  curbA: ink('#f2c230'), curbB: ink('#2c2d33'), walkLine: ink('#9c8d75'),
  yellow: ink(COLORS.lrtYellow), train: ink(COLORS.lrtWhite), green: ink(COLORS.lrtGreen), red: ink('#cf2f2f'),
  blue: ink('#2559b8'), teal: ink('#1d8c8c'), orange: ink('#f0782a'), pink: ink(COLORS.mmdaPink), purple: ink('#6d459e'), sky: ink('#79bfe6'),
  glass: ink('#4d6b80'), glassDark: ink('#33475a'), lamp: ink('#ffe3a0'), lampCool: ink('#dfeeff'), neon: ink('#ff6fae'),
  steel: ink('#8b9198'), steelDark: ink('#565b63'), rust: ink('#9a5a3a'), wood: ink('#8f5f38'), woodDark: ink('#5e3d23'),
  leaf: ink('#3f8a43'), leafDark: ink('#2b6a35'), leafLight: ink('#6fb355'), trunk: ink('#6b4b35'),
  skinA: ink('#b97a50'), skinB: ink('#8f5a38'), hair: ink('#1d1716'), denim: ink('#34486e'), khaki: ink('#a48a5e'),
  tail: ink('#ff4238'), rubber: ink('#22232a'), amber: ink('#ffb03a'), tin: ink('#a9b3b5'), stain: ink('#7a705f'),
};
const WALLS = [
  ink('#e3c9a0'), ink('#d9a487'), ink('#c9d3c0'), ink('#a9c3cf'), ink('#e6d9c2'), ink('#d8b66a'), ink('#c98f7a'), ink('#b9b3c9'),
];
const CLOTH = [K.red, K.sky, K.white, K.yellow, K.pink, K.teal, K.orange, K.blue];
const SKINS = [K.skinA, K.skinB];
const SIGNS = [
  { a: 'PHOTOCOPY', b: '\u20B11.00', bg: K.yellow, fg: K.black }, { a: 'LUGAWAN', b: '24 ORAS', bg: K.red, fg: K.white },
  { a: 'BEDSPACE', b: 'FOR RENT', bg: K.white, fg: K.red }, { a: 'LOAD NA', b: 'DITO', bg: K.blue, fg: K.yellow },
  { a: 'TAPSILOG', b: '\u20B165 UNLI RICE', bg: K.orange, fg: K.white }, { a: 'PISO', b: 'WIFI', bg: K.green, fg: K.white },
  { a: 'BARBERO', b: 'GUPIT POGI', bg: K.white, fg: K.blue }, { a: 'REVIEW', b: 'CENTER', bg: K.purple, fg: K.white },
  { a: 'LAUNDRY', b: '\u20B135 / KILO', bg: K.teal, fg: K.white }, { a: 'THESIS', b: 'BOOKBIND RUSH', bg: K.red, fg: K.yellow },
  { a: 'MILK TEA', b: 'BUY 1 TAKE 1', bg: K.pink, fg: K.white }, { a: 'PAWNSHOP', b: 'SANGLA DITO', bg: K.yellow, fg: K.red },
  { a: 'DENTAL', b: 'CLINIC 2/F', bg: K.sky, fg: K.blue }, { a: 'KARAOKE', b: '\u20B15 / SONG', bg: K.purple, fg: K.yellow },
];

// ---------------------------------------------------------------------------
// Pools. Each strip is a ring ordered near to far; index = next to recycle.
// ---------------------------------------------------------------------------
function ring(n, make) { return { items: Array.from({ length: n }, make), head: 0 }; }
function nth(r, i) { return r.items[(r.head + i) % r.items.length]; }
const block = () => ({ z: 0, len: 10, gap: 0, kind: 0, h: 9, floors: 3, wall: K.white, seed: 0, s1: 0, s2: 0 });

const right = ring(15, block);     // buildings along the right sidewalk
const left = ring(13, block);      // buildings across the avenue
const props = ring(20, () => ({ z: 0, kind: 0, seed: 0 }));
const piers = ring(11, () => ({ z: 0, seed: 0 }));
const poles = ring(8, () => ({ z: 0, seed: 0 }));
const marks = ring(16, () => ({ z: 0, kind: 0, x: 0, w: 1, len: 1, seed: 0 }));
const traffic = ring(7, () => ({ z: 0, kind: 0, x: -7, c: K.red, seed: 0, len: 4.5 }));
const train = { on: false, z: 0, v: 0, wait: 4, cars: 4 };
const station = { on: false, z: 0, len: 46, name: 'BACLARAN' };
const PIER_GAP = 17, POLE_GAP = 23;
const CAR = 19; // metres per train car

let scroll = 0;        // metres travelled, kept here so the menu scrolls too
let serial = 1;        // seeds
let deckBag = 0;
let waitTraffic = 0;

// 0 apartment, 1 shops, 2 university, 3 sari-sari, 4 condo, 5 lot with trees
const RIGHT_ORDER = [1, 0, 3, 5, 2, 1, 4, 0, 5, 3, 1, 0, 4, 1, 5, 2, 3, 0];
function setRight(b, z) {
  b.seed = serial++;
  b.kind = RIGHT_ORDER[deckBag++ % RIGHT_ORDER.length];
  const r = noise(b.seed, 1);
  b.z = z;
  b.wall = WALLS[(noise(b.seed, 2) * WALLS.length) | 0];
  b.s1 = (b.seed * 5) % SIGNS.length; b.s2 = (b.seed * 5 + 3) % SIGNS.length;
  if (b.kind === 0) { b.floors = 3 + ((r * 2) | 0); b.len = 13 + r * 3; b.h = b.floors * 2.9 + 0.7; }
  else if (b.kind === 1) { b.floors = 2 + ((r * 2) | 0); b.len = 11 + r * 4; b.h = b.floors * 3 + 0.5; }
  else if (b.kind === 2) { b.floors = 2; b.len = 24; b.h = 8.8; }
  else if (b.kind === 3) { b.floors = 1; b.len = 6; b.h = 3.3; }
  else if (b.kind === 4) { b.floors = 7 + ((r * 3) | 0); b.len = 15; b.h = b.floors * 2.9 + 1; }
  else { b.floors = 0; b.len = 8; b.h = 0; }
  b.gap = b.kind === 2 ? 2 : 0.6;
}
function setLeft(b, z) {
  b.seed = serial++;
  const r = noise(b.seed, 3);
  b.z = z; b.floors = 2 + ((r * 4) | 0); b.len = 11 + r * 6; b.h = b.floors * 3 + 0.8; b.gap = 1;
  b.wall = WALLS[(noise(b.seed, 4) * WALLS.length) | 0]; b.s1 = (b.seed * 5) % SIGNS.length;
}
// 0 cart, 1 jeepney stop, 2 tree, 3 lamp, 4 pink fence, 5 pedestrian, 6 plants, 7 students
const PROP_ORDER = [2, 5, 0, 3, 4, 7, 1, 6, 2, 3, 5, 0, 4, 2, 7, 3, 6, 1, 5];
let propBag = 0;
function setProp(p, z) { p.seed = serial++; p.kind = PROP_ORDER[propBag++ % PROP_ORDER.length]; p.z = z; }
function setMark(m, z) {
  m.seed = serial++; m.z = z;
  const r = noise(m.seed, 5);
  m.kind = m.seed % 9 === 0 ? 3 : r < 0.42 ? 0 : r < 0.62 ? 1 : 2; // 3 crosswalk, 0 patch, 1 manhole, 2 crack
  m.x = -2.9 + noise(m.seed, 6) * 5.4; m.w = 0.7 + noise(m.seed, 7) * 1.3; m.len = 1 + noise(m.seed, 8) * 3.5;
}
const TRAFFIC_INKS = [K.red, K.white, K.steel, K.blue, K.yellow, K.black, K.teal];
const CAR_LENGTHS = [4.2, 5.2, 9, 4.8];
function setCar(c, z) {
  c.seed = serial++; c.z = z;
  c.kind = c.seed % 4; // 0 car, 1 jeepney, 2 bus, 3 van
  c.len = CAR_LENGTHS[c.kind];
  c.x = c.seed & 1 ? -6.9 : -9.6;
  c.c = TRAFFIC_INKS[(c.seed * 3) % TRAFFIC_INKS.length];
}

function layStreet() {
  let z = -4;
  for (let i = 0; i < right.items.length; i++) { const b = nth(right, i); setRight(b, z); z += b.len + b.gap; }
  z = -4;
  for (let i = 0; i < left.items.length; i++) { const b = nth(left, i); setLeft(b, z); z += b.len + b.gap; }
  z = 3;
  for (let i = 0; i < props.items.length; i++) { setProp(nth(props, i), z); z += 7 + noise(serial, 9) * 3; }
  for (let i = 0; i < piers.items.length; i++) { const p = nth(piers, i); p.z = 6 + i * PIER_GAP; p.seed = serial++; }
  for (let i = 0; i < poles.items.length; i++) { const p = nth(poles, i); p.z = 8 + i * POLE_GAP; p.seed = serial++; }
  z = 6;
  for (let i = 0; i < marks.items.length; i++) { setMark(nth(marks, i), z); z += 7 + noise(serial, 10) * 6; }
  z = 14;
  for (let i = 0; i < traffic.items.length; i++) { setCar(nth(traffic, i), z); z += 17 + noise(serial, 11) * 14; }
}

let ready = false;
export function initWorld() {
  if (!ready) {
    ready = true;
    on('station', (e) => {
      station.on = true;
      station.z = 118;
      station.name = (e && e.name) || 'TAFT';
    });
  }
  layStreet();
  resetWorld();
}

/** The street itself carries on from the menu; only the run's set pieces go. */
export function resetWorld() {
  station.on = false;
  train.on = false; train.wait = 2.5;
}

function recycle(r, limit, set, spacing) {
  for (let guard = 0; guard < r.items.length; guard++) {
    const it = r.items[r.head];
    if (it.z + (it.len || 0) > limit) return;
    const last = r.items[(r.head + r.items.length - 1) % r.items.length];
    set(it, spacing(last));
    r.head = (r.head + 1) % r.items.length;
  }
}
const afterBlock = (b) => b.z + b.len + b.gap;
const afterProp = (p) => p.z + 7 + noise(p.seed, 9) * 3;
const afterMark = (m) => m.z + (m.kind === 3 ? 9 : m.len) + 5 + noise(m.seed, 10) * 6;
const afterCar = (c) => Math.max(120, c.z + c.len + 9 + noise(c.seed, 11) * 22);
const afterPier = (p) => p.z + PIER_GAP;
const afterPole = (p) => p.z + POLE_GAP;
function reseed(p, z) { p.z = z; p.seed = serial++; }
function shift(r, d) { for (let i = 0; i < r.items.length; i++) r.items[i].z -= d; }

export function updateWorld(dt) {
  if (!(dt > 0)) return;
  const d = state.speed * dt;
  scroll += d;
  shift(right, d); shift(left, d); shift(props, d); shift(piers, d); shift(poles, d); shift(marks, d);
  shift(traffic, d + 6.5 * dt);
  recycle(right, -6, setRight, afterBlock);
  recycle(left, -6, setLeft, afterBlock);
  recycle(props, -7, setProp, afterProp);
  recycle(piers, -7, reseed, afterPier);
  recycle(poles, -24, reseed, afterPole); // wires reach back from the next pole
  recycle(marks, -10, setMark, afterMark);
  recycle(traffic, -7, setCar, afterCar);
  if (station.on) { station.z -= d; if (station.z + station.len < -7) station.on = false; }
  if (train.on) {
    train.z += (train.v - state.speed) * dt;
    const span = train.cars * CAR;
    if (train.z + span < -10 || train.z > 240) { train.on = false; train.wait = 5 + noise(serial++, 12) * 9; }
  } else if ((train.wait -= dt) <= 0) {
    train.on = true;
    const oncoming = noise(serial++, 13) < 0.5;
    train.v = oncoming ? -14 : state.speed + 17; // northbound trains overtake you, of course
    train.z = oncoming ? 220 : -train.cars * CAR - 8;
  }
}

/** Scenery paints itself in drawBackground, so nothing needs depth sorting. */
export function collect() {}

// ---------------------------------------------------------------------------
// Sky
// ---------------------------------------------------------------------------
const paint = {
  minute: -1, w: 0, h: 0, sky: '#8ac', road: '#555', walk: '#ba9', opposite: '#555', land: '#888', vignette: null,
  clouds: null, cloudMinute: -99, glow: null, sun: null, fine: { top: [0, 0, 0], haze: [0, 0, 0], light: 1 },
};
function css(r, g, b) { return `rgb(${r | 0},${g | 0},${b | 0})`; }
function canvasOf(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
function glowSprite(r, g, b, core) {
  const c = canvasOf(128, 128), q = c && c.getContext('2d');
  if (!q) return null;
  const grad = q.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, `rgba(${r},${g},${b},${core})`);
  grad.addColorStop(0.18, `rgba(${r},${g},${b},${core * 0.55})`);
  grad.addColorStop(0.5, `rgba(${r},${g},${b},${core * 0.16})`);
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
  q.fillStyle = grad; q.fillRect(0, 0, 128, 128);
  return c;
}
/** Soft cumulus: many radial puffs, lit from the sun side, tinted by the sky. */
function paintClouds(ctx) {
  if (!paint.clouds) {
    paint.clouds = [canvasOf(320, 130), canvasOf(320, 130), canvasOf(320, 130)];
    if (!paint.clouds[0]) paint.clouds = [];
  }
  const f = paint.fine, dusk = Math.min(1, (1 - f.light) * 2.4);
  const hi = [255 * (1 - dusk) + (f.haze[0] * 0.6 + 100) * dusk, 255 * (1 - dusk) + (f.haze[1] * 0.75 + 45) * dusk, 255 * (1 - dusk) + (f.haze[2] * 0.75 + 50) * dusk];
  const lo = [f.top[0] * 0.35 + f.haze[0] * 0.6, f.top[1] * 0.35 + f.haze[1] * 0.6, f.top[2] * 0.35 + f.haze[2] * 0.62];
  for (let n = 0; n < paint.clouds.length; n++) {
    const q = paint.clouds[n].getContext('2d');
    if (!q) continue;
    q.clearRect(0, 0, 320, 130);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < 26; i++) {
        const u = noise(n + 2, i * 3 + 1), arch = Math.sin(u * Math.PI);
        const lift = noise(n + 5, i * 5 + 2) * arch;
        const r = 13 + arch * 15 + (1 - lift) * 8;
        const x = 46 + u * 228, y = 96 - lift * 50 - r * 0.45 - (pass ? r * 0.3 : 0);
        const col = pass ? hi : lo, k = pass ? r * 0.86 : r;
        const g = q.createRadialGradient(x, y, 0, x, y, k);
        const a = pass ? 0.62 : 0.5;
        g.addColorStop(0, `rgba(${Math.min(255, col[0]) | 0},${Math.min(255, col[1]) | 0},${Math.min(255, col[2]) | 0},${a})`);
        g.addColorStop(0.55, `rgba(${Math.min(255, col[0]) | 0},${Math.min(255, col[1]) | 0},${Math.min(255, col[2]) | 0},${a * 0.6})`);
        g.addColorStop(1, `rgba(${Math.min(255, col[0]) | 0},${Math.min(255, col[1]) | 0},${Math.min(255, col[2]) | 0},0)`);
        q.fillStyle = g; q.beginPath(); q.arc(x, y, k, 0, 7); q.fill();
      }
    }
  }
}
/** Ground strip gradient: haze at the horizon to full colour close by. */
function groundPaint(ctx, hex, face) {
  const c = parseHex(hex);
  const g = ctx.createLinearGradient(0, view.horizonY, 0, view.h);
  if (!g || !g.addColorStop) return hex;
  const l = FACE_LIGHT[face] * (LIGHT_FLOOR + (1 - LIGHT_FLOOR) * lit.light);
  const at = [900, 120, 70, 42, 26, 15];
  const mix = [0.96, 0.84, 0.6, 0.34, 0.14, 0];
  for (let i = 0; i < at.length; i++) {
    const p = Math.min(1, (CAMERA.height * scaleAt(at[i])) / (view.h - view.horizonY));
    const t = mix[i];
    g.addColorStop(p, css(c[0] * l * lit.tint[0] * (1 - t) + lit.haze[0] * t, c[1] * l * lit.tint[1] * (1 - t) + lit.haze[1] * t, c[2] * l * lit.tint[2] * (1 - t) + lit.haze[2] * t));
  }
  return g;
}
function syncPaint(ctx) {
  const before = lit.version;
  syncLight();
  const minute = Math.floor(state.progressMinutes * 2) / 2;
  const resized = paint.w !== view.w || paint.h !== view.h;
  if (minute !== paint.minute || resized) {
    paint.minute = minute;
    skyAt(minute, paint.fine);
    const f = paint.fine, g = ctx.createLinearGradient(0, 0, 0, view.horizonY + 4);
    if (g && g.addColorStop) {
      g.addColorStop(0, css(f.top[0], f.top[1], f.top[2]));
      g.addColorStop(0.45, css(f.top[0] * 0.62 + f.haze[0] * 0.38, f.top[1] * 0.62 + f.haze[1] * 0.38, f.top[2] * 0.62 + f.haze[2] * 0.38));
      g.addColorStop(0.8, css(f.top[0] * 0.18 + f.haze[0] * 0.82, f.top[1] * 0.18 + f.haze[1] * 0.82, f.top[2] * 0.18 + f.haze[2] * 0.82));
      g.addColorStop(1, css(f.haze[0], f.haze[1], f.haze[2]));
      paint.sky = g;
    }
  }
  if (lit.version !== before || resized) {
    paint.road = groundPaint(ctx, COLORS.asphalt, FRONT);
    paint.opposite = groundPaint(ctx, COLORS.asphaltDark, FRONT);
    paint.walk = groundPaint(ctx, COLORS.sidewalk, FRONT);
    paint.land = groundPaint(ctx, '#8d8474', FRONT);
  }
  if (resized) {
    const g = ctx.createRadialGradient(view.w / 2, view.h * 0.5, view.h * 0.34, view.w / 2, view.h * 0.5, view.h * 0.74);
    if (g && g.addColorStop) {
      g.addColorStop(0, 'rgba(10,8,30,0)'); g.addColorStop(1, 'rgba(10,8,30,0.34)');
      paint.vignette = g;
    }
  }
  if (!paint.glow) { paint.glow = glowSprite(255, 214, 140, 0.95); paint.sun = glowSprite(255, 236, 190, 1); }
  if (Math.abs(paint.cloudMinute - minute) >= 5) { paint.cloudMinute = minute; paintClouds(ctx); }
  paint.w = view.w; paint.h = view.h;
}
function glow(ctx, x, y, r, alpha) {
  if (!paint.glow || alpha <= 0.01) return;
  ctx.globalAlpha = Math.min(1, alpha);
  ctx.drawImage(paint.glow, x - r, y - r, r * 2, r * 2);
  ctx.globalAlpha = 1;
}

const CLOUDS = [
  { x: 0.55, y: 0.24, k: 0.62, v: 1.0, n: 0 }, { x: 0.95, y: 0.46, k: 0.5, v: 0.7, n: 1 }, { x: 0.2, y: 0.55, k: 0.44, v: 0.6, n: 2 },
  { x: 0.72, y: 0.7, k: 0.36, v: 0.4, n: 1 }, { x: 0.42, y: 0.82, k: 0.3, v: 0.35, n: 0 },
];
function drawSky(ctx) {
  const w = view.w, H = view.horizonY, m = lit.minute;
  ctx.fillStyle = paint.sky;
  ctx.fillRect(-30, -30, w + 60, H + 40);
  if (lit.night > 0.25) { // stars that survive the light pollution
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 34; i++) {
      ctx.globalAlpha = lit.night * (0.35 + 0.35 * Math.sin(state.time * 1.7 + i * 2.1)) * (0.4 + noise(i, 3) * 0.6);
      const r = 0.6 + noise(i, 4) * 0.9;
      ctx.fillRect(noise(i, 1) * w, noise(i, 2) * H * 0.62, r, r);
    }
    ctx.globalAlpha = 1;
  }
  const unit = Math.min(w, view.h * 0.6);
  // the sun drops through the gap on the right between minutes 20 and 104
  const day = m > 150 ? 0.08 : m / 104;
  if (day < 1.05) {
    const x = w * (0.8 - 0.12 * day), y = H * (0.16 + 0.8 * day * day);
    const r = unit * (0.045 + 0.03 * day);
    if (paint.sun) { ctx.globalAlpha = 0.85; const g = r * (6.5 + day * 3); ctx.drawImage(paint.sun, x - g, y - g, g * 2, g * 2); ctx.globalAlpha = 1; }
    ctx.fillStyle = day > 0.6 ? '#ffd9a0' : '#fffbe6';
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
  }
  if (m > 104 && m < 160) { // moon
    const t = (m - 104) / 56, x = w * (0.86 - 0.1 * t), y = H * (0.62 - 0.44 * Math.sin(t * Math.PI * 0.8)), r = unit * 0.036;
    ctx.globalAlpha = Math.min(1, t * 6, (1 - t) * 6);
    if (paint.glow) { ctx.globalAlpha *= 0.4; ctx.drawImage(paint.glow, x - r * 5, y - r * 5, r * 10, r * 10); ctx.globalAlpha = Math.min(1, t * 6, (1 - t) * 6); }
    ctx.fillStyle = '#fdf6dc'; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(190,180,170,0.45)';
    ctx.beginPath(); ctx.arc(x - r * 0.3, y - r * 0.2, r * 0.24, 0, 7); ctx.moveTo(x + r * 0.52, y + r * 0.3); ctx.arc(x + r * 0.35, y + r * 0.3, r * 0.17, 0, 7); ctx.fill();
    ctx.globalAlpha = 1;
  }
  if (paint.clouds && paint.clouds.length) {
    for (let i = 0; i < CLOUDS.length; i++) {
      const c = CLOUDS[i], cw = unit * c.k * 1.5, span = w + cw * 2;
      const x = ((c.x * w + state.time * c.v * 3.5) % span) - cw * 0.5 - state.camera.x * 3;
      ctx.globalAlpha = 0.9 - lit.night * 0.45;
      ctx.drawImage(paint.clouds[c.n], x - cw / 2, c.y * H - cw * 0.28, cw, cw * 0.41);
    }
    ctx.globalAlpha = 1;
  }
  drawSkyline(ctx, 0);
  drawSkyline(ctx, 1);
}
/** Two hazy layers of Manila towers. */
const cityFar = ink('#7f93a8'), cityNear = ink('#64788e');
function drawSkyline(ctx, layer) {
  const H = view.horizonY, unit = Math.min(view.w, view.h * 0.6);
  const n = layer ? 26 : 30, step = (view.w + 80) / n;
  const pan = -state.camera.x * (layer ? 4 : 2);
  ctx.fillStyle = shade(layer ? cityNear : cityFar, FRONT, layer ? 8 : 12);
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const a = noise(i, layer + 20), b = noise(i, layer + 30);
    const hgt = unit * (layer ? 0.035 + a * a * 0.17 : 0.06 + a * a * 0.23);
    const bw = step * (0.62 + b * 0.55), x = -40 + i * step + pan;
    ctx.rect(x, H - hgt, bw, hgt + 3);
    if (b > 0.72) ctx.rect(x + bw * 0.44, H - hgt - unit * 0.028, bw * 0.1, unit * 0.03); // mast
    else if (b > 0.4) ctx.rect(x + bw * 0.2, H - hgt - unit * 0.012, bw * 0.6, unit * 0.014); // crown
  }
  ctx.fill();
  if (lit.night > 0.15) {
    ctx.fillStyle = '#ffdf9a'; ctx.globalAlpha = lit.night * (layer ? 0.75 : 0.45);
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const a = noise(i, layer + 20), hgt = unit * (layer ? 0.035 + a * a * 0.17 : 0.06 + a * a * 0.23);
      const x = -40 + i * step + pan;
      for (let k = 0; k < 9; k++) {
        const wy = H - 5 - k * 7;
        if (wy < H - hgt + 3) break;
        for (let q = 0; q < 2; q++) if (noise(i * 9 + k, q + layer * 7) > 0.45) ctx.rect(x + 2 + q * step * 0.32, wy, 1.6, 1.8);
      }
    }
    ctx.fill(); ctx.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------------------
// Ground
// ---------------------------------------------------------------------------
function strip(ctx, x0, x1, y, fill) { // full-length ground strip to the horizon
  ctx.fillStyle = fill;
  ctx.beginPath(); quadY(ctx, x0, x1, NEAR, 900, y); ctx.fill();
}
function drawGround(ctx) {
  ctx.fillStyle = paint.land;
  ctx.fillRect(-30, view.horizonY, view.w + 60, view.h - view.horizonY + 30);
  strip(ctx, -12, -5.4, 0, paint.opposite);
  strip(ctx, 6.5, 14, 0.18, paint.walk);
  strip(ctx, -3.2, 3.2, 0, paint.road);
  // tyre-polished tracks and the greasy middle of each lane
  ctx.fillStyle = 'rgba(20,20,28,0.13)';
  ctx.beginPath();
  for (let l = -1; l <= 1; l++) { quadY(ctx, l * 2 - 0.72, l * 2 - 0.4, NEAR, 110, 0); quadY(ctx, l * 2 + 0.4, l * 2 + 0.72, NEAR, 110, 0); }
  ctx.fill();
  drawMarks(ctx);
  // viaduct shade
  ctx.fillStyle = `rgba(14,16,34,${SHADE_ALPHA[Math.round(lit.light * 10)]})`;
  ctx.beginPath(); quadY(ctx, -9, -2.05, NEAR, 900, 0); ctx.fill();
  ctx.beginPath(); quadY(ctx, -9, -1.75, NEAR, 900, 0); ctx.fill();
  // lane dashes, 3 on 5 off
  const first = -(scroll % 8) - 8;
  for (let z = first; z < 120; z += 8) {
    if (z + 3 < NEAR) continue;
    ctx.fillStyle = shade(K.line, FRONT, hazeOf(z));
    ctx.beginPath();
    quadY(ctx, -1.06, -0.94, z, z + 3, 0.005); quadY(ctx, 0.94, 1.06, z, z + 3, 0.005);
    quadY(ctx, -8.3, -8.18, z, z + 3, 0.005);
    ctx.fill();
  }
  strip(ctx, -3.02, -2.92, 0.005, shade(K.curbA, FRONT, 2));
  strip(ctx, 2.92, 3.02, 0.005, shade(K.line, FRONT, 2));
  // right kerb and sidewalk
  strip(ctx, 3.2, 6.6, 0.18, paint.walk);
  strip(ctx, 3.2, 3.42, 0.18, shade(K.concreteLight, TOP, 2));
  // median top
  strip(ctx, -5.4, -3.2, 0.3, paint.walk);
  const paintStep = -(scroll % 4) - 4;
  for (let z = paintStep; z < 66; z += 4) {
    const h = hazeOf(z);
    fillX(ctx, 3.2, z, z + 2.02, 0, 0.18, shade(K.curbA, SIDE, h));
    fillX(ctx, 3.2, z + 2, z + 4.02, 0, 0.18, shade(K.curbB, SIDE, h));
    fillX(ctx, -3.2, z, z + 2.02, 0, 0.3, shade(K.curbA, SIDE, h));
    fillX(ctx, -3.2, z + 2, z + 4.02, 0, 0.3, shade(K.curbB, SIDE, h));
  }
  // paving joints
  const tile = -(scroll % 2) - 4;
  ctx.fillStyle = shade(K.walkLine, FRONT, 0);
  ctx.globalAlpha = 0.6;
  ctx.beginPath();
  for (let z = tile; z < 42; z += 2) quadY(ctx, 3.42, 6.5, z, z + 0.05, 0.182);
  quadY(ctx, 4.9, 4.95, NEAR, 60, 0.182);
  ctx.fill();
  ctx.globalAlpha = 1;
}
const SHADE_ALPHA = Array.from({ length: 11 }, (_, i) => (0.06 + 0.11 * (i / 10)).toFixed(3));

function drawMarks(ctx) {
  for (let i = marks.items.length - 1; i >= 0; i--) {
    const m = nth(marks, i);
    if (m.z > 95) continue;
    const h = hazeOf(m.z);
    if (m.kind === 0) {
      fillY(ctx, m.x, Math.min(3.1, m.x + m.w), m.z, m.z + m.len, 0.002, shade(m.seed & 1 ? K.patch : K.patchNew, FRONT, h));
      fillY(ctx, m.x, Math.min(3.1, m.x + m.w), m.z, m.z + 0.06, 0.003, shade(K.iron, FRONT, h));
    } else if (m.kind === 1 && m.z > NEAR + 1) {
      const s = scaleAt(m.z), x = projectX(m.x, m.z), y = projectY(0, m.z);
      const ry = Math.max(0.5, (projectY(0, m.z - 0.42) - projectY(0, m.z + 0.42)) / 2);
      ctx.fillStyle = shade(K.iron, FRONT, h); ctx.beginPath(); ctx.ellipse(x, y, 0.46 * s, ry * 1.08, 0, 0, 7); ctx.fill();
      ctx.fillStyle = shade(K.ironHi, FRONT, h); ctx.beginPath(); ctx.ellipse(x, y, 0.38 * s, ry * 0.86, 0, 0, 7); ctx.fill();
      if (s > 14) {
        ctx.fillStyle = shade(K.iron, FRONT, h);
        for (let k = -2; k <= 2; k++) ctx.fillRect(x - 0.27 * s, y + k * ry * 0.28 - ry * 0.05, 0.54 * s, ry * 0.1);
      }
    } else if (m.kind === 2 && m.z > NEAR) {
      ctx.strokeStyle = shade(K.iron, FRONT, h); ctx.lineWidth = Math.max(0.3, 0.022 * scaleAt(m.z));
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      for (let k = 0; k < 9; k++) {
        const z = m.z + k * 0.34, x = projectX(m.x + (noise(m.seed, k + 40) - 0.5) * 0.42, z), y = projectY(0, z);
        if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.stroke(); ctx.globalAlpha = 1;
    } else if (m.kind === 3) {
      ctx.fillStyle = shade(K.white, FRONT, h);
      ctx.globalAlpha = 0.82;
      ctx.beginPath();
      for (let k = 0; k < 8; k++) quadY(ctx, -2.85 + k * 0.74, -2.85 + k * 0.74 + 0.42, m.z + 2, m.z + 5.5, 0.004);
      quadY(ctx, -2.9, 2.9, m.z, m.z + 0.35, 0.004);
      ctx.fill(); ctx.globalAlpha = 1;
    }
  }
}

// ---------------------------------------------------------------------------
// People and small shared pieces
// ---------------------------------------------------------------------------
function person(ctx, x, y, z, seed, walk) {
  const s = enter(ctx, x, y, z);
  if (!s) return;
  const h = hazeOf(z), a = noise(seed, 50), top = CLOTH[(a * 8) | 0], k = 0.92 + noise(seed, 51) * 0.12;
  ctx.scale(k, k);
  const swing = walk ? Math.sin(state.time * 7 + seed) * 0.1 : 0;
  const legs = shade(seed & 1 ? K.denim : K.khaki, FRONT, h);
  rect(ctx, -0.15, -0.78 + Math.max(0, swing), 0.13, 0.78 - Math.max(0, swing), legs);
  rect(ctx, 0.03, -0.78 + Math.max(0, -swing), 0.13, 0.78 - Math.max(0, -swing), legs);
  round(ctx, -0.27, -1.32, 0.12, 0.56, 0.05, shade(SKINS[seed & 1], FRONT, h));
  round(ctx, 0.16, -1.32, 0.12, 0.56, 0.05, shade(SKINS[seed & 1], FRONT, h));
  round(ctx, -0.22, -1.38, 0.44, 0.66, 0.1, shade(top, FRONT, h));
  if (seed % 3 === 0) round(ctx, -0.17, -1.3, 0.34, 0.44, 0.07, shade(K.ink, FRONT, h)); // backpack
  disc(ctx, 0, -1.53, 0.135, shade(SKINS[seed & 1], FRONT, h));
  ctx.fillStyle = shade(K.hair, FRONT, h);
  ctx.beginPath(); ctx.arc(0, -1.555, 0.145, Math.PI * 0.92, Math.PI * 2.08); ctx.fill();
  if (seed % 4 === 1) rect(ctx, -0.14, -1.56, 0.28, 0.26, shade(K.hair, FRONT, h)); // long hair
  ctx.restore();
}
function signPanel(ctx, sign, x, y, z, w, hgt) { // board facing the runner; y = bottom
  const s = enter(ctx, x, y, z);
  if (!s) return;
  const h = hazeOf(z), face = lit.night > 0.35 ? GLOW : FRONT;
  round(ctx, -w / 2 - 0.05, -hgt - 0.05, w + 0.1, hgt + 0.1, 0.05, shade(K.ink, FRONT, h));
  round(ctx, -w / 2, -hgt, w, hgt, 0.03, shade(sign.bg, face, h));
  label(ctx, sign.a, 0, -hgt * 0.64, hgt * 0.42, w * 0.9, shade(sign.fg, face, h), s);
  label(ctx, sign.b, 0, -hgt * 0.24, hgt * 0.29, w * 0.86, shade(sign.fg, face, h), s);
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Buildings
// ---------------------------------------------------------------------------
function litWindow(seed, i) { return noise(seed, i + 60) < 0.2 + lit.night * 0.45; }
/** One grid of windows on a street wall, in two batches: glass and lamplight. */
function windowsX(ctx, x, b, y0, fh, floors, cols, h, inset, tall) {
  const cell = (b.len - 1) / cols;
  for (let pass = 0; pass < 2; pass++) {
    if (pass && lit.night < 0.08) break;
    ctx.fillStyle = pass ? shade(K.lamp, GLOW, h) : shade(K.glassDark, FRONT, h);
    ctx.beginPath();
    for (let f = 0; f < floors; f++) {
      for (let c = 0; c < cols; c++) {
        const on = lit.night >= 0.08 && litWindow(b.seed, f * 11 + c);
        if (on !== !!pass) continue;
        const z = b.z + 0.5 + c * cell;
        quadX(ctx, x, z + inset, z + cell - inset, y0 + f * fh, y0 + f * fh + tall);
      }
    }
    ctx.fill();
  }
}
function windowsZ(ctx, x0, cols, w, b, y0, fh, floors, h) {
  for (let pass = 0; pass < 2; pass++) {
    ctx.fillStyle = pass ? shade(K.lamp, GLOW, h) : shade(K.glassDark, FRONT, h);
    ctx.beginPath();
    for (let f = 0; f < floors; f++) for (let c = 0; c < cols; c++) {
      const on = lit.night >= 0.08 && litWindow(b.seed + 7, f * 5 + c);
      if (on === !!pass) quadZ(ctx, x0 + c * w * 1.7, x0 + c * w * 1.7 + w, y0 + f * fh, y0 + f * fh + 1.3, b.z);
    }
    ctx.fill();
  }
}
function groundShops(ctx, b, h, near) {
  const x = 6.5, n = Math.max(2, Math.round(b.len / 5)), cell = b.len / n;
  for (let i = n - 1; i >= 0; i--) {
    const z = b.z + i * cell, open = noise(b.seed, i + 80) > 0.3;
    fillX(ctx, x, z + 0.3, z + cell - 0.3, 0.18, 2.5, open && lit.night > 0.1 ? shade(K.lamp, GLOW, h) : shade(open ? K.ink : K.steel, FRONT, h));
    if (!near) continue;
    if (open) { // counter and goods
      fillX(ctx, x, z + 0.6, z + cell - 0.6, 0.18, 1.05, shade(CLOTH[(b.seed + i) % 8], SIDE, h));
    } else {
      ctx.fillStyle = shade(K.steelDark, FRONT, h); ctx.beginPath();
      for (let k = 0; k < 5; k++) quadX(ctx, x, z + 0.3, z + cell - 0.3, 0.5 + k * 0.42, 0.55 + k * 0.42);
      ctx.fill();
    }
    awning(ctx, x, z + 0.15, z + cell - 0.15, 2.95, CLOTH[(b.seed * 3 + i) % 8], h);
  }
}
/** Sloped striped awning over the sidewalk. */
function awning(ctx, x, z0, z1, y, c, h) {
  const out = 1.15, drop = 0.42, stripes = 6;
  if (z1 <= NEAR + 0.2) return;
  z0 = Math.max(z0, NEAR);
  const step = (z1 - z0) / stripes;
  for (let i = stripes - 1; i >= 0; i--) {
    const a = z0 + i * step, b = a + step;
    ctx.fillStyle = shade(i & 1 ? K.white : c, TOP, h);
    ctx.beginPath();
    ctx.moveTo(projectX(x, a), projectY(y, a)); ctx.lineTo(projectX(x - out, a), projectY(y - drop, a));
    ctx.lineTo(projectX(x - out, b), projectY(y - drop, b)); ctx.lineTo(projectX(x, b), projectY(y, b)); ctx.closePath(); ctx.fill();
    fillX(ctx, x - out, a, b, y - drop - 0.22, y - drop, shade(i & 1 ? K.white : c, SIDE, h));
  }
  ctx.fillStyle = shade(c, FRONT, h);
  ctx.beginPath(); ctx.moveTo(projectX(x, z0), projectY(y, z0)); ctx.lineTo(projectX(x - out, z0), projectY(y - drop, z0));
  ctx.lineTo(projectX(x - out, z0), projectY(y - drop - 0.22, z0)); ctx.lineTo(projectX(x, z0), projectY(y - drop - 0.22, z0)); ctx.closePath(); ctx.fill();
}

function drawRight(ctx, b) {
  if (b.z > FAR || b.z + b.len <= NEAR) return;
  const h = hazeOf(Math.max(b.z, 0) + b.len * 0.3), near = b.z < (state.settings.lowFps ? 24 : 50), x = 6.5, z1 = b.z + b.len;
  if (b.kind === 5) { drawLot(ctx, b, h, near); return; }
  if (b.kind === 2) { drawUniversity(ctx, b, h, near); return; }
  if (b.kind === 3) { drawSariSari(ctx, b, h, near); return; }
  const wall = b.kind === 4 ? K.white : b.wall;
  // front wall first, then the long street wall
  fillZ(ctx, x, 15, 0, b.h, b.z, shade(wall, FRONT, h));
  if (b.z > NEAR) {
    fillZ(ctx, x, 15, b.h - 0.35, b.h, b.z, shade(wall, TOP, h));
    windowsZ(ctx, x + 1.2, 3, 1.3, b, 3.9, 2.9, Math.min(b.floors - 1, 8), h);
    if (near && b.kind === 0) { // rain stains
      fillZ(ctx, x + 0.5, x + 0.75, b.h - 4.2, b.h - 0.35, b.z, shade(K.stain, FRONT, h));
      fillZ(ctx, x + 5.2, x + 5.4, b.h - 3, b.h - 0.35, b.z, shade(K.stain, FRONT, h));
    }
  }
  fillX(ctx, x, b.z, z1, 0, b.h, shade(wall, SIDE, h));
  if (b.kind === 4) drawCondo(ctx, b, h, near);
  else {
    const cols = b.kind === 0 ? 5 : 4;
    for (let f = 1; f < b.floors; f++) fillX(ctx, x, b.z, z1, f * 2.9 + 0.2, f * 2.9 + 0.38, shade(wall, FRONT, h));
    windowsX(ctx, x, b, 3.75, 2.9, b.floors - 1, cols, h, 0.55, 1.45);
    if (near) apartmentClutter(ctx, b, h, cols);
  }
  groundShops(ctx, b, h, near);
  if (b.kind !== 4) {
    fillX(ctx, x - 0.12, b.z, z1, b.h - 0.35, b.h + 0.1, shade(wall, FRONT, h)); // parapet
    if (b.z > 6 && b.z < 95) { // blade signs over the sidewalk, facing you
      signPanel(ctx, SIGNS[b.s2], 5.35, 5.55, b.z + b.len * 0.62, 2.1, 1.25);
      signPanel(ctx, SIGNS[b.s1], 5.25, 3.45, b.z + b.len * 0.2, 2.3, 1.35);
    }
    if (near && b.kind === 0) { // water tank on the roof
      const tz = b.z + 4;
      if (tz > NEAR) { box(ctx, x + 1, x + 2.4, b.h, b.h + 0.6, tz, tz + 1.4, K.steelDark, h); box(ctx, x + 0.8, x + 2.6, b.h + 0.6, b.h + 2.1, tz, tz + 1.8, K.blue, h); }
    }
  }
}
function apartmentClutter(ctx, b, h, cols) {
  const cell = (b.len - 1) / cols, x = 6.5;
  for (let f = 0; f < b.floors - 1; f++) {
    for (let c = cols - 1; c >= 0; c--) {
      const z = b.z + 0.5 + c * cell, y = 3.75 + f * 2.9, r = noise(b.seed, f * 13 + c + 90);
      if (z < NEAR) continue;
      if (r < 0.34) { // aircon unit, dripping
        box(ctx, x - 0.5, x, y - 0.1, y + 0.5, z + cell * 0.3, z + cell * 0.3 + 0.85, K.white, h);
        fillX(ctx, x - 0.505, z + cell * 0.3 + 0.1, z + cell * 0.3 + 0.7, y, y + 0.38, shade(K.steelDark, FRONT, h));
        fillX(ctx, x - 0.01, z + cell * 0.3 + 0.3, z + cell * 0.3 + 0.45, y - 1.1, y - 0.1, shade(K.stain, SIDE, h));
      } else if (r > 0.62 && b.kind === 0) { // laundry
        const zl = z + 0.25, wide = cell - 0.5;
        fillX(ctx, x - 0.6, zl, zl + wide, y + 0.42, y + 0.46, shade(K.steel, FRONT, h));
        for (let k = 0; k < 4; k++) {
          const sway = Math.sin(state.time * 2 + k + b.seed) * 0.04;
          fillX(ctx, x - 0.6 + sway, zl + (wide * k) / 4 + 0.05, zl + (wide * (k + 0.82)) / 4, y - 0.25 - 0.22 * noise(b.seed + k, f), y + 0.42, shade(CLOTH[(b.seed + k * 3 + f + c) % 8], FRONT, h));
        }
      }
    }
  }
}
function drawCondo(ctx, b, h, near) {
  const x = 6.5, z1 = b.z + b.len;
  for (let f = 1; f < b.floors; f++) {
    fillX(ctx, x, b.z + 0.4, z1 - 0.4, f * 2.9 + 0.75, f * 2.9 + 2.4, shade(K.glass, SIDE, h));
  }
  windowsX(ctx, x - 0.01, b, 3.7, 2.9, b.floors - 1, 5, h, 0.7, 1.55);
  for (let f = 1; f < b.floors && near; f++) { // balcony slabs
    const y = f * 2.9 + 0.3;
    fillX(ctx, x - 0.55, b.z + 0.8, z1 - 0.8, y, y + 0.5, shade(f % 3 ? K.concreteLight : K.teal, SIDE, h));
    fillZ(ctx, x - 0.55, x, y, y + 0.5, b.z + 0.8, shade(K.concreteLight, FRONT, h));
    if (y > CAMERA.height) fillY(ctx, x - 0.55, x, b.z + 0.8, z1 - 0.8, y, shade(K.concreteDark, UNDER, h));
  }
  fillX(ctx, x, b.z + b.len * 0.42, b.z + b.len * 0.5, 3.1, b.h, shade(K.teal, SIDE, h));
}
/** Generic neoclassical campus: columns, pediment, and a gate arch over the walk. */
function drawUniversity(ctx, b, h, near) {
  const x = 7.1, z0 = b.z + 1, z1 = b.z + b.len, n = 9;
  fillZ(ctx, x, 16, 0, b.h, z0, shade(K.cream, FRONT, h));
  if (z0 > NEAR) {
    const s = enter(ctx, 11.5, 0, z0);
    ctx.fillStyle = shade(K.white, TOP, h);
    ctx.beginPath(); ctx.moveTo(-4.7, -b.h); ctx.lineTo(0, -b.h - 2.5); ctx.lineTo(4.7, -b.h); ctx.closePath(); ctx.fill();
    ctx.fillStyle = shade(K.cream, SIDE, h);
    ctx.beginPath(); ctx.moveTo(-3.6, -b.h - 0.25); ctx.lineTo(0, -b.h - 2.05); ctx.lineTo(3.6, -b.h - 0.25); ctx.closePath(); ctx.fill();
    for (let i = 0; i < 5; i++) {
      rect(ctx, -4.1 + i * 1.5, -7.6, 0.85, 7.6, shade(K.glassDark, FRONT, h));
      rect(ctx, -4.35 + i * 1.5, -7.9, 0.45, 7.9, shade(K.white, TOP, h));
    }
    rect(ctx, -4.7, -b.h, 9.4, 0.9, shade(K.white, FRONT, h));
    if (s > 8) label(ctx, 'ALMA MATER', 1, -b.h + 0.45, 0.55, 5, shade(K.stain, FRONT, h), s);
    ctx.restore();
  }
  fillX(ctx, x, z0, z1, 0, b.h, shade(K.cream, SIDE, h));
  const cell = (z1 - z0) / n;
  for (let i = 0; i < n; i++) { // dark bays between columns
    const z = z0 + i * cell;
    fillX(ctx, x, z + cell * 0.36, z + cell * 0.95, 0.6, 3.6, lit.night > 0.1 && litWindow(b.seed, i) ? shade(K.lamp, GLOW, h) : shade(K.glassDark, SIDE, h));
    fillX(ctx, x, z + cell * 0.36, z + cell * 0.95, 4.3, 7, lit.night > 0.1 && litWindow(b.seed, i + 20) ? shade(K.lamp, GLOW, h) : shade(K.glassDark, SIDE, h));
  }
  for (let i = n; i >= 0; i--) {
    const z = z0 + i * cell;
    if (near) { fillX(ctx, x - 0.55, z, z + 0.55, 0.4, 7.4, shade(K.white, FRONT, h)); fillZ(ctx, x - 0.55, x - 0.05, 0.4, 7.4, z, shade(K.cream, FRONT, h)); }
    else fillX(ctx, x - 0.3, z, z + 0.6, 0.4, 7.4, shade(K.white, FRONT, h));
  }
  fillX(ctx, x - 0.75, z0, z1, 7.4, b.h, shade(K.white, FRONT, h)); // entablature
  fillY(ctx, x - 0.75, x, z0, z1, 7.4, shade(K.concreteDark, UNDER, h));
  fillZ(ctx, x - 0.75, x, 7.4, b.h, z0, shade(K.white, TOP, h));
  box(ctx, x - 0.75, x, 0, 0.42, z0, z1, K.concreteLight, h); // steps
  // pediment on the street side
  const zm = (z0 + z1) / 2, pa = Math.max(NEAR, zm - 5), pb = zm + 5;
  if (pb > NEAR + 1) {
    const pm = Math.max(NEAR, zm);
    ctx.fillStyle = shade(K.cream, FRONT, h);
    ctx.beginPath(); ctx.moveTo(projectX(x - 0.75, pa), projectY(b.h, pa)); ctx.lineTo(projectX(x - 0.75, pm), projectY(b.h + 2.4, pm));
    ctx.lineTo(projectX(x - 0.75, pb), projectY(b.h, pb)); ctx.closePath(); ctx.fill();
  }
}
/** The gate: a real arch you can see through, spanning the sidewalk. */
function drawGate(ctx, b) {
  const z = b.z + 0.2;
  if (b.kind !== 2 || z < NEAR || z > 120) return;
  const h = hazeOf(z), w = shade(K.white, FRONT, h), d = shade(K.cream, SIDE, h);
  if (z < 60) { // depth of the two piers
    box(ctx, 3.55, 4.15, 0.18, 4.3, z, z + 0.7, K.white, h);
    box(ctx, 6.15, 6.75, 0.18, 4.3, z, z + 0.7, K.white, h);
  }
  const s = enter(ctx, 5.15, 0.18, z);
  if (!s) return;
  ctx.fillStyle = w;
  ctx.beginPath();
  ctx.moveTo(-1.6, 0); ctx.lineTo(-1.6, -5.1); ctx.lineTo(1.6, -5.1); ctx.lineTo(1.6, 0); ctx.lineTo(1, 0);
  ctx.lineTo(1, -3.1); ctx.arc(0, -3.1, 1, 0, Math.PI, true); ctx.lineTo(-1, 0); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.moveTo(-1.85, -5.1); ctx.lineTo(0, -6.3); ctx.lineTo(1.85, -5.1); ctx.closePath(); ctx.fill();
  ctx.fillStyle = d; ctx.beginPath(); ctx.moveTo(-1.2, -5.25); ctx.lineTo(0, -6.02); ctx.lineTo(1.2, -5.25); ctx.closePath(); ctx.fill();
  rect(ctx, -1.8, -5.15, 3.6, 0.16, shade(K.cream, FRONT, h));
  for (let k = -1; k <= 1; k += 2) {
    rect(ctx, k * 1.3 - 0.36, -3.2, 0.72, 0.16, shade(K.cream, FRONT, h));
    rect(ctx, k * 1.3 - 0.36, -0.3, 0.72, 0.3, d);
    rect(ctx, k * 1.3 - 0.14, -2.95, 0.05, 2.6, d); rect(ctx, k * 1.3 + 0.08, -2.95, 0.05, 2.6, d);
  }
  round(ctx, -1.5, -4.92, 3, 0.7, 0.04, shade(K.green, FRONT, h));
  label(ctx, 'WELCOME FRESHIES', 0, -4.57, 0.42, 2.8, shade(K.yellow, FRONT, h), s);
  ctx.restore();
}
function drawSariSari(ctx, b, h, near) {
  const x0 = 5.3, z0 = b.z + 0.4, z1 = b.z + b.len;
  fillX(ctx, 6.5, b.z, z1, 0, 5.4, shade(b.wall, SIDE, h)); // house behind
  fillZ(ctx, 6.5, 14, 0, 5.4, b.z, shade(b.wall, FRONT, h));
  box(ctx, x0, 9.5, 0.18, 3, z0, z1, K.teal, h);
  fillX(ctx, x0, z0 + 0.5, z1 - 0.8, 1.15, 2.45, lit.night > 0.1 ? shade(K.lamp, GLOW, h) : shade(K.ink, FRONT, h));
  if (near) { // goods and grille on the street side
    for (let i = 0; i < 7; i++) fillX(ctx, x0, z0 + 0.7 + i * 0.6, z0 + 1.1 + i * 0.6, 1.95, 2.35, shade(CLOTH[(i * 3 + b.seed) % 8], FRONT, h));
    ctx.fillStyle = shade(K.steel, FRONT, h); ctx.beginPath();
    for (let i = 0; i < 9; i++) quadX(ctx, x0 - 0.01, z0 + 0.6 + i * 0.52, z0 + 0.65 + i * 0.52, 1.15, 2.45);
    ctx.fill();
  }
  // corrugated roof
  if (z1 > NEAR) {
    const a = Math.max(NEAR, z0 - 0.3), c = z1 + 0.2;
    ctx.fillStyle = shade(K.rust, TOP, h);
    ctx.beginPath(); ctx.moveTo(projectX(x0 - 0.75, a), projectY(2.85, a)); ctx.lineTo(projectX(9.6, a), projectY(3.7, a));
    ctx.lineTo(projectX(9.6, c), projectY(3.7, c)); ctx.lineTo(projectX(x0 - 0.75, c), projectY(2.85, c)); ctx.closePath(); ctx.fill();
  }
  const s = enter(ctx, 7.1, 0.18, z0);
  if (!s) return;
  round(ctx, -1.55, -2.35, 2.2, 1.35, 0.04, lit.night > 0.1 ? shade(K.lamp, GLOW, h) : shade(K.ink, FRONT, h));
  for (let r = 0; r < 2; r++) for (let i = 0; i < 7; i++) { // sachets on strings
    rect(ctx, -1.48 + i * 0.3, -2.3 + r * 0.4, 0.22, 0.34, shade(CLOTH[(i * 5 + r * 3 + b.seed) % 8], FRONT, h));
  }
  ctx.fillStyle = shade(K.steel, FRONT, h);
  for (let i = 0; i < 8; i++) ctx.fillRect(-1.5 + i * 0.3, -2.35, 0.035, 1.35);
  rect(ctx, -1.7, -1.02, 2.5, 0.1, shade(K.wood, TOP, h)); // counter
  round(ctx, -1.8, -3.2, 3.6, 0.72, 0.05, shade(K.red, lit.night > 0.35 ? GLOW : FRONT, h));
  label(ctx, 'ALING NENA STORE', -0.35, -2.93, 0.36, 2.7, shade(K.white, FRONT, h), s);
  label(ctx, 'BAWAL UTANG', -0.35, -2.62, 0.22, 2.4, shade(K.yellow, FRONT, h), s);
  ctx.restore();
  person(ctx, 5, 0.18, z0 - 0.5, b.seed + 2, false);
}
function drawLot(ctx, b, h, near) { // wall with bougainvillea and a mango tree
  const x = 6.5, z1 = b.z + b.len;
  tree(ctx, 9, 0, b.z + 5.5, b.seed + 3, 1.45);
  fillZ(ctx, x, 15, 0, 2.2, b.z, shade(K.concreteLight, FRONT, h));
  fillX(ctx, x, b.z, z1, 0, 2.2, shade(b.wall, SIDE, h));
  fillX(ctx, x, b.z, z1, 2.05, 2.25, shade(K.concreteLight, FRONT, h));
  if (!near) return;
  for (let i = 0; i < 6; i++) {
    const z = b.z + 0.8 + i * 1.25;
    if (z < NEAR) continue;
    const s = scaleAt(z);
    ctx.fillStyle = shade(i % 3 === 1 ? K.pink : K.leaf, SIDE, h);
    ctx.beginPath(); ctx.arc(projectX(6.45, z), projectY(2.25 + noise(b.seed, i) * 0.3, z), 0.62 * s, 0, 7); ctx.fill();
  }
}

function drawLeft(ctx, b) {
  if (b.z > FAR || b.z + b.len <= NEAR) return;
  const x = -13.4, z1 = b.z + b.len, h = hazeOf(Math.max(0, b.z) + b.len * 0.3 + 6);
  if (z1 < 2) return;
  fillZ(ctx, -26, x, 0, b.h, b.z, shade(b.wall, FRONT, h));
  fillX(ctx, x, b.z, z1, 0, b.h, shade(b.wall, SIDE, h));
  windowsX(ctx, x, b, 3.7, 3, b.floors - 1, 4, h, 0.6, 1.5);
  fillX(ctx, x, b.z + 0.4, z1 - 0.4, 0.2, 2.5, lit.night > 0.1 ? shade(K.lamp, GLOW, h) : shade(K.ink, SIDE, h));
  fillX(ctx, x + 0.05, b.z + 0.2, z1 - 0.2, 2.6, 3.4, shade(SIGNS[b.s1].bg, lit.night > 0.35 ? GLOW : SIDE, h));
}

// ---------------------------------------------------------------------------
// Sidewalk props
// ---------------------------------------------------------------------------
function tree(ctx, x, y, z, seed, k) {
  const s = enter(ctx, x, y, z);
  if (!s) return;
  const h = hazeOf(z), sway = Math.sin(state.time * 1.1 + seed) * 0.05;
  ctx.scale(k, k);
  ctx.fillStyle = shade(K.trunk, FRONT, h);
  ctx.beginPath(); ctx.moveTo(-0.17, 0); ctx.lineTo(-0.1, -2.6); ctx.lineTo(-0.55, -3.5); ctx.lineTo(-0.4, -3.55); ctx.lineTo(0, -2.9);
  ctx.lineTo(0.45, -3.6); ctx.lineTo(0.55, -3.5); ctx.lineTo(0.12, -2.5); ctx.lineTo(0.17, 0); ctx.closePath(); ctx.fill();
  for (let pass = 0; pass < 3; pass++) {
    ctx.fillStyle = shade(pass === 0 ? K.leafDark : pass === 1 ? K.leaf : K.leafLight, pass === 0 ? SIDE : FRONT, h);
    ctx.beginPath();
    const n = pass === 2 ? 11 : 8;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + seed, d = (pass === 0 ? 1.0 : pass === 1 ? 0.75 : 0.7) * (0.75 + noise(seed, i + pass * 9) * 0.5);
      const px = Math.cos(a) * d * 1.15 + sway - pass * 0.12, py = -4.1 + Math.sin(a) * d * 0.72 - pass * 0.24;
      const r = (pass === 0 ? 0.72 : pass === 1 ? 0.56 : 0.15) * (0.8 + noise(seed + 3, i + pass) * 0.4);
      ctx.moveTo(px + r, py); ctx.arc(px, py, r, 0, 7);
    }
    ctx.fill();
  }
  ctx.restore();
}
const SAUCES = [K.red, K.amber, K.wood];
function cart(ctx, z, seed) {
  const h = hazeOf(z), x = 4.55, alt = seed & 1, c = alt ? K.yellow : K.red, d = alt ? K.red : K.yellow;
  person(ctx, x + 0.95, 0.18, z + 0.9, seed + 5, false);
  box(ctx, x - 0.8, x + 0.8, 0.62, 1.22, z, z + 1, c, h);
  const s = enter(ctx, x, 0.18, z);
  if (!s) return;
  for (let k = -1; k <= 1; k += 2) { disc(ctx, k * 0.55, -0.3, 0.3, shade(K.rubber, FRONT, h)); disc(ctx, k * 0.55, -0.3, 0.2, shade(K.steel, FRONT, h)); }
  rect(ctx, -0.8, -1.04, 1.6, 0.58, shade(c, FRONT, h));
  rect(ctx, -0.8, -0.56, 1.6, 0.1, shade(d, FRONT, h));
  label(ctx, alt ? 'KWEK-KWEK \u20B120' : 'FISHBALL \u20B11', 0, -0.8, 0.34, 1.5, shade(alt ? K.red : K.white, FRONT, h), s);
  rect(ctx, -0.84, -1.1, 1.68, 0.07, shade(K.steel, TOP, h));
  round(ctx, -0.62, -1.26, 0.7, 0.16, 0.06, shade(K.ink, FRONT, h)); // wok
  for (let i = 0; i < 5; i++) disc(ctx, -0.52 + i * 0.125, -1.27, 0.06, shade(alt ? K.orange : K.cream, FRONT, h));
  for (let i = 0; i < 3; i++) { round(ctx, 0.2 + i * 0.19, -1.36, 0.14, 0.27, 0.03, shade(SAUCES[i], FRONT, h)); } // sauces
  rect(ctx, -0.03, -2.5, 0.06, 1.4, shade(K.steel, FRONT, h));
  // umbrella wedges
  const top = -3.05, rim = -2.28, r = 1.35;
  for (let i = 0; i < 6; i++) {
    const a = -r + (i * r) / 3, b = a + r / 3;
    ctx.fillStyle = shade(i & 1 ? K.white : alt ? K.blue : K.green, i < 3 ? FRONT : SIDE, h);
    ctx.beginPath(); ctx.moveTo(0, top); ctx.quadraticCurveTo(a * 0.75, top + 0.16, a, rim);
    ctx.quadraticCurveTo((a + b) / 2, rim + 0.14, b, rim); ctx.quadraticCurveTo(b * 0.75, top + 0.16, 0, top); ctx.fill();
  }
  for (let i = 0; i < 3; i++) { // steam
    const p = (state.time * 0.5 + i / 3) % 1;
    ctx.globalAlpha = (1 - p) * 0.35;
    disc(ctx, -0.3 + Math.sin(p * 6 + i) * 0.12, -1.35 - p * 0.8, 0.08 + p * 0.16, '#ffffff');
  }
  ctx.globalAlpha = 1;
  ctx.restore();
  if (lit.night > 0.2) glow(ctx, projectX(x, z), projectY(2.1, z), scaleAt(z) * 2, lit.night * 0.7);
}
function jeepStop(ctx, z, seed) {
  const h = hazeOf(z);
  person(ctx, 5.3, 0.18, z + 1.6, seed + 1, false);
  person(ctx, 4.7, 0.18, z + 1.1, seed + 6, false);
  person(ctx, 5.8, 0.18, z + 0.5, seed + 9, false);
  const s = enter(ctx, 3.85, 0.18, z);
  if (!s) return;
  rect(ctx, -0.05, -3.4, 0.1, 3.4, shade(K.steel, FRONT, h));
  round(ctx, -0.62, -4.35, 1.24, 1.4, 0.1, shade(K.white, FRONT, h));
  round(ctx, -0.56, -4.29, 1.12, 1.28, 0.08, shade(K.blue, FRONT, h));
  // jeepney pictogram
  round(ctx, -0.42, -4.16, 0.84, 0.34, 0.05, shade(K.white, FRONT, h));
  rect(ctx, -0.32, -4.09, 0.64, 0.13, shade(K.blue, FRONT, h));
  disc(ctx, -0.24, -3.8, 0.08, shade(K.white, FRONT, h)); disc(ctx, 0.24, -3.8, 0.08, shade(K.white, FRONT, h));
  label(ctx, 'JEEPNEY', 0, -3.53, 0.27, 1.02, shade(K.white, FRONT, h), s);
  label(ctx, 'STOP', 0, -3.23, 0.34, 1.0, shade(K.yellow, FRONT, h), s);
  ctx.restore();
}
function lampPost(ctx, z) {
  const h = hazeOf(z), x = 3.5;
  box(ctx, x - 0.07, x + 0.07, 0.18, 7.6, z, z + 0.14, K.steel, h);
  const s = enter(ctx, x, 0, z);
  if (!s) return;
  ctx.strokeStyle = shade(K.steel, FRONT, h); ctx.lineWidth = 0.11;
  ctx.beginPath(); ctx.moveTo(0, -7.5); ctx.quadraticCurveTo(-0.2, -8.3, -1.4, -8.35); ctx.stroke();
  round(ctx, -2.0, -8.42, 0.75, 0.17, 0.05, shade(K.steelDark, FRONT, h));
  rect(ctx, -1.95, -8.26, 0.62, 0.06, shade(lit.night > 0.15 ? K.lamp : K.white, GLOW, h));
  ctx.restore();
  streetGlow(ctx, x - 1.62, 8.2, z, s);
}
/** Halo round a street lamp plus the warm pool it throws on the asphalt. */
function streetGlow(ctx, x, y, z, s) {
  if (lit.night < 0.15 || !paint.glow) return;
  glow(ctx, projectX(x, z), projectY(y, z), s * 2.4, lit.night);
  if (z < NEAR + 3.2) return;
  const y0 = projectY(0, z + 3.6), y1 = projectY(0, z - 3), wide = s * 7.5;
  ctx.globalAlpha = lit.night * 0.6;
  ctx.drawImage(paint.glow, projectX(x - 0.6, z) - wide / 2, y0, wide, y1 - y0);
  ctx.globalAlpha = 1;
}
function pinkFence(ctx, z0) {
  const x = 3.45, len = 6, h = hazeOf(z0);
  ctx.fillStyle = shade(K.pink, SIDE, h);
  ctx.beginPath();
  quadX(ctx, x, z0, z0 + len, 1.0, 1.1); quadX(ctx, x, z0, z0 + len, 0.42, 0.5);
  for (let i = 0; i <= 12; i++) quadX(ctx, x, z0 + (i * len) / 12, z0 + (i * len) / 12 + 0.07, 0.18, 1.05);
  ctx.fill();
}
function planter(ctx, z, seed) {
  const h = hazeOf(z), x = 3.95;
  box(ctx, x - 0.4, x + 0.4, 0.18, 0.72, z, z + 0.8, seed & 1 ? K.concreteLight : K.rust, h);
  const s = enter(ctx, x, 0.72, z + 0.3);
  if (!s) return;
  for (let i = 0; i < 9; i++) { // palm leaves
    const a = -Math.PI * (0.08 + (0.84 * i) / 8), r = 0.75 + noise(seed, i) * 0.4;
    ctx.fillStyle = shade(i & 1 ? K.leaf : K.leafLight, FRONT, h);
    ctx.beginPath(); ctx.moveTo(-0.05, 0); ctx.quadraticCurveTo(Math.cos(a) * r * 0.5 - 0.1, Math.sin(a) * r * 1.1, Math.cos(a) * r, Math.sin(a) * r * 0.85);
    ctx.quadraticCurveTo(Math.cos(a) * r * 0.5 + 0.1, Math.sin(a) * r * 0.8, 0.05, 0); ctx.fill();
  }
  ctx.restore();
}
function drawProp(ctx, p) {
  if (p.z > (state.settings.lowFps ? 55 : 105) || p.z + 6 < NEAR) return;
  switch (p.kind) {
    case 0: cart(ctx, p.z, p.seed); break;
    case 1: jeepStop(ctx, p.z, p.seed); break;
    case 2: planterBed(ctx, p.z); tree(ctx, 4.3, 0.18, p.z, p.seed, 0.95); break;
    case 3: lampPost(ctx, p.z); break;
    case 4: pinkFence(ctx, p.z); break;
    case 5: person(ctx, 5.6 - noise(p.seed, 14) * 1.2, 0.18, p.z, p.seed, true); break;
    case 6: planter(ctx, p.z, p.seed); break;
    default:
      person(ctx, 5.7, 0.18, p.z + 1.2, p.seed, true);
      person(ctx, 5.1, 0.18, p.z + 0.6, p.seed + 3, true);
      person(ctx, 4.5, 0.18, p.z, p.seed + 6, true);
  }
}
function planterBed(ctx, z) { box(ctx, 3.8, 4.8, 0.18, 0.4, z - 0.5, z + 0.5, K.concreteLight, hazeOf(z)); }

// ---- power poles and spaghetti wires ----
const WIRES = [[-0.7, 8.6, 0.5], [-0.35, 8.6, 0.65], [0.4, 8.6, 0.55], [0.75, 8.6, 0.8], [0.12, 7.7, 0.9], [-0.1, 7.3, 1.25], [0.05, 7.0, 0.7], [0.1, 6.75, 1.5]];
const POLE_X = 4.05, INSULATORS = [-0.74, -0.39, 0.36, 0.71];
const FLYERS = [{ a: 'ROOM', b: '4 RENT', bg: K.white }, { a: 'LIPAT', b: 'BAHAY', bg: K.yellow }, { a: 'TUTOR', b: 'MATH', bg: K.pink }];
function drawPole(ctx, p, next) {
  if (next && p.z < 100) { // wires run from this pole to the next one
    ctx.strokeStyle = shade(K.black, FRONT, hazeOf(Math.max(0, p.z) + 6));
    ctx.lineWidth = Math.max(0.5, Math.min(2.2, 0.035 * scaleAt(Math.max(p.z + 6, 2))));
    const t0 = Math.min(1, Math.max(0, (NEAR + 0.3 - p.z) / (next.z - p.z))); // clip at the near plane
    ctx.beginPath();
    for (let w = 0; w < WIRES.length; w++) {
      const wire = WIRES[w], sag = wire[2] * (0.7 + noise(p.seed, w) * 0.7);
      let pen = false;
      for (let k = 0; k <= 7; k++) {
        const t = t0 + (1 - t0) * (k / 7), z = p.z + (next.z - p.z) * t;
        const x = projectX(POLE_X + wire[0], z), y = projectY(wire[1] - sag * 4 * t * (1 - t), z);
        if (pen) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        pen = true;
      }
    }
    ctx.stroke();
  }
  if (p.z < NEAR || p.z > 130) return;
  const h = hazeOf(p.z), z = p.z;
  box(ctx, POLE_X - 0.13, POLE_X + 0.13, 0.18, 9, z, z + 0.26, K.concreteDark, h);
  const s = enter(ctx, POLE_X, 0, z);
  if (!s) return;
  rect(ctx, -0.95, -8.7, 1.9, 0.12, shade(K.woodDark, FRONT, h));
  rect(ctx, -0.7, -7.8, 1.4, 0.1, shade(K.woodDark, FRONT, h));
  for (let i = 0; i < 4; i++) rect(ctx, INSULATORS[i], -8.86, 0.09, 0.17, shade(K.white, FRONT, h));
  round(ctx, 0.16, -8.0, 0.52, 0.85, 0.09, shade(K.steel, FRONT, h)); // transformer
  rect(ctx, 0.16, -7.75, 0.52, 0.06, shade(K.steelDark, FRONT, h));
  ctx.strokeStyle = shade(K.steel, FRONT, h); ctx.lineWidth = 0.09;
  ctx.beginPath(); ctx.moveTo(0, -6.3); ctx.quadraticCurveTo(-0.3, -7.1, -1.7, -7.2); ctx.stroke();
  round(ctx, -2.35, -7.3, 0.8, 0.18, 0.05, shade(K.steelDark, FRONT, h));
  rect(ctx, -2.3, -7.13, 0.68, 0.07, shade(lit.night > 0.15 ? K.lamp : K.white, GLOW, h));
  if (s > 6) { // coils of dead cable
    ctx.strokeStyle = shade(K.black, FRONT, h); ctx.lineWidth = 0.035;
    ctx.beginPath();
    for (let i = 0; i < 4; i++) { ctx.moveTo(-0.02 + i * 0.05, -6.6); ctx.ellipse(-0.3 + i * 0.05, -6.6, 0.28, 0.36 + i * 0.05, 0, 0, 7); }
    ctx.stroke();
    round(ctx, -0.28, -2.75, 0.56, 0.72, 0.02, shade(FLYERS[p.seed % 3].bg, FRONT, h));
    label(ctx, FLYERS[p.seed % 3].a, 0, -2.52, 0.2, 0.5, shade(K.red, FRONT, h), s);
    label(ctx, FLYERS[p.seed % 3].b, 0, -2.24, 0.18, 0.5, shade(K.black, FRONT, h), s);
  }
  ctx.restore();
  streetGlow(ctx, POLE_X - 1.95, 7.1, z, s);
}

// ---------------------------------------------------------------------------
// Opposite carriageway
// ---------------------------------------------------------------------------
function drawCar(ctx, c) {
  if (c.z > 130 || c.z + c.len <= NEAR) return;
  const h = hazeOf(c.z), x = c.x, z0 = c.z, z1 = c.z + c.len;
  const tall = c.kind === 2 ? 3.1 : c.kind === 1 ? 2.2 : c.kind === 3 ? 1.95 : 1.45, w = c.kind === 2 ? 1.2 : 0.9;
  fillY(ctx, x - w - 0.1, x + w + 0.1, z0, z1, 0.01, 'rgba(10,10,20,0.3)');
  if (c.kind === 0) {
    box(ctx, x - w, x + w, 0.3, 0.85, z0, z1, c.c, h);
    box(ctx, x - w + 0.12, x + w - 0.12, 0.85, tall, z0 + 1.1, z1 - 0.7, K.glassDark, h);
    fillY(ctx, x - w + 0.12, x + w - 0.12, z0 + 1.4, z1 - 1, tall + 0.01, shade(c.c, TOP, h));
  } else {
    box(ctx, x - w, x + w, 0.35, tall, z0, z1, c.c, h);
    fillX(ctx, x + w, z0 + 0.6, z1 - 0.4, tall * 0.55, tall * 0.84, lit.night > 0.35 ? shade(K.lamp, SIDE, h) : shade(K.glassDark, FRONT, h));
    fillX(ctx, x + w, z0, z1, tall * 0.34, tall * 0.42, shade(K.yellow, SIDE, h));
  }
  const s = enter(ctx, x, 0, z0);
  if (!s) return;
  if (c.kind !== 0) {
    round(ctx, -w + 0.12, -tall * 0.88, w * 2 - 0.24, tall * 0.33, 0.08, shade(K.glassDark, FRONT, h));
    if (c.kind === 1) { rect(ctx, -0.45, -1.02, 0.9, 0.5, shade(K.white, TOP, h)); rect(ctx, -w, -tall - 0.12, w * 2, 0.2, shade(K.yellow, FRONT, h)); }
    if (c.kind === 2) rect(ctx, -0.9, -tall + 0.05, 1.8, 0.24, shade(K.amber, GLOW, h));
  }
  rect(ctx, -w, -0.42, w * 2, 0.12, shade(K.steelDark, FRONT, h));
  rect(ctx, -w + 0.05, -0.34, 0.3, 0.34, shade(K.rubber, FRONT, h)); rect(ctx, w - 0.35, -0.34, 0.3, 0.34, shade(K.rubber, FRONT, h));
  disc(ctx, -w + 0.22, -0.66, 0.13, shade(K.lamp, GLOW, h)); disc(ctx, w - 0.22, -0.66, 0.13, shade(K.lamp, GLOW, h));
  ctx.restore();
  if (lit.night > 0.1) for (let k = -1; k <= 1; k += 2) glow(ctx, projectX(x + k * (w - 0.22), z0), projectY(0.66, z0), s * 1.1 + 2, lit.night * 0.85);
}

// ---------------------------------------------------------------------------
// LRT-1 viaduct
// ---------------------------------------------------------------------------
const PIER_PAINT = [K.green, K.pink, K.blue, K.orange];
function drawPier(ctx, p) {
  if (p.z > FAR || p.z + 1.6 <= NEAR) return;
  const h = hazeOf(p.z), z = p.z, x0 = -4.95, x1 = -3.65;
  box(ctx, x0, x1, 0.3, 7.7, z, z + 1.6, K.concrete, h);
  fillX(ctx, x1, z, z + 1.6, 0.3, 1.5, shade(PIER_PAINT[p.seed % 4], SIDE, h));
  if (z > NEAR) {
    const s = enter(ctx, -4.3, 0, z);
    ctx.fillStyle = shade(K.concrete, FRONT, h); // hammerhead
    ctx.beginPath(); ctx.moveTo(-0.65, -7.2); ctx.lineTo(-3.3, -8.5); ctx.lineTo(-3.3, -9.02); ctx.lineTo(2.4, -9.02); ctx.lineTo(2.4, -8.5); ctx.lineTo(0.65, -7.2); ctx.closePath(); ctx.fill();
    rect(ctx, -3.3, -9.02, 5.7, 0.16, shade(K.concreteDark, FRONT, h));
    rect(ctx, -0.65, -1.5, 1.3, 1.2, shade(PIER_PAINT[p.seed % 4], FRONT, h));
    rect(ctx, -0.65, -1.58, 1.3, 0.09, shade(K.white, FRONT, h));
    if (s > 7) {
      rect(ctx, 0.34, -7.2, 0.12, 3.2, shade(K.concreteDark, FRONT, h)); rect(ctx, -0.42, -7.2, 0.08, 2.1, shade(K.concreteDark, FRONT, h));
      for (let i = 0; i < 3; i++) { // poster wall
        rect(ctx, -0.55 + i * 0.38, -2.95, 0.33, 0.46, shade(CLOTH[(p.seed + i) % 8], FRONT, h));
        rect(ctx, -0.52 + i * 0.38, -2.7, 0.27, 0.04, shade(K.white, FRONT, h));
        rect(ctx, -0.55 + i * 0.38, -2.42, 0.33, 0.46, shade(CLOTH[(p.seed + i * 3 + 1) % 8], FRONT, h));
      }
      label(ctx, 'TAFT', 0, -0.95, 0.46, 1.1, shade(K.white, FRONT, h), s);
    }
    ctx.restore();
  }
  for (let k = 7; k >= 0; k--) hedge(ctx, z + 2.6 + k * 1.75, p.seed + k * 7);
}
const santan = [K.pink, K.red, K.yellow];
function hedge(ctx, z, seed) { // clipped santan bush on the median
  if (z < NEAR || z > (state.settings.lowFps ? 45 : 85)) return;
  const s = enter(ctx, -4.05, 0.3, z), far = z > 34;
  if (!s) return;
  const h = hazeOf(z);
  for (let pass = 0; pass < (far ? 2 : 3); pass++) {
    ctx.fillStyle = shade(pass === 0 ? K.leafDark : pass === 1 ? K.leaf : K.leafLight, pass === 0 ? SIDE : FRONT, h);
    ctx.beginPath();
    const n = far ? 3 : pass === 2 ? 7 : 6;
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n, r = (pass === 0 ? 0.36 : pass === 1 ? 0.25 : 0.07) * (0.85 + noise(seed, i + pass * 8) * 0.35);
      const px = -0.75 + u * 1.5, py = (pass === 0 ? -0.3 : pass === 1 ? -0.42 : -0.35 - noise(seed, i + 30) * 0.3) - Math.sin(u * Math.PI) * 0.16;
      ctx.moveTo(px + r, py); ctx.arc(px, py, r, 0, 7);
    }
    ctx.fill();
  }
  if (!far && seed % 3) {
    ctx.fillStyle = shade(santan[seed % 3], FRONT, h);
    ctx.beginPath();
    for (let i = 0; i < 6; i++) { const px = -0.6 + noise(seed, i + 40) * 1.2, py = -0.3 - noise(seed, i + 50) * 0.42; ctx.moveTo(px + 0.06, py); ctx.arc(px, py, 0.06, 0, 7); }
    ctx.fill();
  }
  ctx.restore();
}
function drawTrain(ctx) {
  if (!train.on) return;
  const x1 = -1.8, x0 = -4.35, y0 = 10.2, y1 = 13.75; // close to the parapet, or it would hide them
  for (let i = train.cars - 1; i >= 0; i--) {
    const z0 = train.z + i * CAR, z1 = z0 + CAR - 0.7;
    if (z1 <= NEAR || z0 > 240) continue;
    const h = hazeOf(Math.max(0, z0) * 0.7), za = Math.max(z0, NEAR);
    fillX(ctx, x1, za, z1, y0, y1, shade(K.train, SIDE, h));
    fillX(ctx, x1, za, z1, 11.05, 11.5, shade(K.yellow, FRONT, h));
    fillX(ctx, x1, za, z1, y1 - 0.3, y1, shade(K.yellow, SIDE, h));
    ctx.fillStyle = lit.night > 0.2 ? shade(K.lamp, GLOW, h) : shade(K.glassDark, SIDE, h);
    ctx.beginPath();
    for (let k = 0; k < 7; k++) quadX(ctx, x1, z0 + 0.8 + k * 2.55, z0 + 2.75 + k * 2.55, 11.75, 12.9);
    ctx.fill();
    ctx.fillStyle = shade(K.steel, SIDE, h);
    ctx.beginPath();
    for (let k = 0; k < 3; k++) quadX(ctx, x1, z0 + 2.9 + k * 5.1, z0 + 4.2 + k * 5.1, 10.4, 13.05);
    ctx.fill();
    if (z1 + 0.7 < train.z + train.cars * CAR) fillX(ctx, x1 - 0.2, z1, z1 + 0.75, y0, y1 - 0.2, shade(K.ink, SIDE, h));
    if (z0 > NEAR) {
      const s = enter(ctx, (x0 + x1) / 2, 0, z0);
      round(ctx, -1.27, -y1, 2.55, y1 - y0, 0.3, shade(K.train, FRONT, h));
      if (i === 0) {
        round(ctx, -1.05, -13.4, 2.1, 1.35, 0.16, shade(K.glassDark, FRONT, h));
        rect(ctx, -1.27, -11.75, 2.55, 0.5, shade(K.yellow, FRONT, h));
        label(ctx, 'LRT 1', 0, -11.5, 0.42, 1.2, shade(K.black, FRONT, h), s);
        const tone = train.v < 0 ? K.lamp : K.tail;
        disc(ctx, -0.95, -10.95, 0.16, shade(tone, GLOW, h)); disc(ctx, 0.95, -10.95, 0.16, shade(tone, GLOW, h));
      }
      ctx.restore();
      if (i === 0 && train.v < 0) { glow(ctx, projectX(-4.0, z0), projectY(10.95, z0), s * 1.6, 0.8); glow(ctx, projectX(-2.1, z0), projectY(10.95, z0), s * 1.6, 0.8); }
    }
  }
}
function catenary(ctx) {
  const gap = 17, first = -(scroll % gap);
  for (let k = 8; k >= 0; k--) {
    const z = first + k * gap;
    const h = hazeOf(z), s = enter(ctx, -5.1, 0, z);
    if (!s) continue;
    rect(ctx, -0.08, -15.5, 0.16, 5.8, shade(K.steelDark, FRONT, h));
    rect(ctx, -1.9, -15.1, 3.9, 0.09, shade(K.steelDark, FRONT, h));
    rect(ctx, 1.95, -15.1, 0.07, 0.75, shade(K.steelDark, FRONT, h));
    ctx.restore();
  }
  ctx.strokeStyle = shade(K.ink, FRONT, 3); ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(projectX(-3.1, NEAR + 1), projectY(14.5, NEAR + 1)); ctx.lineTo(projectX(-3.1, 150), projectY(14.5, 150));
  ctx.moveTo(projectX(-3.1, NEAR + 1), projectY(15.1, NEAR + 1)); ctx.lineTo(projectX(-3.1, 150), projectY(15.1, 150));
  ctx.stroke();
}
function drawDeck(ctx) {
  const seg = 6, first = -(scroll % seg) - seg; // integer steps: no float drift at the near end
  // underside, with cross girders streaming past
  for (let k = 30; k >= 0; k--) {
    const z = first + k * seg;
    if (z + seg <= NEAR) continue;
    const h = hazeOf(Math.max(0, z));
    fillY(ctx, DECK.x0, DECK.x1, z, z + seg + 0.1, DECK.y0, shade(K.concrete, UNDER, h));
    if (z < 70) fillY(ctx, DECK.x0, DECK.x1, z, z + 0.7, DECK.y0 - 0.01, shade(K.concreteDark, UNDER, h));
  }
  // two long girders
  for (let k = 11; k >= 0; k--) {
    const z = first + k * seg;
    if (z + seg <= NEAR) continue;
    const h = hazeOf(Math.max(0, z));
    fillY(ctx, -6.9, -6.2, z, z + seg + 0.1, 8.75, shade(K.concreteLight, UNDER, h));
    fillY(ctx, -3.1, -2.4, z, z + seg + 0.1, 8.75, shade(K.concreteLight, UNDER, h));
    fillX(ctx, -2.4, z, z + seg + 0.1, 8.75, 9.02, shade(K.concreteDark, SIDE, h));
  }
  // road-side face: slab edge, parapet, joints, stains
  for (let k = 30; k >= 0; k--) {
    const z = first + k * seg;
    if (z + seg <= NEAR) continue;
    const h = hazeOf(Math.max(0, z)), i = Math.round((z + scroll) / seg), d = 0.02; // d: trim sits proud of the slab
    fillX(ctx, DECK.x1, z, z + seg + 0.1, DECK.y0, DECK.rail, shade(K.concreteLight, SIDE, h));
    if (z > 70) continue;
    fillX(ctx, DECK.x1 + d, z, z + seg + 0.1, DECK.y1 - 0.12, DECK.y1 + 0.06, shade(K.concreteLight, TOP, h));
    fillX(ctx, DECK.x1 + d, z, z + seg + 0.1, DECK.y0, DECK.y0 + 0.14, shade(K.concreteDark, SIDE, h));
    fillX(ctx, DECK.x1 + 0.03, z, z + 0.14, DECK.y0, DECK.rail, shade(K.concreteDark, SIDE, h));
    if (noise(i, 70) > 0.45) fillX(ctx, DECK.x1 + 0.03, z + 2, z + 2.5, DECK.y0 + 0.1, DECK.y1 - 0.1, shade(K.concrete, SIDE, h));
  }
}
function drawStation(ctx) {
  if (!station.on) return;
  const z0 = station.z, z1 = z0 + station.len, h = hazeOf(Math.max(0, z0)), x = -1.15;
  if (z1 <= NEAR) return;
  // canopy roof, posts, wall
  fillX(ctx, x, z0, z1, 9.35, 11.2, shade(K.cream, SIDE, h));
  fillX(ctx, x + 0.02, z0, z1, 10.4, 10.75, shade(K.yellow, FRONT, h));
  fillX(ctx, x + 0.02, z0, z1, 9.35, 9.6, shade(K.green, SIDE, h));
  fillY(ctx, DECK.x1, x, z0, z1, 9.35, shade(K.concreteDark, UNDER, h));
  for (let i = 9; i >= 0; i--) {
    const z = z0 + 0.4 + (i * (station.len - 1.2)) / 9;
    fillX(ctx, x, z, z + 0.35, 11.2, 14, shade(K.green, SIDE, h));
    if (i < 9 && z + 2 > NEAR && noise(i, 5) > 0.35) { // commuters over the wall
      const zp = Math.max(NEAR, z + 1.8), s = scaleAt(zp);
      ctx.fillStyle = shade(CLOTH[(i * 3) % 8], SIDE, h); ctx.fillRect(projectX(x - 0.5, zp) - 0.2 * s, projectY(11.75, zp), 0.4 * s, 0.6 * s);
      ctx.fillStyle = shade(K.hair, FRONT, h); ctx.beginPath(); ctx.arc(projectX(x - 0.5, zp), projectY(11.9, zp), 0.16 * s, 0, 7); ctx.fill();
    }
  }
  fillY(ctx, -8.6, x + 0.5, z0 - 0.6, z1, 14, shade(K.concreteLight, UNDER, h));
  fillX(ctx, x + 0.5, z0 - 0.6, z1, 14, 14.7, shade(K.red, SIDE, h));
  const s = enter(ctx, 0, 0, z0 - 0.6);
  if (s) {
    if (lit.night > 0.2) { rect(ctx, -8.6, -14, 8.6 + x, 2.8, shade(K.lamp, SIDE, h)); }
    rect(ctx, -8.6, -14.7, 8.6 + x + 0.5, 0.7, shade(K.red, FRONT, h)); // roof edge
    rect(ctx, -8.6, -11.2, 8.6 + x, 1.85, shade(K.cream, FRONT, h));
    rect(ctx, -8.6, -10.75, 8.6 + x, 0.35, shade(K.yellow, FRONT, h));
    // name board: a lit gantry sign reaching out over the road
    const night = lit.night > 0.3 ? GLOW : FRONT;
    rect(ctx, x, -11.75, 4.9, 0.13, shade(K.steelDark, FRONT, h));
    rect(ctx, -0.6, -11.7, 0.1, 0.7, shade(K.steelDark, FRONT, h)); rect(ctx, 3.0, -11.7, 0.1, 0.7, shade(K.steelDark, FRONT, h));
    round(ctx, -1.2, -11.2, 5, 2.05, 0.14, shade(K.white, night, h));
    round(ctx, -1.08, -11.08, 4.76, 1.81, 0.1, shade(K.green, night, h));
    rect(ctx, -1.08, -9.72, 4.76, 0.36, shade(K.yellow, night, h));
    label(ctx, station.name, 1.3, -10.4, 1.1, 4.4, shade(K.white, night, h), s);
    label(ctx, 'LRT-1 STATION', 1.3, -9.54, 0.3, 3, shade(K.green, FRONT, h), s);
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
export function drawBackground(ctx) {
  syncPaint(ctx);
  ctx.save();
  drawSky(ctx);
  drawGround(ctx);
  for (let i = left.items.length - 1; i >= 0; i--) drawLeft(ctx, nth(left, i));
  for (let pass = 0; pass < 2; pass++) { // far lane first
    for (let i = traffic.items.length - 1; i >= 0; i--) {
      const c = nth(traffic, i);
      if ((c.x < -8) === (pass === 0)) drawCar(ctx, c);
    }
  }
  catenary(ctx);
  drawTrain(ctx);
  drawDeck(ctx);
  drawStation(ctx);
  for (let i = piers.items.length - 1; i >= 0; i--) drawPier(ctx, nth(piers, i));
  for (let i = right.items.length - 1; i >= 0; i--) drawRight(ctx, nth(right, i));
  // sidewalk layer: merge gates, props and poles far to near
  let g = right.items.length - 1, p = props.items.length - 1, q = poles.items.length - 1;
  while (g >= 0 || p >= 0 || q >= 0) {
    const zg = g >= 0 ? nth(right, g).z : -999, zp = p >= 0 ? nth(props, p).z : -999, zq = q >= 0 ? nth(poles, q).z : -999;
    if (zg >= zp && zg >= zq) drawGate(ctx, nth(right, g--));
    else if (zp >= zq) drawProp(ctx, nth(props, p--));
    else { drawPole(ctx, nth(poles, q), q + 1 < poles.items.length ? nth(poles, q + 1) : null); q--; }
  }
  ctx.restore();
}

/** Lens layer over the action: soft vignette, warmer and heavier after dark. */
export function drawForeground(ctx) {
  if (!paint.vignette || state.settings.lowFps) return;
  ctx.globalAlpha = 0.45 + lit.night * 0.55;
  ctx.fillStyle = paint.vignette;
  ctx.fillRect(-30, -30, view.w + 60, view.h + 60);
  ctx.globalAlpha = 1;
}
