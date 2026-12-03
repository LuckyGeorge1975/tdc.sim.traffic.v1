import test from 'node:test';
import assert from 'node:assert/strict';
import {packCheckpoints, unpackCheckpoint} from '../../src/data/prepared-data.js';
import {buildFlowGraph, bindBoundaryDemand, NetworkSimulation} from '../../src/simulation/traffic-flow.js';

const graph = buildFlowGraph(Array.from({length: 5}, (_, i) => ({id: String(i), fromNode: i, toNode: i+1,
  length: 500, lanes: 2, kind: 'motorway', maxspeed: '100', road: 'A5'})));
const detector = {id: 'meter', segmentId: '2', profiles: {weekday: Array.from({length: 24}, () => ({vehicles: 1800, heavyShare: .1}))}};
const demand = bindBoundaryDemand(graph, [detector], 'weekday');

test('binary preparation restores every checkpoint value and baseline result without rounding', () => {
  const sim = new NetworkSimulation(graph, demand), frames = [];
  for (let minute = 0; minute < 4; minute++) { sim.advanceTo(minute*60); frames.push(sim.checkpoint()); }
  const bytes = packCheckpoints(frames, graph.cells.length, graph.sources.length, 0);
  for (let minute = 0; minute < frames.length; minute++) {
    const restored = unpackCheckpoint(bytes, minute, graph.cells.length, graph.sources.length);
    for (const [key, value] of Object.entries(frames[minute])) assert.deepEqual(restored[key], value);
  }
  const replay = new NetworkSimulation(graph, demand);
  replay.restore(unpackCheckpoint(bytes, 3, graph.cells.length, graph.sources.length));
  assert.deepEqual(replay.snapshot(), sim.snapshot());
});

test('a closure resumed from its unchanged baseline matches the complete midnight run', () => {
  const base = new NetworkSimulation(graph, demand); base.advanceTo(120);
  const bytes = packCheckpoints([base.checkpoint()], graph.cells.length, graph.sources.length, 2);
  const options = {restriction: {cell: 3, closed: 2, start: 120, end: 600}};
  const full = new NetworkSimulation(graph, demand, options); full.advanceTo(900);
  const resumed = new NetworkSimulation(graph, demand, options);
  resumed.restore(unpackCheckpoint(bytes, 2, graph.cells.length, graph.sources.length)); resumed.advanceTo(900);
  assert.deepEqual(resumed.snapshot(), full.snapshot());
});

test('incompatible, truncated and out-of-range prepared chunks fail explicitly', () => {
  const sim = new NetworkSimulation(graph, demand);
  const bytes = packCheckpoints([sim.checkpoint()], graph.cells.length, graph.sources.length, 0);
  assert.throws(() => unpackCheckpoint(bytes, 1, graph.cells.length, graph.sources.length));
  assert.throws(() => unpackCheckpoint(bytes, 0, graph.cells.length+1, graph.sources.length));
  assert.throws(() => unpackCheckpoint(bytes.slice(0, -8), 0, graph.cells.length, graph.sources.length));
  assert.throws(() => unpackCheckpoint(new ArrayBuffer(8), 0, graph.cells.length, graph.sources.length));
});
