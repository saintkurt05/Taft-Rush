import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, seedRandom, Bot, describe, C, DT, state, Mode } from './sim.js';

const G = await boot();
const CAP = 300; // seconds; CENTRAL is about 95 s in
const CENTRAL_MINUTES = 8 * C.STATION_INTERVAL;

function play(seed, options, dt = DT) {
  seedRandom(seed);
  G.start();
  const bot = new Bot(options);
  let maxItems = 0;
  let firstHit = null; let scene = '';
  while (state.runTime < CAP && state.mode === Mode.PLAYING) {
    bot.act(dt);
    const before = describe(state.obstacles);
    G.tick(dt);
    maxItems = Math.max(maxItems, state.items.length);
    if (firstHit === null && (G.rec.count('board:save') || state.mode === Mode.GAME_OVER)) { firstHit = state.runTime; scene = before; }
    if (G.rec.log.length > 400) G.rec.log.splice(0, 300);
    for (const k of ['speed', 'distance', 'score', 'commuteMinutes', 'multiplier']) assert.ok(Number.isFinite(state[k]), `${k} is ${state[k]}`);
    for (const k of ['x', 'y', 'vy', 'tilt', 'runPhase']) assert.ok(Number.isFinite(state.player[k]), `player.${k}`);
    assert.ok(Math.abs(state.player.x) <= C.LANE_WIDTH + 0.4, 'player stays on the road');
    assert.ok(state.speed <= 28 * C.POWERUPS.board.speedBoost + 0.01);
  }
  return { seed, time: firstHit ?? state.runTime, clean: firstHit === null, minutes: state.progressMinutes, coins: state.coins, delay: state.delayMinutes, maxItems, scene, into: state.crashedInto };
}

const median = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];
function report(t, name, runs) {
  t.diagnostic(`${name}: ${runs.length} runs, ${runs.filter((r) => r.clean).length} untouched for ${CAP}s, `
    + `first contact min ${Math.min(...runs.map((r) => r.time)).toFixed(0)}s median ${median(runs.map((r) => r.time)).toFixed(0)}s, `
    + `Taft minutes min ${Math.min(...runs.map((r) => r.minutes)).toFixed(0)} median ${median(runs.map((r) => r.minutes)).toFixed(0)}, median coins ${median(runs.map((r) => r.coins))}`);
}

test('a careful bot survives past CENTRAL on every seed (skateboard saves count as failures)', (t) => {
  const runs = Array.from({ length: 40 }, (_, i) => play(100 + i, {}));
  report(t, 'careful', runs);
  const failed = runs.filter((r) => !r.clean);
  const detail = failed.slice(0, 3).map((r) => `seed ${r.seed} at ${r.time.toFixed(1)}s into ${r.into}\n    ${r.scene}`).join('\n');
  assert.ok(runs.every((r) => r.minutes > CENTRAL_MINUTES), `every run passes CENTRAL\n${detail}`);
  assert.ok(failed.length <= 2, `${failed.length}/40 runs hit something\n${detail}`);
  assert.ok(median(runs.map((r) => r.coins)) >= 20, 'coins lie on sensible paths');
  assert.ok(Math.max(...runs.map((r) => r.maxItems)) <= 150, 'items are bounded');
});

test('a sloppy bot with up to 120 ms of extra lag usually still reaches CENTRAL', (t) => {
  const runs = Array.from({ length: 30 }, (_, i) => play(900 + i, { margin: 0.12, maxDelay: 0.12 }));
  report(t, 'sloppy', runs);
  assert.ok(median(runs.map((r) => r.minutes)) > CENTRAL_MINUTES);
});

test('the game is equally fair at 30 fps', (t) => {
  const runs = Array.from({ length: 10 }, (_, i) => play(2000 + i, {}, 1 / 30));
  report(t, '30 fps', runs);
  assert.ok(runs.every((r) => r.minutes > CENTRAL_MINUTES));
});

test('difficulty is real: a player who never moves dies early', () => {
  for (let seed = 1; seed <= 20; seed++) {
    seedRandom(seed);
    G.start();
    while (state.runTime < 90 && state.mode === Mode.PLAYING) G.tick();
    assert.equal(state.mode, Mode.GAME_OVER, `seed ${seed} survived 90s standing still`);
  }
});

test('all events seen in real play match the contract', () => {
  assert.deepEqual(G.rec.invalid.slice(0, 5), []);
});
