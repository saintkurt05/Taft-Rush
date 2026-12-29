// The real modules wired as in main.js, with every listener live and a strict fake canvas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installDom, fire, pressKey } from './fakes.js';
import { C, state, on, emit, Mode, record, seedRandom, EVENTS } from './sim.js';

const dom = installDom();
seedRandom(11);
const [engine, input, world, spawner, items, audio, ui] = await Promise.all(
  ['engine', 'input', 'world', 'spawner', 'items', 'audio', 'ui'].map((m) => import(`../src/${m}.js`)));
const $ = (id) => dom.doc.getElementById(id);
const canvas = $('game');
const stage = $('stage');
const button = (screen, act) => $(screen).querySelector(`button[data-act=${act}]`);
const actions = [];
const rec = record();
audio.initAudio();
ui.initUI();
world.initWorld();
spawner.initSpawner();
items.initItems();
input.initInput(stage, (a) => { actions.push(a); emit('input', a); });

// Contract: draw functions never emit.
let drawing = false;
for (const type of Object.keys(EVENTS)) on(type, () => { if (drawing) throw new Error(`"${type}" emitted while drawing`); });
const guard = (mod, names) => {
  const copy = { ...mod };
  for (const n of names) copy[n] = (...a) => { drawing = true; try { return mod[n](...a); } finally { drawing = false; } };
  return copy;
};
engine.initEngine(canvas, {
  world: guard(world, ['drawBackground', 'drawForeground', 'collect']),
  spawner: guard(spawner, ['collect']), items: guard(items, ['collect']), ui: guard(ui, ['drawOverlay']),
});
engine.start();

let clock = 1000;
function frames(seconds, ms = 1000 / 60) {
  for (let i = Math.round((seconds * 1000) / ms); i > 0; i--) {
    assert.ok(dom.pump((clock += ms)) > 0, 'the RAF loop keeps itself alive');
    assert.equal(canvas.getContext('2d').depth, 0, 'ctx.save and restore balance');
  }
}

test('every mode renders without a canvas error, through a whole session', () => {
  frames(1);
  assert.ok(canvas.getContext('2d').calls > 100, 'something is drawn on the title');
  emit('request:start');
  for (let i = 0; i < 40; i++) {
    state.player.invulnerable = 3;
    if (i % 6 === 2) for (const t of Object.keys(C.POWERUPS)) items.activatePower(t);
    emit('input', ['left', 'up', 'right', 'down'][i % 4]);
    frames(2.5, 1000 / (i < 25 ? 60 : 30)); // Low Power Mode switched on half way
    assert.equal(state.mode, Mode.PLAYING);
  }
  emit('setting:vhs', true); frames(1);
  emit('setting:vhs', false);
  emit('request:pause'); frames(0.5); emit('request:resume');
  state.player.invulnerable = 0; for (const t of Object.keys(C.POWERUPS)) state.power[t] = 0;
  for (let i = 0; i < 120 && state.mode === Mode.PLAYING; i++) { state.power.board = 0; frames(0.5); }
  assert.equal(state.mode, Mode.GAME_OVER, 'standing still ends the run');
  frames(2);
  emit('request:restart'); frames(1);
  assert.equal(state.mode, Mode.PLAYING);
  emit('request:menu'); frames(1);
  assert.equal(state.mode, Mode.MENU);
});

test('renders at every phone size and after rotation', () => {
  for (const [w, h] of [[320, 568], [844, 390], [430, 932], [390, 844]]) {
    Object.assign(canvas, { clientWidth: w, clientHeight: h }); Object.assign(stage, { clientWidth: w, clientHeight: h });
    globalThis.innerWidth = dom.win.innerWidth = w; globalThis.innerHeight = dom.win.innerHeight = h;
    fire(dom.win, 'resize'); fire(dom.win, 'orientationchange');
    emit('request:start'); frames(4); emit('request:menu'); frames(0.2);
    assert.ok(canvas.width <= w * C.DPR_CAP + 1, `backing store respects DPR_CAP at ${w}x${h}`);
  }
});

test('a long gap between frames is clamped', () => {
  emit('request:start'); frames(0.2);
  const before = state.runTime;
  dom.pump((clock += 60000));
  assert.ok(state.runTime - before <= C.MAX_DT + 1e-9);
  emit('request:menu');
});

