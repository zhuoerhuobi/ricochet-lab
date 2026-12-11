import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Replay, fingerprint, packAction } from '@ricochet/engine';
import { LobbyWsServerEvent, MatchReportV2Schema, MatchSummaryDto, ReplayRoundV2Schema, RoomDetailDto, RoomWsServerEvent } from '@ricochet/shared';
import { openDatabase } from '../src/db/database.js';
import { repoRoot } from '../src/db/seed.js';
import { arena, bearer, until } from './arena.js';

type Open = { room: RoomDetailDto; hostToken: string };
type Joined = { room: RoomDetailDto; seatId: string; seatToken: string };

it('protects locked rooms, streams inputs and urgent frames, persists a replay and rematches with the same seats', async () => {
  const a = await arena(), pilot = await a.pilot('Driver');
  const lobby = a.socket<LobbyWsServerEvent>('/ws/lobby');
  expect((await lobby.event('rooms')).rooms).toEqual([]);
  const create = await a.api('POST', '/rooms', { name: 'Final', capacity: 2, password: 'secret', seed: 1, modeConfig: { controlChangeTick: 1 } }, bearer(pilot.token));
  expect(create.status).toBe(201);
  const { room, hostToken } = create.json<Open>(), h = bearer(hostToken), path = '/rooms/' + room.id, ws = '/ws' + path;
  expect((await lobby.event('room_updated')).room).toMatchObject({ id: room.id, locked: true });
  expect((await a.api('GET', '/rooms')).json()).toHaveLength(1);
  expect((await a.api('POST', path + '/join', { kind: 'human', password: 'wrong' })).status).toBe(403);
  expect((await a.api('POST', path + '/start', undefined, h)).status).toBe(409);
  const denied = a.socket<RoomWsServerEvent>(ws);
  expect((await denied.event('error')).error.code).toBe('FORBIDDEN');
  expect(await denied.closed()).toBe(4403);

  const driver = (await a.api('POST', path + '/join', { kind: 'human', password: 'secret' }, bearer(pilot.token))).json<Joined>();
  expect(driver.room.seats[0]!.name).toBe('Driver');
  expect((await a.api('POST', path + '/join', { kind: 'bot', tankId: 'practice-easy', password: 'secret' }, bearer(pilot.token))).status).toBe(403);
  const bot = (await a.api('POST', path + '/join', { kind: 'bot', tankId: 'practice-easy' }, h)).json<Joined>();
  const spectator = (await a.api('POST', path + '/join', { kind: 'spectator', password: 'secret' })).json<Joined>();
  expect(spectator.seatId).toBeNull();
  expect((await a.api('POST', path + '/start', undefined, bearer(driver.seatToken))).status).toBe(403);
  const view = (token: string) => a.socket<RoomWsServerEvent>(ws + '?token=' + token);
  const stream = view(driver.seatToken), watch = view(spectator.seatToken), host = a.socket<RoomWsServerEvent>(ws, h);
  expect((await stream.event('room')).room.seats).toHaveLength(2);
  await Promise.all([watch.event('room'), host.event('room')]);
  watch.send({ type: 'start' });
  expect((await watch.event('error')).error.code).toBe('FORBIDDEN');
  host.send({ type: 'start' });
  expect((await stream.event('start')).modeConfig.controlChangeTick).toBe(1);
  stream.send({ type: 'input', sequence: 9, action: { fire: true } });
  stream.send({ type: 'input', sequence: 8, action: { turn: -1 } });
  watch.send({ type: 'input', sequence: 10, action: { turn: -1 } });
  const urgent = await stream.event('frame', e => e.frame.tick === 1);
  expect(urgent.frame.events.some(e => e.type === 'zone_change')).toBe(true);
  await stream.event('frame', e => e.frame.tick >= 4);
  const late = view(driver.seatToken);
  expect((await late.event('room')).room.status).toBe('running');
  expect((await late.event('start')).map.seed).toBe(1);
  expect((await late.event('frame')).frame.tick).toBeGreaterThanOrEqual(4);
  const done = await stream.event('done', undefined, 70_000);
  expect((await stream.event('room', e => e.room.status === 'complete')).room.matchId).toBe(done.matchId);
  expect((await lobby.event('match_updated', e => e.match.status === 'complete')).match.matchKind).toBe('room');
  const reconnect = view(spectator.seatToken);
  expect((await reconnect.event('done')).outcome).toEqual(done.outcome);
  const report = MatchReportV2Schema.parse((await a.api('GET', '/matches/' + done.matchId + '/report')).json());
  const replay = ReplayRoundV2Schema.parse((await a.api('GET', '/matches/' + done.matchId + '/replays/1')).json());
  expect(report.rounds[0]!.digest).toBe(replay.digest);
  expect(fingerprint(new Replay(replay).seek(replay.ticks))).toBe(replay.digest);
  expect(replay.inputs.some(row => row[1] === packAction({ fire: true }))).toBe(true);
  expect(replay.inputs.some(row => row[1] === packAction({ turn: -1 }))).toBe(false);
  expect(a.db.prepare('SELECT status,creator_pilot_id FROM matches WHERE id=?').get(done.matchId)).toEqual({ status: 'complete', creator_pilot_id: pilot.pilot.id });
  expect(a.db.prepare('SELECT count(*) n FROM match_participants WHERE match_id=?').get(done.matchId)?.n).toBe(2);
  expect(stream.events.every(e => RoomWsServerEvent.safeParse(e).success)).toBe(true);

  const rematch = RoomDetailDto.parse((await a.api('POST', path + '/rematch', undefined, h)).json());
  expect(rematch).toMatchObject({ status: 'waiting', seats: bot.room.seats, matchId: null });
  expect(rematch.seed).not.toBe(room.seed);
  const running = RoomDetailDto.parse((await a.api('POST', path + '/start', undefined, h)).json());
  expect(running.matchId).not.toBe(done.matchId);
  expect((await a.api('POST', path + '/close', undefined, h)).status).toBe(200);
  expect((await lobby.event('room_removed')).roomId).toBe(room.id);
  expect(MatchSummaryDto.parse((await a.api('GET', '/matches/' + running.matchId)).json()).status).toBe('failed');
  expect((await a.api('GET', path)).status).toBe(404);
  expect(await stream.closed()).toBe(1000);
}, 80_000);

