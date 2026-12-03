// Reproducible comparison using the imported real OSM/BASt data, no synthetic fallback.
import {readFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {assignBastProfiles} from '../data/bast.js';
import {buildFlowGraph,bindBoundaryDemand,NetworkSimulation} from '../simulation/traffic-flow.js';
import {aggregateFlowGraph} from '../simulation/graph-aggregation.js';
import {serialize} from '../build/prepared-reuse.mjs';

const root=new URL('../../',import.meta.url),read=async path=>JSON.parse(await readFile(new URL(path,root)));
const [network,bast]=await Promise.all([read('data/network.json'),read('data/bast.json')]);
const assigned=assignBastProfiles(network.segments,bast.stations),fine=buildFlowGraph(assigned.segments);
const argument=(name,fallback)=>Number(process.argv.find(arg=>arg.startsWith(`--${name}=`))?.split('=')[1]??fallback);
const seconds=argument('hours',1)*3600,repeats=argument('repeats',3),rows=[];
if(!(seconds>0&&seconds<=86400&&Number.isInteger(repeats)&&repeats>0))throw Error('Ungültiger Benchmark-Zeitraum oder Wiederholungszahl.');
for(const target of [500,1000,1500]){
  const graph=target===500 ? fine : aggregateFlowGraph(fine,target);
  const demand=bindBoundaryDemand(graph,assigned.directions,'weekday',30000,{calibrate:true});
  const trials=[];let checkpoint,snapshot;
  for(let trial=0;trial<=repeats;trial++){
    const sim=new NetworkSimulation(graph,demand),start=performance.now();
    snapshot=sim.advanceTo(seconds);if(trial)trials.push(performance.now()-start);checkpoint=sim.checkpoint();
  }
  rows.push({targetMetres:target,cells:graph.cells.length,pairs:graph.pairs.length,junctions:graph.junctions.length,
    sources:graph.sources.length,sinks:graph.sinks.length,stepSeconds:graph.step,
    medianMs:Math.round(trials.sort((a,b)=>a-b)[Math.floor(trials.length/2)]),
    checkpointBytes:(graph.cells.length*6+graph.sources.length*2+10)*8,
    compressedStateBytes:gzipSync(serialize(checkpoint)).byteLength,
    totals:snapshot.totals});
}
console.log(JSON.stringify({simulatedSeconds:seconds,repeats,rows},null,2));
