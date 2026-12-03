import {readFile, writeFile, mkdir, rename, access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {attachProfiles} from '../simulation/network.js';
import {assignBastProfiles, validateBastData} from '../data/bast.js';
import {buildFlowGraph, bindBoundaryDemand, NetworkSimulation} from '../simulation/traffic-flow.js';
import {edges, demand as syntheticDemand} from '../simulation/model.js';
import {sectionGeometry} from '../map/map-interaction.js';
import {packCheckpoints, PREPARED_VERSION} from '../data/prepared-data.js';

const root = new URL('../../', import.meta.url), output = new URL('data/prepared/', root);
const inputs = ["data/network.json","data/bast.json","data/geography.json","src/build/prepare-data.mjs","src/data/prepared-data.js","src/simulation/network.js","src/data/bast.js","src/simulation/traffic-flow.js","src/simulation/model.js","src/map/map-interaction.js"];
const contents = await Promise.all(inputs.map(path => readFile(new URL(path, root)).catch(error => {
  throw Error(`${path} fehlt. Zuerst npm run import:data ausführen. ${error.message}`);
})));
const hash = createHash('sha256'); inputs.forEach((path, i) => hash.update(path).update(contents[i]));
const id = hash.digest('hex').slice(0, 20);
const manifestPath = new URL('manifest.json', output);
try {
  const existing = JSON.parse(await readFile(manifestPath));
  if (existing.id === id && !process.argv.includes('--force')) {
    await Promise.all(existing.files.map(path => access(new URL(path, output))));
    console.log(`Vorbereitung ${id} unverändert; vorhandene Ergebnisse werden verwendet.`); process.exit(0);
  }
} catch {}
const target = new URL(id+'/', output); await mkdir(target, {recursive: true});
const files = [];
const save = async (name, bytes) => {
  const path = new URL(name, target); await writeFile(new URL(name+'.tmp', target), bytes);
  await rename(new URL(name+'.tmp', target), path); files.push(id+'/'+name);
};
const stringify = value => JSON.stringify(value, (key, v) => ArrayBuffer.isView(v) ? Array.from(v) : v);
const network = JSON.parse(contents[0]), bast = validateBastData(JSON.parse(contents[1]));
const assigned = assignBastProfiles(attachProfiles(network.segments), bast.stations);
const graph = buildFlowGraph(assigned.segments), days = ['weekday', 'saturday', 'sunday'];
const profiles = new Map(edges.map(edge => [edge.id, {id: 'synthetic:'+edge.id,
  profiles: Object.fromEntries(days.map(day => [day, Array.from({length: 24}, (_, h) => ({vehicles: syntheticDemand(edge, h), heavyShare: edge.truck}))]))}]));
const synthetic = assigned.segments.filter(s => profiles.has(s.profileId)).map(s => ({...profiles.get(s.profileId), segmentId: s.id}));
const detectors = {bast: assigned.directions, synthetic}, demands = {}, scenarios = {};
for (const source of ['bast', 'synthetic']) for (const day of days) {
  const key = source+':'+day;
  console.log(`Bereite ${key} vor …`);
  demands[key] = bindBoundaryDemand(graph, detectors[source], day, 30000, {calibrate: source === 'bast'});
  scenarios[key] = source === 'synthetic' ? 'synthetic-weekday' : source+'-'+day;
}
await save('network.json.gz', gzipSync(stringify({version: PREPARED_VERSION, id, segments: assigned.segments, graph,
  bast, directions: assigned.directions, networkStamp: network.timestamp, demands,
  sections: [...sectionGeometry(assigned.segments, graph.locations)]})));
for (const key of ['bast:weekday', 'bast:saturday', 'bast:sunday', 'synthetic:weekday']) {
  const simulation = new NetworkSimulation(graph, demands[key]);
  for (let hour = 0; hour < 24; hour++) {
    const frames = [];
    for (let m = 0; m < 60; m++) {
      const seconds = (hour*60+m)*60;
      while (seconds-simulation.time > 1e-8) simulation.step(seconds-simulation.time);
      frames.push(simulation.checkpoint());
    }
    await save(`${scenarios[key]}-${String(hour).padStart(2, '0')}.bin.gz`,
      gzipSync(new Uint8Array(packCheckpoints(frames, graph.cells.length, graph.sources.length, hour*60))));
    console.log(`${key}: ${hour+1}/24 Stunden vorbereitet`);
  }
}
const manifest = {version: PREPARED_VERSION, id, createdAt: new Date().toISOString(), network: id+'/network.json.gz',
  scenarios, intervalSeconds: 60, files};
await mkdir(output, {recursive: true}); await writeFile(new URL('manifest.json.tmp', output), JSON.stringify(manifest));
await rename(new URL('manifest.json.tmp', output), manifestPath);
console.log(`Fertig: ${fileURLToPath(manifestPath)}`);
