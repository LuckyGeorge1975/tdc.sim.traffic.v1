import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {buildFlowGraph, bindBoundaryDemand, NetworkSimulation} from '../../src/simulation/traffic-flow.js';
import http from 'node:http';
import {gzipSync} from 'node:zlib';
import {packCheckpoints} from '../../src/data/prepared-data.js';

const graph = buildFlowGraph(Array.from({length: 8}, (_, i) => ({id: String(i), fromNode: i, toNode: i+1,
  length: 500, lanes: 1, kind: 'motorway', maxspeed: '100', road: 'A5'})));
const detector = {id: 'sensor', segmentId: '4', profiles: {
  weekday: Array.from({length: 24}, () => ({vehicles: 1200, heavyShare: .1})),
  sunday: Array.from({length: 24}, () => ({vehicles: 200, heavyShare: .05})),
}};

async function workerFor(t, init = {}) {
  const moduleUrl = new URL('../../src/simulation/traffic-worker.js', import.meta.url).href;
  const worker = new Worker(`
    const {parentPort} = require('node:worker_threads');
    globalThis.self = globalThis;
    let auditSteps = 0;
    globalThis.postMessage = value => parentPort.postMessage({...value,auditSteps});
    parentPort.on('message', data => globalThis.onmessage({data}));
    import(${JSON.stringify(new URL('../../src/simulation/traffic-flow.js',import.meta.url).href)}).then(({NetworkSimulation})=>{
      const step=NetworkSimulation.prototype.step;
      NetworkSimulation.prototype.step=function(...args){auditSteps++;return step.apply(this,args);};
      return import(${JSON.stringify(moduleUrl)});
    }).then(() => parentPort.postMessage({type:'loaded'}));
  `, {eval: true});
  t.after(() => worker.terminate());
  const messages = [];
  worker.on('message', message => messages.push(message));
  const wait = predicate => new Promise((resolve, reject) => {
    const existing = messages.find(predicate);
    if (existing) { resolve(existing); return; }
    const timer = setTimeout(() => { cleanup(); reject(Error('Worker did not reply')); }, 10000);
    const listen = message => { if (predicate(message)) { cleanup(); resolve(message); } };
    const error = value => { cleanup(); reject(value); };
    const cleanup = () => { clearTimeout(timer); worker.off('message', listen); worker.off('error', error); };
    worker.on('message', listen); worker.on('error', error);
  });
  await wait(message => message.type === 'loaded');
  worker.postMessage({type: 'init', graph, detectors: {bast: [detector]}, ...init});
  await wait(message => message.type === 'ready');
  const compute = async (id, seconds, extra = {}) => {
    worker.postMessage({type: 'compute', id, seconds, source: 'bast', day: 'weekday', restriction: null, ...extra});
    const reply = await wait(message => message.id === id && ['result', 'error'].includes(message.type));
    assert.equal(reply.type, 'result', reply.message);
    return reply.snapshot;
  };
  return {worker, messages, wait, compute};
}

test('worker seeking, context switches and replay preserve deterministic network results', async t => {
  const {compute} = await workerFor(t);
  const original = await compute(1, 1800);
  await compute(2, 3600);
  assert.deepEqual(await compute(3, 1800), original);
  const holiday = await compute(4, 1800, {day: 'sunday'});
  assert.ok(holiday.totals.generated < original.totals.generated);
  assert.deepEqual(await compute(5, 1800), original);
});

test('worker cancels superseded calculations and returns the newest request', async t => {
  const {worker, messages, wait} = await workerFor(t);
  worker.postMessage({type: 'compute', id: 1, seconds: 86400, source: 'bast', day: 'weekday', restriction: null});
  await wait(message => message.id === 1 && message.type === 'progress');
  worker.postMessage({type: 'cancel'});
  worker.postMessage({type: 'compute', id: 2, seconds: 0, source: 'bast', day: 'weekday', restriction: null});
  const reply = await wait(message => message.id === 2 && message.type === 'result');
  assert.equal(reply.snapshot.time, 0);
  assert.equal(reply.snapshot.totals.vehicles, 0);
  assert.ok(!messages.some(message => message.id === 1 && message.type === 'result'));
});

