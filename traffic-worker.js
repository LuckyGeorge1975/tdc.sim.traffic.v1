import {bindBoundaryDemand, NetworkSimulation} from './traffic-flow.js';
import {fetchGzip, unpackCheckpoint} from './prepared-data.js';
import {meanSnapshots} from './day-selection.js';

let graph = null, detectors = {}, pending = null, running = false, generation = 0;
const contexts = new Map(), MAX_CONTEXTS = 4, CHECKPOINT_SECONDS = 900;
const demands = new Map();
let baseline = null;
const hours = new Map();
const yieldTask = () => new Promise(resolve => setTimeout(resolve, 0));

function contextFor(request) {
  const key = JSON.stringify([request.source, request.day, request.restriction]);
  if (contexts.has(key)) {
    const context = contexts.get(key);
    contexts.delete(key); contexts.set(key, context);
    return context;
  }
  const demandKey = request.source+':'+request.day;
  if (!demands.has(demandKey)) demands.set(demandKey,
    bindBoundaryDemand(graph, detectors[request.source] || [], request.day, 30000, {calibrate: request.source === 'bast'}));
  const demand = demands.get(demandKey);
  const simulation = new NetworkSimulation(graph, demand, {restriction: request.restriction});
  const context = {simulation, checkpoints: new Map([[0, simulation.checkpoint()]])};
  contexts.set(key, context);
  if (contexts.size > MAX_CONTEXTS) contexts.delete(contexts.keys().next().value);
  return context;
}

async function baselineAt(request, seconds) {
  const minute = Math.floor(seconds/60), hour = Math.floor(minute/60);
  const scenario = baseline.scenarios[request.source+':'+request.day];
  if (!scenario || hour > 23) throw Error('Für diese Tageszeit fehlen vorberechnete Daten.');
  const key = scenario+':'+hour;
  if (!hours.has(key)) {
    const url = new URL(`${scenario}-${String(hour).padStart(2, '0')}.bin.gz`, baseline.baseUrl);
    hours.set(key, fetchGzip(url).catch(error => { hours.delete(key); throw error; }));
    if (hours.size > 6) hours.delete(hours.keys().next().value);
  }
  return unpackCheckpoint(await hours.get(key), minute, graph.cells.length, graph.sources.length);
}

async function calculate(request, token) {
  const context = contextFor(request), sim = context.simulation;
  const target = request.seconds;
  if (!Number.isFinite(target) || target < 0 || target > 86400) throw Error('Ungültige Tageszeit.');
  let mode = 'computed';
  if (baseline && target < 86400) {
    const seedTime = Math.floor(Math.min(target, request.restriction?.start ?? target)/60)*60;
    // A changed bottleneck can reuse the unchanged run only before the restriction starts.
    if (!request.restriction || target <= request.restriction.start || sim.time < seedTime || sim.time > target) {
      const checkpoint = await baselineAt(request, seedTime);
      if (generation !== token) return null;
      sim.restore(checkpoint); context.checkpoints.set(seedTime, sim.checkpoint());
      if (seedTime === target) mode = 'precomputed';
    }
  }
  if (sim.time > target+1e-8) {
    const time = Math.max(...[...context.checkpoints.keys()].filter(time => time <= target));
    sim.restore(context.checkpoints.get(time));
  }
  let lastProgress = 0;
  while (target-sim.time > 1e-8 && generation === token) {
    const started = performance.now();
    while (target-sim.time > 1e-8 && performance.now()-started < 35) {
      const checkpointTime = (Math.floor((sim.time+1e-8)/CHECKPOINT_SECONDS)+1)*CHECKPOINT_SECONDS;
      sim.step(Math.min(target-sim.time, checkpointTime-sim.time));
      if (Math.abs(sim.time-checkpointTime) < 1e-8) context.checkpoints.set(checkpointTime, sim.checkpoint());
    }
    if (performance.now()-lastProgress > 200) {
      postMessage({type: 'progress', id: request.id, computed: sim.time, target});
      lastProgress = performance.now();
    }
    await yieldTask();
  }
  return generation === token ? {snapshot: sim.snapshot(), mode} : null;
}

async function run() {
  if (running) return;
  running = true;
  try {
    while (pending) {
      const request = pending, token = generation;
      pending = null;
      try {
        postMessage({type: 'progress', id: request.id, phase: 'preparing'});
        const days = request.days || [{day: request.day, weight: 1}];
        if (!days.length || days.some(({day, weight}) => !['weekday', 'saturday', 'sunday'].includes(day) || !Number.isFinite(weight) || weight <= 0)) throw Error('Ungültige Tagesauswahl.');
        const totalWeight = days.reduce((sum, d) => sum+d.weight, 0), entries = [];
        for (const {day, weight} of days) {
          const result = await calculate({...request, day}, token);
          if (!result) break;
          entries.push({...result, weight: weight/totalWeight});
        }
        if (generation === token && entries.length === days.length) postMessage({type: 'result', id: request.id,
          snapshot: meanSnapshots(entries), mode: entries.every(e => e.mode === 'precomputed') ? 'precomputed' : 'computed'});
      } catch (error) {
        if (generation === token) postMessage({type: 'error', id: request.id, message: error.message});
      }
    }
  } finally { running = false; }
}

self.onmessage = event => {
  const message = event.data;
  if (message.type === 'init') {
    graph = message.graph; detectors = message.detectors;
    contexts.clear(); demands.clear(); generation++; pending = null;
    baseline = message.baseline || null; hours.clear();
    for (const [key, demand] of Object.entries(message.demands || {})) demands.set(key, demand);
    postMessage({type: 'ready'});
  } else if (message.type === 'compute' && graph) {
    pending = message; generation++;
    void run();
  } else if (message.type === 'cancel') {
    pending = null; generation++;
  }
};