test('no listener throws on any valid event, in any mode', () => {
  const samples = {
    'station': { index: 9, name: 'BACLARAN', lap: 1 }, 'tier': { index: 4, name: 'PAYDAY FRIDAY' }, 'lane': { from: 0, to: 1 },
    'jump': undefined, 'land': undefined, 'roll': undefined, 'stumble': { type: 'side', minutes: 3 },
    'nearmiss': { combo: 5, points: 50, text: 'SABIT!', x: 2 }, 'coin': { x: 0, y: 1, chain: 3 },
    'power:start': { type: 'magnet' }, 'power:end': { type: 'magnet' }, 'board:save': { type: 'bus', x: 0 },
    'popup': { text: '+25', tone: 'good', x: 0, y: 1, z: 0 }, 'fps:low': undefined, 'setting:mute': true, 'setting:vhs': true,
  };
  for (const enter of ['request:menu', 'request:start', 'request:pause']) {
    emit(enter);
    for (const [type, payload] of Object.entries(samples)) assert.doesNotThrow(() => emit(type, payload), type);
    for (let i = 0; i < 100; i++) emit('popup', { text: `+${i}`, tone: 'info', x: 0, y: 1, z: 5 });
    frames(0.5);
  }
  emit('setting:mute', false); emit('setting:vhs', false);
  emit('request:menu');
});

test('settings persist, and storage failures are swallowed', () => {
  emit('setting:mute', true);
  assert.equal(state.settings.muted, true);
  assert.notEqual(dom.storage.getItem(C.STORAGE.mute), null);
  dom.storage.failing = true;
  assert.doesNotThrow(() => { emit('setting:mute', false); emit('setting:vhs', true); emit('setting:vhs', false); });
  dom.storage.failing = false;
});

const key = (k) => { actions.length = 0; pressKey(k); return [...actions]; };
test('keyboard', () => {
  emit('request:start');
  assert.deepEqual(key('ArrowLeft'), ['left']); assert.deepEqual(key('ArrowRight'), ['right']);
  assert.deepEqual(key('ArrowUp'), ['up']); assert.deepEqual(key('ArrowDown'), ['down']);
  assert.deepEqual(key(' '), ['up'], 'space jumps while playing');
  emit('request:menu');
  key(' ');
  assert.equal(state.mode, Mode.PLAYING, 'space on the title starts');
  emit('request:menu');
  key('Enter');
  assert.equal(state.mode, Mode.PLAYING, 'enter on the title starts');
  emit('request:menu');
});

test('every way to resume counts down first, and can be called off', () => {
  const COUNT = 1.65;
  const paused = () => { emit('request:start'); frames(0.2); key('Escape'); assert.equal(state.mode, Mode.PAUSED); assert.equal($('s-pause').hidden, false); };
  const ways = {
    'TULOY button': () => button('s-pause', 'resume').click(),
    'Enter': () => key('Enter'),
    'Space': () => key(' '),
    'Escape': () => key('Escape'),
    'P': () => key('p'),
  };
  for (const [name, resume] of Object.entries(ways)) {
    paused();
    resume();
    assert.equal(state.mode, Mode.PAUSED, `${name} does not drop you straight into traffic`);
    assert.equal($('count').hidden, false, `${name} starts the countdown`);
    assert.equal($('s-pause').hidden, true);
    frames(0.1); assert.equal($('count-n').textContent, '3');
    frames(COUNT - 0.3);
    assert.equal($('count-n').textContent, '1'); assert.equal(state.mode, Mode.PAUSED);
    frames(0.4);
    assert.equal(state.mode, Mode.PLAYING, `${name} resumes after 3-2-1`);
    assert.equal($('count').hidden, true);
    emit('request:menu');
  }
  const cancels = {
    'Escape': () => key('Escape'),
    'hiding the page': () => { dom.doc.hidden = true; fire(dom.win, 'blur'); dom.doc.deliver('visibilitychange', {}); dom.doc.hidden = false; dom.doc.deliver('visibilitychange', {}); },
  };
  for (const [name, cancel] of Object.entries(cancels)) {
    paused();
    key('Enter'); frames(0.6);
    cancel();
    assert.equal($('count').hidden, true, `${name} stops the countdown`);
    assert.equal($('s-pause').hidden, false, `${name} brings the pause sheet back`);
    frames(3);
    assert.equal(state.mode, Mode.PAUSED, `${name}: still paused`);
    emit('request:menu');
  }
});

test('leaving the app pauses a run', () => {
  emit('request:start'); frames(0.2);
  dom.doc.hidden = true; dom.doc.deliver('visibilitychange', {});
  assert.equal(state.mode, Mode.PAUSED);
  dom.doc.hidden = false; dom.doc.deliver('visibilitychange', {});
  frames(1);
  assert.equal(state.mode, Mode.PAUSED, 'coming back does not resume by itself');
  emit('request:menu');
});

