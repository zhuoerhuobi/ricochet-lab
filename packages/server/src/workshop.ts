import { randomUUID } from 'node:crypto';
import { finished } from 'node:stream/promises';
import type { FastifyInstance, FastifyRequest, onErrorAsyncHookHandler } from 'fastify';
import { z } from 'zod';
import { validateStrategyInWorker } from '@ricochet/runtime';
import { BootstrapPilotSchema, CreateTankSchema, RenameTankSchema, RollbackStrategySchema, UpdatePilotSchema,
  PublishStrategySchema, WorkshopTrialSchema, type WorkshopTrialResponseDto } from '@ricochet/shared';
import { Auth, bearer, requireTank } from './auth.js';
import type { Catalog } from './catalog.js';
import { now } from './db/database.js';
import { ApiError, unauthorized } from './errors.js';
import { modeId } from './modes.js';

type Id = { Params: { id: string } };
const drainOversizedAvatar: onErrorAsyncHookHandler = async (req, _reply, error) => {
  if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE' && req.raw.readable) {
    // Fastify closes the connection on parser errors. Discard unread bytes before its 413 reaches the socket.
    await finished(req.raw.resume(), { cleanup: true });
  }
};
const mime = (req: FastifyRequest) => req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
function sourceBody(req: FastifyRequest) {
  if (!Buffer.isBuffer(req.body)) return req.body;
  if (!['text/javascript', 'application/javascript', 'application/octet-stream'].includes(mime(req) ?? '')) {
    throw new ApiError(415, 'INVALID_SOURCE_TYPE', 'Expected JavaScript or JSON');
  }
  return { source: req.body.toString('utf8') };
}

export function workshopRoutes(api: FastifyInstance, catalog: Catalog, auth: Auth) {
  api.post('/pilots/bootstrap', (req, reply) => {
    const current = auth.lookup(bearer(req));
    if (current) return { ...catalog.profile(current), authenticated: true };
    const body = BootstrapPilotSchema.parse(req.body ?? {});
    const { id, token } = auth.create(body.display_name ?? body.name);
    return reply.code(201).send({ ...catalog.profile(id), token });
  });
  api.get('/pilots/me', req => catalog.profile(auth.pilot(req)));
  api.patch('/pilots/me', req => {
    const id = auth.pilot(req), patch = UpdatePilotSchema.parse(req.body), pilot = catalog.pilot(id);
    if (patch.selectedTankId != null) catalog.tank(patch.selectedTankId);
    catalog.db.prepare('UPDATE players SET display_name=?,selected_tank_id=?,updated_at=? WHERE id=?').run(
      patch.name ?? pilot.name, patch.selectedTankId === undefined ? pilot.selectedTankId : patch.selectedTankId, now(), id);
    return catalog.pilot(id);
  });
  api.put('/pilots/me/avatar', { onError: drainOversizedAvatar }, req => {
    const id = auth.pilot(req);
    catalog.setAvatar('players', id, req.body, mime(req));
    return catalog.pilot(id);
  });
  api.post('/pilots/me/recovery', req => {
    const { token, createdAt } = auth.mint(auth.pilot(req), 'recovery');
    return { recoveryToken: token, createdAt };
  });
  api.post('/pilots/recover', req => {
    const { recoveryToken } = z.object({ recoveryToken: z.string().min(1) }).parse(req.body);
    const id = auth.lookup(recoveryToken, 'recovery');
    if (!id) throw unauthorized();
    return { ...catalog.profile(id), token: auth.mint(id, 'session').token };
  });

  function owner(req: FastifyRequest<Id>) {
    const id = req.params.id;
    requireTank(auth.actor(req), id, catalog.tank(id).pilotId);
    return id;
  }
  api.get('/tanks', () => catalog.tanks());
  api.get<Id>('/tanks/:id', req => ({ tank: catalog.tank(req.params.id), versions: catalog.versions(req.params.id) }));
  api.post('/tanks', (req, reply) => {
    const actor = auth.actor(req), body = CreateTankSchema.parse(req.body), id = body.id ?? randomUUID();
    requireTank(actor, id, actor.pilotId);
    return reply.code(201).send(catalog.create(body, actor.pilotId, id));
  });
  api.patch<Id>('/tanks/:id', req => {
    const id = owner(req), { name } = RenameTankSchema.parse(req.body);
    catalog.db.prepare('UPDATE tanks SET name=?,updated_at=? WHERE id=?').run(name, now(), id);
    return catalog.tank(id);
  });
  api.put<Id>('/tanks/:id/avatar', { onError: drainOversizedAvatar }, req => {
    const id = owner(req);
    catalog.setAvatar('tanks', id, req.body, mime(req));
    return catalog.tank(id);
  });
  api.get<Id>('/tanks/:id/versions', req => catalog.versions(req.params.id));
  api.get<Id>('/tanks/:id/strategy', req => catalog.strategy(owner(req)));
  api.put<Id>('/tanks/:id/strategy', async req => {
    const id = owner(req), { source, note } = PublishStrategySchema.parse(sourceBody(req));
    const validation = await validateStrategyInWorker(source, { trial: false });
    if (!validation.ok) throw new ApiError(422, 'INVALID_STRATEGY', validation.error);
    // A scoped key can be revoked while validation is in flight.
    owner(req);
    return catalog.publish(id, source, note);
  });
  api.post<Id>('/tanks/:id/rollback', req => catalog.rollback(owner(req), RollbackStrategySchema.parse(req.body)));
  api.post('/workshop/trial', async req => {
    const { source, seed, opponentTankId, modeId: mode } = WorkshopTrialSchema.parse(sourceBody(req));
    const result = await validateStrategyInWorker(source, {
      trial: true, seed, modeId: modeId(mode), opponent: catalog.bot(opponentTankId ?? 'practice-easy'),
    });
    if (!result.ok) throw new ApiError(422, 'INVALID_STRATEGY', result.error);
    return result satisfies WorkshopTrialResponseDto;
  });
}
