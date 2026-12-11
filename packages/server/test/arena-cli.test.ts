import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { DEFAULT_MODE_ID, MatchReportV2Schema, MatchSummaryDto, ModeInfoDto, ReplayRoundV2Schema,
  RoomDetailDto, RoomWsServerEvent, RulesDescriptorDto, StrategyVersionDto, TankDto, WorkshopTrialResponseDto } from '@ricochet/shared';
import { repoRoot } from '../src/db/seed.js';
import { arena } from './arena.js';

const exec = promisify(execFile), script = join(repoRoot, 'skills/ricochet-arena/scripts/arena.mjs');
const mode = DEFAULT_MODE_ID, source = 'export default function decide() { return { move: 0.4, fire: true }; }\n';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
type Arena = Awaited<ReturnType<typeof arena>>;

async function issue(a: Arena, name: string, ...scope: string[]) {
  const file = join(a.dir, name + '.key');
  await exec(process.execPath, [join(repoRoot, 'packages/server/dist/scripts/issue-cli-key.js'), 'issue', file, '--data-dir', a.dataDir, ...scope]);
  return file;
}
function client(a: Arena, keyFile = '', env: NodeJS.ProcessEnv = {}) {
  const run = (...args: string[]) => exec(process.execPath, [script, ...args], { cwd: a.dir, encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: join(a.dir, 'config'), ARENA: a.origin, ARENA_KEY_FILE: keyFile,
      ARENA_IP: '', ARENA_ROOM_PASSWORD: '', ...env }, timeout: 85_000, maxBuffer: 24 * 1024 * 1024 });
  const json = async (...args: string[]): Promise<unknown> => JSON.parse((await run(...args)).stdout);
  return { run, json };
}
function privateFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const path = join(dir, e.name);
    return e.isDirectory() ? privateFiles(path) : [path];
  });
}
// The first stdout bytes prove the spectator completed the WS handshake before the host acts.
async function whileWatching(cli: ReturnType<typeof client>, id: string, args: string[], act: () => Promise<void>) {
  const result = cli.run('room', 'watch', id, ...args);
  try {
    await Promise.race([once(result.child.stdout!, 'data'), result.then(() => { throw Error('watch exited before receiving a room'); })]);
    await act();
    return (await result).stdout.trimEnd().split('\n').map(line => RoomWsServerEvent.parse(JSON.parse(line)));
  } finally {
    if (result.child.exitCode === null && result.child.signalCode === null) result.child.kill();
    await result.catch(() => {});
  }
}

it('discovers the v2 contract, manages tank versions and runs an unpublished Workshop trial', async () => {
  const a = await arena(), id = 'cli-scout', key = await issue(a, 'scout', '--tank', id), cli = client(a, key);
  const file = join(a.dir, 'draft.mjs');
  writeFileSync(file, source);
  expect((await client(a, 'missing-key').run('help')).stdout).toContain('arena room watch ROOM [--password PW]');
  expect(ModeInfoDto.array().parse(await cli.json('modes')).map(m => m.id)).toContain(mode);
  expect(RulesDescriptorDto.parse(await cli.json('rules', '--mode', mode)).mode.id).toBe(mode);
  await expect(cli.run('rules', '--mode', 'missing-mode')).rejects.toThrow(/400 UNKNOWN_MODE/);
  expect(await cli.json('ranked', '--mode', mode)).toMatchObject({ modeId: mode, rows: [] });

  const created = await cli.json('tank', 'create', id, '侦察车', 'medium');
  expect(created).toMatchObject({ tank: { id, difficulty: 'medium' }, version: { versionNo: 1 } });
  const [first] = StrategyVersionDto.array().parse(await cli.json('tank', 'versions', id));
  expect(TankDto.array().parse(await cli.json('tank', 'list')).map(t => t.id)).toContain(id);
  expect(await cli.json('tank', 'show', id)).toMatchObject({ tank: { name: '侦察车' }, versions: [first] });
  expect(await cli.json('tank', 'name', id, 'Scout II')).toMatchObject({ id, name: 'Scout II' });
  const avatar = join(a.dir, 'avatar.bin'), png = readFileSync(join(repoRoot, 'packages/web/public/brand/openai.png'));
  writeFileSync(avatar, png);
  const { avatar: url } = TankDto.parse(await cli.json('tank', 'avatar', id, avatar));
  expect((await a.request('GET', url!)).bytes).toEqual(png);

  expect(await cli.json('tank', 'publish', id, file, '--note', '固定种子初版')).toMatchObject({
    version: { versionNo: 2, sha256: sha(source), note: '固定种子初版' },
  });
  const trial = WorkshopTrialResponseDto.parse(await cli.json('trial', file, '--opponent', 'practice-medium', '--seed', '42017', '--mode', mode));
  expect(trial).toMatchObject({ ok: true, sha256: sha(source), round: { seed: 42017, modeId: mode } });
  expect(trial.round.bots[1]!.id).toBe('practice-medium');
  expect(await cli.json('match', 'list')).toEqual([]);
  expect(await cli.json('tank', 'rollback', id, '1')).toMatchObject({ version: { versionNo: 3, sha256: first!.sha256 } });
  expect(await cli.json('tank', 'rollback', id, sha(source).toUpperCase())).toMatchObject({ version: { versionNo: 4, sha256: sha(source) } });
  expect(await cli.json('tank', 'publish', id, file)).toMatchObject({ version: { versionNo: 5, sha256: sha(source), note: null } });
  expect(StrategyVersionDto.array().parse(await cli.json('tank', 'versions', id)).map(v => v.versionNo)).toEqual([5, 4, 3, 2, 1]);
  await expect(cli.run('tank', 'name', 'practice-easy', 'Not mine')).rejects.toThrow(/403 FORBIDDEN/);
}, 30_000);

