import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { sha256Hex } from '@ricochet/runtime';
import { now, one } from './db/database.js';

export interface KeyScope { playerId?: string | null; allowedTankIds?: string[] | null }
export interface CliGrant { playerId: string | null; allowedTankIds: string[] | null }
export function issueCliKey(db: DatabaseSync, options: KeyScope & { label: string }): string {
  const key = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO cli_keys(key_hash,label,player_id,allowed_tank_ids,created_at) VALUES(?,?,?,?,?)')
    .run(sha256Hex(key), options.label, options.playerId ?? null, options.allowedTankIds == null ? null : JSON.stringify(options.allowedTankIds), now());
  return key;
}
export function revokeCliKey(db: DatabaseSync, key: string): boolean {
  return db.prepare('UPDATE cli_keys SET revoked_at=? WHERE key_hash=? AND revoked_at IS NULL').run(now(), sha256Hex(key)).changes === 1;
}
export function readCliGrant(db: DatabaseSync, key: string): CliGrant | undefined {
  const row = one<{ playerId: string | null; ids: string | null }>(db,
    'SELECT player_id AS playerId,allowed_tank_ids AS ids FROM cli_keys WHERE key_hash=? AND revoked_at IS NULL', sha256Hex(key));
  return row && { playerId: row.playerId, allowedTankIds: row.ids === null ? null : JSON.parse(row.ids) as string[] };
}
