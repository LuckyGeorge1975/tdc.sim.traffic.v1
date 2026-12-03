import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const refresh = process.argv.includes('--refresh') ? ['--refresh'] : [];
for (const script of ['import_osm', 'import_bast', 'import_geography']) {
  const result = spawnSync(process.env.PYTHON || 'python', ['-m', 'src.imports.'+script, ...refresh], {stdio: 'inherit', cwd: root});
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
