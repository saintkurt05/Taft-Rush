// audio.js swallows its own errors by design, so this strict fake records them first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installDom, fire } from './fakes.js';
import { C, state, emit, Mode } from './sim.js';

const dom = installDom();
const errors = [];
const fail = (m) => { errors.push(m); throw new Error(m); };
const contexts = [];

class Param {
  constructor(v = 0) { this.v = v; }
  get value() { return this.v; }
  set value(v) { if (!Number.isFinite(v)) fail(`param = ${v}`); this.v = v; }
  at(name, v, t) { if (!Number.isFinite(v) || !(t >= 0) || !Number.isFinite(t)) fail(`${name}(${v}, ${t})`); this.v = v; }
  setValueAtTime(v, t) { this.at('setValueAtTime', v, t); }
  linearRampToValueAtTime(v, t) { this.at('linearRamp', v, t); }
  exponentialRampToValueAtTime(v, t) { if (!(v > 0)) fail(`exponentialRamp to ${v}`); this.at('exponentialRamp', v, t); }
  cancelScheduledValues() {}
}
class Node {
  constructor(ctx) {
    this.ctx = ctx; this.wired = 0;
    for (const p of ['gain', 'frequency', 'Q', 'pan', 'delayTime', 'threshold', 'knee', 'ratio', 'attack', 'release', 'detune', 'playbackRate']) this[p] = new Param();
  }
  connect(to) { if (!to) fail('connect to nothing'); this.wired++; this.ctx.wires++; return to; }
  disconnect() { this.ctx.wires -= this.wired; this.wired = 0; }
  start(t = 0) { if (!(t >= 0)) fail(`start(${t})`); this.ctx.sources.push(this); this.end = Infinity; }
  stop(t) { if (!(t >= 0)) fail(`stop(${t})`); this.end = t; }
}
class FakeAudio {
  constructor() { this.state = 'suspended'; this.currentTime = 0; this.sampleRate = 44100; this.wires = 0; this.sources = []; this.destination = new Node(this); contexts.push(this); }
  change(s) { if (this.state !== s) { this.state = s; this.onstatechange?.(); } return Promise.resolve(); }
  resume() { return this.change('running'); }
  suspend() { return this.change('suspended'); }
  close() { return this.change('closed'); }
  createBuffer(_c, n) { const d = new Float32Array(n); return { getChannelData: () => d, duration: n / 44100 }; }
}
for (const n of ['Gain', 'DynamicsCompressor', 'BiquadFilter', 'Delay', 'Oscillator', 'BufferSource', 'StereoPanner']) FakeAudio.prototype[`create${n}`] = function () { return new Node(this); };
dom.win.AudioContext = FakeAudio;

let ticker = null;
globalThis.setInterval = (fn) => { ticker = fn; return { unref() {} }; };
globalThis.clearInterval = () => { ticker = null; };
const { initAudio } = await import('../src/audio.js');

function advance(seconds) {
  const ctx = contexts.at(-1);
  for (let t = 0; t < seconds; t += 0.05) {
    if (ctx.state === 'running') ctx.currentTime += 0.05;
    ctx.sources = ctx.sources.filter((s) => { if (s.end > ctx.currentTime && s.end !== Infinity) return true; s.onended?.(); return false; });
    ticker?.();
  }
}
const mode = (m) => { const prev = state.mode; state.mode = m; emit('mode', { mode: m, prev }); };

test('nothing is created before a user gesture, then every gesture type is enough', () => {
  initAudio();
  emit('jump');
  assert.equal(contexts.length, 0);
  fire(dom.doc.body, 'touchend');
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].state, 'running');
  assert.ok(ticker, 'music runs');
});

test('every sound plays with valid parameters and frees its nodes', () => {
  const ctx = contexts[0];
  mode(Mode.PAUSED); emit('request:pause'); advance(3); // let the title music ring out
  const idle = ctx.wires;
  const sounds = [
    ['coin', { x: 0, y: 1, chain: 1 }], ['coin', { x: 0, y: 1, chain: 40 }], ['lane', { from: 0, to: 1 }], ['jump'], ['land'], ['roll'],
    ['stumble', { type: 'cone', minutes: 3 }], ['stumble', { type: 'puddle', minutes: 3 }], ['stumble', { type: 'side', minutes: 3 }],
    ...[2, -2, 0, 2].map((x) => ['nearmiss', { combo: 1, points: 25, text: 'SABIT!', x }]), ['station', { index: 1, name: 'EDSA', lap: 0 }],
    ...Object.keys(C.POWERUPS).flatMap((type) => [['power:start', { type }], ['power:end', { type }]]),
    ['board:save', { type: 'bus', x: 2 }], ['crash', { type: 'bus', x: -2 }], ['request:start'],
  ];
  for (const [type, payload] of sounds) {
    const before = ctx.sources.length;
    emit(type, payload);
    assert.ok(ctx.sources.length > before, `${type} is audible`);
    advance(3);
    assert.equal(ctx.wires, idle, `${type} leaves nodes connected`);
  }
  assert.deepEqual(errors, []);
});

test('music plays at every tier and is silent while paused', () => {
  const ctx = contexts[0];
  mode(Mode.PLAYING); emit('run:start');
  for (let tier = 0; tier < 5; tier++) { state.tier = tier; advance(20); assert.ok(ctx.sources.length > 0); }
  state.tier = 0;
  mode(Mode.PAUSED); advance(2);
  assert.equal(ctx.sources.length, 0);
  assert.deepEqual(errors, []);
});

test('hiding the page suspends sound; mute persists; an interruption recovers on a tap', () => {
  const ctx = contexts[0];
  dom.doc.hidden = true; dom.doc.deliver('visibilitychange', {});
  assert.equal(ctx.state, 'suspended'); assert.equal(ticker, null);
  dom.doc.hidden = false; dom.doc.deliver('visibilitychange', {});
  assert.equal(ctx.state, 'running');
  emit('setting:mute', true);
  assert.equal(dom.storage.getItem(C.STORAGE.mute), '1');
  emit('jump'); assert.equal(ctx.sources.length, 0, 'muted means silent');
  emit('setting:mute', false);
  ctx.state = 'interrupted';
  fire(dom.doc.body, 'touchend');
  assert.equal(ctx.state, 'running');
});
