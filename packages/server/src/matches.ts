import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { RuntimeEntrant } from '@ricochet/runtime';
import { ENGINE_VERSION, type MatchReportV2, type MatchSummaryDto, type RankedPreviewDto, type RankedPreviewRowDto, type TankStats } from '@ricochet/shared';
import { type Actor } from './auth.js';
import { avatarUrl } from './blobs.js';
import { all, now, one, transaction } from './db/database.js';
import { conflict, forbidden, missing, unauthorized } from './errors.js';

export type RoundResult = MatchReportV2['rounds'][number];
export interface Participant {
  entrant: RuntimeEntrant; tankId: string | null; pilotId: string | null; sha256: string | null;
}
export interface MatchSpec {
  modeId: string; modeConfig: Record<string, unknown>; seed: number; rounds: number;
  kind: MatchSummaryDto['matchKind']; creator: string | null; participants: Participant[];
}
export interface Work {
  id: string; startedAt: string; modeId: string; modeConfig: Record<string, unknown>;
  seed: number; count: number; entrants: RuntimeEntrant[]; stage: string;
}
type Row = { id: string; mode_id: string; seed: number; rounds: number; status: MatchSummaryDto['status'];
  draws: number; started_at: string; finished_at: string | null; match_kind: MatchSummaryDto['matchKind']; error: string | null; creator_pilot_id: string | null };
type SeatRow = { seat: number; kind: 'human' | 'bot'; tank_id: string | null; pilot_id: string | null; display_name: string;
  avatar_url: string | null; strategy_sha256: string | null; wins: number };
export interface MatchFilter { kind?: MatchSpec['kind']; modeId?: string; tankId?: string; limit?: number }

