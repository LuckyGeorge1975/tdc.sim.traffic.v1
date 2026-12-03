import {readFile, writeFile, mkdir, rename, access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {gzipSync, gunzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {attachProfiles} from '../simulation/network.js';
import {assignBastProfiles, validateBastData} from '../data/bast.js';
import {buildFlowGraph, bindBoundaryDemand, NetworkSimulation} from '../simulation/traffic-flow.js';
import {edges, demand as syntheticDemand} from '../simulation/model.js';
import {sectionGeometry} from '../map/map-interaction.js';
import {packCheckpoints, PREPARED_VERSION} from '../data/prepared-data.js';
import {PREPARATION_CONFIG} from './preparation-config.js';

const root = new URL('../../', import.meta.url), output = new URL('data/prepared/', root);
// Background geography and scenario-only rules do not invalidate unrestricted days.
const inputs = ['data/network.json','data/bast.json','src/build/preparation-config.js','src/data/prepared-data.js',
  'src/simulation/network.js','src/data/bast.js','src/simulation/traffic-flow.js','src/simulation/model.js'];
const contents = await Promise.all(inputs.map(path => readFile(new URL(path, root))));
const hash = createHash('sha256'); inputs.forEach((path,i) => hash.update(path).update(contents[i]));
const id = hash.digest('hex').slice(0,20);
const scenarioHash = createHash('sha256').update(id);
for (const path of ['src/simulation/restriction.js','src/simulation/traffic-runtime.js','src/data/scenario-cache.js','src/simulation/day-selection.js']) scenarioHash.update(await readFile(new URL(path,root)));
const scenarioId = scenarioHash.digest('hex').slice(0,20);
const metadataId = createHash('sha256').update(id).update(await readFile(new URL('src/map/map-interaction.js',root))).digest('hex').slice(0,12);
const option = process.argv.find(arg => arg.startsWith('--heavy-shares='));
const shares = option?.endsWith('=none') ? [] : (option ? option.split('=')[1].split(',').map(Number) : [.1,.15,.2,.25,.3]);
if (shares.some(value => !Number.isFinite(value) || value < 0 || value > 1)) throw Error('Ungültige vorberechnete LKW-Anteile.');
const heavyShares = [...new Set(shares)].sort((a,b) => a-b);
const manifestPath = new URL('manifest.json',output), target = new URL(id+'/',output);
await mkdir(target,{recursive:true});
const stringify = value => JSON.stringify(value,(_,v) => ArrayBuffer.isView(v) ? Array.from(v) : v);
const save = async (name,bytes) => {
  await writeFile(new URL(name+'.tmp',target),bytes); await rename(new URL(name+'.tmp',target),new URL(name,target));
};
const complete = async name => {
  if (process.argv.includes('--force')) return false;
  try { await access(new URL(name,target)); return true; } catch { return false; }
};
let previous;
try { previous = JSON.parse(await readFile(manifestPath)); } catch {}
let data;
const networkName = `network-${metadataId}.json.gz`;
if (await complete(networkName)) data = JSON.parse(gunzipSync(await readFile(new URL(networkName,target))));
else {
  const network = JSON.parse(contents[0]), bast = validateBastData(JSON.parse(contents[1]));
  const assigned = assignBastProfiles(attachProfiles(network.segments),bast.stations);
  const graph = buildFlowGraph(assigned.segments,{cellLength:PREPARATION_CONFIG.cellLength}), days = ['weekday','saturday','sunday'];
  const profiles = new Map(edges.map(edge => [edge.id,{id:'synthetic:'+edge.id,profiles:Object.fromEntries(days.map(day =>
    [day,Array.from({length:24},(_,h) => ({vehicles:syntheticDemand(edge,h),heavyShare:edge.truck}))]))}]));
  const synthetic = assigned.segments.filter(s => profiles.has(s.profileId)).map(s => ({...profiles.get(s.profileId),segmentId:s.id}));
  const detectors = {bast:assigned.directions,synthetic}, demands = {}, scenarios = {};
  for (const source of ['bast','synthetic']) for (const day of days) {
    const key = source+':'+day; console.log(`Bereite ${key} vor …`);
    demands[key] = bindBoundaryDemand(graph,detectors[source],day,30000,{calibrate:PREPARATION_CONFIG.calibrateBast && source === 'bast'});
    scenarios[key] = source === 'synthetic' ? 'synthetic-weekday' : source+'-'+day;
  }
  data = {version:PREPARED_VERSION,id,segments:assigned.segments,graph,bast,directions:assigned.directions,
    networkStamp:network.timestamp,demands,scenarios,sections:[...sectionGeometry(assigned.segments,graph.locations)]};
  await save(networkName,gzipSync(stringify(data)));
}
const variants = [], heavyScenarios = {};
for (const key of ['bast:weekday','bast:saturday','bast:sunday','synthetic:weekday']) {
  const scenario = data.scenarios[key]; variants.push({key,scenario,interval:1,share:null});
  for (const share of heavyShares) {
    const name = scenario+'-h'+Math.round(share*10000);
    variants.push({key,scenario:name,interval:15,share});
    for (const day of key.startsWith('synthetic') ? ['weekday','saturday','sunday'] : [key.split(':')[1]])
      heavyScenarios[key.split(':')[0]+':'+day+':'+share] = {scenario:name,intervalMinutes:15};
  }
}
const files = [id+'/'+networkName];
for (const variant of variants) {
  const names = Array.from({length:24},(_,h) => `${variant.scenario}-${String(h).padStart(2,'0')}.bin.gz`);
  files.push(...names.map(name => id+'/'+name));
  if ((await Promise.all(names.map(complete))).every(Boolean)) { console.log(`${variant.scenario}: vorhandene Zustände übernommen.`); continue; }
  const base = data.demands[variant.key];
  const demand = variant.share == null ? base : {...base,sources:base.sources.map(source => ({...source,
    hours:source.hours.map(obs => obs?.vehicles == null ? obs : {...obs,heavyShare:variant.share})}))};
  const sim = new NetworkSimulation(data.graph,demand);
  for (let hour=0;hour<24;hour++) {
    const frames = [];
    for (let minute=0;minute<60;minute+=variant.interval) {
      const seconds = (hour*60+minute)*60;
      while (seconds-sim.time > 1e-8) sim.step(seconds-sim.time);
      frames.push(sim.checkpoint());
    }
    await save(names[hour],gzipSync(new Uint8Array(packCheckpoints(frames,data.graph.cells.length,data.graph.sources.length,hour*60,variant.interval))));
    console.log(`${variant.scenario}: ${hour+1}/24 Stunden vorbereitet`);
  }
}
const manifest = {version:PREPARED_VERSION,id,scenarioId,metadataId,createdAt:previous?.id === id ? previous.createdAt : new Date().toISOString(),
  network:id+'/'+networkName,scenarios:data.scenarios,heavyScenarios,heavyShares,intervalSeconds:60,files};
await writeFile(new URL('manifest.json.tmp',output),JSON.stringify(manifest));
await rename(new URL('manifest.json.tmp',output),manifestPath);
console.log(`Fertig: ${fileURLToPath(manifestPath)}`);
