import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, seedRandom, Timeline, describe, C, DT, state, Mode, resetRun, emit } from './sim.js';

const G = await boot();
const { PATTERNS, isPatternSolvable, resetSpawner, updateSpawner } = G.spawner;
const REACTION = 0.05; // seconds of padding on both ends of every obstacle

/** Drive updateSpawner alone at a fixed tier. Calls visit(tick) after each update. */
function drive(tier, seconds, seed, visit) {
  seedRandom(seed);
  resetRun(); resetSpawner();
  state.mode = Mode.PLAYING;
  const n = Math.round(seconds / DT);
  for (let k = 0; k < n; k++) {
    state.tier = tier;
    state.speed = C.SPEED_TIERS[tier].speed;
    state.runTime += DT; state.time += DT;
    state.distance += state.speed * DT;
    updateSpawner(DT);
    visit(k);
  }
  state.mode = Mode.MENU;
  return n;
}

function assertSolvable(label, n, snapshots, timeline) {
  timeline.finish();
  const dead = timeline.deadEnds();
  assert.equal(dead.length, 0, `${label}: ${dead.length} unavoidable crash(es) in ${(n * DT).toFixed(0)}s. First at ${((dead[0] ?? 0) * DT).toFixed(2)}s:\n    ${snapshots.get(Math.floor((dead[0] ?? 0) / 30)) ?? ''}`);
}

test('pattern catalogue is well formed', () => {
  assert.equal(new Set(PATTERNS.map((p) => p.id)).size, PATTERNS.length, 'ids are unique');
  for (const p of PATTERNS) {
    assert.ok(Number.isInteger(p.minTier) && p.minTier >= 0 && p.minTier <= 4, `${p.id} minTier`);
    assert.ok(p.rows.length > 0, `${p.id} rows`);
    for (const [i, row] of p.rows.entries()) {
      assert.ok(Number.isFinite(row.gap) && row.gap >= 0, `${p.id} row ${i} gap`);
      if (i > 0) assert.ok(row.gap >= 0.55, `${p.id} row ${i} gap ${row.gap} is below the human floor`);
      assert.equal(row.cells.length, 3);
      for (const c of row.cells) assert.ok(c === null || Object.hasOwn(C.OBSTACLES, c), `${p.id} cell ${c}`);
      assert.ok(row.cells[1] !== 'pillar' && row.cells[2] !== 'pillar', `${p.id}: pillar outside lane -1`);
      assert.ok(row.cells.some((c) => c === null || c === 'barrier' || c === 'overhead'), `${p.id} row ${i} is a wall`);
    }
    assert.equal(isPatternSolvable(p), true, `${p.id} is reported unsolvable`);
  }
  assert.ok(PATTERNS.filter((p) => p.minTier === 0).length >= 3, 'variety from the start');
});

test('isPatternSolvable rejects impossible patterns', () => {
  const pat = (...rows) => ({ id: 'bad', minTier: 0, rows });
  const row = (gap, ...cells) => ({ gap, cells });
  const impossible = {
    'solid wall': pat(row(1, 'jeepney', 'bus', 'tricycle')),
    'stumble is the only way': pat(row(1, 'cone', 'bus', 'jeepney')),
    'puddle is the only way': pat(row(1, 'bus', 'puddle', 'bus')),
    'two lanes in a blink': pat(row(1, null, 'bus', 'bus'), row(0.1, 'bus', 'bus', null)),
    'wall after an easy row': pat(row(1, null, null, null), row(1, 'pillar', 'jeepney', 'jeepney')),
  };
  for (const [why, p] of Object.entries(impossible)) assert.equal(isPatternSolvable(p), false, why);
  assert.equal(isPatternSolvable(pat(row(1, 'bus', 'barrier', 'bus'), row(1, 'bus', 'overhead', 'bus'))), true, 'jump then roll');
});

test('the independent solver itself detects walls and accepts fair rows', () => {
  const solve = (obstacles, speed = 14) => {
    const t = new Timeline(400);
    for (const o of obstacles) for (let k = 0; k < 400; k++) t.mark(k, o, o.z - speed * k * DT, speed, REACTION);
    t.finish();
    return t.deadEnds().length;
  };
  const ob = (type, lane, z) => ({ type, lane, z, ...C.OBSTACLES[type] });
  assert.equal(solve([-1, 0, 1].map((l) => ob('jeepney', l, 30))), 1);
  assert.equal(solve([ob('jeepney', -1, 30), ob('barrier', 0, 30), ob('jeepney', 1, 30)]), 0);
  assert.equal(solve([ob('jeepney', -1, 30), ob('overhead', 0, 30), ob('jeepney', 1, 30)]), 0);
  assert.equal(solve([ob('jeepney', -1, 30), ob('barrier', 0, 30), ob('overhead', 0, 30), ob('jeepney', 1, 30)]), 1);
  // Bus gap needs two lane changes: fair at 0.8 s, not at 0.2 s.
  const zigzag = (gap) => [ob('bus', 0, 30), ob('bus', 1, 30), ob('bus', -1, 39 + 14 * gap), ob('bus', 0, 39 + 14 * gap)];
  assert.equal(solve(zigzag(0.8)), 0);
  assert.equal(solve(zigzag(0.2)), 1);
});

