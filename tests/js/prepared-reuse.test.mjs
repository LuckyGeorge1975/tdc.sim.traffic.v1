import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {compatiblePreparation, prunePrepared, thinCheckpointChunk} from '../../src/build/prepared-reuse.mjs';
import {buildFlowGraph,NetworkSimulation} from '../../src/simulation/traffic-flow.js';
import {packCheckpoints,unpackCheckpoint} from '../../src/data/prepared-data.js';
import {createHash} from 'node:crypto';

test('new restriction rules leave the established unrestricted Float64 trajectory unchanged',()=>{
  const graph=buildFlowGraph(Array.from({length:12},(_,i)=>({id:String(i),fromNode:i,toNode:i+1,length:500,lanes:3,kind:'motorway',road:'A5'})));
  const demand={sources:graph.sources.map(cell=>({cell,share:1,hours:Array.from({length:24},(_,h)=>({vehicles:2000+100*h,heavyShare:.25}))}))};
  const sim=new NetworkSimulation(graph,demand),frames=[];
  for(const time of [0,900,1800,3600]){sim.advanceTo(time);frames.push(sim.checkpoint());}
  assert.equal(createHash('sha256').update(new Uint8Array(packCheckpoints(frames,graph.cells.length,graph.sources.length,0))).digest('hex'),
    '83dd4bdf6118b1feec06608222c571a566673d9a50a1ada5ea80607a50b46cb8');
});

test('thinning stored minutes preserves exact Float64 states and exact replay between checkpoints',()=>{
  const graph=buildFlowGraph([{id:'road',fromNode:0,toNode:1,length:500,lanes:3,kind:'motorway',road:'A5'}]);
  const demand={sources:graph.sources.map(cell=>({cell,share:1,hours:Array.from({length:24},()=>({vehicles:1234,heavyShare:.25}))}))};
  const sim=new NetworkSimulation(graph,demand),frames=[];
  for(let minute=0;minute<60;minute++){sim.advanceTo(minute*60);frames.push(sim.checkpoint());}
  const bytes=packCheckpoints(frames,graph.cells.length,graph.sources.length,0);
  const thin=thinCheckpointChunk(bytes,graph.cells.length,graph.sources.length,0,5);
  assert.ok(thin.byteLength<bytes.byteLength/4);
  for(let minute=0;minute<60;minute+=5)assert.deepEqual(unpackCheckpoint(thin,minute,graph.cells.length,graph.sources.length),frames[minute]);
  const replay=new NetworkSimulation(graph,demand);replay.restore(unpackCheckpoint(thin,50,graph.cells.length,graph.sources.length));
  replay.advanceTo(54*60);assert.deepEqual(replay.checkpoint(),frames[54]);
  assert.throws(()=>thinCheckpointChunk(thin,graph.cells.length,graph.sources.length,0,1));
});

test('prepared trajectories require the same solver, graph and exact day demand',()=>{
  const data={version:2,graph:{cells:[{length:500}],sources:[0]},demands:{'bast:weekday':{sources:[{vehicles:1234}]}}};
  const previous={manifest:{version:2,engineId:'solver-a'},data:structuredClone(data)};
  assert.equal(compatiblePreparation(previous,data,'solver-a','bast:weekday'),true);
  assert.equal(compatiblePreparation(previous,data,'solver-b','bast:weekday'),false);
  assert.equal(compatiblePreparation(previous,data,'solver-a','bast:sunday'),false);
  const changed=structuredClone(data);changed.demands['bast:weekday'].sources[0].vehicles++;
  assert.equal(compatiblePreparation(previous,changed,'solver-a','bast:weekday'),false);
  changed.demands=data.demands;changed.graph.cells[0].length++;
  assert.equal(compatiblePreparation(previous,changed,'solver-a','bast:weekday'),false);
  assert.equal(compatiblePreparation({...previous,manifest:{version:2,id:'unknown'}},data,'solver-a','bast:weekday'),false);
});

test('cache pruning removes obsolete generated trajectories and preserves active files and source siblings',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'traffic-prepared-'));
  assert.equal(path.dirname(path.resolve(root)),path.resolve(tmpdir()));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const output=path.join(root,'prepared'),id='0123456789abcdef0123';
  await mkdir(path.join(output,id),{recursive:true});await mkdir(path.join(output,'old'),{recursive:true});
  await writeFile(path.join(root,'source.json'),'source');await writeFile(path.join(output,'manifest.json'),'manifest');
  await writeFile(path.join(output,'old','old.bin'),'old');await writeFile(path.join(output,id,'unused.bin'),'unused');
  await writeFile(path.join(output,id,'bast.bin'),'active');
  await prunePrepared(pathToFileURL(output+path.sep),{id,files:[id+'/bast.bin']});
  assert.deepEqual((await readdir(output)).sort(),[id,'manifest.json'].sort());
  assert.deepEqual(await readdir(path.join(output,id)),['bast.bin']);
  assert.equal(await readFile(path.join(root,'source.json'),'utf8'),'source');
  await assert.rejects(prunePrepared(pathToFileURL(output+path.sep),{id:'../source.json',files:[]}));
});
