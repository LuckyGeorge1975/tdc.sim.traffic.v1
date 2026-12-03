import test from 'node:test';
import assert from 'node:assert/strict';
import {buildFlowGraph, allocateJunction, bindBoundaryDemand, NetworkSimulation, mergeDischarge} from '../../src/simulation/traffic-flow.js';

const segment = (id, fromNode, toNode, extra = {}) => ({id, fromNode, toNode, length: 500, lanes: 1,
  kind: 'motorway', maxspeed: '100', road: 'A5', ...extra});
const chain = (count = 3) => Array.from({length: count}, (_, i) => segment(String(i), i, i+1));
const demand = (graph, vehicles = 900, heavyShare = 0) => ({measuredSources: graph.sources.length,
  sources: graph.sources.map(cell => ({cell, share: 1, detectorId: 'test',
    hours: Array.from({length: 24}, () => ({vehicles, heavyShare}))}))});
const close = {cell: 1, closed: 1, start: 300, end: 1200};
const approximately = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a-b) <= tolerance, `${a} != ${b}`);

test('merge service time activates under load and counts truck lane changes and staggered drops', () => {
  const config = {nominal: 1, approach: 4, open: 3, critical: 10, occupancy: 15, heavyShare: .25, delay: 1};
  assert.equal(mergeDischarge({...config, occupancy: 10}), 1);
  assert.equal(mergeDischarge({...config, delay: 0}), 1);
  assert.equal(mergeDischarge({...config, open: 4}), 1);
  assert.equal(mergeDischarge({...config, nominal: 0, open: 0}), 0);
  const left = mergeDischarge(config), right = mergeDischarge({...config, side: 'right'});
  assert.ok(right < left && left < 1, 'a braking truck needs more service time than a braking car');
  assert.ok(mergeDischarge({...config, open: 1}) < left);
  assert.ok(mergeDischarge({...config, occupancy: 11}) > left);
});

test('late braking losses change congested network discharge but not sparse demand or zero-loss runs', () => {
  const graph = buildFlowGraph(chain(6).map(s => ({...s, lanes: 2})));
  const run = (vehicles, strategy, mergeDelay = 1) => {
    const sim = new NetworkSimulation(graph, demand(graph, vehicles, .2), {restriction:
      {cell: 3, open: 1, start: 300, end: 2400, strategy, mergeDelay}});
    const result = sim.advanceTo(1800); conserved(sim); return {sim, result};
  };
  const late = run(3000, 'late'), zipper = run(3000, 'zipper');
  assert.ok(late.result.totals.exited < zipper.result.totals.exited-50);
  assert.ok(late.result.totals.waiting+late.result.totals.outside > zipper.result.totals.waiting+zipper.result.totals.outside+50);
  assert.ok(late.result.flow[3] < zipper.result.flow[3]);
  assert.equal(late.sim.nominalCapacity(3), zipper.sim.nominalCapacity(3));
  assert.deepEqual(run(3000, 'late', 0).result, zipper.result);
  assert.deepEqual(run(500, 'late').result, run(500, 'zipper').result);
  const checkpoint = late.sim.checkpoint(), future = late.sim.advanceTo(2500);
  late.sim.restore(checkpoint); assert.deepEqual(late.sim.advanceTo(2500), future);
  for (const mergeDelay of [-1, 4, NaN]) assert.throws(() => new NetworkSimulation(graph, demand(graph), {restriction:
    {cell: 3, open: 1, start: 0, end: 60, strategy: 'late', mergeDelay}}));
});

test('optional approach width is independent of outlet count and expires with the scenario', () => {
  const graph = buildFlowGraph(chain().map(s => ({...s, lanes: 3, maxLanes: 4})));
  const input = demand(graph, 8000, .25), road = graph.cells[1];
  for (const strategy of ['early', 'late', 'zipper']) {
    const sim = new NetworkSimulation(graph, input, {restriction: {cell: 1, open: 3, approach: 4, strategy, start: 300, end: 1200}});
    approximately(sim.capacity(1, 500), road.capacity);
    approximately(sim.availableStorage(1, 500), road.storage*(strategy === 'early' ? 1 : 4/3));
    assert.equal(sim.approachLanes(1, 299), 3); assert.equal(sim.approachLanes(1, 300), 4);
    assert.equal(sim.approachLanes(1, 1200), 3);
    sim.advanceTo(300); sim.step();
    approximately(sim.receiving[1], road.capacity*graph.step*(strategy === 'early' ? 1 : 4/3));
    const result = sim.advanceTo(1800);
    approximately(result.totals.balanceError, 0, 1e-5);
    approximately(result.totals.pceBalanceError, 0, 1e-5);
  }
  for (const approach of [2, 5, 3.5]) assert.throws(() => new NetworkSimulation(graph, input,
    {restriction: {cell: 1, open: 2, approach, start: 0, end: 60}}));
  assert.throws(() => new NetworkSimulation(graph, input, {restriction: {cell: 1, open: 4, approach: 3, start: 0, end: 60}}));
});