test('buttons: a tapped mute does not steal the space bar, HUD and game over show real values', () => {
  button('s-start', 'play').click();
  assert.equal(state.mode, Mode.PLAYING);
  const mute = button('hud', 'mute');
  const before = state.settings.muted;
  mute.focus(); mute.click();
  assert.equal(state.settings.muted, !before);
  assert.deepEqual(key(' '), ['up']);
  assert.equal(state.settings.muted, !before, 'space jumped and did not press mute');
  mute.click();
  const time = (id) => $(id).children.filter((c) => !c.hidden).map((c) => c.textContent).join(' ');
  for (const [minutes, text] of [[1.5, '1 MIN'], [59.99, '59 MINS'], [60, '1 HR 00 MINS'], [125, '2 HRS 05 MINS']]) {
    state.progressMinutes = minutes - 0.004; state.delayMinutes = 0; state.runTime = 1;
    state.stationIndex = Math.floor(minutes / 15); state.player.invulnerable = 5;
    state.progressMinutes = minutes; frames(1 / 60);
    assert.equal(time('hud-time'), text === '59 MINS' ? '1 HR 00 MINS' : text);
  }
  state.obstacles.length = 0; state.player.invulnerable = 0;
  for (let i = 0; i < 200 && state.mode === Mode.PLAYING; i++) { state.power.board = 0; frames(0.5); }
  assert.equal(state.mode, Mode.GAME_OVER);
  key('Enter');
  assert.equal(state.mode, Mode.GAME_OVER, 'a late key press does not skip the board');
  frames(1);
  const over = rec.of('run:over').at(-1);
  assert.equal($('s-over').hidden, false);
  assert.match(time('over-time'), /^\d+ HRS? \d\d MINS$/);
  assert.equal($('over-st').textContent, over.station);
  assert.equal($('over-score').textContent, over.score.toLocaleString('en-US'));
  key('Enter');
  assert.equal(state.mode, Mode.PLAYING, 'enter plays again');
  emit('request:menu'); frames(0.1);
  assert.match($('best').textContent, /PTS/);
});

test('swipes fire once, in the right direction, and taps do not', () => {
  emit('request:start');
  const swipe = (dx, dy) => {
    actions.length = 0;
    const touch = !stage.hears('pointerdown');
    const send = (phase, x, y) => {
      const pt = { identifier: 1, clientX: x, clientY: y, pageX: x, pageY: y, target: stage };
      const end = phase === 2;
      if (touch) fire(stage, ['touchstart', 'touchmove', 'touchend'][phase], { touches: end ? [] : [pt], targetTouches: end ? [] : [pt], changedTouches: [pt] });
      else fire(stage, ['pointerdown', 'pointermove', 'pointerup'][phase], { clientX: x, clientY: y });
    };
    send(0, 200, 400);
    for (let i = 1; i <= 5; i++) send(1, 200 + (dx * i) / 5, 400 + (dy * i) / 5);
    send(2, 200 + dx, 400 + dy);
    return [...actions];
  };
  assert.deepEqual(swipe(-50, 6), ['left']); assert.deepEqual(swipe(50, -6), ['right']);
  assert.deepEqual(swipe(5, -50), ['up']); assert.deepEqual(swipe(-5, 50), ['down']);
  assert.deepEqual(swipe(8, 5), [], 'a wobbly tap is not a swipe');
  emit('request:menu');
});

test('hundreds of restarts leak no listeners, obstacles or items', () => {
  emit('request:start'); frames(0.5);
  const heard = () => [dom.win, dom.doc, stage, $('ui')].map((t) => [...t.listeners.values()].reduce((n, set) => n + set.size, 0));
  const before = heard();
  let subscriptions = 0;
  const add = Set.prototype.add;
  Set.prototype.add = function (v) { if (typeof v === 'function') subscriptions++; return add.call(this, v); };
  const objects = new Set();
  try {
    for (let i = 0; i < 300; i++) {
      emit(i % 3 ? 'request:restart' : 'request:menu'); emit('request:start');
      for (let k = 0; k < 20; k++) dom.pump((clock += 33));
      for (const o of state.obstacles) objects.add(o);
      for (const o of state.items) objects.add(o);
    }
  } finally { Set.prototype.add = add; }
  assert.equal(subscriptions, 0, 'no listener is added by a restart');
  assert.deepEqual(heard(), before);
  assert.ok(objects.size < 260, `${objects.size} pooled objects`);
  emit('request:menu');
});

test('a phone capped at a steady 30 fps keeps full sharpness, a struggling one is helped once', () => {
  assert.equal(state.settings.lowFps, false);
  emit('request:start'); state.player.invulnerable = 60;
  frames(8, 1000 / 30);
  assert.equal(state.settings.lowFps, false, 'Low Power Mode is not a slow phone');
  assert.equal(canvas.width, canvas.clientWidth * C.DPR_CAP);
  for (let i = 0; i < 200; i++) dom.pump((clock += i % 3 ? 24 : 52));
  assert.equal(state.settings.lowFps, true, 'uneven slow frames are');
  assert.equal(rec.count('fps:low'), 1 + 3, 'once, plus the three samples emitted by the listener test');
  assert.ok(canvas.width <= canvas.clientWidth * 1.25 + 1);
  emit('request:menu');
});

test('every event emitted in this session matched the contract', () => {
  assert.deepEqual(rec.invalid.slice(0, 5), []);
});