it('persists room credentials, streams live NDJSON through done and exits on host close', async () => {
  const a = await arena(), hostKey = await issue(a, 'host', '--tank', 'scout'), guestKey = await issue(a, 'guest', '--tank', 'practice-easy');
  const host = client(a, hostKey), guest = client(a, guestKey), password = '赛场 07';
  const id = RoomDetailDto.parse(await host.json('room', 'create', 'CLI Finals', '--capacity', '2', '--password', password, '--seed', '1', '--mode', mode)).id;
  expect(await host.json('room', 'list')).toMatchObject([{ id, locked: true, capacity: 2 }]);
  expect(await guest.json('room', 'show', id)).toMatchObject({ id, seed: 1, modeId: mode });
  expect((await host.run('room', 'play', id)).stdout.trim()).toBe(a.origin + '/rooms/' + id);
  await expect(guest.run('room', 'start', id)).rejects.toThrow(/房主令牌/);
  await expect(client(a, hostKey, { ARENA: a.origin.replace('127.0.0.1', 'localhost') }).run('room', 'close', id)).rejects.toThrow(/房主令牌/);
  await expect(guest.run('room', 'watch', id, '--password', 'wrong')).rejects.toThrow(/403 FORBIDDEN/);

  const joined = await client(a, guestKey, { ARENA_ROOM_PASSWORD: password }).json('room', 'join', id, 'practice-easy') as { seatId: string };
  expect(joined).not.toHaveProperty('seatToken');
  expect(await guest.json('room', 'leave', id, joined.seatId)).toMatchObject({ occupied: 0 });
  await guest.json('room', 'join', id, 'practice-easy', '--password', password);
  expect(await guest.json('room', 'leave', id)).toMatchObject({ occupied: 0 });
  const added = await host.json('room', 'add', id, 'practice-hard') as { seatId: string };
  expect(await host.json('room', 'remove', id, added.seatId)).toMatchObject({ occupied: 0 });
  await host.json('room', 'add', id, 'practice-hard');
  await host.json('room', 'add', id, 'practice-easy');
  let matchId: string | null = null;
  const events = await whileWatching(guest, id, ['--password', password], async () => {
    const started = RoomDetailDto.parse(await host.json('room', 'start', id));
    expect(started.status).toBe('running');
    matchId = started.matchId;
  });
  expect(events[0]).toMatchObject({ type: 'room', room: { id, status: 'waiting' } });
  expect(events).toContainEqual(expect.objectContaining({ type: 'start', modeId: mode }));
  expect(events.some(e => e.type === 'frame' && e.frame.tick > 0)).toBe(true);
  expect(events.at(-1)).toMatchObject({ type: 'done', matchId });
  const late = (await guest.run('room', 'watch', id)).stdout.trimEnd().split('\n');
  expect(JSON.parse(late.at(-1)!)).toMatchObject({ type: 'done', matchId }); // Cached spectator in a locked room.
  const states = join(a.dir, 'config', 'ricochet-arena');
  expect(readdirSync(states)).toHaveLength(2);
  const secrets = privateFiles(states);
  expect(secrets.length).toBeGreaterThanOrEqual(4); // Host, two distinct seats and spectator.
  for (const file of secrets) expect(statSync(file).mode & 0o777).toBe(0o600);

  expect(await host.json('room', 'rematch', id)).toMatchObject({ status: 'waiting', occupied: 2, matchId: null });
  const closed = await whileWatching(host, id, [], async () => {
    const next = RoomDetailDto.parse(await host.json('room', 'start', id));
    expect(next.matchId).not.toBe(matchId);
    expect(await host.json('room', 'close', id)).toMatchObject({ status: 'closed' });
    await expect(host.run('match', 'wait', next.matchId!)).rejects.toThrow(/Room closed/);
  });
  expect(closed.at(-1)).toMatchObject({ type: 'room', room: { status: 'closed' } });
  expect(await host.json('room', 'list')).toEqual([]);
}, 100_000);

