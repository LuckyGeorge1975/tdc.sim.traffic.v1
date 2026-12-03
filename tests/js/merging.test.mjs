import test from 'node:test';
import assert from 'node:assert/strict';
import {laneComposition, chooseMergeOrigin} from '../../src/simulation/merging.js';

test('four lanes with 25 percent trucks place trucks entirely on the right lane', () => {
  assert.deepEqual(laneComposition(4, .25).map(lane => lane.trucks), [0, 0, 0, 1]);
  assert.deepEqual(laneComposition(4, .25).map(lane => lane.cars), [1, 1, 1, 0]);
  assert.deepEqual(laneComposition(4, .5).map(lane => lane.trucks), [0, 0, 1, 1]);
  assert.deepEqual(laneComposition(4, .375).map(lane => lane.trucks), [0, 0, .5, 1]);
});

test('right-first lane allocation preserves the total truck share including extremes', () => {
  for (const lanes of [1, 2, 3, 4, 6]) for (const share of [0, .1, .25, .6, 1]) {
    const mix = laneComposition(lanes, share);
    assert.ok(Math.abs(mix.reduce((sum, lane) => sum+lane.trucks, 0)/lanes-share) < 1e-12);
    assert.ok(mix.every(lane => lane.cars+lane.trucks === 1));
  }
  assert.throws(() => laneComposition(0, .25)); assert.throws(() => laneComposition(4, 1.1));
});

test('zipper alternates; late priority still serves the closing lane; early merging uses arrival order', () => {
  const sequence = strategy => {
    const result = []; let last = -1, burst = 0;
    for (let k = 0; k < 6; k++) {
      last = chooseMergeOrigin(strategy, [0, 1], {continuing: 0, last, burst, born: () => 0});
      burst = last === 0 ? burst+1 : 0; result.push(last);
    }
    return result;
  };
  assert.deepEqual(sequence('zipper'), [0, 1, 0, 1, 0, 1]);
  assert.deepEqual(sequence('late'), [0, 0, 0, 1, 0, 0]);
  assert.equal(chooseMergeOrigin('early', [0, 1], {continuing: 0, born: i => i === 1 ? -5 : 0}), 1);
  assert.equal(chooseMergeOrigin('zipper', [0], {continuing: 0, last: 0}), 0);
});
