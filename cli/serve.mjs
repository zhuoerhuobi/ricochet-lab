import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT, RUNS, VIEWER_HOST, runBatch } from './battle.mjs';

const { values } = parseArgs({ options: { port: { type: 'string' } } });
const port = Number(values.port ?? process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效');
try { await access(join(RUNS, 'latest.json')); }
catch (err) { if (err.code === 'ENOENT') await runBatch(); else throw err; }

const mime = { '.html': 'text/html', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = createServer(async (request, response) => {
  if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const parts = pathname.split('/').filter(Boolean);
    if (parts.some(p => p.startsWith('.') || p.includes('\\') || p.includes('\0'))) {
      response.writeHead(404).end(); return;
    }
    const scoped = ['engine', 'runs'].includes(parts[0]);
    const base = scoped ? join(ROOT, parts.shift()) : join(ROOT, 'web');
    const file = resolve(base, ...(parts.length ? parts : ['index.html']));
    if (!file.startsWith(base + sep) || !mime[extname(file)]) { response.writeHead(404).end(); return; }
    const info = await stat(file);
    if (!info.isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, {
      'Content-Type': mime[extname(file)] + (extname(file) === '.woff2' ? '' : '; charset=utf-8'),
      'Content-Length': info.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
    });
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  } catch (err) { response.writeHead(err.code === 'ENOENT' ? 404 : 400).end(); }
});
server.listen(port, '127.0.0.1', () => console.log('折线竞技场  http://' + VIEWER_HOST + ':' + server.address().port));
