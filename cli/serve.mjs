import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { ROOT, RUNS, VIEWER_HOST } from './paths.mjs';
import { AVATARS } from './tanks.mjs';
import { api, latestMatchId } from './api.mjs';

const { values } = parseArgs({ options: { port: { type: 'string' }, host: { type: 'string' } } });
const port = Number(values.port ?? process.env.PORT ?? 4173);
const host = values.host ?? process.env.BIND_HOST ?? '127.0.0.1';
const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('端口无效');
await mkdir(RUNS, { recursive: true });

const mime = {
  '.html': 'text/html', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.md': 'text/markdown',
};
const server = createServer(async (request, response) => {
  try {
    if (loopback && !/^(127\.0\.0\.1|localhost|ricochet\.localhost|\[::1\])(:\d+)?$/.test(request.headers.host ?? '')) {
      response.writeHead(403).end(); return;
    }
    const url = new URL(request.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    const parts = pathname.split('/').filter(Boolean);
    if (parts.some(p => p.startsWith('.') || p.includes('\\') || p.includes('\0'))) {
      response.writeHead(404).end(); return;
    }
    if (parts[0] === 'api') return await api(request, response, parts.slice(1), { publicServer: !loopback || Boolean(process.env.PUBLIC_ORIGIN) });
    if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }
    if (parts[0] === 'skills' && !['/skills/ricochet-arena/SKILL.md', '/skills/ricochet-arena/scripts/arena.mjs'].includes(pathname)) {
      response.writeHead(404).end(); return;
    }
    if (!parts.length) parts.push(url.searchParams.has('run') || url.searchParams.has('view') ? 'index.html' : 'rooms.html');
    const scopes = { engine: join(ROOT, 'engine'), runs: RUNS, avatars: AVATARS, skills: join(ROOT, 'skills') };
    const base = pathname === '/qrcode.mjs' ? join(ROOT, 'node_modules/qrcode-generator/dist')
      : Object.hasOwn(scopes, parts[0]) ? scopes[parts.shift()] : join(ROOT, 'web');
    if (base === RUNS && parts.length === 1 && parts[0] === 'latest.json') {
      const body = JSON.stringify({ id: await latestMatchId() });
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return response.end(request.method === 'HEAD' ? undefined : body);
    }
    if (base === AVATARS && (parts.length !== 1 || !/^[a-f0-9]{64}\.(png|jpg|webp)$/.test(parts[0]))) {
      response.writeHead(404).end(); return;
    }
    const file = resolve(base, ...(parts.length ? parts : ['index.html']));
    const type = mime[extname(file)];
    if (!file.startsWith(base + sep) || !type) { response.writeHead(404).end(); return; }
    const info = await stat(file);
    if (!info.isFile()) { response.writeHead(404).end(); return; }
    const headers = {
      'Content-Type': /^(text\/|application\/json)/.test(type) ? type + '; charset=utf-8' : type,
      'Content-Length': info.size, 'Cache-Control': base === AVATARS ? 'public, max-age=31536000, immutable' : 'no-cache', 'X-Content-Type-Options': 'nosniff',
    };
    let range;
    if (type === 'audio/mpeg') {
      headers['Accept-Ranges'] = 'bytes';
      const bytes = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
      if (bytes && (bytes[1] || bytes[2])) {
        const start = bytes[1] ? Number(bytes[1]) : Math.max(0, info.size - Number(bytes[2]));
        const end = bytes[1] && bytes[2] ? Math.min(info.size - 1, Number(bytes[2])) : info.size - 1;
        if (start > end) { response.writeHead(416, { 'Content-Range': 'bytes */' + info.size }).end(); return; }
        range = { start, end };
        headers['Content-Length'] = end - start + 1;
        headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + info.size;
      }
    }
    response.writeHead(range ? 206 : 200, headers);
    if (request.method === 'HEAD') response.end();
    else createReadStream(file, range).on('error', () => response.destroy()).pipe(response);
  } catch (err) { response.writeHead(err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 404 : 400).end(); }
});
server.listen(port, host, () => console.log('折线竞技场  http://' + (loopback ? VIEWER_HOST : host) + ':' + server.address().port));