export class Matches {
  private progress = new Map<string, { done: number; wins: number[]; draws: number }>();
  onUpdate: (match: MatchSummaryDto) => void = () => {};
  constructor(private db: DatabaseSync, private dir: string) {
    mkdirSync(dir, { recursive: true });
    // Workers and their in-memory queues belong to this server process.
    for (const { id } of all<{ id: string }>(db, "SELECT id FROM matches WHERE status IN ('running','queued')")) {
      this.fail(id, 'Server stopped before match completion');
    }
  }
  private stage(id: string) { return join(this.dir, '.pending-' + id); }
  private row(id: string) {
    const row = one<Row>(this.db, 'SELECT * FROM matches WHERE id=?', id);
    if (!row) throw missing('Match');
    return row;
  }
  private seats(id: string) {
    return all<SeatRow>(this.db, 'SELECT * FROM match_participants WHERE match_id=? ORDER BY seat', id);
  }
  private summary(row: Row): MatchSummaryDto {
    const seats = this.seats(row.id), live = this.progress.get(row.id);
    return { id: row.id, startedAt: row.started_at, finishedAt: row.finished_at, modeId: row.mode_id, seed: row.seed, matchKind: row.match_kind,
      status: row.status, count: row.rounds, done: row.status === 'complete' ? row.rounds : live?.done ?? 0,
      wins: live?.wins.slice() ?? seats.map(s => s.wins), draws: live?.draws ?? row.draws, error: row.error,
      bots: seats.map(s => ({ id: s.tank_id ?? s.pilot_id ?? 'human-' + s.seat, name: s.display_name, avatar: s.avatar_url,
        kind: s.kind, strategySha256: s.strategy_sha256 })) };
  }
  get(id: string) { return this.summary(this.row(id)); }
  list({ kind, modeId, tankId, limit = -1 }: MatchFilter = {}, viewer?: string | null) {
    const where: string[] = [], params: SQLInputValue[] = [];
    if (kind) { where.push('match_kind=?'); params.push(kind); }
    if (modeId) { where.push('mode_id=?'); params.push(modeId); }
    if (tankId) { where.push('EXISTS (SELECT 1 FROM match_participants p WHERE p.match_id=m.id AND p.tank_id=?)'); params.push(tankId); }
    const sql = 'SELECT m.* FROM matches m' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY started_at DESC,m.rowid DESC LIMIT ?';
    return all<Row>(this.db, sql, ...params, limit).map(row => ({
      ...this.summary(row), ...(viewer === undefined ? {} : { owned: viewer !== null && row.creator_pilot_id === viewer }),
    }));
  }
  private changed(id: string) { this.onUpdate(this.get(id)); }
  create(spec: MatchSpec): Work {
    const id = randomUUID(), startedAt = now(), stage = this.stage(id);
    transaction(this.db, () => {
      this.db.prepare(`INSERT INTO matches(id,mode_id,mode_config_json,match_kind,seed,rounds,status,creator_pilot_id,started_at)
        VALUES(?,?,?,?,?,?,'queued',?,?)`).run(id, spec.modeId, JSON.stringify(spec.modeConfig), spec.kind, spec.seed, spec.rounds, spec.creator, startedAt);
      const seat = this.db.prepare(`INSERT INTO match_participants(match_id,seat,kind,pilot_id,tank_id,strategy_sha256,display_name,avatar_url)
        VALUES(?,?,?,?,?,?,?,?)`);
      spec.participants.forEach(({ entrant, pilotId, tankId, sha256 }, i) => seat.run(id, i, entrant.kind, pilotId, tankId, sha256, entrant.name, entrant.avatar ?? null));
    });
    this.changed(id);
    return { id, startedAt, stage, seed: spec.seed, modeId: spec.modeId, modeConfig: spec.modeConfig, count: spec.rounds,
      entrants: spec.participants.map(p => p.entrant) };
  }
  running(work: Work) {
    mkdirSync(join(work.stage, 'replays'), { recursive: true });
    this.db.prepare("UPDATE matches SET status='running' WHERE id=?").run(work.id);
    this.progress.set(work.id, { done: 0, wins: work.entrants.map(() => 0), draws: 0 });
    this.changed(work.id);
  }
  record(id: string, round: RoundResult) {
    const progress = this.progress.get(id)!;
    progress.done++;
    const winner = round.outcome.winner;
    if (winner === null) progress.draws++;
    else progress.wins[winner] = progress.wins[winner]! + 1;
    this.changed(id);
  }
  complete(work: Work, rounds: RoundResult[], bots: MatchReportV2['bots']) {
    const { id, seed, modeId, modeConfig, count, startedAt } = work;
    const wins = bots.map(() => 0), deaths = bots.map(() => 0);
    const totals: TankStats[] = bots.map(() => ({ shots: 0, bounces: 0, selfHits: 0, kills: 0, upgrades: 0, distance: 0 }));
    let draws = 0;
    for (const round of rounds) {
      const winner = round.outcome.winner;
      if (winner === null) draws++; else wins[winner] = wins[winner]! + 1;
      round.stats.forEach((stats, i) => {
        const total = totals[i]!;
        for (const key of Object.keys(total) as (keyof TankStats)[]) total[key] += stats[key];
        if (!stats.alive) deaths[i] = deaths[i]! + 1;
      });
    }
    const report: MatchReportV2 = { version: ENGINE_VERSION, id, seed, modeId, modeConfig, count, startedAt, bots, rounds, summary: { wins, totals, draws } };
    writeFileSync(join(work.stage, 'report.json'), JSON.stringify(report));
    renameSync(work.stage, join(this.dir, id));
    transaction(this.db, () => {
      const update = this.db.prepare(`UPDATE match_participants SET strategy_sha256=?,wins=?,kills=?,deaths=?,shots=?,bounces=?,self_hits=?,upgrades=?
        WHERE match_id=? AND seat=?`);
      totals.forEach((t, i) => update.run(bots[i]!.strategySha256 ?? null, wins[i]!, t.kills, deaths[i]!, t.shots, t.bounces, t.selfHits, t.upgrades, id, i));
      this.db.prepare("UPDATE matches SET status='complete',draws=?,finished_at=?,report_path=? WHERE id=?")
        .run(draws, now(), id + '/report.json', id);
    });
    this.progress.delete(id);
    this.changed(id);
  }
  fail(id: string, message: string) {
    const change = this.db.prepare("UPDATE matches SET status='failed',finished_at=?,error=? WHERE id=? AND status IN ('queued','running')")
      .run(now(), message, id);
    if (!change.changes) return;
    this.progress.delete(id);
    rmSync(this.stage(id), { recursive: true, force: true });
    rmSync(join(this.dir, id), { recursive: true, force: true });
    this.changed(id);
  }
  artifact(id: string, round?: number) {
    const row = this.row(id);
    if (row.status !== 'complete') throw conflict('Match has no completed report');
    if (round !== undefined && round > row.rounds) throw missing('Replay');
    return join(this.dir, row.id, ...(round === undefined ? ['report.json'] : ['replays', round + '.json']));
  }
  delete(id: string, actor: Actor) {
    const row = this.row(id);
    if (row.status === 'queued' || row.status === 'running') throw conflict('Match is still active');
    if (actor.grant) {
      const { playerId, allowedTankIds } = actor.grant;
      if (playerId && row.creator_pilot_id !== playerId) throw forbidden();
      if (allowedTankIds && !this.seats(id).every(s => s.tank_id && allowedTankIds.includes(s.tank_id))) throw forbidden();
    } else {
      if (!actor.pilotId) throw unauthorized();
      if (actor.pilotId !== row.creator_pilot_id) throw forbidden();
    }
    const dir = join(this.dir, id), staged = this.stage(id), files = existsSync(dir);
    if (files) renameSync(dir, staged);
    try { this.db.prepare('DELETE FROM matches WHERE id=?').run(id); }
    catch (error) { if (files) renameSync(staged, dir); throw error; }
    if (files) rmSync(staged, { recursive: true, force: true });
    return { id };
  }
  ranked(modeId: string): RankedPreviewDto {
    type Row = Omit<RankedPreviewRowDto, 'avatar' | 'rank'> & { hash: string | null; ext: string | null };
    const rows = all<Row>(this.db, `SELECT t.id AS tankId,t.name,t.avatar_hash AS hash,t.avatar_ext AS ext,
      SUM(m.rounds) AS gamesPlayed,SUM(p.wins) AS wins,SUM(m.draws) AS draws,SUM(m.rounds-p.wins-m.draws) AS losses,
      SUM(p.kills) AS kills,SUM(p.upgrades) AS upgrades,1.0*SUM(p.wins)/SUM(m.rounds) AS winRate
      FROM match_participants p JOIN matches m ON m.id=p.match_id JOIN tanks t ON t.id=p.tank_id
      WHERE m.status='complete' AND m.mode_id=? GROUP BY t.id ORDER BY winRate DESC,wins DESC,kills DESC,t.id`, modeId);
    const season = one<RankedPreviewDto['season']>(this.db, "SELECT id,name,status FROM seasons WHERE id='season-0'")!;
    return { season, modeId, rows: rows.map(({ hash, ext, ...r }, i): RankedPreviewRowDto => ({ ...r, rank: i + 1, avatar: avatarUrl(hash, ext) })) };
  }
}