it('trains two rounds, filters matches, reads the report and replay, and deletes with the issued grant', async () => {
  const a = await arena(), cli = client(a, await issue(a, 'trainer', '--tank', 'practice-easy', '--tank', 'practice-medium'));
  const job = MatchSummaryDto.parse(await cli.json('train', 'practice-easy', 'practice-medium', '--rounds', '2',
    '--seed', '42017', '--jobs', '2', '--mode', mode, '--wait'));
  expect(job).toMatchObject({ status: 'complete', count: 2, done: 2, seed: 42017, modeId: mode, matchKind: 'training' });
  expect(await cli.json('match', 'list', '--kind', 'training', '--mode', mode, '--tank', 'practice-medium')).toEqual([job]);
  for (const filter of [['--kind', 'room'], ['--mode', 'missing-mode'], ['--tank', 'practice-hard']]) {
    expect(await cli.json('match', 'list', ...filter)).toEqual([]);
  }
  expect(await cli.json('match', 'show', job.id)).toEqual(job);
  expect(await cli.json('match', 'wait', job.id)).toEqual(job);
  const report = MatchReportV2Schema.parse(await cli.json('match', 'report', job.id));
  const replay = ReplayRoundV2Schema.parse(await cli.json('match', 'replay', job.id, '1'));
  expect(report).toMatchObject({ id: job.id, count: 2, seed: 42017 });
  expect(report.rounds).toHaveLength(2);
  expect(replay).toMatchObject({ roundIndex: 0, digest: report.rounds[0]!.digest, seed: 42017 });
  expect(replay.inputs.length).toBeGreaterThan(0);
  expect(await cli.json('ranked', '--mode', mode)).toMatchObject({ rows: [expect.any(Object), expect.any(Object)] });
  const other = client(a, await issue(a, 'partial', '--tank', 'practice-easy'));
  await expect(other.run('match', 'delete', job.id)).rejects.toThrow(/403 FORBIDDEN/);
  expect(await cli.json('match', 'delete', job.id)).toEqual({ id: job.id });
  await expect(cli.run('match', 'show', job.id)).rejects.toThrow(/404/);
}, 30_000);

it('reuses a private pilot session and its match credential when no CLI grant is configured', async () => {
  const a = await arena(), cli = client(a);
  const { tank } = await cli.json('tank', 'create', 'private', 'Private') as { tank: TankDto };
  expect(tank.pilotId).toEqual(expect.any(String));
  expect(await cli.json('tank', 'name', tank.id, 'Pilot tank')).toMatchObject({ name: 'Pilot tank' });
  const job = MatchSummaryDto.parse(await cli.json('train', 'practice-easy', 'practice-medium', '--rounds', '1', '--wait'));
  const dir = join(a.dir, 'config', 'ricochet-arena');
  const files = privateFiles(dir);
  expect(files).toHaveLength(2);
  for (const file of files) expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(await cli.json('match', 'delete', job.id)).toEqual({ id: job.id });
  expect(privateFiles(dir)).toHaveLength(1);
}, 25_000);
