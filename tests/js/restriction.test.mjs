import test from 'node:test';
import assert from 'node:assert/strict';
import {buildFlowGraph,NetworkSimulation,mergeDischarge} from '../../src/simulation/traffic-flow.js';
import {restrictionPlan} from '../../src/simulation/restriction.js';
import {packCheckpoints,unpackCheckpoint} from '../../src/data/prepared-data.js';

const segment=(id,a,b,extra={})=>({id,fromNode:a,toNode:b,length:500,lanes:4,kind:'motorway',maxspeed:'130',road:'A5',...extra});
const chain=()=>buildFlowGraph(Array.from({length:12},(_,i)=>segment(String(i),i,i+1)));
const demand=(graph,vehicles=5800)=>({measuredSources:graph.sources.length,sources:graph.sources.map(cell=>({cell,share:1,
  hours:Array.from({length:24},()=>({vehicles,heavyShare:.15}))}))});
const restriction={cell:6,open:3,approach:4,start:300,end:2400,strategy:'early',earlyZoneMeters:1000,lengthMeters:1000};

test('worksite and early zone have independent physical lengths and exclude ramps and ambiguous branches',()=>{
  const graph=chain(), plan=restrictionPlan(graph,restriction);
  assert.equal(plan.workLength,1000);assert.equal(plan.earlyLength,1000);
  assert.deepEqual(plan.cells.filter(c=>c.early).map(c=>c.id),[5,4]);
  assert.deepEqual(plan.cells.filter(c=>!c.early).map(c=>c.id),[6,7]);
  const fork=buildFlowGraph([segment('in',0,1),segment('next',1,2),segment('ramp',1,3,{kind:'motorway_link'}),segment('branch',1,4)]);
  const r={...restriction,cell:fork.locations.in[0].cell};const p=restrictionPlan(fork,r);
  assert.equal(p.cells.filter(c=>!c.early).length,1);assert.equal(p.workTruncated,true);
  assert.ok(p.cells.every(c=>fork.cells[c.id].kind==='motorway'));
});

test('all strategies can lose capacity when congestion is upstream of the early zone',()=>{
  const graph=chain(), runs=['early','zipper','late'].map(strategy=>new NetworkSimulation(graph,demand(graph),
    {restriction:{...restriction,strategy,capacityDrop:.08,mergeDelay:0}}));
  for(const sim of runs){sim.advanceTo(1800);assert.ok(sim.restrictionPressure()>.99);
    assert.ok(Math.abs(sim.capacity(6)/sim.nominalCapacity(6)-.92)<1e-9);
    assert.ok(Math.abs(sim.snapshot().totals.balanceError)<1e-6);}
  runs[0].n.fill(0);runs[0].n[3]=graph.cells[3].capacity/graph.cells[3].speed*graph.cells[3].length*2;
  assert.equal(runs[0].restrictionPressure(),1,'a queue outside the early zone activates the common drop');
  assert.equal(runs[0].availableStorage(4),graph.cells[4].storage);
  assert.equal(runs[0].availableStorage(4,2500),graph.cells[4].storage);
});

test('speed restrictions apply along the worksite and do not invent free-flow queues',()=>{
  const graph=chain(),sim=new NetworkSimulation(graph,demand(graph,3000),{restriction:{...restriction,strategy:'zipper',speedKmh:80}});
  assert.ok(Math.abs(sim.nominalCapacity(7,600)*3600-3*1894.7368421052631)<1e-6);
  assert.equal(sim.nominalCapacity(8,600),graph.cells[8].capacity);
  const snapshot=sim.advanceTo(1800);assert.ok(snapshot.queue[7]<.01);
});

test('serial merge capacity uses individual stages and leaves a single drop unchanged',()=>{
  const base={approach:4,occupancy:200,critical:100,heavyShare:.15,delay:1,side:'left'};
  assert.ok(Math.abs(mergeDischarge({...base,open:1,nominal:2000/3600})*3600-1468.0851063829787)<1e-6);
  assert.ok(Math.abs(mergeDischarge({...base,open:3,nominal:6000/3600})*3600-5353.448275862069)<1e-6);
});

test('minute inflow and outflow explain changes in cell stock and survive coarse checkpoints',()=>{
  const graph=chain(),sim=new NetworkSimulation(graph,demand(graph,1000));const frames=[];
  for(const time of [0,900,1800]){sim.advanceTo(time);frames.push(sim.checkpoint());}
  const bytes=packCheckpoints(frames,graph.cells.length,graph.sources.length,0,15);
  assert.deepEqual(unpackCheckpoint(bytes,15,graph.cells.length,graph.sources.length),frames[1]);
  assert.throws(()=>unpackCheckpoint(bytes,7,graph.cells.length,graph.sources.length));
  const before=sim.snapshot();const after=sim.advanceTo(1860);
  for(let i=0;i<graph.cells.length;i++)assert.ok(Math.abs((after.contents[i]-after.heavy[i])-(before.contents[i]-before.heavy[i])-(after.inflow[i]-after.flow[i])/60)<1e-7);
  assert.ok(after.totals.systemVehicleHours>before.totals.systemVehicleHours);
});
