import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMinutes, stationName, stationIndexAt } from '../src/state.js';
import { STATIONS, VIEW } from '../src/config.js';
import { setView, scaleAt, projectX, projectY, view } from '../src/projection.js';

test('formatMinutes', () => {
  const cases = [
    [-5, '0 MINS'], [0, '0 MINS'], [0.99, '0 MINS'], [1, '1 MIN'], [1.99, '1 MIN'], [2, '2 MINS'], [59.999, '59 MINS'],
    [60, '1 HR 00 MINS'], [61, '1 HR 01 MINS'], [69.5, '1 HR 09 MINS'], [70, '1 HR 10 MINS'], [119.99, '1 HR 59 MINS'],
    [120, '2 HRS 00 MINS'], [125, '2 HRS 05 MINS'], [600, '10 HRS 00 MINS'],
  ];
  for (const [m, text] of cases) assert.equal(formatMinutes(m), text, `formatMinutes(${m})`);
});

test('stations advance every 15 minutes and wrap', () => {
  assert.equal(stationIndexAt(0), 0);
  assert.equal(stationIndexAt(14.999), 0);
  assert.equal(stationIndexAt(15), 1);
  assert.equal(stationName(stationIndexAt(120)), 'CENTRAL');
  assert.equal(stationName(stationIndexAt(135)), 'BACLARAN');
  for (let i = 0; i < 40; i++) assert.equal(stationName(i), STATIONS[i % 9]);
});

test('projection stays finite, shrinks with distance, and fits three lanes on phones', () => {
  for (const [w, h] of [[320, 568], [390, 844], [430, 932], [844, 390], [768, 1024]]) {
    setView(w, h, 2);
    let last = Infinity;
    for (let z = -40; z <= VIEW.spawnZ; z += 1) {
      const s = scaleAt(z);
      assert.ok(Number.isFinite(s) && s > 0 && s <= last, `scale at z=${z}`);
      last = s;
    }
    assert.ok(projectX(-3, 0) >= 0 && projectX(3, 0) <= w, `lanes fit ${w}x${h}`);
    assert.ok(projectY(0, 0) < h && projectY(0, 50) > view.horizonY);
  }
});