test('open-lane scenarios include full closure and optional lanes, with bounded capacity and storage', () => {
  const graph = buildFlowGraph(chain().map(s => ({...s, lanes: 3, maxLanes: 4})));
  assert.equal(graph.cells[1].lanes, 3); assert.equal(graph.cells[1].optionalLanes, 1);
  const input = demand(graph, 8000, .1);
  for (const open of [0, 1, 2, 3, 4]) {
    const sim = new NetworkSimulation(graph, input, {restriction: {cell: 1, open, start: 300, end: 1200}});
    approximately(sim.capacity(1, 500), graph.cells[1].capacity*open/3);
    approximately(sim.capacity(1, 1300), graph.cells[1].capacity);
    sim.advanceTo(1800);
    approximately(sim.snapshot().totals.balanceError, 0, 1e-5);
    assert.ok(sim.n[1] <= graph.cells[1].maxStorage+1e-8);
  }
  assert.throws(() => new NetworkSimulation(graph, input, {restriction: {cell: 1, open: 5, start: 0, end: 60}}));
  assert.throws(() => new NetworkSimulation(graph, input, {restriction: {cell: 1, open: -1, start: 0, end: 60}}));
});

test('a section cannot offer an optional lane beyond its narrowest maximum cross section', () => {
  const graph = buildFlowGraph([segment('a', 1, 2, {length: 250, lanes: 3, maxLanes: 4}),
    segment('b', 2, 3, {length: 250, lanes: 3, maxLanes: 3})]);
  assert.equal(graph.cells[0].maxLanes, 3);
  assert.equal(graph.cells[0].optionalLanes, 0);
});

test('early merging leaves less approach storage but does not award a strategy capacity bonus', () => {
  const graph = buildFlowGraph(chain().map(s => ({...s, lanes: 2, maxLanes: 2}))), input = demand(graph, 3000, .25);
  const runs = ['early', 'late', 'zipper'].map(strategy => new NetworkSimulation(graph, input,
    {restriction: {cell: 1, open: 1, start: 300, end: 1200, strategy}}));
  assert.equal(runs[0].availableStorage(1, 600), graph.cells[1].storage/2);
  assert.equal(runs[1].availableStorage(1, 600), graph.cells[1].storage);
  assert.equal(runs[2].availableStorage(1, 600), graph.cells[1].storage);
  for (const sim of runs) {
    assert.equal(sim.capacity(1, 600), graph.cells[1].capacity/2);
    assert.equal(sim.availableStorage(1, 1300), graph.cells[1].storage);
    sim.advanceTo(1800); conserved(sim);
  }
  const active = ['early', 'zipper'].map(strategy => {
    const sim = new NetworkSimulation(graph, input, {restriction: {cell: 1, open: 1, start: 300, end: 1200, strategy}});
    return sim.advanceTo(900);
  });
  assert.ok(active[1].queue[1] > active[0].queue[1]+10, 'full-width approach must actually store the late/zipper queue');
});

function conserved(sim) {
  const snapshot = sim.snapshot();
  approximately(snapshot.totals.balanceError, 0, 1e-5);
  approximately(snapshot.totals.pceBalanceError, 0, 1e-5);
  for (let i = 0; i < sim.n.length; i++) {
    assert.ok(sim.n[i] >= -1e-8 && sim.n[i] <= sim.graph.cells[i].storage+1e-8);
    assert.ok(sim.heavy[i] >= -1e-8 && sim.heavy[i] <= sim.n[i]/2+1e-8);
  }
}

