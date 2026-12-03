import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const port = Number(process.argv[2] ?? 8000);
const types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.gz': 'application/octet-stream'};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const target = path.resolve(root, relative);
    if (!target.startsWith(root+path.sep) || relative.split(/[\\/]/).some(p => p.startsWith('.'))) { res.writeHead(403); res.end(); return; }
    const body = await readFile(target);
    res.writeHead(200, {'Content-Type': types[path.extname(target)] || 'application/octet-stream', 'Cache-Control': 'no-cache'}); res.end(body);
  } catch { res.writeHead(404); res.end('Nicht gefunden'); }
});
server.listen(port, '127.0.0.1', () => console.log(`Traffic Lab: http://127.0.0.1:${server.address().port}`));
