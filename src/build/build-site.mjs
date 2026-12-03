import {mkdir, copyFile, readFile, writeFile, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root = new URL('../../', import.meta.url), dist = new URL('dist/', root);
const manifest = JSON.parse(await readFile(new URL('data/prepared/manifest.json', root)));
const files = ['index.html', 'src/styles/styles.css', 'src/app/app.js', 'src/map/traffic-map.js', 'src/map/map-interaction.js', 'src/data/prepared-data.js', 'src/simulation/day-selection.js', 'src/simulation/merging.js', 'src/visualization/merge-view.js',
  'src/visualization/merge-motion.js', 'src/visualization/driver-motion.js', 'src/visualization/lane-speed.js', 'src/simulation/scenario-time.js', 'src/simulation/traffic-runtime.js', 'src/simulation/restriction.js', 'src/data/scenario-cache.js', 'src/simulation/traffic-layout.js', 'src/simulation/traffic-flow.js', 'src/simulation/traffic-worker.js', 'src/data/bast.js', 'src/simulation/network.js', 'data/geography.json', 'data/prepared/manifest.json',
  ...manifest.files.map(path => 'data/prepared/'+path)];
const assets = files.filter(path => /\.(?:html|css|js)$/.test(path));
const source = new Map(await Promise.all(assets.map(async path => [path, await readFile(new URL(path, root), 'utf8')])));
const hash = createHash('sha256').update(manifest.id);
for (const [path, text] of source) hash.update(path).update(text);
const revision = hash.digest('hex').slice(0, 16);
// Copy an explicit allowlist; raw archives, local configuration and source caches never enter the site.
const rootPath = path.resolve(fileURLToPath(root)), distPath = path.resolve(fileURLToPath(dist));
if (distPath !== path.join(rootPath, 'dist')) throw Error('Ausgabe liegt außerhalb des Projektordners.');
await rm(distPath, {recursive: true, force: true});
await mkdir(dist, {recursive: true});
for (const path of files) {
  const target = new URL(path, dist); await mkdir(new URL('./', target), {recursive: true});
  if (source.has(path)) {
    let text = source.get(path);
    if (path === 'index.html') text = text.replace('href="src/styles/styles.css"', `href="src/styles/styles.css?v=${revision}"`)
      .replace('src="src/app/app.js"', `src="src/app/app.js?v=${revision}"`);
    else if (path.endsWith('.js')) text = text.replace(/((?:from\s+|import\s+|new URL\(\s*)['"])(\.[^'"]+\.js)(['"])/g,
      (_, before, module, after) => `${before}${module}?v=${revision}${after}`);
    await writeFile(target, text);
  } else await copyFile(new URL(path, root), target);
}
console.log(`Statische Website: dist/ (${files.length} Dateien, Vorbereitung ${manifest.id}, Frontend ${revision})`);
