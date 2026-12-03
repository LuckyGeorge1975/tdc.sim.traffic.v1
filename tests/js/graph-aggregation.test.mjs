import test from 'node:test';
import assert from 'node:assert/strict';
import {buildFlowGraph, NetworkSimulation} from '../../src/simulation/traffic-flow.js';
import {aggregateFlowGraph} from '../../src/simulation/graph-aggregation.js';
import {compatiblePreparation} from '../../src/build/prepared-reuse.mjs';
import {sectionGeometry,cellAtFraction} from '../../src/map/map-interaction.js';

const road=(id,fromNode,toNode,extra={})=>({id,fromNode,toNode,length:500,lanes:3,maxLanes:3,road:'A5',kind:'motorway',...extra});
const input=graph=>({measuredSources:graph.sources.length,sources:graph.sources.map(cell=>({cell,share:1,detectorId:'test',
  hours:Array.from({length:24},()=>({vehicles:3000,heavyShare:.2}))}))});

test('aggregation preserves total length, storage, travel time and every geometry weight',()=>{
  const fine=buildFlowGraph(Array.from({length:8},(_,i)=>road(String(i),i,i+1))),coarse=aggregateFlowGraph(fine,1000);
  assert.equal(coarse.cells.length,4);assert.deepEqual(coarse.links,[[1],[2],[3],[]]);
  for(const key of ['length','storage','maxStorage','travelTime'])assert.ok(Math.abs(fine.cells.reduce((n,c)=>n+c[key],0)-coarse.cells.reduce((n,c)=>n+c[key],0))<1e-8);
  for(const [id,parts]of Object.entries(coarse.locations)){
    assert.equal(parts.reduce((n,p)=>n+p.weight,0),1);
    assert.ok(parts.every(p=>coarse.cells[p.cell].members.includes(id)));
  }
  assert.equal(coarse.locations['0'][0].cell,coarse.locations['1'][0].cell);
  assert.deepEqual(coarse.sources,[0]);assert.deepEqual(coarse.sinks,[3]);
});

test('junctions and changes of lanes, optional lanes, road, kind or speed are never removed',()=>{
  for(const extra of [{lanes:2},{maxLanes:4},{road:'A3'},{kind:'motorway_link'},{maxspeed:'80'},{lanes:null}]){
    const graph=aggregateFlowGraph(buildFlowGraph([road('a',0,1),road('b',1,2,extra)]),1000);
    assert.equal(graph.cells.length,2,JSON.stringify(extra));
  }
  const fine=buildFlowGraph([road('in',0,1),road('main',1,2),road('ramp',1,3,{kind:'motorway_link'}),road('out',2,4)]);
  const graph=aggregateFlowGraph(fine,1000),at=id=>graph.locations[id][0].cell;
  assert.equal(graph.junctions.length,fine.junctions.length);
  assert.deepEqual(new Set(graph.links[at('in')]),new Set([at('main'),at('ramp')]));
  assert.notEqual(at('in'),at('main'));assert.equal(at('main'),at('out'));
  assert.ok(Math.abs(graph.junctions[0].rows[0].turns.reduce((n,t)=>n+t.beta,0)-1)<1e-12);
});

test('a geometry edge crossing several old cells remains selectable and focusable after aggregation',()=>{
  const segments=[road('long',0,1,{length:1200,geometry:[[8,50],[8.02,50]]})];
  const graph=aggregateFlowGraph(buildFlowGraph(segments),1000),parts=graph.locations.long;
  assert.equal(parts.length,2);assert.ok(Math.abs(parts[0].weight-2/3)<1e-10);
  assert.equal(cellAtFraction(parts,.5),parts[0].cell);assert.equal(cellAtFraction(parts,.9),parts[1].cell);
  const sections=sectionGeometry(segments,graph.locations);
  assert.equal(sections.size,2);
  assert.ok(Math.abs(sections.get(parts[0].cell).bounds[2]-sections.get(parts[1].cell).bounds[0])<1e-6);
});

test('coarsened closures conserve both vehicle classes, propagate spillback and clear after reopening',()=>{
  const segments=Array.from({length:12},(_,i)=>road(String(i),i,i+1));
  for(const graph of [buildFlowGraph(segments),aggregateFlowGraph(buildFlowGraph(segments),1000)]){
    const cell=graph.locations['6'][0].cell,sim=new NetworkSimulation(graph,input(graph),{restriction:{cell,open:0,start:600,end:2400,lengthMeters:1000}});
    const blocked=sim.advanceTo(2300);
    assert.ok(blocked.totals.waiting>100&&blocked.totals.outside>100);
    assert.ok(blocked.queue[graph.predecessors[cell][0]]>0);
    const cleared=sim.advanceTo(7200);
    assert.ok(cleared.totals.waiting<.01&&cleared.totals.outside<.01);
    assert.ok(Math.abs(cleared.totals.balanceError)<1e-5&&Math.abs(cleared.totals.pceBalanceError)<1e-5);
    for(let i=0;i<sim.n.length;i++)assert.ok(sim.n[i]>=-1e-8&&sim.n[i]<=graph.cells[i].storage+1e-8&&sim.heavy[i]<=sim.n[i]/2+1e-8);
  }
});

test('constant free traffic retains steady throughput and traversal time after coarsening',()=>{
  const segments=Array.from({length:12},(_,i)=>road(String(i),i,i+1));
  const run=graph=>{const sim=new NetworkSimulation(graph,input(graph));sim.advanceTo(7200);return {sim,snapshot:sim.snapshot()};};
  const fine=run(buildFlowGraph(segments)),coarse=run(aggregateFlowGraph(buildFlowGraph(segments),1000));
  assert.ok(Math.abs(fine.snapshot.totals.exited-coarse.snapshot.totals.exited)<.01);
  assert.ok(Math.abs(fine.snapshot.totals.vehicles-coarse.snapshot.totals.vehicles)<.01);
  assert.ok(Math.abs(coarse.snapshot.flow.at(-1)-3000)<.01);
  const previous={manifest:{version:2,engineId:'same'},data:{version:2,graph:fine.sim.graph,demands:{day:input(fine.sim.graph)}}};
  assert.equal(compatiblePreparation(previous,{version:2,graph:coarse.sim.graph,demands:{day:input(coarse.sim.graph)}},'same','day'),false);
});

test('directed cycles keep their closing connection and empty graphs remain valid',()=>{
  const graph=aggregateFlowGraph(buildFlowGraph([road('a',0,1),road('b',1,2),road('c',2,0)]),2000);
  assert.equal(graph.cells.length,1);assert.deepEqual(graph.links,[[0]]);assert.deepEqual(graph.pairs,[[0,0]]);
  assert.deepEqual(graph.sources,[]);assert.deepEqual(graph.sinks,[]);
  assert.equal(aggregateFlowGraph(buildFlowGraph([]),1000).cells.length,0);
  assert.throws(()=>aggregateFlowGraph(graph,0));
});
