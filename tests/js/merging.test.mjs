import test from 'node:test';
import assert from 'node:assert/strict';
import {laneComposition, chooseMergeOrigin} from '../../src/simulation/merging.js';
import {trafficLayout, roadwayOffset, mergeStages} from '../../src/simulation/traffic-layout.js';
import {MergeView} from '../../src/visualization/merge-view.js';

test('zipper carries approach speed through the merge while late braking requires a restart', () => {
  const entrySpeed = strategy => {
    const view = Object.create(MergeView.prototype);
    view.data = {...trafficLayout({regular: 2, open: 1}), strategy, heavyShare: 0, mergeDelay: 1,
      length: 600, vehicles: 0, flow: 3600, freeSpeed: 30, speed: 10};
    view.reset(); const gate = view.stages[0].gate;
    view.queues[0].push({...view.createVehicle(0), x: gate-4, v: 8});
    view.queues[1].push({...view.createVehicle(1), x: gate-100, v: 8});
    view.tokens[0] = 3;
    for (let i = 0; i < 100; i++) {
      view.step(.05);
      const merged = view.moving.find(v => v.from === 0);
      if (merged) return {speed: merged.v, clock: view.clock};
    }
    throw Error('Vehicle was not served');
  };
  const zipper = entrySpeed('zipper'), late = entrySpeed('late');
  assert.ok(zipper.speed > 5); assert.ok(late.speed < 1);
  assert.ok(late.clock-zipper.clock >= 1);
});

test('multiple drops are staggered and each stage joins only two adjacent lanes', () => {
  for (const side of ['left', 'right']) for (const strategy of ['early', 'late', 'zipper']) {
    const plan = trafficLayout({regular: 4, open: 1, side}), stages = mergeStages(plan, strategy);
    assert.equal(stages.length, 3);
    for (const [i, stage] of stages.entries()) {
      assert.equal(Math.abs(stage.closing-stage.continuing), 1);
      assert.ok(stage.gate < stage.end && stage.end <= stage.closure);
      if (i) { assert.ok(stage.gate > stages[i-1].end); assert.ok(stage.closure > stages[i-1].closure); }
    }
    assert.deepEqual(stages.map(s => s.closing), side === 'left' ? [0, 1, 2] : [3, 2, 1]);
  }
  assert.deepEqual(mergeStages(trafficLayout({regular: 4, open: 4})), []);
  assert.deepEqual(mergeStages(trafficLayout({regular: 4, open: 0})), []);
});

test('animated traffic passes every successive merge without jumping over lanes', () => {
  for (const side of ['left', 'right']) {
    const view = Object.create(MergeView.prototype);
    view.data = {...trafficLayout({regular: 4, open: 1, side}), strategy: 'zipper', heavyShare: .25,
      length: 600, vehicles: 32, flow: 3600, freeSpeed: 30, speed: 20};
    view.reset();
    const changes = new Set(), served = view.stages.map(() => new Set());
    let truckChangedLane = false, finalTruckSeen = false;
    for (let i = 0; i < 6000; i++) {
      view.step(.05);
      for (const v of view.moving) {
        served[v.passed].add(v.from);
        if (v.from !== v.target) changes.add(`${v.from}→${v.target}`);
        if (v.truck && v.from !== v.target) truckChangedLane = true;
      }
      const lastLane = side === 'left' ? 3 : 0;
      if (view.queues[lastLane].some(v => v.truck && v.x > view.stages.at(-1).end+20)) finalTruckSeen = true;
      for (const [lane, queue] of view.queues.entries()) for (const v of queue) {
        assert.ok(Number.isFinite(v.x));
        const closedAt = view.stages.find(s => s.closing === lane)?.closure*view.length;
        if (closedAt) assert.ok(v.x < closedAt, 'vehicle entered a closed lane');
      }
    }
    assert.deepEqual([...changes].sort(), side === 'left' ? ['0→1', '1→2', '2→3'] : ['1→0', '2→1', '3→2']);
    for (const streams of served) assert.equal(streams.size, 2, 'both streams must be served at every merge');
    assert.equal(truckChangedLane, side === 'right');
    assert.equal(finalTruckSeen, true, 'trucks must reach the outlet');
  }
});

test('default left workzone drop preserves the right truck corridor', () => {
  const plan = trafficLayout({regular: 4, open: 3});
  assert.deepEqual(plan.targets, [1, 1, 2, 3]);
  assert.deepEqual(plan.closed, [0]);
  assert.deepEqual(plan.groups, [{continuing: 1, origins: [0, 1]}, {continuing: 2, origins: [2]}, {continuing: 3, origins: [3]}]);
  assert.equal(laneComposition(plan.approach, .25)[3].trucks, 1);
  assert.equal(plan.targets[3], 3, 'truck lane must not be forced left');
});

test('right drop and shoulder ending explicitly merge the rightmost stream', () => {
  assert.deepEqual(trafficLayout({regular: 4, open: 3, side: 'right'}).targets, [0, 1, 2, 2]);
  const end = trafficLayout({regular: 3, maximum: 4, open: 0, kind: 'shoulder-end'});
  assert.equal(end.approach, 4); assert.equal(end.open, 3); assert.equal(end.side, 'right');
  assert.deepEqual(end.targets, [0, 1, 2, 2]);
  assert.throws(() => trafficLayout({regular: 3, kind: 'shoulder-end'}));
});

test('an optional approach lane remains available independently of a workzone outlet count', () => {
  const base = {regular: 3, maximum: 4};
  assert.equal(trafficLayout({...base, open: 4}).approach, 4);
  const plan = trafficLayout({...base, open: 3, shoulderEnabled: true});
  assert.equal(plan.approach, 4); assert.deepEqual(plan.targets, [1, 1, 2, 3]);
  assert.equal(trafficLayout({...base, open: 3}).approach, 3);
  assert.deepEqual(trafficLayout({...base, open: 0}).closed, [0, 1, 2]);
  assert.deepEqual(trafficLayout({...base, open: 0}).groups, []);
});

test('a roadway shift changes the road and vehicle coordinates without changing lane routes', () => {
  const base = trafficLayout({regular: 3, open: 2});
  for (const shift of ['left', 'right']) {
    const plan = trafficLayout({regular: 3, open: 2, shift});
    assert.deepEqual(plan.targets, base.targets); assert.deepEqual(plan.groups, base.groups);
    assert.equal(roadwayOffset(shift, .86), 0);
    assert.equal(roadwayOffset(shift, 1), shift === 'left' ? -.4 : .4);
  }
  assert.equal(roadwayOffset('none', 1), 0);
});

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
