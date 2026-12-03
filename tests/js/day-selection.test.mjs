import test from 'node:test';
import assert from 'node:assert/strict';
import {dayWeights, dayLabel, meanObservation, meanSnapshots, laneChoices} from '../../src/simulation/day-selection.js';

test('weekday defaults share one profile and selected calendar days determine their actual weights', () => {
  assert.deepEqual(dayWeights([0, 1, 2, 3, 4]), [{day: 'weekday', weight: 1}]);
  assert.deepEqual(dayWeights([0, 1, 2, 3, 4, 5]), [{day: 'weekday', weight: 5/6}, {day: 'saturday', weight: 1/6}]);
  assert.deepEqual(dayWeights([5, 6]), [{day: 'saturday', weight: .5}, {day: 'sunday', weight: .5}]);
  assert.equal(dayLabel([0, 1, 2, 3, 4]), 'Mo–Fr');
  assert.throws(() => dayWeights([])); assert.throws(() => dayWeights([7]));
});

test('mean observations weight vehicle composition by volume without duplicating weekday samples', () => {
  const record = (vehicles, heavyShare, samples) => ({vehicles, heavyShare, samples, heavySamples: samples, heavyMethod: 'sv'});
  const direction = {profiles: {weekday: [record(1000, .2, 10)], saturday: [record(500, .1, 4)]}};
  const weights = dayWeights([0, 1, 2, 3, 4, 5]), result = meanObservation(direction, weights, 0);
  assert.ok(Math.abs(result.vehicles-5500/6) < 1e-10);
  assert.ok(Math.abs(result.heavyShare-1050/5500) < 1e-10);
  assert.equal(result.samples, 14);
  assert.equal(meanObservation(direction, dayWeights([0, 6]), 0), null);
});

test('averaging independent runs preserves means of queues and vehicle balances', () => {
  const snapshot = n => ({time: 60, contents: Float64Array.of(n), heavy: Float64Array.of(n*.1),
    density: Float64Array.of(n), load: Float64Array.of(n), queue: Float64Array.of(n*n), flow: Float64Array.of(n),
    supported: Uint8Array.of(1), totals: {generated: n+3, exited: 3, vehicles: n, balanceError: 0},
    sourceCoverage: {total: 1, assigned: 1, missing: 0}, calibration: null});
  const result = meanSnapshots([{snapshot: snapshot(2), weight: .75}, {snapshot: snapshot(6), weight: .25}]);
  assert.equal(result.contents[0], 3); assert.equal(result.queue[0], 12);
  assert.equal(result.totals.generated-result.totals.exited-result.totals.vehicles, 0);
  assert.equal(result.totals.balanceError, 0);
});

test('lane choices span zero to the actual section maximum and identify optional additions', () => {
  assert.deepEqual(laneChoices({lanes: 3, maxLanes: 4}).map(c => c.label), ['0 = Vollsperrung', '1', '2', '3', '4 (optional)']);
  assert.deepEqual(laneChoices({lanes: 2}).map(c => c.open), [0, 1, 2]);
});
