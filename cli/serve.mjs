import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { runBatch } from './battle.mjs';
import { ROOT, RUNS, VIEWER_HOST } from './paths.mjs';
import { AVATARS } from './tanks.mjs';
import { api } from './api.mjs';

const { values } = parseArgs({ options: { port: { type: 'string' } } });
const port = Number(values.port ?? process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效');
try { await access(join(RUNS, 'latest.json')); }
catch (err) { if (err.code === 'ENOENT') await runBatch(); else throw err; }

const mime = {
  '.html': 'text/html', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
};
const server = createServer(async (request, response) => {
  try {
    if (!new RegExp('^(127\\.0\\.0\\.1|localhost|ricochet\\.localhost)(:\\d+)?$').test(request.headers.host ?? '')) {
      response.writeHead(403).end(); return;
    }
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const parts = pathname.split('/').filter(Boolean);
    if (parts.some(p => p.startsWith('.') || p.includes('\\') || p.includes('\0'))) {
      response.writeHead(404).end(); return;
    }
    if (parts[0] === 'api') return await api(request, response, parts.slice(1));
    if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
    const scopes = { engine: join(ROOT, 'engine'), runs: RUNS, avatars: AVATARS };
    const base = Object.hasOwn(scopes, parts[0]) ? scopes[parts.shift()] : join(ROOT, 'web');
    if (base === AVATARS && (parts.length !== 1 || !/^[a-f0-9]{64}\.(png|jpg|webp)$/.test(parts[0]))) {
      response.writeHead(404).end(); return;
    }
    const file = resolve(base, ...(parts.length ? parts : ['index.html']));
    const type = mime[extname(file)];
    if (!file.startsWith(base + sep) || !type) { response.writeHead(404).end(); return; }
    const info = await stat(file);
    if (!info.isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, {
      'Content-Type': /^(text\/|application\/json)/.test(type) ? type + '; charset=utf-8' : type,
      'Content-Length': info.size, 'Cache-Control': base === AVATARS ? 'public, max-age=31536000, immutable' : 'no-cache', 'X-Content-Type-Options': 'nosniff',
    });
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  } catch (err) { response.writeHead(err.code === 'ENOENT' ? 404 : 400).end(); }
});
server.listen(port, '127.0.0.1', () => console.log('折线竞技场  http://' + VIEWER_HOST + ':' + server.address().port));
