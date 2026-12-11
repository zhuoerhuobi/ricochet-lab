import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Replay, fingerprint } from '@ricochet/engine';
import { MatchReportV2Schema, MatchSummaryDto, RankedPreviewRowDto, ReplayRoundV2Schema, type LobbyWsServerEvent } from '@ricochet/shared';
import { issueCliKey } from '../src/cli-keys.js';
import { arena, bearer, until } from './arena.js';

it('persists four training rounds, publishes ordered statistics, and authorizes deletion after restart', async () => {
  const a = await arena(), creator = await a.pilot(), actor = bearer(creator.token), other = bearer((await a.pilot()).token);
  const lobby = a.socket<LobbyWsServerEvent>('/ws/lobby');
  await lobby.event('rooms');
  const tanks = ['practice-easy','practice-medium'];
  const launch = await a.api('POST', '/training', { tanks, rounds: 4, jobs: 2, seed: 91, modeConfig: { controlChangeTick: 25 } }, actor);
  expect(launch.status).toBe(202);
  const job = MatchSummaryDto.parse(launch.json()), path = '/matches/' + job.id;
  expect(job).toMatchObject({ seed: 91, count: 4, matchKind: 'training', status: 'running' });
  expect((await a.api('DELETE', path, undefined, actor)).status).toBe(409);
  const terminal = await lobby.event('match_updated', e => e.match.id === job.id && ['complete','failed'].includes(e.match.status), 20_000);
  expect(terminal.match).toMatchObject({ status: 'complete', done: 4, error: null });
  expect(lobby.events.some(e => e.type === 'match_updated' && e.match.done === 1)).toBe(true);
  expect((await a.api('GET', '/matches?kind=room')).json()).toEqual([]);
  expect((await a.api('GET', '/matches?kind=training&modeId=control-point-ffa&tankId=practice-easy&limit=1')).json()).toEqual([terminal.match]);
  expect((await a.api('GET', '/matches?tankId=practice-hard')).json()).toEqual([]);
  const report = MatchReportV2Schema.parse((await a.api('GET', path + '/report')).json());
  expect(report.rounds.map(r => r.roundIndex)).toEqual([0,1,2,3]);
  expect(report).toMatchObject({ id: job.id, seed: 91, modeId: 'control-point-ffa', modeConfig: { controlChangeTick: 25 } });
  const wins = [0,0], kills = [0,0], deaths = [0,0], upgrades = [0,0];
  let draws = 0;
  for (let i = 0; i < 4; i++) {
    const round = ReplayRoundV2Schema.parse((await a.api('GET', path + '/replays/' + (i + 1))).json());
    expect(round.digest).toBe(report.rounds[i]!.digest);
    expect(fingerprint(new Replay(round).seek(round.ticks))).toBe(round.digest);
    const w = round.outcome.winner;
    if (w === null) draws++; else wins[w] = wins[w]! + 1;
    round.stats.forEach((s, seat) => {
      kills[seat] = kills[seat]! + s.kills;
      deaths[seat] = deaths[seat]! + Number(!s.alive);
      upgrades[seat] = upgrades[seat]! + s.upgrades;
    });
  }
  expect(report.summary).toMatchObject({ wins, draws });
  expect((await a.api('GET', path + '/replays/0')).status).toBe(400);
  expect((await a.api('GET', path + '/replays/5')).status).toBe(404);
  expect(a.db.prepare('SELECT count(*) n FROM matches').get()?.n).toBe(1);
  const seats = a.db.prepare('SELECT wins,kills,deaths,upgrades FROM match_participants WHERE match_id=? ORDER BY seat').all(job.id);
  expect(seats).toEqual(tanks.map((_, i) => ({ wins: wins[i], kills: kills[i], deaths: deaths[i], upgrades: upgrades[i] })));
  await a.restart();
  expect((await a.api('GET', path)).json()).toEqual(terminal.match);
  const ranked = (await a.api('GET', '/ranked/preview?modeId=control-point-ffa')).json<{ season: { id: string }; rows: RankedPreviewRowDto[] }>();
  expect(ranked.season.id).toBe('season-0');
  expect(RankedPreviewRowDto.array().parse(ranked.rows)).toHaveLength(2);
  tanks.forEach((tankId, i) => expect(ranked.rows.find(r => r.tankId === tankId)).toMatchObject({
    wins: wins[i], draws, losses: 4 - wins[i]! - draws, gamesPlayed: 4, winRate: wins[i]! / 4, kills: kills[i], upgrades: upgrades[i],
  }));
  expect((await a.api('DELETE', path)).status).toBe(401);
  expect((await a.api('DELETE', path, undefined, other)).status).toBe(403);
  const limited = issueCliKey(a.db, { label: 'partial match', allowedTankIds: [tanks[0]!] });
  expect((await a.api('DELETE', path, undefined, { 'x-arena-key': limited })).status).toBe(403);
  expect((await a.api('DELETE', path, undefined, actor)).status).toBe(200);
  expect(existsSync(join(a.runsDir, job.id))).toBe(false);
  expect(a.db.prepare('SELECT count(*) n FROM match_participants').get()?.n).toBe(0);
  expect((await a.api('GET', path + '/report')).status).toBe(404);
  expect((await a.api('GET', '/ranked/preview')).json()).toMatchObject({ rows: [] });
}, 30_000);