test('graph coarsening preserves lengths, connections, ramps and lane assumptions', () => {
  const graph = buildFlowGraph([segment('a', 1, 2, {length: 200}),
    segment('b', 2, 3, {length: 300}), segment('r', 3, 4, {lanes: null, kind: 'motorway_link'})]);
  assert.equal(graph.cells.length, 2);
  approximately(graph.cells.reduce((sum, c) => sum+c.length, 0), 1000);
  assert.equal(graph.locations.a[0].cell, graph.locations.b[0].cell);
  assert.equal(graph.cells[1].assumedLanes, true);
  assert.equal(graph.cells[1].lanes, 1);
  assert.deepEqual(graph.sources, [0]);
  assert.deepEqual(graph.sinks, [1]);
});

test('different OSM node IDs do not connect, and immediate U-turns are excluded', () => {
  const graph = buildFlowGraph([segment('a', 1, 2), segment('reverse', 2, 1), segment('separate', 10, 11)]);
  assert.equal(graph.cells.length, 3);
  assert.equal(graph.links.flat().length, 0);
});

test('flow advances downstream one cell at a time and conserves light/heavy vehicles', () => {
  const graph = buildFlowGraph(chain()), sim = new NetworkSimulation(graph, demand(graph, 1200, .2));
  sim.step();
  assert.ok(sim.n[0] > 0);
  assert.equal(sim.n[1], 0);
  sim.step();
  assert.ok(sim.n[1] > 0);
  assert.equal(sim.n[2], 0);
  sim.advanceTo(1800);
  assert.ok(sim.snapshot().totals.exited > 0);
  conserved(sim);
});

test('a closure fills the upstream road, blocks entry, and clears after reopening', () => {
  const graph = buildFlowGraph(chain()), input = demand(graph);
  const baseline = new NetworkSimulation(graph, input), blocked = new NetworkSimulation(graph, input, {restriction: close});
  const base = baseline.advanceTo(1100), jam = blocked.advanceTo(1100);
  assert.ok(jam.density[0] > .95);
  assert.ok(jam.totals.outside > 20);
  assert.ok(jam.totals.exited < base.totals.exited);
  assert.ok(jam.queue[0] > base.queue[0]+30);
  assert.ok(jam.contents[2] < .01, 'downstream road drains while upstream queues');
  conserved(blocked);
  const cleared = blocked.advanceTo(3600);
  assert.ok(cleared.totals.outside < .01);
  assert.ok(cleared.totals.waiting < .01);
  conserved(blocked);
});

test('FIFO diverge: a blocked off-ramp spills back into the upstream mainline', () => {
  const graph = buildFlowGraph([segment('in', 0, 1), segment('main', 1, 2),
    segment('exit', 1, 3, {kind: 'motorway_link'})]);
  const blockedCell = graph.locations.exit[0].cell;
  const sim = new NetworkSimulation(graph, demand(graph, 1200), {
    restriction: {cell: blockedCell, closed: 1, start: 0, end: 1800}});
  const snapshot = sim.advanceTo(900);
  assert.ok(snapshot.totals.outside > 0);
  assert.ok(snapshot.density[graph.locations.in[0].cell] > .99);
  approximately(snapshot.totals.exited, 0);
  conserved(sim);
});

test('weighted merges redistribute unused capacity without exceeding downstream supply', () => {
  const rows = [{input: 0, priority: 2, turns: [{target: 2, beta: 1}]},
    {input: 1, priority: 1, turns: [{target: 2, beta: 1}]}];
  const allocated = [];
  allocateJunction(rows, [1, 10], [0, 0, 6], (from, to, amount) => allocated.push([from, to, amount]));
  approximately(allocated[0][2], 1);
  approximately(allocated[1][2], 5);
  const saturated = [];
  allocateJunction(rows, [10, 10], [0, 0, 6], (from, to, amount) => saturated.push(amount));
  approximately(saturated[0], 4);
  approximately(saturated[1], 2);
});

test('merging queues remain within storage and never duplicate their shared outlet flow', () => {
  const graph = buildFlowGraph([segment('main', 0, 2, {lanes: 2}), segment('ramp', 1, 2), segment('out', 2, 3)]);
  const sim = new NetworkSimulation(graph, demand(graph, 1800, .1));
  const snapshot = sim.advanceTo(1200);
  assert.ok(snapshot.totals.outside > 0);
  assert.ok(snapshot.totals.exited <= graph.cells[graph.sinks[0]].capacity*1200);
  conserved(sim);
});

