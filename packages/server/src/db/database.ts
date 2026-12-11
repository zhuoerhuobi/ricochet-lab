import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export const now = () => new Date().toISOString();

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const value = work(); db.exec('COMMIT'); return value; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function one<T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined;
}
export function all<T>(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

const migrations = [`
  CREATE TABLE players (
    id TEXT PRIMARY KEY, display_name TEXT NOT NULL, avatar_hash TEXT, avatar_ext TEXT, selected_tank_id TEXT,
    auth_kind TEXT NOT NULL DEFAULT 'anonymous', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE player_sessions (
    token_hash TEXT PRIMARY KEY, player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('session','recovery')), label TEXT, created_at TEXT NOT NULL, last_used_at TEXT NOT NULL
  );
  CREATE TABLE cli_keys (
    key_hash TEXT PRIMARY KEY, label TEXT NOT NULL, player_id TEXT REFERENCES players(id) ON DELETE SET NULL,
    allowed_tank_ids TEXT, created_at TEXT NOT NULL, revoked_at TEXT
  );
  CREATE TABLE tanks (
    id TEXT PRIMARY KEY, pilot_id TEXT REFERENCES players(id) ON DELETE SET NULL, name TEXT NOT NULL,
    avatar_hash TEXT, avatar_ext TEXT, is_builtin INTEGER NOT NULL DEFAULT 0, builtin_module_path TEXT, difficulty TEXT,
    current_version_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE strategy_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, tank_id TEXT NOT NULL REFERENCES tanks(id) ON DELETE CASCADE,
    version_no INTEGER NOT NULL, sha256 TEXT NOT NULL, size_bytes INTEGER NOT NULL,
    runtime TEXT NOT NULL CHECK(runtime IN ('quickjs','module')), note TEXT, created_at TEXT NOT NULL, UNIQUE(tank_id,version_no)
  );
  CREATE TABLE matches (
    id TEXT PRIMARY KEY, mode_id TEXT NOT NULL, mode_config_json TEXT NOT NULL,
    match_kind TEXT NOT NULL CHECK(match_kind IN ('quick','room','training','ranked')), seed INTEGER NOT NULL, rounds INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','running','complete','failed')), draws INTEGER NOT NULL DEFAULT 0,
    creator_pilot_id TEXT REFERENCES players(id) ON DELETE SET NULL, report_path TEXT, error TEXT, started_at TEXT NOT NULL, finished_at TEXT
  );
  CREATE TABLE match_participants (
    match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE, seat INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('human','bot')),
    pilot_id TEXT REFERENCES players(id) ON DELETE SET NULL, tank_id TEXT REFERENCES tanks(id) ON DELETE SET NULL,
    strategy_sha256 TEXT, display_name TEXT NOT NULL, avatar_url TEXT, team INTEGER, wins INTEGER NOT NULL DEFAULT 0,
    kills INTEGER NOT NULL DEFAULT 0, deaths INTEGER NOT NULL DEFAULT 0, shots INTEGER NOT NULL DEFAULT 0,
    bounces INTEGER NOT NULL DEFAULT 0, self_hits INTEGER NOT NULL DEFAULT 0, upgrades INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(match_id,seat)
  );
  CREATE INDEX matches_started ON matches(started_at DESC);
  CREATE INDEX participants_tank ON match_participants(tank_id,match_id);
  CREATE TABLE seasons (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('upcoming','active','ended')), started_at TEXT, ended_at TEXT
  );
  CREATE TABLE ratings (
    season_id TEXT NOT NULL REFERENCES seasons(id) ON DELETE CASCADE, mode_id TEXT NOT NULL,
    ladder_type TEXT NOT NULL CHECK(ladder_type IN ('human','bot')), entity_id TEXT NOT NULL, rating REAL NOT NULL DEFAULT 1500,
    rd REAL NOT NULL DEFAULT 350, volatility REAL NOT NULL DEFAULT 0.06, games_played INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY(season_id,mode_id,ladder_type,entity_id)
  );
  CREATE TABLE rating_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT, season_id TEXT NOT NULL, mode_id TEXT NOT NULL, ladder_type TEXT NOT NULL,
    entity_id TEXT NOT NULL, match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE, rating_before REAL NOT NULL,
    rating_after REAL NOT NULL, delta REAL NOT NULL, recorded_at TEXT NOT NULL
  );
`];

export function openDatabase(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'arena.db'));
  try {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`);
    transaction(db, () => {
      migrations.forEach((sql, i) => {
        if (db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(i + 1)) return;
        db.exec(sql);
        db.prepare('INSERT INTO schema_migrations VALUES (?,?)').run(i + 1, now());
      });
    });
    return db;
  } catch (error) { db.close(); throw error; }
}