test('selected-day averages use calendar weights and retain independent nonlinear queue results', async t => {
  const {compute} = await workerFor(t);
  const weekday = await compute(1, 1800), sunday = await compute(2, 1800, {day: 'sunday'});
  const average = await compute(3, 1800, {days: [{day: 'weekday', weight: 5}, {day: 'sunday', weight: 1}]});
  assert.ok(Math.abs(average.totals.vehicles-(weekday.totals.vehicles*5+sunday.totals.vehicles)/6) < 1e-8);
  for (let i = 0; i < graph.cells.length; i++) assert.ok(Math.abs(average.queue[i]-(weekday.queue[i]*5+sunday.queue[i])/6) < 1e-8);
  assert.ok(Math.abs(average.totals.balanceError) < 1e-8);
});

test('worker strategy switches recompute late braking losses and retain exact zero-loss replay', async t => {
  const roads = buildFlowGraph(Array.from({length: 6}, (_, i) => ({id: String(i), fromNode: i, toNode: i+1,
    length: 500, lanes: 2, kind: 'motorway', maxspeed: '100', road: 'A5'})));
  const sensor = {...detector, profiles: {weekday: Array.from({length: 24}, () => ({vehicles: 3000, heavyShare: .2}))}};
  const {compute} = await workerFor(t, {graph: roads, detectors: {bast: [sensor]}});
  const restriction = {cell: 3, open: 1, approach: 2, side: 'left', start: 300, end: 2400};
  const zipper = await compute(1, 1800, {restriction: {...restriction, strategy: 'zipper'}});
  const late = await compute(2, 1800, {restriction: {...restriction, strategy: 'late', mergeDelay: 1}});
  assert.ok(late.flow[3] < zipper.flow[3]); assert.ok(late.totals.exited < zipper.totals.exited);
  assert.ok(Math.abs(late.totals.balanceError) < 1e-8);
  assert.deepEqual(await compute(3, 1800, {restriction: {...restriction, strategy: 'late', mergeDelay: 0}}), zipper);
  assert.deepEqual(await compute(4, 1800, {restriction: {...restriction, strategy: 'late', mergeDelay: 1}}), late);
});

test('manual truck shares change the conserved vehicle mixture while preserving requested vehicle volumes', async t => {
  const {compute} = await workerFor(t);
  const cars = await compute(1, 1800, {heavyShare: 0});
  const mixed = await compute(2, 1800, {heavyShare: .25});
  const trucks = await compute(3, 1800, {heavyShare: 1});
  assert.ok(cars.heavy.every(v => v === 0));
  for (const [result, share] of [[mixed, .25], [trucks, 1]]) {
    assert.ok(Math.abs(result.totals.generated-cars.totals.generated) < 1e-8);
    const heavy = result.heavy.reduce((sum, n) => sum+n, 0);
    assert.ok(Math.abs(heavy/result.totals.vehicles-share) < 1e-8);
    assert.ok(Math.abs(result.totals.balanceError) < 1e-8);
    assert.ok(Math.abs(result.totals.pceBalanceError) < 1e-8);
  }
});