test('complex node allocation observes FIFO, supply limits and input limits', () => {
  const rows = [{input: 0, priority: 1, turns: [{target: 2, beta: .5}, {target: 3, beta: .5}]},
    {input: 1, priority: 1, turns: [{target: 3, beta: 1}]}];
  const moves = [];
  allocateJunction(rows, [10, 10], [0, 0, 1, 8], (a, b, n) => moves.push({a, b, n}));
  approximately(moves.find(m => m.a === 0 && m.b === 2).n, 1);
  approximately(moves.find(m => m.a === 0 && m.b === 3).n, 1);
  approximately(moves.find(m => m.a === 1).n, 7);
});

test('a detector supplies boundary demand once, not repeated injections at interior observations', () => {
  const graph = buildFlowGraph([segment('a', 0, 2), segment('b', 1, 2), segment('sensor', 2, 3)]);
  const detectors = [{id: 'station', segmentId: 'sensor', profiles: {weekday: Array.from({length: 24}, () => ({vehicles: 1000, heavyShare: 0}))}}];
  const input = bindBoundaryDemand(graph, detectors, 'weekday');
  assert.equal(input.sources.length, 2);
  approximately(input.sources.reduce((sum, s) => sum+s.share, 0), 1);
  const sim = new NetworkSimulation(graph, input);
  approximately(sim.advanceTo(3600).totals.generated, 1000, 1e-5);
  conserved(sim);
});

test('missing source hours remain identifiable and create no invented measured demand', () => {
  const graph = buildFlowGraph(chain()), input = bindBoundaryDemand(graph, [], 'weekday');
  const snapshot = new NetworkSimulation(graph, input).advanceTo(600);
  assert.equal(snapshot.sourceCoverage.missing, 1);
  assert.equal(snapshot.totals.generated, 0);
  assert.equal(snapshot.totals.vehicles, 0);
});

test('joint boundary fit subtracts upstream traffic before estimating a downstream ramp source', () => {
  const graph = buildFlowGraph([segment('sensor-a', 0, 1), segment('main', 1, 2),
    segment('ramp', 3, 2), segment('sensor-b', 2, 4)]);
  const profiles = {weekday: Array.from({length: 24}, () => ({vehicles: 1000, heavyShare: 0}))};
  const detectors = [{id: 'a', segmentId: 'sensor-a', profiles}, {id: 'b', segmentId: 'sensor-b', profiles}];
  const input = bindBoundaryDemand(graph, detectors, 'weekday', 30000, {calibrate: true});
  const rate = input.sources.reduce((sum, source) => sum+source.hours[0].vehicles*source.share, 0);
  assert.ok(rate > 990 && rate < 1010, `Repeated meter created extra demand: ${rate}`);
  assert.ok(input.sources.find(source => source.detectorId === 'b').hours[0].vehicles < 10);
  assert.equal(profiles.weekday[0].vehicles, 1000, 'source measurements must not be modified');
  assert.ok(input.calibration.hourlyRelativeError[0] < .01);
});

test('checkpoints reproduce results after seeking backwards, including vehicle balances', () => {
  const graph = buildFlowGraph(chain()), sim = new NetworkSimulation(graph, demand(graph, 1100, .2), {restriction: close});
  sim.advanceTo(900);
  const checkpoint = sim.checkpoint(), expected = sim.advanceTo(1800);
  sim.restore(checkpoint);
  assert.deepEqual(sim.advanceTo(1800), expected);
  conserved(sim);
});

test('tiny links respect the CFL limit and closures split timesteps at their exact times', () => {
  const graph = buildFlowGraph([segment('tiny', 0, 1, {length: 4.6})]);
  assert.ok(graph.step <= 4.6/(100/3.6));
  const sim = new NetworkSimulation(graph, demand(graph, 300), {
    restriction: {cell: 0, closed: 1, start: 17, end: 23}});
  sim.advanceTo(17);
  assert.equal(sim.capacity(0), 0);
  sim.advanceTo(23);
  assert.ok(sim.capacity(0) > 0);
  sim.advanceTo(60);
  conserved(sim);
});
