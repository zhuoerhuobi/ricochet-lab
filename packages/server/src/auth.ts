import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyRequest } from 'fastify';
import { sha256Hex } from '@ricochet/runtime';
import { now, one, transaction } from './db/database.js';
import { type CliGrant, readCliGrant } from './cli-keys.js';
import { forbidden, unauthorized } from './errors.js';

export const newToken = () => randomBytes(32).toString('base64url');
export const bearer = (req: FastifyRequest) => req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
export interface Actor { pilotId: string | null; grant?: CliGrant }

export class Auth {
  constructor(private db: DatabaseSync) {}
  lookup(token: string | undefined, kind: 'session' | 'recovery' = 'session') {
    if (!token) return null;
    return one<{ id: string }>(this.db,
      'UPDATE player_sessions SET last_used_at=? WHERE token_hash=? AND kind=? RETURNING player_id AS id',
      now(), sha256Hex(token), kind)?.id ?? null;
  }
  mint(id: string, kind: 'session' | 'recovery') {
    const token = newToken(), createdAt = now();
    this.db.prepare('INSERT INTO player_sessions(token_hash,player_id,kind,created_at,last_used_at) VALUES(?,?,?,?,?)')
      .run(sha256Hex(token), id, kind, createdAt, createdAt);
    return { token, createdAt };
  }
  create(name?: string) {
    const id = randomUUID(), time = now();
    return transaction(this.db, () => {
      this.db.prepare('INSERT INTO players(id,display_name,created_at,updated_at) VALUES(?,?,?,?)')
        .run(id, name ?? '车手 #' + randomBytes(2).toString('hex'), time, time);
      return { id, token: this.mint(id, 'session').token };
    });
  }
  pilot(req: FastifyRequest) {
    const id = this.lookup(bearer(req));
    if (!id) throw unauthorized();
    return id;
  }
  actor(req: FastifyRequest): Actor {
    const key = req.headers['x-arena-key'];
    if (key !== undefined) {
      const grant = typeof key === 'string' && readCliGrant(this.db, key);
      if (!grant) throw unauthorized();
      return { pilotId: grant.playerId, grant };
    }
    return { pilotId: this.lookup(bearer(req)) };
  }
}
export function requireTank(actor: Actor, id: string, owner: string | null) {
  if (actor.grant) {
    const { allowedTankIds, playerId } = actor.grant;
    if ((allowedTankIds && !allowedTankIds.includes(id)) || (playerId && playerId !== owner)) throw forbidden();
  } else {
    if (!actor.pilotId) throw unauthorized();
    if (actor.pilotId !== owner) throw forbidden();
  }
}