test('worker replays from five-minute baselines and resumes custom closures exactly', async t => {
  const demand = bindBoundaryDemand(graph, [detector], 'weekday', 30000, {calibrate: true});
  const sim = new NetworkSimulation(graph, demand), frames = [];
  for (let m = 0; m < 60; m++) { sim.advanceTo(m*60); frames.push(sim.checkpoint()); }
  const chunk = gzipSync(new Uint8Array(packCheckpoints(frames.filter((_,minute)=>minute%5===0), graph.cells.length, graph.sources.length, 0,5)));
  const changedDemand = {...demand,sources:demand.sources.map(s=>({...s,hours:s.hours.map(h=>({...h,heavyShare:.25}))}))};
  const presetSim=new NetworkSimulation(graph,changedDemand),presetFrames=[];
  for(const time of [0,900,1800,2700]){presetSim.advanceTo(time);presetFrames.push(presetSim.checkpoint());}
  const coarse=gzipSync(new Uint8Array(packCheckpoints(presetFrames,graph.cells.length,graph.sources.length,0,15)));
  const server = http.createServer((req, res) => { res.writeHead(200); res.end(req.url.includes('heavy') ? coarse : chunk); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const {compute, messages} = await workerFor(t, {demands: {'bast:weekday': demand}, baseline: {
    baseUrl:`http://127.0.0.1:${server.address().port}/`,scenarios:{'bast:weekday':'baseline'},intervalMinutes:5,heavyScenarios:{'bast:weekday:0.25':{scenario:'heavy',intervalMinutes:15}}}});
  const expected = new NetworkSimulation(graph, demand); expected.restore(frames[30]);
  assert.deepEqual(await compute(1, 1800), expected.snapshot());
  assert.equal(messages.find(m => m.id === 1 && m.type === 'result').mode, 'precomputed');
  const restriction = {cell: 4, closed: 1, start: 660, end: 1000};
  const full = new NetworkSimulation(graph, demand, {restriction}); full.advanceTo(1200);
  const actual = await compute(2, 1200, {restriction});
  assert.ok(Math.abs(actual.totals.vehicles-full.snapshot().totals.vehicles) < 1e-8);
  assert.deepEqual(await compute(3, 300), (() => { const s = new NetworkSimulation(graph, demand); s.restore(frames[5]); return s.snapshot(); })());
  const custom = await compute(4, 1200, {restriction, heavyShare: .25});
  const changedFull = new NetworkSimulation(graph, changedDemand, {restriction}); changedFull.advanceTo(1200);
  assert.ok(Math.abs(custom.totals.vehicles-changedFull.snapshot().totals.vehicles) < 1e-8);
  assert.ok(Math.abs(custom.heavy.reduce((a, b) => a+b, 0)/custom.totals.vehicles-.25) < 1e-8);
  assert.equal(messages.find(m => m.id === 4 && m.type === 'result').mode, 'computed');
  await compute(5,1800,{restriction});
  const before=messages.find(m=>m.id===5&&m.type==='result').auditSteps;
  const back=await compute(6,1740,{restriction});
  const after=messages.find(m=>m.id===6&&m.type==='result').auditSteps;
  assert.ok(after-before<200,'backward seek must use the 15-minute scenario checkpoint');
  const expectedBack=new NetworkSimulation(graph,demand,{restriction});expectedBack.advanceTo(1740);
  assert.deepEqual(back,expectedBack.snapshot());
  const stepCount=messages.find(m=>m.id===6&&m.type==='result').auditSteps;
  const presetResult=await compute(7,1260,{heavyShare:.25});
  assert.ok(messages.find(m=>m.id===7&&m.type==='result').auditSteps-stepCount<=73,'uniform truck baseline should restore the 15-minute preset');
  const presetReference=new NetworkSimulation(graph,changedDemand);presetReference.advanceTo(1260);
  assert.deepEqual(presetResult,presetReference.snapshot());
  const beforeReplay=messages.find(m=>m.id===7&&m.type==='result').auditSteps;
  const minute29=await compute(8,1740);
  const reference=new NetworkSimulation(graph,demand);reference.advanceTo(1740);
  assert.deepEqual(minute29,reference.snapshot());
  assert.ok(messages.find(m=>m.id===8&&m.type==='result').auditSteps-beforeReplay<=49);
});

test('parameter bands evaluate independent combinations and source-day averages',async t=>{
  const {worker,wait}=await workerFor(t);
  worker.postMessage({type:'band',id:1,seconds:900,source:'bast',day:'weekday',restriction:{cell:4,open:0,start:300,end:600,strategy:'zipper'}});
  const result=await wait(m=>m.id===1&&['bandResult','error'].includes(m.type));
  assert.equal(result.type,'bandResult',result.message);
  assert.deepEqual(result.rows.map(row=>row.values.length),[3,3,9]);
  assert.ok(result.rows.every(row=>row.values.every(value=>Number.isFinite(value.vehicleHours)&&value.waiting>=0)));
});