it('launches Quick Play with owned bots or a human, enforces capacity, and releases the worker on close', async () => {
  const a = await arena(), owner = await a.pilot(), h = bearer(owner.token);
  await a.api('POST', '/tanks', { id: 'own', name: 'Custom' }, h);
  await a.api('PATCH', '/pilots/me', { selectedTankId: 'own' }, h);
  const stranger = bearer((await a.pilot()).token);
  expect((await a.api('POST', '/quick-play', { pilotTankId: 'own', seatKind: 'bot' }, stranger)).status).toBe(403);
  expect((await a.api('POST', '/quick-play', { opponentTankIds: ['not-found'] }, h)).status).toBe(404);
  const result = await a.api('POST', '/quick-play', { seatKind: 'bot', opponentTankIds: ['practice-easy','practice-hard'], seed: 7 }, h);
  expect(result.status).toBe(201);
  const quick = result.json<Open & Joined>(), path = '/rooms/' + quick.room.id;
  expect(quick.room).toMatchObject({ status: 'running', occupied: 3, seats: [{ tankId: 'own' }, { tankId: 'practice-easy' }, { tankId: 'practice-hard' }] });
  expect((await a.api('POST', '/quick-play', {})).status).toBe(429);
  expect((await a.api('GET', '/matches?kind=quick&tankId=own')).json()).toHaveLength(1);
  const bot = a.socket<RoomWsServerEvent>('/ws' + path + '?token=' + quick.seatToken);
  await bot.event('frame');
  bot.send({ type: 'input', sequence: 1, action: { fire: true } });
  expect((await bot.event('error')).error.code).toBe('FORBIDDEN');
  expect((await a.api('POST', path + '/close', undefined, bearer(quick.hostToken))).status).toBe(200);
  const human = (await a.api('POST', '/quick-play', { difficulty: 'medium', pilotName: 'Solo' })).json<Open & Joined>();
  expect(human.room.seats.map(s => [s.kind, s.name, s.tankId])).toEqual([['human','Solo',null],['bot','中等陪练','practice-medium']]);
  await a.restart(); // Shutdown with an active room also joins its worker before closing SQLite.
  expect((await a.api('GET', '/rooms')).json()).toEqual([]);
  expect((await a.api('GET', '/matches/' + human.room.matchId)).json()).toMatchObject({ status: 'failed', matchKind: 'quick' });
});

it('removes seats with host or driver credentials and revokes removed drivers on a locked socket', async () => {
  const a = await arena(), owner = await a.pilot(), h = bearer(owner.token);
  await a.api('POST', '/tanks', { id: 'entrant', name: 'Entrant' }, h);
  const { room, hostToken } = (await a.api('POST', '/rooms', { password: 'gate' })).json<Open>(), path = '/rooms/' + room.id;
  const owned = (await a.api('POST', path + '/join', { kind: 'bot', tankId: 'entrant', password: 'gate' }, h)).json<Joined>();
  expect((await a.api('POST', path + '/leave', {}, bearer(owned.seatToken))).status).toBe(200);
  const seat = (await a.api('POST', path + '/join', { kind: 'human', password: 'gate' })).json<Joined>();
  const client = a.socket<RoomWsServerEvent>('/ws' + path + '?token=' + seat.seatToken);
  await client.event('room');
  expect((await a.api('POST', path + '/leave', { seatId: seat.seatId }, h)).status).toBe(403);
  expect((await a.api('POST', path + '/leave', { seatId: seat.seatId }, bearer(hostToken))).status).toBe(200);
  expect(await client.closed()).toBe(4403);
  expect((await a.api('GET', path)).json()).toMatchObject({ occupied: 0 });
});

it('starts the built Node entrypoint on port zero and shuts down a live worker on SIGTERM', async () => {
  const a = await arena(), data = join(a.dir, 'child-data');
  const child = spawn(process.execPath, [join(repoRoot, 'packages/server/dist/index.js'), '--host', '127.0.0.1', '--port', '0'], {
    cwd: repoRoot, env: { ...process.env, ARENA_DATA_DIR: data, ARENA_RUNS_DIR: join(a.dir, 'child-runs'), ROOM_WORKERS: '1', PUBLIC_ORIGIN: '' },
    stdio: ['ignore','pipe','pipe'],
  });
  const exited = once(child, 'exit');
  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });
  try {
    const origin = await until(() => {
      if (child.exitCode !== null) throw new Error(output);
      return output.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    });
    const response = await fetch(origin + '/api/v2/quick-play', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(response.status).toBe(201);
    const { room } = await response.json() as Open;
    expect(room.status).toBe('running');
    child.kill('SIGTERM');
    expect(await exited).toEqual([0, null]);
    const db = openDatabase(data);
    try { expect(db.prepare('SELECT status FROM matches WHERE id=?').get(room.matchId!)?.status).toBe('failed'); }
    finally { db.close(); }
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await exited; }
  }
}, 15_000);