it('bounds worker lanes and the 32-job queue, and drains queued and running jobs on shutdown', async () => {
  const a = await arena({ trainingWorkers: 1 }), tanks = ['practice-medium','practice-hard'];
  const launch = (rounds: number) => a.api('POST', '/training', { tanks, rounds, jobs: 6, seed: 8 });
  expect((await launch(1001)).status).toBe(400);
  expect((await launch(0)).status).toBe(400);
  const running = (await launch(1000)).json<MatchSummaryDto>();
  for (let i = 0; i < 32; i++) {
    const item = await launch(1);
    expect(item.status).toBe(202);
    expect(item.json<MatchSummaryDto>().status).toBe('queued');
  }
  expect((await launch(1)).status).toBe(429);
  expect((await a.api('GET', '/matches?limit=3')).json()).toHaveLength(3);
  expect((await a.api('GET', '/matches/' + running.id + '/report')).status).toBe(409);
  await a.restart();
  expect(a.db.prepare("SELECT count(*) n FROM matches WHERE status='failed'").get()?.n).toBe(33);
  expect(readdirSync(a.runsDir)).toEqual([]);
  const key = issueCliKey(a.db, { label: 'roster', allowedTankIds: tanks });
  expect((await a.api('DELETE', '/matches/' + running.id, undefined, { 'x-arena-key': key })).status).toBe(200);
  const next = (await launch(1)).json<MatchSummaryDto>();
  await until(async () => {
    const state = (await a.api('GET', '/matches/' + next.id)).json<MatchSummaryDto>();
    return state.status === 'complete' ? state : undefined;
  });
}, 20_000);

it('frees a slot after a strategy fails mid-round and counts the queued draw for both participants', async () => {
  const a = await arena({ trainingWorkers: 1 }), actor = bearer((await a.pilot()).token);
  for (const [id, source] of [
    ['idle', 'export default () => ({})'],
    ['fails-later', 'export default v => { if (v.tick >= 4) throw Error("engine stopped"); return {} }'],
  ] as const) {
    expect((await a.api('POST', '/tanks', { id, name: id }, actor)).status).toBe(201);
    expect((await a.api('PUT', '/tanks/' + id + '/strategy', { source }, actor)).status).toBe(200);
  }
  const first = (await a.api('POST', '/training', { tanks: ['idle','fails-later'], rounds: 1, seed: 9 }, actor)).json<MatchSummaryDto>();
  const next = (await a.api('POST', '/training', { tanks: ['idle','idle'], rounds: 1, seed: 9 }, actor)).json<MatchSummaryDto>();
  expect(next.status).toBe('queued');
  const complete = await until(async () => {
    const m = (await a.api('GET', '/matches/' + next.id)).json<MatchSummaryDto>();
    return m.status === 'complete' || m.status === 'failed' ? m : undefined;
  }, 15_000);
  expect(complete).toMatchObject({ status: 'complete', draws: 1, wins: [0,0] });
  expect((await a.api('GET', '/matches/' + first.id)).json()).toMatchObject({ status: 'failed', error: expect.stringContaining('engine stopped') });
  expect(readdirSync(a.runsDir)).toEqual([next.id]);
  expect((await a.api('GET', '/ranked/preview')).json()).toMatchObject({
    rows: [{ tankId: 'idle', gamesPlayed: 2, wins: 0, draws: 2, losses: 0, winRate: 0 }],
  });
}, 20_000);
