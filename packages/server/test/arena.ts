import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { onTestFinished } from 'vitest';
import { WebSocket } from 'ws';
import { type PilotProfileDto, type TankDto } from '@ricochet/shared';
import { createApp, type AppOptions } from '../src/app.js';
import { repoRoot } from '../src/db/seed.js';
import { openDatabase } from '../src/db/database.js';

export async function until<T>(read: () => T | undefined | Promise<T | undefined>, timeout = 10_000): Promise<T> {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value !== undefined) return value;
    await pause(15);
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for arena state');
}
export const bearer = (token: string) => ({ authorization: 'Bearer ' + token });
export async function arena(extra: Partial<Pick<AppOptions, 'trainingWorkers' | 'roomWorkers' | 'publicOrigin'>> & { spa?: boolean } = {}) {
  const cache = join(repoRoot, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const dir = mkdtempSync(join(cache, 'm3-test-')), dataDir = join(dir, 'data'), runsDir = join(dir, 'results');
  const webDistDir = extra.spa ? join(dir, 'web') : undefined;
  if (webDistDir) {
    mkdirSync(webDistDir);
    writeFileSync(join(webDistDir, 'index.html'), '<title>Arena SPA</title>');
    writeFileSync(join(webDistDir, 'bundle.js'), 'export default 42;');
  }
  const options = { trainingWorkers: 2, roomWorkers: 1, ...extra, dataDir, runsDir, webDistDir };
  let app = createApp(options);
  const db = openDatabase(dataDir);
  onTestFinished(async () => {
    try { await app.close(); } finally { db.close(); rmSync(dir, { force: true, recursive: true }); }
  });
  let origin = await app.listen({ host: '127.0.0.1', port: 0 });
  async function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    let payload: string | Uint8Array<ArrayBuffer> | undefined;
    if (Buffer.isBuffer(body)) payload = new Uint8Array(body);
    else if (typeof body === 'string') payload = body;
    else if (body !== undefined) { payload = JSON.stringify(body); headers = { 'content-type': 'application/json', ...headers }; }
    const res = await fetch(origin + path, { method, body: payload, headers });
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, bytes, json<T>(): T { return JSON.parse(bytes.toString('utf8')) as T; } };
  }
  const api = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => request(method, '/api/v2' + path, body, headers);
  async function pilot(name?: string) {
    return (await api('POST', '/pilots/bootstrap', { name })).json<{ token: string; pilot: PilotProfileDto; tanks: TankDto[] }>();
  }
  return { api, request, pilot, db, dir, dataDir, runsDir, get origin() { return origin; },
    async restart() { await app.close(); app = createApp(options); origin = await app.listen({ host: '127.0.0.1', port: 0 }); },
    socket<T extends { type: string }>(path: string, headers?: Record<string, string>) {
      const socket = new WebSocket(origin.replace('http:', 'ws:') + path, { headers });
      const events: T[] = [];
      socket.on('message', data => events.push(JSON.parse(data.toString()) as T));
      let closed: number | undefined;
      socket.on('close', code => { closed = code; });
      const event = <K extends T['type']>(type: K, predicate?: (e: Extract<T, { type: K }>) => boolean, timeout?: number) =>
        until(() => events.find((e): e is Extract<T, { type: K }> =>
          e.type === type && (!predicate || predicate(e as Extract<T, { type: K }>))), timeout);
      return { socket, events, event, closed: () => until(() => closed), send: (value: unknown) => socket.send(JSON.stringify(value)) };
    },
  };
}
