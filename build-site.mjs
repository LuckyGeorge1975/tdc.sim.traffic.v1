import {mkdir, copyFile, readFile, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root = new URL('./', import.meta.url), dist = new URL('dist/', root);
const manifest = JSON.parse(await readFile(new URL('data/prepared/manifest.json', root)));
const files = ['index.html', 'styles.css', 'app.js', 'traffic-map.js', 'map-interaction.js', 'prepared-data.js', 'day-selection.js',
  'traffic-flow.js', 'traffic-worker.js', 'bast.js', 'network.js', 'model.js', 'data/geography.json', 'data/prepared/manifest.json',
  ...manifest.files.map(path => 'data/prepared/'+path)];
// Copy an explicit allowlist; raw archives, local configuration and source caches never enter the site.
const rootPath = path.resolve(fileURLToPath(root)), distPath = path.resolve(fileURLToPath(dist));
if (distPath !== path.join(rootPath, 'dist')) throw Error('Ausgabe liegt außerhalb des Projektordners.');
await rm(distPath, {recursive: true, force: true});
await mkdir(dist, {recursive: true});
for (const path of files) {
  const target = new URL(path, dist); await mkdir(new URL('./', target), {recursive: true});
  await copyFile(new URL(path, root), target);
}
console.log(`Statische Website: dist/ (${files.length} Dateien, Vorbereitung ${manifest.id})`);
