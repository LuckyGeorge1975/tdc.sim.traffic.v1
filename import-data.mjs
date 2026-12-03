import {spawnSync} from 'node:child_process';
const refresh = process.argv.includes('--refresh') ? ['--refresh'] : [];
for (const script of ['import_osm.py', 'import_bast.py', 'import_geography.py']) {
  const result = spawnSync(process.env.PYTHON || 'python', [script, ...refresh], {stdio: 'inherit'});
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
