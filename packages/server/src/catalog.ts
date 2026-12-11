import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { RuntimeEntrant } from '@ricochet/runtime';
import type { CreateTank, PilotGarageDto, PilotProfileDto, RollbackStrategy, StrategyVersionDto, TankDto, TankRevisionDto, TankStrategyDto } from '@ricochet/shared';
import { avatarUrl, Blobs } from './blobs.js';
import { all, now, one, transaction } from './db/database.js';
import { conflict, missing } from './errors.js';

export type Bot = Extract<RuntimeEntrant, { kind: 'bot' }>;
type TankRow = Omit<TankDto, 'isBuiltin' | 'avatar'> & { builtin: number; hash: string | null; ext: string | null };
const tankSelect = `SELECT t.id,t.name,t.avatar_hash AS hash,t.avatar_ext AS ext,t.pilot_id AS pilotId,
  t.is_builtin AS builtin,t.difficulty,t.updated_at AS updatedAt,v.sha256 AS strategySha256,v.version_no AS versionNo
  FROM tanks t JOIN strategy_versions v ON v.id=t.current_version_id`;
const versionSelect = `SELECT version_no AS versionNo,sha256,size_bytes AS size,runtime,note,created_at AS createdAt FROM strategy_versions`;
function dto({ builtin, hash, ext, ...row }: TankRow): TankDto { return { ...row, isBuiltin: !!builtin, avatar: avatarUrl(hash, ext) }; }

// Caller owns a write transaction. Rollbacks append a revision too, so version numbers never go backwards.
export function appendVersion(db: DatabaseSync, id: string, hash: string, size: number, runtime: StrategyVersionDto['runtime'], note: string | null) {
  const time = now();
  const result = db.prepare(`INSERT INTO strategy_versions(tank_id,version_no,sha256,size_bytes,runtime,note,created_at)
    SELECT ?,COALESCE(MAX(version_no),0)+1,?,?,?,?,? FROM strategy_versions WHERE tank_id=?`).run(id, hash, size, runtime, note, time, id);
  db.prepare('UPDATE tanks SET current_version_id=?,updated_at=? WHERE id=?').run(result.lastInsertRowid, time, id);
  return one<StrategyVersionDto>(db, versionSelect + ' WHERE id=?', result.lastInsertRowid)!;
}

export class Catalog {
  constructor(readonly db: DatabaseSync, readonly blobs: Blobs) {}
  tanks(pilotId?: string): TankDto[] {
    const rows = pilotId === undefined
      ? all<TankRow>(this.db, tankSelect + ' ORDER BY t.is_builtin DESC,t.id')
      : all<TankRow>(this.db, tankSelect + ' WHERE t.pilot_id=? ORDER BY t.id', pilotId);
    return rows.map(dto);
  }
  tank(id: string): TankDto {
    const row = one<TankRow>(this.db, tankSelect + ' WHERE t.id=?', id);
    if (!row) throw missing('Tank');
    return dto(row);
  }
  versions(id: string) {
    this.tank(id);
    return all<StrategyVersionDto>(this.db, versionSelect + ' WHERE tank_id=? ORDER BY version_no DESC', id);
  }
  current(id: string) {
    return one<StrategyVersionDto>(this.db, versionSelect + ' WHERE id=(SELECT current_version_id FROM tanks WHERE id=?)', id)!;
  }
  strategy(id: string): TankStrategyDto {
    const tank = this.tank(id), version = this.current(id);
    return { tank, version, source: version.runtime === 'quickjs' ? this.blobs.source(version.sha256) : null };
  }
  bot(id: string): Bot {
    const { tank, version, source } = this.strategy(id);
    const seat = { id, name: tank.name, avatar: tank.avatar, kind: 'bot' as const };
    if (source !== null) return { ...seat, runtime: 'quickjs', source };
    const path = one<{ path: string }>(this.db, 'SELECT builtin_module_path AS path FROM tanks WHERE id=?', id)!.path;
    if (!path || version.runtime !== 'module') throw new Error('Missing built-in module');
    return { ...seat, runtime: 'module', modulePath: path };
  }
  create(body: CreateTank, pilotId: string | null, id = body.id ?? randomUUID()): TankRevisionDto {
    const difficulty = body.difficulty ?? 'easy';
    const source = readFileSync(new URL('../templates/' + difficulty + '.mjs', import.meta.url), 'utf8');
    return transaction(this.db, () => {
      if (this.db.prepare('SELECT 1 FROM tanks WHERE id=?').get(id)) throw conflict('Tank ID already exists');
      const time = now();
      this.db.prepare('INSERT INTO tanks(id,pilot_id,name,difficulty,created_at,updated_at) VALUES(?,?,?,?,?,?)')
        .run(id, pilotId, body.name, difficulty, time, time);
      const version = appendVersion(this.db, id, this.blobs.strategy(source), Buffer.byteLength(source), 'quickjs', null);
      return { tank: this.tank(id), version };
    });
  }
  publish(id: string, source: string, note?: string): TankRevisionDto {
    return transaction(this.db, () => {
      const version = appendVersion(this.db, id, this.blobs.strategy(source), Buffer.byteLength(source), 'quickjs', note ?? null);
      return { tank: this.tank(id), version };
    });
  }
  rollback(id: string, target: RollbackStrategy) {
    return transaction(this.db, () => {
      const byHash = 'sha256' in target;
      const old = one<StrategyVersionDto>(this.db, versionSelect + ' WHERE tank_id=? AND ' +
        (byHash ? 'sha256=?' : 'version_no=?') + ' ORDER BY version_no DESC LIMIT 1', id, byHash ? target.sha256 : target.versionNo);
      if (!old) throw missing('Strategy version');
      const version = appendVersion(this.db, id, old.sha256, old.size, old.runtime, 'Rollback to v' + old.versionNo);
      return { tank: this.tank(id), version, versions: this.versions(id) };
    });
  }
  pilot(id: string): PilotProfileDto {
    const row = one<{ id: string; name: string; selectedTankId: string | null; hash: string | null; ext: string | null }>(this.db,
      'SELECT id,display_name AS name,selected_tank_id AS selectedTankId,avatar_hash AS hash,avatar_ext AS ext FROM players WHERE id=?', id);
    if (!row) throw missing('Pilot');
    const { hash, ext, ...profile } = row;
    return { ...profile, avatar: avatarUrl(hash, ext) };
  }
  profile(id: string): PilotGarageDto { return { pilot: this.pilot(id), tanks: this.tanks(id) }; }
  setAvatar(table: 'players' | 'tanks', id: string, bytes: unknown, mime?: string) {
    const { hash, ext } = this.blobs.avatar(bytes, mime);
    this.db.prepare('UPDATE ' + table + ' SET avatar_hash=?,avatar_ext=?,updated_at=? WHERE id=?').run(hash, ext, now(), id);
  }
}
