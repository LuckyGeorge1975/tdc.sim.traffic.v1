import {readdir, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {packCheckpoints, unpackCheckpoint} from '../data/prepared-data.js';

export const serialize = value => JSON.stringify(value,(_,v) => ArrayBuffer.isView(v) ? Array.from(v) : v);
export function thinCheckpointChunk(buffer, cells, sources, startMinute, intervalMinutes) {
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || 60%intervalMinutes) throw Error('Ungültiger Speicherabstand.');
  const frames = [];
  for (let minute=startMinute;minute<startMinute+60;minute+=intervalMinutes)
    frames.push(unpackCheckpoint(buffer,minute,cells,sources));
  return packCheckpoints(frames,cells,sources,startMinute,intervalMinutes);
}
// v0.9.0 predates engineId. Its published recipe pins this exact solver/format.
const legacyEngines = {'50c5a1b6b8365b5f6028':'df7fdbec18dce7a510ef69ddf610d0fc0e93f5038dc2860d086a8a41cc3e097d'};
// v0.11 changes guarded restriction branches only. Unrestricted Float64 replay
// is pinned by a regression checksum; this exact source pair can reuse base days.
const equivalentBaseEngines = {'7374b1124066edd328083f46e68111484c0f2fedf5728009e527f8e009cd946d':['df7fdbec18dce7a510ef69ddf610d0fc0e93f5038dc2860d086a8a41cc3e097d','b36f7a4f500a6160ed1352143141344b410e585062637c65d182f3c6a293836c']};

export function compatiblePreparation(previous, next, engineId, key) {
  const {manifest, data} = previous || {};
  const previousEngine = manifest?.engineId ?? legacyEngines[manifest?.id];
  return !!(manifest && data && manifest.version === next.version && data.version === next.version
    && previousEngine != null && (previousEngine === engineId || equivalentBaseEngines[engineId]?.includes(previousEngine))
    && data.demands[key] && next.demands[key]
    && serialize(data.graph) === serialize(next.graph)
    && serialize(data.demands[key]) === serialize(next.demands[key]));
}

// Only derived files under data/prepared are removed, after manifest publication.
export async function prunePrepared(output, manifest) {
  if (!/^[a-f0-9]{20}$/.test(manifest.id)) throw Error('Ungültiger Vorbereitungsordner.');
  const root = path.resolve(fileURLToPath(output)), active = path.resolve(root,manifest.id);
  const remove = async (parent, entry) => {
    const target = path.resolve(parent,entry.name);
    if (path.dirname(target) !== parent || !target.startsWith(root+path.sep)) throw Error('Cachepfad außerhalb der Vorbereitung.');
    await rm(target,{recursive:entry.isDirectory(),force:true});
  };
  for (const entry of await readdir(root,{withFileTypes:true}))
    if (!['manifest.json',manifest.id].includes(entry.name)) await remove(root,entry);
  const keep = new Set(manifest.files.map(file => path.basename(file)));
  for (const entry of await readdir(active,{withFileTypes:true}))
    if (!keep.has(entry.name)) await remove(active,entry);
}
