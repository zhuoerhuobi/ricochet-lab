import { createReadStream, existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { extname, join, resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import serveStatic from '@fastify/static';
import { z } from 'zod';
import { describeRules } from '@ricochet/engine';
import { CreateRoomSchema, ENGINE_VERSION, JoinRoomSchema, LaunchTrainingSchema, MatchKindSchema, QuickPlaySchema } from '@ricochet/shared';
import { Auth, bearer } from './auth.js';
import { AVATAR_LIMIT, avatarFile, Blobs } from './blobs.js';
import { Catalog } from './catalog.js';
import { openDatabase } from './db/database.js';
import { repoRoot, seed } from './db/seed.js';
import { forbidden, formatError, missing } from './errors.js';
import { Matches } from './matches.js';
import { modeId, modes } from './modes.js';
import { detail, host, Rooms } from './rooms.js';
import { Training } from './training.js';
import { workshopRoutes } from './workshop.js';

export interface AppOptions {
  dataDir: string; runsDir: string; webDistDir?: string; skillsDir?: string;
  publicOrigin?: string | readonly string[]; trainingWorkers?: number; roomWorkers?: number;
}
type Id = { Params: { id: string } };
const modeQuery = z.object({ modeId: z.string().optional() });
const matchFilter = modeQuery.extend({ kind: MatchKindSchema.optional(), tankId: z.string().optional(), limit: z.coerce.number().int().positive().optional(), includeOwnership: z.literal('1').optional() });

export function createApp(options: AppOptions): FastifyInstance {
  const web = options.webDistDir && resolve(options.webDistDir), skills = resolve(options.skillsDir ?? join(repoRoot, 'skills/ricochet-arena'));
  const origins = new Set((typeof options.publicOrigin === 'string' ? options.publicOrigin.split(',') : options.publicOrigin ?? [])
    .map(origin => origin.trim()).filter(Boolean).map(origin => new URL(origin).origin));
  const workers = z.number().int().positive();
  const trainingCount = workers.parse(options.trainingWorkers ?? Math.min(4, availableParallelism()));
  const roomCount = workers.parse(options.roomWorkers ?? Math.min(8, availableParallelism()));
  const app = Fastify({ bodyLimit: AVATAR_LIMIT });
  const db = openDatabase(resolve(options.dataDir));
  try {
    const blobs = new Blobs(resolve(options.dataDir)), catalog = new Catalog(db, blobs), auth = new Auth(db);
    seed(catalog);
    const matches = new Matches(db, resolve(options.runsDir)), training = new Training(matches, catalog, trainingCount);
    const rooms = new Rooms(matches, catalog, roomCount);
    app.addHook('preClose', async () => { await Promise.all([rooms.shutdown(), training.shutdown()]); });
    app.addHook('onClose', async () => { db.close(); });
    app.setErrorHandler((error, req, reply) => {
      const { status, body } = formatError(error);
      if (status >= 500) req.log.error(error);
      return reply.code(status).send(body);
    });
    app.addHook('onRequest', async (req, reply) => {
      const origin = req.headers.origin;
      if (origin) {
        if (origin !== req.protocol + '://' + req.headers.host && !origins.has(origin)) throw forbidden();
        reply.header('Vary', 'Origin').header('Access-Control-Allow-Origin', origin);
        if (req.method === 'OPTIONS' && req.headers['access-control-request-method']) {
          return reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
            .header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Arena-Key').code(204).send();
        }
      }
      if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    });
    app.addContentTypeParser(['image/png', 'image/jpeg', 'image/webp', 'application/octet-stream', 'text/javascript', 'application/javascript'],
      { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    app.register(websocket, { options: { maxPayload: 16 * 1024 } });
    app.register(serveStatic, { root: web || blobs.avatars, serve: !!web, index: 'index.html' });

    app.register(async api => {
      api.get('/health', () => ({ status: 'ok', version: ENGINE_VERSION, modes: modes() }));
      api.get('/modes', () => modes());
      api.get('/rules', req => describeRules(modeId(modeQuery.parse(req.query).modeId)));
      workshopRoutes(api, catalog, auth);

      api.get('/rooms', () => rooms.list());
      api.post('/rooms', (req, reply) => reply.code(201).send(rooms.open(CreateRoomSchema.parse(req.body ?? {}), auth.actor(req).pilotId)));
      api.get<Id>('/rooms/:id', req => detail(rooms.get(req.params.id)));
      api.post<Id>('/rooms/:id/join', (req, reply) => reply.code(201).send(
        rooms.join(rooms.get(req.params.id), auth.actor(req), bearer(req), JoinRoomSchema.parse(req.body))));
      api.post<Id>('/rooms/:id/leave', req => rooms.leave(rooms.get(req.params.id), bearer(req), z.object({ seatId: z.string().optional() }).parse(req.body ?? {}).seatId));
      for (const action of ['start', 'rematch', 'close'] as const) {
        api.post<Id>('/rooms/:id/' + action, req => {
          const r = rooms.get(req.params.id);
          host(r, bearer(req));
          return rooms[action](r);
        });
      }
      api.post('/quick-play', async (req, reply) => reply.code(201).send(await rooms.quick(QuickPlaySchema.parse(req.body ?? {}), auth.actor(req))));
      api.post('/training', (req, reply) => reply.code(202).send(training.launch(LaunchTrainingSchema.parse(req.body), auth.actor(req).pilotId)));
      api.get('/matches', req => {
        const filter = matchFilter.parse(req.query);
        return matches.list(filter, filter.includeOwnership ? auth.lookup(bearer(req)) : undefined);
      });
      api.get<Id>('/matches/:id', req => matches.get(req.params.id));
      api.delete<Id>('/matches/:id', req => matches.delete(req.params.id, auth.actor(req)));
      api.get<Id>('/matches/:id/report', (req, reply) => reply.type('application/json').send(createReadStream(matches.artifact(req.params.id))));
      api.get<{ Params: { id: string; round: string } }>('/matches/:id/replays/:round', (req, reply) => {
        const round = z.coerce.number().int().positive().parse(req.params.round);
        return reply.type('application/json').send(createReadStream(matches.artifact(req.params.id, round)));
      });
      api.get('/ranked/preview', req => matches.ranked(modeId(modeQuery.parse(req.query).modeId)));
    }, { prefix: '/api/v2' });
    app.register(async routes => {
      routes.get('/ws/lobby', { websocket: true }, socket => rooms.connectLobby(socket));
      routes.get<{ Params: { id: string }; Querystring: { token?: string } }>('/ws/rooms/:id', { websocket: true },
        (socket, req) => rooms.connect(req.params.id, req.query.token ?? bearer(req), socket));
      routes.get<{ Params: { file: string } }>('/avatars/:file', (req, reply) => {
        if (!avatarFile.test(req.params.file) || !existsSync(join(blobs.avatars, req.params.file))) throw missing('Avatar');
        return reply.sendFile(req.params.file, blobs.avatars, { immutable: true, maxAge: '1y' });
      });
      for (const file of ['SKILL.md', 'scripts/arena.mjs']) {
        routes.get('/skills/ricochet-arena/' + file, (_req, reply) => reply.sendFile(file, skills));
      }
    });
    app.setNotFoundHandler((req, reply) => {
      const path = req.url.split('?')[0]!;
      if (web && ['GET', 'HEAD'].includes(req.method) && !/^\/(?:api|ws|avatars|skills|assets)(?:\/|$)/.test(path) && !extname(path)) {
        return reply.sendFile('index.html', web);
      }
      const { body, status } = formatError(missing('Route'));
      return reply.code(status).send(body);
    });
    return app;
  } catch (error) { db.close(); throw error; }
}