for (const tier of [0, 1, 2, 3, 4]) {
  test(`tier ${tier}: long runs are always survivable, bounded and lively`, () => {
    for (const seed of [1, 2, 3]) {
      const seconds = 600;
      const timeline = new Timeline(Math.round(seconds / DT));
      const snapshots = new Map();
      const identities = new Set();
      const types = new Set();
      let peak = 0; let firstArrival = Infinity; let lastArrival = 0; let longestLull = 0;
      const n = drive(tier, seconds, seed * 1000 + tier, (k) => {
        peak = Math.max(peak, state.obstacles.length);
        if (k % 30 === 0) snapshots.set(k / 30, describe(state.obstacles));
        for (const o of state.obstacles) {
          identities.add(o); types.add(o.type);
          assert.ok([o.z, o.x, o.len, o.w, o.vz, o.y0, o.y1].every(Number.isFinite), `${o.type} has a non-finite field`);
          if (o.z < 30 && o.z > 0) assert.ok(Math.abs(o.x - o.lane * C.LANE_WIDTH) < 0.05, `${o.type} is off its lane centre`);
          if (o.type === 'pillar') assert.equal(o.lane, -1, 'pillar outside lane -1');
          assert.equal(o.hit, C.OBSTACLES[o.type].hit);
          assert.ok(o.z + o.len > C.VIEW.despawnZ - 3, `${o.type} was not recycled`);
          if (o.z <= 0 && o.z + o.len >= 0) {
            firstArrival = Math.min(firstArrival, k * DT);
            longestLull = Math.max(longestLull, k * DT - lastArrival);
            lastArrival = k * DT;
          }
          timeline.mark(k, o, o.z, state.speed - o.vz, REACTION);
        }
      });
      const label = `tier ${tier} seed ${seed}`;
      assertSolvable(label, n, snapshots, timeline);
      assert.ok(firstArrival >= 2.5, `${label}: first obstacle after ${firstArrival.toFixed(2)}s`);
      assert.ok(firstArrival <= 7 && longestLull <= 7, `${label}: empty road for ${longestLull.toFixed(1)}s`);
      assert.ok(peak <= 80, `${label}: ${peak} live obstacles`);
      assert.ok(identities.size <= 160, `${label}: ${identities.size} obstacle objects allocated, pool is not reused`);
      assert.ok(types.size >= 5, `${label}: only ${[...types]}`);
    }
  });
}

test('vehicles never drive through each other where the player can see it', () => {
  for (let tier = 0; tier < 5; tier++) {
    drive(tier, 300, 77 + tier, (k) => {
      const list = state.obstacles;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i]; const b = list[j];
          if (a.lane !== b.lane || a.z > 60 || b.z > 60) continue;
          if (Math.min(a.y1, b.y1) <= Math.max(a.y0, b.y0)) continue;
          const overlap = Math.min(a.z + a.len, b.z + b.len) - Math.max(a.z, b.z);
          assert.ok(overlap < 0.3, `tier ${tier} t=${(k * DT).toFixed(1)}: ${a.type} overlaps ${b.type} by ${overlap.toFixed(1)} in lane ${a.lane}`);
        }
      }
    });
  }
});

test('pattern:spawned describes what was really spawned', () => {
  for (let tier = 0; tier < 5; tier++) {
    G.rec.clear();
    let seen = 0;
    drive(tier, 200, 500 + tier, () => {
      for (const { type, payload } of G.rec.log) {
        if (type !== 'pattern:spawned') continue;
        seen++;
        for (const [i, row] of payload.rows.entries()) {
          const step = payload.path[i];
          assert.ok(Math.abs(step.z - row.z) < 0.01, 'path z matches row z');
          if (i > 0) assert.ok(row.z > payload.rows[i - 1].z, 'rows ordered away from the player');
          const cell = row.cells[step.lane + 1];
          assert.equal(cell, { run: null, jump: 'barrier', roll: 'overhead' }[step.move], `path says ${step.move} through ${cell}`);
          row.cells.forEach((c, j) => {
            if (c !== 'barrier' && c !== 'overhead') return;
            assert.ok(state.obstacles.some((o) => o.type === c && o.lane === j - 1 && Math.abs(o.z - row.z) < 1), `${c} missing at row z=${row.z.toFixed(1)}`);
          });
        }
      }
      G.rec.clear();
    });
    assert.ok(seen >= 20, `tier ${tier}: ${seen} patterns in 200s`);
  }
  assert.deepEqual(G.rec.invalid, []);
});

test('real runs with tier ramps and skateboard speed bursts stay survivable', () => {
  for (let seed = 1; seed <= 8; seed++) {
    seedRandom(9000 + seed);
    G.start();
    const n = Math.round(300 / DT);
    const timeline = new Timeline(n);
    const snapshots = new Map();
    for (let k = 0; k < n; k++) {
      state.player.invulnerable = 5; // a ghost: we only observe the traffic
      if (k % 1500 === 700) G.items.activatePower('board');
      const before = state.speed;
      G.tick();
      assert.equal(state.mode, Mode.PLAYING, 'invulnerable player must not crash');
      assert.ok(Math.abs(state.speed - before) < 6, 'speed never jumps violently');
      if (k % 30 === 0) snapshots.set(k / 30, describe(state.obstacles));
      for (const o of state.obstacles) timeline.mark(k, o, o.z, state.speed - o.vz, REACTION);
    }
    assertSolvable(`ramped run ${seed}`, n, snapshots, timeline);
    emit('request:menu');
  }
});
