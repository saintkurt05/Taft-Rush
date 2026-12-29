import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, seedRandom, C, DT, state, Mode, emit } from './sim.js';

const G = await boot();
const { rec } = G;
const p = state.player;
const P = C.PLAYER;
const RATES = [1 / 30, 1 / 60, 1 / 120];
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (+-${tol})`);
/** near-face z that reaches the player's front in `seconds` at the current speed */
const zIn = (seconds) => state.speed * seconds + P.hitDepth / 2;
const press = (a) => emit('input', a);

test.afterEach(() => { assert.deepEqual(rec.invalid.splice(0), [], 'event payloads match the contract'); });

test('menu scrolls gently, start and pause change mode with events', () => {
  assert.equal(state.mode, Mode.MENU);
  G.run(0.5);
  assert.equal(state.speed, 6);
  assert.equal(state.runTime, 0);
  rec.clear();
  emit('request:start');
  assert.deepEqual(rec.of('mode'), [{ mode: 'PLAYING', prev: 'MENU' }]);
  assert.equal(rec.count('run:start'), 1);

  G.place('jeepney', 1, 40);
  G.run(0.5);
  press('pause');
  assert.equal(state.mode, Mode.PAUSED);
  const frozen = JSON.stringify([state.runTime, state.distance, state.score, state.commuteMinutes, state.obstacles[0].z, p]);
  G.run(1);
  press('left');
  G.run(0.2);
  assert.equal(JSON.stringify([state.runTime, state.distance, state.score, state.commuteMinutes, state.obstacles[0].z, p]), frozen, 'nothing moves while paused');
  press('pause');
  assert.equal(state.mode, Mode.PAUSED, 'the engine never resumes by itself: ui counts down first');
  emit('request:resume');
  assert.equal(state.mode, Mode.PLAYING);
  G.run(0.3);
  assert.equal(p.lane, 0, 'a swipe made while paused is not replayed');
  emit('request:pause'); assert.equal(state.mode, Mode.PAUSED);
  emit('request:resume'); assert.equal(state.mode, Mode.PLAYING);
  emit('request:menu'); assert.equal(state.mode, Mode.MENU);
});

test('jump, land and roll have the configured feel at 30, 60 and 120 fps', () => {
  for (const dt of RATES) {
    G.start();
    press('up');
    let apex = 0; let air = 0;
    G.tick(dt, G.quiet);
    assert.equal(p.grounded, false, 'leaves the ground on the next tick');
    for (let t = dt; !p.grounded && t < 2; t += dt) { apex = Math.max(apex, p.y); air = t; G.tick(dt, G.quiet); }
    near(apex, 1.536, 0.17, `apex at dt=${dt}`);
    near(air, 0.64, 1.5 * dt + 0.01, `air time at dt=${dt}`);
    assert.equal(p.y, 0);
    assert.equal(rec.count('jump'), 1); assert.equal(rec.count('land'), 1);

    press('down');
    G.tick(dt, G.quiet);
    assert.ok(p.rolling > 0);
    let roll = dt;
    while (p.rolling > 0 && roll < 2) { G.tick(dt, G.quiet); roll += dt; }
    near(roll, P.rollTime, 1.5 * dt + 0.01, `roll time at dt=${dt}`);
    assert.equal(rec.count('roll'), 1);
  }
});

test('lane changes take laneTime, are evented, and stop at the kerb', () => {
  for (const dt of RATES) {
    G.start();
    press('left');
    let t = 0;
    do { G.tick(dt, G.quiet); t += dt; } while (p.laneT < 1 && t < 1);
    near(t, P.laneTime, 1.5 * dt, `lane time at dt=${dt}`);
    near(p.x, -C.LANE_WIDTH, 0.02, 'x');
    assert.deepEqual(rec.of('lane'), [{ from: 0, to: -1 }]);
    press('left');
    G.run(0.4, dt);
    assert.equal(p.lane, -1); near(p.x, -C.LANE_WIDTH, 0.02, 'stays on the road');
    assert.equal(rec.count('lane'), 1);
  }
});

test('swipes are buffered for bufferTime and no longer', () => {
  G.start();
  press('right'); G.run(0.3);
  press('left'); G.run(0.05); press('left'); G.run(0.45);
  assert.equal(p.lane, -1, 'double swipe crosses two lanes');

  G.start();
  press('up'); G.run(0.5); press('up'); G.run(0.3);
  assert.equal(rec.count('jump'), 2, 'late swipe jumps again on landing');

  G.start();
  press('up'); G.run(0.1); press('up'); G.run(0.8);
  assert.equal(rec.count('jump'), 1, 'stale swipe expires');

  G.start();
  press('up'); G.run(0.25); press('down');
  let t = 0.25; while (!p.grounded && t < 1) { G.tick(DT, G.quiet); t += DT; }
  assert.ok(t < 0.45, `swipe down in the air falls fast, landed at ${t.toFixed(2)}`);
});

test('running into each obstacle does what the catalogue says', () => {
  for (const [type, def] of Object.entries(C.OBSTACLES)) {
    for (const dt of [1 / 30, 1 / 60]) {
      const lane = type === 'pillar' ? -1 : 0;
      G.start();
      if (lane) { press('left'); G.run(0.3); }
      state.combo = 3;
      G.place(type, lane, zIn(0.3));
      G.run(1.2, dt);
      if (def.hit === 'crash') {
        assert.equal(state.mode, Mode.GAME_OVER, `${type} kills`);
        assert.equal(state.crashedInto, type);
        assert.equal(rec.of('crash').length, 1); assert.equal(rec.of('crash')[0].type, type);
        assert.equal(rec.of('run:over').length, 1); assert.equal(rec.of('run:over')[0].crashedInto, type);
        assert.equal(state.delayMinutes, 0);
      } else {
        assert.equal(state.mode, Mode.PLAYING, `${type} is survivable`);
        assert.equal(state.delayMinutes, 3, `${type} costs exactly 3 minutes once`);
        assert.deepEqual(rec.of('stumble'), [{ type, minutes: 3 }]);
        assert.equal(state.combo, 0, 'combo lost');
        assert.ok(rec.of('popup').some((x) => x.text === '+3 MINS DELAY' && x.tone === 'bad'));
        near(state.commuteMinutes, state.progressMinutes + 3, 1e-6, 'commute includes delay');
      }
    }
  }
});

test('every listed avoid move works, and the wrong one does not', () => {
  const dodge = (type, move, dt) => {
    const lane = type === 'pillar' ? -1 : 0;
    G.start();
    if (lane) { press('left'); G.run(0.3); }
    G.place(type, lane, zIn(0.4));
    G.run(move === 'lane' ? 0 : 0.2, dt);
    press({ lane: 'right', jump: 'up', roll: 'down' }[move]);
    G.run(1.2, dt);
    return state.mode === Mode.PLAYING && state.delayMinutes === 0;
  };
  for (const [type, def] of Object.entries(C.OBSTACLES)) {
    for (const dt of RATES) {
      for (const move of ['lane', 'jump', 'roll']) {
        assert.equal(dodge(type, move, dt), def.avoid.includes(move), `${move} against ${type} at dt=${dt}`);
      }
    }
  }
});

test('running beside traffic is safe and earns nothing', () => {
  for (const type of Object.keys(C.OBSTACLES)) {
    G.start();
    G.place(type, -1, zIn(0.3));
    if (type !== 'pillar') G.place(type, 1, zIn(0.3));
    G.run(1.5);
    assert.equal(state.mode, Mode.PLAYING, type);
    assert.equal(state.delayMinutes, 0, type);
    assert.equal(rec.count('nearmiss'), 0, `parked ${type} beside the player is not a near miss`);
  }
});

test('stumble grace: a second stumble inside 0.7 s is ignored, a later one counts', () => {
  G.start();
  G.place('cone', 0, zIn(0.2)); G.place('cone', 0, zIn(0.55));
  G.run(0.9);
  assert.equal(state.delayMinutes, 3);
  G.run(0.4);
  G.place('puddle', 0, zIn(0.2));
  G.run(0.5);
  assert.equal(state.delayMinutes, 6);
});

test('stumble grace does not protect from a jeepney', () => {
  G.start();
  G.place('cone', 0, zIn(0.2)); G.place('jeepney', 0, zIn(0.5));
  G.run(1);
  assert.equal(state.mode, Mode.GAME_OVER);
});

test('swiping into the side of a bus bounces back; twice in a row crashes', () => {
  for (const dt of RATES) {
    G.start();
    G.place('bus', 1, -4, { len: 60 });
    press('right');
    G.run(0.4, dt);
    assert.equal(state.mode, Mode.PLAYING, `first scrape is survivable at dt=${dt}`);
    assert.equal(p.lane, 0); near(p.x, 0, 0.05, 'back in the lane');
    assert.deepEqual(rec.of('stumble'), [{ type: 'side', minutes: 3 }]);
    assert.equal(state.delayMinutes, 3);
    press('right');
    G.run(0.4, dt);
    assert.equal(state.mode, Mode.GAME_OVER, 'second scrape inside the grace window crashes');
  }
  G.start();
  G.place('bus', 1, -4, { len: 60 });
  press('right'); G.run(1.3);
  press('right'); G.run(0.4);
  assert.equal(state.mode, Mode.PLAYING, 'scrapes further apart only cost time');
  assert.equal(state.delayMinutes, 6);
});

test('changing lanes into the FRONT of a bus is a crash, not a scrape', () => {
  G.start();
  G.place('bus', 1, zIn(0.3));
  press('right');
  G.run(0.8);
  assert.equal(state.mode, Mode.GAME_OVER);
});

test('skateboard absorbs one crash', () => {
  G.start();
  G.items.activatePower('board');
  assert.deepEqual(rec.of('power:start'), [{ type: 'board' }]);
  near(state.power.board, C.POWERUPS.board.duration, 0.1, 'board duration');
  G.run(0.5);
  const jeep = G.place('jeepney', 0, zIn(0.3));
  G.place('tricycle', 0, zIn(1.0));
  G.run(1.4);
  assert.equal(state.mode, Mode.PLAYING, 'saved, then invulnerable through the tricycle');
  assert.equal(jeep.cleared, true);
  assert.equal(state.power.board, 0);
  assert.equal(rec.of('board:save').length, 1); assert.equal(rec.of('board:save')[0].type, 'jeepney');
  assert.deepEqual(rec.of('power:end'), [{ type: 'board' }]);
  G.run(1);
  G.place('jeepney', 0, zIn(0.2));
  G.run(0.6);
  assert.equal(state.mode, Mode.GAME_OVER, 'protection wears off');
});

test('power-ups expire on time, once, and double doubles', () => {
  for (const [type, def] of Object.entries(C.POWERUPS)) {
    G.start();
    G.items.activatePower(type);
    G.run(def.duration - 0.2);
    assert.ok(state.power[type] > 0, `${type} still on`);
    if (type === 'double') assert.equal(state.multiplier, 2);
    G.run(0.4);
    assert.equal(state.power[type], 0);
    assert.deepEqual(rec.of('power:end'), [{ type }]);
    assert.equal(state.multiplier, 1);
  }
});

test('a last-moment dodge is one near miss; combos build, cap and time out', () => {
  G.start();
  G.place('jeepney', 0, zIn(0.22));
  press('left');
  G.run(1.2);
  assert.equal(state.mode, Mode.PLAYING);
  assert.equal(rec.count('nearmiss'), 1);
  assert.equal(state.combo, 1);

  G.start();
  G.place('jeepney', 0, zIn(1.6));
  press('left');
  G.run(2.4);
  assert.equal(rec.count('nearmiss'), 0, 'leaving the lane early is not a near miss');

  G.start();
  const o = G.place('jeepney', 1, -3);
  const before = state.score;
  G.items.registerNearMiss(o);
  G.tick(DT, G.quiet);
  assert.ok(state.score - before >= C.SCORE.nearMiss, 'near miss scores');
  for (let i = 1; i < C.SCORE.comboStep; i++) G.items.registerNearMiss(o);
  G.tick(DT, G.quiet);
  assert.equal(state.combo, 5); assert.equal(state.multiplier, 2);
  for (let i = 0; i < 60; i++) G.items.registerNearMiss(o);
  G.tick(DT, G.quiet);
  assert.equal(state.multiplier, C.SCORE.comboMax);
  G.run(C.SCORE.comboTimeout + 0.3);
  assert.equal(state.combo, 0); assert.equal(state.multiplier, 1);
});

test('no tunnelling at top speed, slow frames, or against oncoming traffic', () => {
  G.startAtTier(4);
  assert.ok(state.speed > 27, `top speed reached, got ${state.speed}`);
  for (const [type, def] of Object.entries(C.OBSTACLES)) {
    if (type === 'pillar') continue;
    for (const vz of [0, -14]) {
      for (let phase = 0; phase < 12; phase++) {
        G.startAtTier(4);
        G.place(type, 0, 8 + phase * 0.23, { vz });
        G.run(0.8, C.MAX_DT);
        if (def.hit === 'crash') assert.equal(state.mode, Mode.GAME_OVER, `${type} vz=${vz} phase ${phase} tunnelled`);
        else assert.equal(state.delayMinutes, 3, `${type} vz=${vz} phase ${phase} tunnelled`);
      }
    }
  }
});

test('stations, tiers, clock and score progress and wrap past CENTRAL', () => {
  G.start();
  let lastSpeed = 0;
  for (let i = 0; i < 200 / DT; i++) {
    G.tick(DT, G.quiet);
    assert.ok(state.speed >= lastSpeed - 1e-9, 'speed only climbs'); lastSpeed = state.speed;
    near(state.commuteMinutes, state.progressMinutes + state.delayMinutes, 1e-6, 'clock');
  }
  near(state.speed, 28, 0.1, 'top speed');
  const stations = rec.of('station');
  assert.ok(stations.length >= 12);
  stations.forEach((s, i) => assert.equal(s.index, i + 1, 'stations arrive in order'));
  assert.equal(stations[7].name, 'CENTRAL'); assert.equal(stations[8].name, 'BACLARAN');
  assert.equal(stations[8].lap, stations[7].lap + 1, 'lap increments at the wrap');
  assert.deepEqual(rec.of('tier').map((t) => t.index), [1, 2, 3, 4]);
  near(state.score, 200 * C.SCORE.perSecond, 25, 'passive score');
  assert.equal(state.stationIndex, Math.floor(state.progressMinutes / C.STATION_INTERVAL));

  G.start();
  state.delayMinutes = 40;
  G.run(5);
  assert.equal(rec.count('station'), 0, 'delays never move you up the line');
});

test('the same run gives the same result at any frame rate', () => {
  const results = [...RATES, 'mixed'].map((rate) => {
    G.start();
    G.place('barrier', 0, 40); G.place('overhead', 0, 62); G.place('cone', 0, 85); G.place('jeepney', -1, 100);
    const script = [[2.6, 'up'], [4.1, 'down'], [5.75, 'right'], [6.6, 'left']];
    let t = 0; let i = 0;
    const lanes = [];
    while (t < 20 - 1e-9) {
      while (script.length && script[0][0] <= t + 1e-9) press(script.shift()[1]);
      const dt = rate === 'mixed' ? [1 / 30, 1 / 60, 1 / 120, 1 / 120][i++ % 4] : rate;
      G.tick(dt, G.quiet); t += dt;
      lanes.push(p.lane);
    }
    assert.equal(state.mode, Mode.PLAYING, `survives at ${rate}`);
    return { distance: state.distance, minutes: state.commuteMinutes, score: state.score, speed: state.speed, delay: state.delayMinutes, lane: p.lane, t };
  });
  const ref = results[1];
  for (const r of results) {
    near(r.distance, ref.distance, ref.distance * 0.005, 'distance');
    near(r.minutes, ref.minutes, 0.15, 'minutes');
    near(r.speed, ref.speed, 0.1, 'speed');
    near(r.score, ref.score, 5, 'score');
    assert.equal(r.delay, ref.delay); assert.equal(r.lane, ref.lane);
  }
});

test('best is the highest score, is persisted, and survives a broken localStorage', () => {
  const crashWith = (score) => {
    G.start();
    state.score = score;
    G.place('jeepney', 0, zIn(0.2));
    G.run(0.6);
    assert.equal(state.mode, Mode.GAME_OVER);
    return rec.of('run:over')[0];
  };
  G.dom.storage.clear(); state.best = null;
  assert.equal(crashWith(5000).isBest, true);
  const saved = JSON.parse(G.dom.storage.getItem(C.STORAGE.best));
  assert.deepEqual(Object.keys(saved).sort(), ['minutes', 'score', 'station']);
  assert.ok(saved.score >= 5000 && saved.station === 'BACLARAN');
  assert.deepEqual(state.best, saved);
  assert.equal(crashWith(100).isBest, false);
  assert.deepEqual(JSON.parse(G.dom.storage.getItem(C.STORAGE.best)), saved, 'a worse run does not overwrite');
  G.dom.storage.failing = true;
  assert.equal(crashWith(9000).isBest, true, 'private mode still tracks the session best');
  G.dom.storage.failing = false;
  assert.ok(state.best.score >= 9000);
});

test('furthest station stays CENTRAL after the route loops', () => {
  for (const [index, name] of [[0, 'BACLARAN'], [4, 'VITO CRUZ'], [8, 'CENTRAL'], [9, 'CENTRAL'], [22, 'CENTRAL']]) {
    G.start();
    state.stationIndex = index;
    state.currentStation = C.STATIONS[index % C.STATIONS.length];
    state.progressMinutes = index * C.STATION_INTERVAL;
    G.place('jeepney', 0, zIn(0.2));
    G.run(0.6);
    assert.equal(rec.of('run:over')[0].station, name);
  }
});

test('game over freezes the run and ignores gameplay input', () => {
  G.start();
  G.place('bus', 0, zIn(0.2));
  G.run(0.5);
  assert.equal(state.speed, 0); assert.equal(p.dead, true);
  const before = [state.score, state.commuteMinutes, state.runTime, state.distance];
  press('left'); press('up'); press('pause');
  G.run(1);
  assert.equal(state.mode, Mode.GAME_OVER);
  assert.deepEqual([state.score, state.commuteMinutes, state.runTime, state.distance], before);
  assert.equal(rec.count('run:over'), 1); assert.equal(rec.count('crash'), 1);
});

test('restart restores every field and keeps best and settings', () => {
  const RUN_KEYS = Object.keys(state).filter((k) => !['time', 'settings', 'best', 'mode', 'obstacles', 'items'].includes(k));
  const snap = () => JSON.stringify(RUN_KEYS.map((k) => [k, state[k]]));
  seedRandom(4);
  G.start();
  const fresh = snap();
  for (const from of ['GAME_OVER', 'PAUSED']) {
    Object.assign(state.settings, { muted: true, vhs: true });
    for (const t of Object.keys(C.POWERUPS)) G.items.activatePower(t);
    press('left');
    for (let i = 0; i < 900 && state.mode === Mode.PLAYING; i++) {
      if (from === 'PAUSED') p.invulnerable = 5; // nobody is steering, so do not crash first
      G.tick();
    }
    G.items.registerNearMiss(G.place('jeepney', 1, 5));
    state.delayMinutes += 9;
    if (from === 'PAUSED') { // with a lane change, a jump and a buffered swipe of each still pending
      assert.equal(p.lane, -1);
      press('right'); press('right'); press('up'); press('up');
      emit('request:pause');
    } else {
      state.power.board = 0; p.invulnerable = 0;
      for (let i = 0; i < 300 && state.mode === Mode.PLAYING; i++) {
        G.place('bus', p.lane, 0.5); G.tick(DT, G.quiet); state.power.board = 0; p.invulnerable = 0;
      }
    }
    assert.equal(state.mode, from);
    const best = structuredClone(state.best);
    rec.clear();
    emit('request:restart');
    assert.equal(state.mode, Mode.PLAYING);
    assert.equal(rec.count('run:start'), 1);
    assert.equal(snap(), fresh, `clean slate after restart from ${from}`);
    assert.ok(state.obstacles.every((o) => o.z > 2.4 * C.SPEED_TIERS[0].speed), 'no leftover obstacles');
    assert.equal(state.items.filter((i) => i.z < 20).length, 0, 'no leftover items');
    assert.deepEqual(state.best, best);
    assert.equal(state.settings.muted, true); assert.equal(state.settings.vhs, true);
    G.run(1);
    assert.equal(p.lane, 0, 'no buffered input leaks into the new run');
    assert.equal(rec.count('jump') + rec.count('lane') + rec.count('stumble'), 0);
    emit('request:menu'); emit('request:start');
  }
});
