import {bindBoundaryDemand, NetworkSimulation} from './traffic-flow.js';
import {fetchGzip, unpackCheckpoint} from '../data/prepared-data.js';
import {ScenarioCache} from '../data/scenario-cache.js';
import {meanSnapshots} from './day-selection.js';

let graph, baseline, persistent, pending, running = false, generation = 0, detectors = {};
const contexts = new Map(), demands = new Map(), compositions = new Map(), hours = new Map();
const yieldTask = () => new Promise(resolve => setTimeout(resolve,0));
const bytesOf = state => Object.values(state).reduce((sum,value) => sum+(ArrayBuffer.isView(value) ? value.byteLength : 8),0);
function normalized(request) {
  const restriction = request.restriction ? {...request.restriction} : null;
  if (restriction && restriction.strategy === 'zipper') { restriction.mergeDelay = 0; restriction.side = 'left'; }
  if (restriction && restriction.strategy !== 'early') restriction.earlyZoneMeters = 0;
  if (request.source != null && request.source !== 'bast') throw Error('Nur BASt-Verkehrsdaten werden unterstützt.');
  return {...request,source:'bast',restriction};
}
function contextFor(request) {
  if (request.heavyShare != null && (!Number.isFinite(request.heavyShare) || request.heavyShare < 0 || request.heavyShare > 1)) throw Error('Ungültiger LKW-Anteil.');
  const key = JSON.stringify([request.source,request.day,request.heavyShare ?? null,
    request.restriction && Object.fromEntries(Object.entries(request.restriction).sort(([a],[b]) => a.localeCompare(b)))]);
  if (contexts.has(key)) { const context = contexts.get(key); contexts.delete(key); contexts.set(key,context); return context; }
  const demandKey = request.source+':'+request.day;
  if (!demands.has(demandKey)) demands.set(demandKey,bindBoundaryDemand(graph,detectors[request.source] || [],request.day,30000,{calibrate:request.source === 'bast'}));
  let demand = demands.get(demandKey);
  if (request.heavyShare != null) {
    const compositionKey = demandKey+':'+request.heavyShare;
    if (!compositions.has(compositionKey)) {
      compositions.set(compositionKey,{...demand,sources:demand.sources.map(source => ({...source,
        hours:source.hours.map(obs => obs?.vehicles == null ? obs : {...obs,heavyShare:request.heavyShare})}))});
      if (compositions.size > 12) compositions.delete(compositions.keys().next().value);
    }
    demand = compositions.get(compositionKey);
  }
  const simulation = new NetworkSimulation(graph,demand,{restriction:request.restriction});
  const context = {key,simulation,checkpoints:new Map([[0,simulation.checkpoint()]])};
  contexts.set(key,context); if (contexts.size > 8) contexts.delete(contexts.keys().next().value);
  return context;
}
function checkpointAt(context, target) {
  let best = null;
  for (const [time,state] of context.checkpoints) if (time <= target && (!best || time > best.time)) best = state;
  return best;
}
function remember(context, target) {
  context.checkpoints.set(target,context.simulation.checkpoint());
  const exact = [...context.checkpoints.keys()].filter(time => time%900);
  while (exact.length > 4) context.checkpoints.delete(exact.shift());
  contexts.delete(context.key); contexts.set(context.key,context);
  let bytes = 0;
  for (const cached of contexts.values()) for (const state of cached.checkpoints.values()) bytes += bytesOf(state);
  while (contexts.size > 1 && bytes > 64*1024*1024) {
    const key = contexts.keys().next().value, old = contexts.get(key);
    for (const state of old.checkpoints.values()) bytes -= bytesOf(state);
    contexts.delete(key);
  }
  void persistent?.put(context.key,context.checkpoints);
}
async function baselineAt(request, seconds) {
  if (!baseline || seconds >= 86400) return null;
  const preset = request.heavyShare == null ? {scenario:baseline.scenarios[request.source+':'+request.day],intervalMinutes:baseline.intervalMinutes ?? 1}
    : baseline.heavyScenarios?.[request.source+':'+request.day+':'+request.heavyShare];
  if (!preset?.scenario) return null;
  const minute = Math.floor(seconds/60/preset.intervalMinutes)*preset.intervalMinutes, hour = Math.floor(minute/60);
  const key = preset.scenario+':'+hour;
  if (!hours.has(key)) {
    hours.set(key,fetchGzip(new URL(`${preset.scenario}-${String(hour).padStart(2,'0')}.bin.gz`,baseline.baseUrl))
      .catch(error => { hours.delete(key); throw error; }));
    if (hours.size > 6) hours.delete(hours.keys().next().value);
  }
  return unpackCheckpoint(await hours.get(key),minute,graph.cells.length,graph.sources.length);
}
async function calculate(input, token) {
  const request = normalized(input), target = request.seconds;
  if (!Number.isFinite(target) || target < 0 || target > 86400) throw Error('Ungültige Tageszeit.');
  const context = contextFor(request), sim = context.simulation;
  let mode = 'computed';
  // Select scenario states BEFORE considering the common unrestricted prefix.
  if (sim.time > target || sim.time === 0) {
    let best = checkpointAt(context,target);
    const saved = await persistent?.get(context.key,target);
    if (generation !== token) return null;
    if (saved && saved.time > (best?.time ?? -1)) { best = saved; context.checkpoints.set(saved.time,saved); }
    if (best) sim.restore(best);
  }
  const seedTime = Math.floor(Math.min(target,request.restriction?.start ?? target)/60)*60;
  if (sim.time < seedTime || (!request.restriction && sim.time === 0)) {
    const prepared = await baselineAt(request,seedTime);
    if (generation !== token) return null;
    if (prepared && prepared.time > sim.time) { sim.restore(prepared); context.checkpoints.set(sim.time,sim.checkpoint()); }
    else if (!prepared && request.restriction && sim.time < seedTime) {
      const base = {...request,restriction:null,seconds:seedTime,displayTarget:request.displayTarget ?? target};
      if (!await calculate(base,token)) return null;
      sim.restore(contextFor(normalized(base)).simulation.checkpoint()); context.checkpoints.set(sim.time,sim.checkpoint());
    }
  }
  if (sim.time === target) mode = request.restriction || request.heavyShare != null ? 'cached' : 'precomputed';
  let lastProgress = 0;
  while (target-sim.time > 1e-8 && generation === token) {
    const started = performance.now();
    while (target-sim.time > 1e-8 && performance.now()-started < 35) {
      const next = (Math.floor((sim.time+1e-8)/900)+1)*900;
      sim.step(Math.min(target-sim.time,next-sim.time));
      if (Math.abs(sim.time-next) < 1e-8) context.checkpoints.set(next,sim.checkpoint());
    }
    if (!request.quiet && performance.now()-lastProgress > 200) {
      postMessage({type:'progress',id:request.id,computed:sim.time,target:request.displayTarget ?? target}); lastProgress = performance.now();
    }
    await yieldTask();
  }
  if (generation !== token) return null;
  remember(context,target);
  return {snapshot:sim.snapshot(),mode};
}
async function average(request, token) {
  const days = request.days || [{day:request.day,weight:1}];
  if (!days.length || days.some(d => !['weekday','saturday','sunday'].includes(d.day) || !Number.isFinite(d.weight) || d.weight <= 0)) throw Error('Ungültige Tagesauswahl.');
  const combined = new Map();
  for (const day of days) combined.set(day.day,(combined.get(day.day)||0)+day.weight);
  const total = [...combined.values()].reduce((a,b) => a+b,0), entries = [];
  for (const [day,weight] of combined) {
    const result = await calculate({...request,day},token); if (!result) return null;
    entries.push({...result,weight:weight/total});
  }
  return {snapshot:meanSnapshots(entries),mode:entries.every(e => e.mode === 'precomputed') ? 'precomputed' : entries.every(e => e.mode === 'cached') ? 'cached' : 'computed'};
}
async function band(request, token) {
  if (!request.restriction) throw Error('Zuerst eine Engstelle konfigurieren.');
  const rows = [], total = 15; let completed = 0;
  for (const strategy of ['zipper','early','late']) {
    const values = [];
    for (const capacityDrop of [0,.08,.15]) for (const mergeDelay of strategy === 'late' ? [0,1,2] : strategy === 'early' ? [1] : [0]) {
      const result = await average({...request,quiet:true,restriction:{...request.restriction,strategy,capacityDrop,mergeDelay}},token);
      if (!result) return null;
      const s = result.snapshot;
      values.push({capacityDrop,mergeDelay,waiting:s.totals.waiting+s.totals.outside,jamKm:s.totals.jamLength/1000,
        outflow:s.flow[request.restriction.cell],vehicleHours:s.totals.systemVehicleHours});
      postMessage({type:'progress',phase:'band',id:request.id,completed:++completed,total});
    }
    rows.push({strategy,values});
  }
  return rows;
}
async function run() {
  if (running) return; running = true;
  try { while (pending) {
    const request = pending, token = generation; pending = null;
    try {
      postMessage({type:'progress',phase:request.type === 'band' ? 'band' : 'preparing',id:request.id,completed:0,total:15});
      await yieldTask(); if (token !== generation) continue;
      if (request.type === 'band') {
        const rows = await band(request,token); if (rows && token === generation) postMessage({type:'bandResult',id:request.id,rows});
      } else {
        const result = await average(request,token);
        if (result && token === generation) postMessage({type:'result',id:request.id,...result});
      }
    } catch (error) { if (token === generation) postMessage({type:'error',id:request.id,message:error.message}); }
  } } finally { running = false; }
}
self.onmessage = ({data:message}) => {
  if (message.type === 'init') {
    graph = message.graph; detectors = message.detectors || {}; baseline = message.baseline || null;
    persistent = new ScenarioCache(message.cacheNamespace || baseline?.scenarioId || 'unversioned');
    contexts.clear(); demands.clear(); compositions.clear(); hours.clear(); pending = null; generation++;
    for (const [key,value] of Object.entries(message.demands || {})) demands.set(key,value);
    postMessage({type:'ready'});
  } else if (['compute','band'].includes(message.type) && graph) { pending = message; generation++; void run(); }
  else if (message.type === 'cancel') { pending = null; generation++; }
};
