import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Replay, fingerprint } from '@ricochet/engine';
import { sha256Hex } from '@ricochet/runtime';
import { ApiErrorDto, ModeInfoDto, PilotProfileDto, RulesDescriptorDto, StrategyVersionDto, TankDto, WorkshopTrialResponseDto } from '@ricochet/shared';
import { issueCliKey } from '../src/cli-keys.js';
import { repoRoot } from '../src/db/seed.js';
import { arena, bearer } from './arena.js';

type Revision = { tank: TankDto; version: StrategyVersionDto };
const valid = 'export default function decide() { return { move: 0.5, fire: true }; }\n';

it('seeds all seven native tanks and the season once, describes modes, and isolates API, assets and SPA routes', async () => {
  const a = await arena({ spa: true, publicOrigin: 'https://arena.example' });
  const list = async () => TankDto.array().parse((await a.api('GET', '/tanks')).json());
  const initial = await list();
  expect(initial.map(t => t.id).sort()).toEqual(['gemini-carbon','gemini-neon','gpt-astra','gpt-sol','practice-easy','practice-hard','practice-medium']);
  expect(initial.every(t => t.isBuiltin && t.pilotId === null && t.versionNo === 1)).toBe(true);
  const avatar = (id: string) => initial.find(t => t.id === id)!.avatar;
  expect(avatar('gpt-sol')).toBe(avatar('gpt-astra'));
  expect(avatar('gemini-neon')).not.toBe(avatar('gpt-sol'));
  expect((await a.request('GET', avatar('gpt-sol')!)).bytes).toEqual(readFileSync(join(repoRoot, 'packages/web/public/brand/openai.png')));
  expect((await a.request('GET', avatar('gemini-neon')!)).bytes).toEqual(readFileSync(join(repoRoot, 'packages/web/public/brand/gemini.png')));
  expect((await a.api('GET', '/health')).json()).toMatchObject({ status: 'ok', version: '2.0' });
  const modes = ModeInfoDto.array().parse((await a.api('GET', '/modes')).json());
  expect(RulesDescriptorDto.parse((await a.api('GET', '/rules?modeId=' + modes[0]!.id)).json()).rules.hz).toBe(60);
  expect((await a.api('GET', '/rules?modeId=missing')).status).toBe(400);
  expect((await a.request('GET', '/garage/tanks')).bytes.toString()).toContain('Arena SPA');
  expect((await a.request('GET', '/bundle.js')).bytes.toString()).toContain('42');
  for (const path of ['/api/v2/missing', '/avatars/bad.png', '/assets/missing.js', '/skills/not-available']) {
    const reply = await a.request('GET', path);
    expect(reply.status).toBe(404);
    expect(ApiErrorDto.safeParse(reply.json()).success).toBe(true);
  }
  for (const file of ['SKILL.md','scripts/arena.mjs']) {
    expect((await a.request('GET', '/skills/ricochet-arena/' + file)).bytes).toEqual(readFileSync(join(repoRoot, 'skills/ricochet-arena', file)));
  }
  expect((await a.api('POST', '/pilots/bootstrap', {}, { origin: 'https://other.example' })).status).toBe(403);
  expect((await a.api('GET', '/health', undefined, { origin: 'https://arena.example' })).headers.get('access-control-allow-origin')).toBe('https://arena.example');
  await a.restart();
  expect(await list()).toEqual(initial);
  expect(a.db.prepare('SELECT count(*) n FROM strategy_versions').get()?.n).toBe(7);
  expect(a.db.prepare('SELECT status,name FROM seasons').get()).toEqual({ status: 'upcoming', name: '季前测试赛' });
  expect(a.db.prepare('SELECT count(*) n FROM schema_migrations').get()?.n).toBe(1);
  expect(a.db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal');
  expect(a.db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
  expect(a.db.prepare('PRAGMA busy_timeout').get()?.timeout).toBe(5000);
});

it('restores the same anonymous pilot, selected tank and immutable avatar on a new device', async () => {
  const a = await arena(), { token, pilot } = await a.pilot(), headers = bearer(token);
  expect(pilot.name).toMatch(/^车手 #[0-9a-f]{4}$/);
  expect((await a.api('POST', '/pilots/bootstrap', {}, headers)).json()).toMatchObject({ authenticated: true, pilot });
  expect((await a.api('POST', '/tanks', { id: 'my-tank', name: '车库一号' }, headers)).status).toBe(201);
  expect((await a.api('PATCH', '/pilots/me', { name: '阿澈', selectedTankId: 'my-tank' }, headers)).json())
    .toMatchObject({ id: pilot.id, name: '阿澈', selectedTankId: 'my-tank' });
  const png = readFileSync(join(repoRoot, 'packages/web/public/brand/openai.png'));
  const updated = PilotProfileDto.parse((await a.api('PUT', '/pilots/me/avatar', png, { ...headers, 'content-type': 'image/png' })).json());
  const served = await a.request('GET', updated.avatar!);
  expect(served.headers.get('cache-control')).toContain('immutable');
  expect(served.bytes).toEqual(png);
  const upload = (bytes: Buffer, mime: string) => a.api('PUT', '/pilots/me/avatar', bytes, { ...headers, 'content-type': mime });
  expect((await upload(Buffer.from('not an image'), 'image/png')).status).toBe(415);
  expect((await upload(png, 'image/jpeg')).status).toBe(415);
  expect((await upload(Buffer.alloc(2 * 1024 * 1024 + 1), 'image/png')).status).toBe(413);
  const recovery = (await a.api('POST', '/pilots/me/recovery', undefined, headers)).json<{ recoveryToken: string; createdAt: string }>();
  expect(recovery.createdAt).toMatch(/T/);
  expect((await a.api('GET', '/pilots/me', undefined, bearer(recovery.recoveryToken))).status).toBe(401);
  expect((await a.api('POST', '/pilots/recover', { recoveryToken: token })).status).toBe(401);
  await a.restart();
  const fresh = (await a.api('POST', '/pilots/recover', { recoveryToken: recovery.recoveryToken })).json<{ pilot: PilotProfileDto; tanks: TankDto[]; token: string }>();
  const me = (await a.api('GET', '/pilots/me', undefined, bearer(fresh.token))).json();
  expect(fresh.token).not.toBe(token);
  expect(fresh.pilot).toEqual(updated);
  expect(fresh.tanks.map(t => t.id)).toEqual(['my-tank']);
  expect(me).toEqual((await a.api('GET', '/pilots/me', undefined, headers)).json());
  expect(a.db.prepare('SELECT token_hash FROM player_sessions').all().map(r => r.token_hash).sort())
    .toEqual([token, recovery.recoveryToken, fresh.token].map(t => sha256Hex(t)).sort());
});

it('publishes playable starters and preserves the last valid revision through rejections and rollback', async () => {
  const a = await arena(), headers = bearer((await a.pilot()).token);
  for (const difficulty of ['easy','medium','hard']) {
    const result = await a.api('POST', '/tanks', { id: difficulty, name: 'Starter ' + difficulty, difficulty }, headers);
    expect(result.status).toBe(201);
    const { tank, version } = result.json<Revision>();
    const read = (await a.api('GET', '/tanks/' + tank.id + '/strategy', undefined, headers)).json<{ source: string }>();
    expect(read.source).toMatch(/export default function decide/);
    expect(read.source).not.toMatch(/\bimport\b/);
    expect(sha256Hex(read.source)).toBe(version.sha256);
    expect(version).toMatchObject({ versionNo: 1, runtime: 'quickjs' });
  }
  const path = '/tanks/hard', v1 = (await a.api('GET', path + '/versions')).json<StrategyVersionDto[]>()[0]!;
  const publish = await a.api('PUT', path + '/strategy', { source: valid, note: 'on track' }, headers);
  expect(publish.status).toBe(200);
  const v2 = publish.json<Revision>().version;
  expect(v2).toMatchObject({ sha256: sha256Hex(valid), versionNo: 2, note: 'on track' });
  expect(readFileSync(join(a.dataDir, 'blobs/strategies', v2.sha256 + '.mjs'), 'utf8')).toBe(valid);
  for (const source of ['export default )', 'import "./missing.mjs"; export default () => ({})']) {
    const bad = await a.api('PUT', path + '/strategy', { source }, headers);
    expect(bad.status).toBe(422);
    const { error } = ApiErrorDto.parse(bad.json());
    expect(error.code).toBe('INVALID_STRATEGY');
    if (source.startsWith('import')) expect(error.message).toBe('Strategy must be a single file. Bundle imports and re-exports first.');
    else expect(error.message).toMatch(/unexpected/i);
  }
  expect((await a.api('GET', path + '/strategy', undefined, headers)).json()).toMatchObject({ source: valid, version: v2 });
  expect((await a.api('GET', path + '/versions')).json()).toEqual([v2, v1]);
  for (const target of [{ versionNo: 1 }, { sha256: v1.sha256 }]) {
    const rolled = (await a.api('POST', path + '/rollback', target, headers)).json<Revision & { versions: StrategyVersionDto[] }>();
    expect(rolled.tank.strategySha256).toBe(v1.sha256);
    expect(rolled.version.versionNo).toBe(rolled.versions.length);
  }
  expect((await a.api('GET', path)).json()).toMatchObject({ tank: { strategySha256: v1.sha256, versionNo: 4 } });
  expect((await a.api('GET', path + '/strategy')).status).toBe(401);
  expect((await a.api('GET', path + '/strategy', undefined, bearer((await a.pilot()).token))).status).toBe(403);
});

it('runs JSON and raw Workshop trials with the chosen opponent, reproducible replays and no writes', async () => {
  const a = await arena();
  const changes = () => a.db.prepare('PRAGMA data_version').get()?.data_version;
  const before = changes();
  for (const selected of [true, false]) {
    const reply = selected
      ? await a.api('POST', '/workshop/trial', { source: valid, opponentTankId: 'practice-medium', modeId: 'control-point-ffa', seed: 32 })
      : await a.api('POST', '/workshop/trial', valid, { 'content-type': 'text/javascript' });
    expect(reply.status).toBe(200);
    const { ok, sha256, round } = WorkshopTrialResponseDto.parse(reply.json());
    expect(ok).toBe(true); expect(sha256).toBe(sha256Hex(valid));
    expect(round.bots[1]!.id).toBe(selected ? 'practice-medium' : 'practice-easy');
    if (selected) expect(round.seed).toBe(32);
    expect(fingerprint(new Replay(round).seek(round.ticks))).toBe(round.digest);
  }
  expect((await a.api('POST', '/workshop/trial', { source: 'export default )' })).status).toBe(422);
  expect((await a.api('GET', '/matches')).json()).toEqual([]);
  expect(changes()).toBe(before);
}, 20_000);

it('honors tank and player scopes for raw CLI publishing, enforces revocation and keeps key files private', async () => {
  const a = await arena(), owner = await a.pilot(), h = bearer(owner.token);
  for (const id of ['alpha','beta']) await a.api('POST', '/tanks', { id, name: id }, h);
  const keyfile = join(a.dir, 'cli.key'), script = join(repoRoot, 'packages/server/dist/scripts/issue-cli-key.js');
  const cli = (action: string, ...args: string[]) => execFileSync(process.execPath, [script, action, keyfile, '--data-dir', a.dataDir, ...args], { stdio: 'pipe' });
  cli('issue', '--tank', 'alpha');
  const key = readFileSync(keyfile, 'utf8').trim(), headers = { 'x-arena-key': key, 'content-type': 'application/octet-stream' };
  expect(statSync(keyfile).mode & 0o777).toBe(0o600);
  expect(a.db.prepare('SELECT key_hash FROM cli_keys').get()?.key_hash).toBe(sha256Hex(key));
  expect((await a.api('PUT', '/tanks/alpha/strategy', valid, headers)).status).toBe(200);
  expect((await a.api('PUT', '/tanks/beta/strategy', valid, headers)).status).toBe(403);
  expect((await a.api('POST', '/tanks', { id: 'gamma', name: 'No scope' }, { 'x-arena-key': key })).status).toBe(403);
  const scoped = { 'x-arena-key': issueCliKey(a.db, { label: 'owner', playerId: owner.pilot.id }) };
  expect((await a.api('PATCH', '/tanks/beta', { name: 'Renamed' }, scoped)).json()).toMatchObject({ name: 'Renamed' });
  expect((await a.api('PATCH', '/tanks/practice-hard', { name: 'Denied' }, scoped)).status).toBe(403);
  const image = readFileSync(join(repoRoot, 'packages/web/public/brand/gemini.png'));
  expect((await a.api('PUT', '/tanks/beta/avatar', image, { ...scoped, 'content-type': 'image/png' })).json())
    .toMatchObject({ avatar: '/avatars/' + sha256Hex(image) + '.png' });
  cli('revoke');
  expect((await a.api('GET', '/tanks/alpha/strategy', undefined, { 'x-arena-key': key })).status).toBe(401);
});
