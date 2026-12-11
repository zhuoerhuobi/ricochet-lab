import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { ENGINE } from '../engine/game.mjs';
import { describeRules } from '../engine/rules.mjs';
import { prepareBatch, runPrepared } from './battle.mjs';
import { findLive, launchLive, liveInput, liveJobs, streamLive } from './live.mjs';
import { ownerSigner, requireOwner } from './ownership.mjs';
import { RUNS } from './paths.mjs';
import { requireTankAccess, requireCli } from './cli-access.mjs';
import { roomsApi } from './rooms.mjs';
import { AVATAR_LIMIT, STRATEGY_LIMIT, publishBytes, validateStrategy, InputError, createTank, listTanks, publicTank, readTank, renameTank, setAvatar } from './tanks.mjs';

const active = new Map();
const failures = new Map();
const batchPattern = /^\d{17}-[a-zA-Z0-9-]{6,36}$/;
const workerLimit = Number(process.env.TRAINING_WORKERS ?? Math.min(4, Math.max(1, availableParallelism() - 1)));
if (!Number.isSafeInteger(workerLimit) || workerLimit < 1) throw new Error('TRAINING_WORKERS 需要是正整数');
const publicOrigin = process.env.PUBLIC_ORIGIN ? new URL(process.env.PUBLIC_ORIGIN).origin : null;
const queue = [];
const queueLimit = 32;
let occupiedWorkers = 0;

function send(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readBody(request, limit) {
  if (Number(request.headers['content-length']) > limit) throw new InputError('上传内容超出大小限制', 413);
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new InputError('上传内容超出大小限制', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function readJson(request) {
  const buffer = await readBody(request, 8192);
  try {
    const data = JSON.parse(buffer);
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new Error();
    return data;
  } catch { throw new InputError('请求体需要是 JSON 对象'); }
}

function readyMatch(report) {
  const { id, startedAt, count, bots, summary, seed, mode } = report;
  return {
    id, startedAt, count, seed, mode, bots: bots.map(({ id, name }) => ({ id, name })), status: 'complete', done: count,
    wins: summary.wins, draws: summary.draws, report: '/runs/' + id + '/report.json', replay: '/?run=' + id,
  };
}

async function storedMatch(id) {
  try { return readyMatch(JSON.parse(await readFile(join(RUNS, id, 'report.json'), 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function match(id) {
  if (active.has(id)) return active.get(id);
  const live = findLive(id);
  if (live) return live.job;
  if (failures.has(id)) return failures.get(id);
  const stored = batchPattern.test(id) && await storedMatch(id);
  if (!stored) throw new InputError('找不到比赛 ' + id, 404);
  return stored;
}

async function storedIds() {
  const directories = await readdir(RUNS, { withFileTypes: true });
  return directories.filter(entry => entry.isDirectory() && batchPattern.test(entry.name))
    .map(entry => entry.name).sort().reverse();
}

async function matches() {
  const recent = (await storedIds()).filter(id => !active.has(id) && !findLive(id)).slice(0, 30);
  const completed = (await Promise.all(recent.map(storedMatch))).filter(Boolean);
  return [...active.values(), ...liveJobs(), ...failures.values(), ...completed].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export async function latestMatchId() {
  const saved = await Promise.all((await storedIds()).map(async id => {
    try {
      const info = await stat(join(RUNS, id, 'report.json'));
      return info.isFile() ? { id, savedAt: info.mtimeMs } : null;
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }));
  let latest = null;
  for (const record of saved) {
    if (record && (!latest || record.savedAt > latest.savedAt)) latest = record;
  }
  return latest?.id ?? null;
}

async function deleteMatch(id) {
  if (!batchPattern.test(id)) throw new InputError('找不到比赛 ' + id, 404);
  if (active.has(id) || findLive(id)) throw new InputError('比赛仍在进行，结束后才能删除', 409);
  try { await rm(join(RUNS, id), { recursive: true }); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!failures.has(id)) throw new InputError('找不到比赛 ' + id, 404);
  }
  failures.delete(id);
  return { id };
}

function failJob(job) {
  failures.set(job.id, job);
  if (failures.size > 30) failures.delete(failures.keys().next().value);
}

function dispatchTraining() {
  while (queue.length && occupiedWorkers + queue[0].jobs <= workerLimit) {
    const prepared = queue.shift(), job = active.get(prepared.id);
    occupiedWorkers += prepared.jobs;
    job.status = 'running';
    void runPrepared(prepared, done => { job.done = done; }).catch(error => {
      failJob({ ...job, status: 'failed', error: error.message });
    }).finally(() => {
      occupiedWorkers -= prepared.jobs;
      active.delete(prepared.id);
      dispatchTraining();
    });
  }
}

async function launch(body) {
  if (!Array.isArray(body.tanks)) throw new InputError('请选择 2–6 个坦克实例');
  const rounds = Number(body.rounds ?? 200), requestedWorkers = Number(body.jobs ?? 2);
  if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 1000) throw new InputError('每次训练支持 1–1000 局');
  if (!Number.isSafeInteger(requestedWorkers) || requestedWorkers < 1) throw new InputError('jobs 需要是正整数');
  if (queue.length >= queueLimit) throw new InputError('训练队列已满，请稍后再试', 429);
  const prepared = await prepareBatch({
    tank: body.tanks, rounds, seed: body.seed, jobs: Math.min(requestedWorkers, workerLimit),
  });
  // Other requests may have filled the queue while the strategies were being loaded.
  if (queue.length >= queueLimit) throw new InputError('训练队列已满，请稍后再试', 429);
  const { id, startedAt, roster, seed, jobs } = prepared;
  const job = { id, startedAt, count: rounds, seed, jobs, done: 0, status: 'queued', bots: roster.map(({ id, name }) => ({ id, name })) };
  active.set(id, job);
  queue.push(prepared);
  dispatchTraining();
  return job;
}

export async function api(request, response, parts, { publicServer = Boolean(publicOrigin) } = {}) {
  const [resource, id, action, ...rest] = parts;
  const method = request.method;
  try {
    const { origin, host } = request.headers;
    if (origin && origin !== publicOrigin && origin !== 'http://' + host && origin !== 'https://' + host) {
      throw new InputError('请从竞技场页面发起请求', 403);
    }
    if (request.headers['x-arena-key']) await requireCli(request);
    if (rest.length) throw new InputError('接口不存在', 404);
    if (resource === 'access' && !id && method === 'GET') return send(response, 200, { publicServer });
    if (resource === 'health' && !id && method === 'GET') return send(response, 200, { status: 'ok', engine: ENGINE });
    if (resource === 'rules' && !id && method === 'GET') return send(response, 200, describeRules());
    if (resource === 'rooms') return await roomsApi(request, response, parts, { readJson, send });
    if (resource === 'practice') throw new InputError('请用 CLI 提交策略后训练', 410);
    if (resource === 'tanks') {
      if (!id && method === 'GET') return send(response, 200, await listTanks());
      if (!id && method === 'POST') {
        const body = await readJson(request);
        const sign = await ownerSigner();
        const tank = await createTank(body.id, body.name, body.difficulty);
        return send(response, 201, { ...tank, ownerToken: sign('tanks', tank.id) });
      }
      if (id && !action && method === 'GET') return send(response, 200, publicTank(await readTank(id)));
      if (id && action === 'workshop') {
        await requireOwner(request, 'tanks', id);
        if (method === 'GET') {
          const tank = await readTank(id);
          const source = tank.strategy.runtime === 'quickjs' ? await readFile(tank.script, 'utf8') : null;
          return send(response, 200, { tank: publicTank(tank), source });
        }
        if (method === 'POST') {
          await readTank(id);
          const round = await validateStrategy(await readBody(request, STRATEGY_LIMIT), true);
          return send(response, 200, round);
        }
        if (method === 'PUT') {
          return send(response, 200, await publishBytes(id, await readBody(request, STRATEGY_LIMIT)));
        }
      }
      if (id && !action && method === 'PATCH') {
        if (request.headers['x-arena-key']) await requireTankAccess(request, id);
        else if (publicServer) await requireOwner(request, 'tanks', id);
        return send(response, 200, await renameTank(id, (await readJson(request)).name));
      }
      if (id && action === 'strategy' && method === 'PUT') {
        await requireTankAccess(request, id);
        return send(response, 200, await publishBytes(id, await readBody(request, STRATEGY_LIMIT)));
      }
      if (id && action === 'avatar' && method === 'PUT') {
        if (request.headers['x-arena-key']) await requireTankAccess(request, id);
        else if (publicServer) await requireOwner(request, 'tanks', id);
        return send(response, 200, await setAvatar(id, await readBody(request, AVATAR_LIMIT)));
      }
    }
    if ((resource === 'matches' || resource === 'training') && !action) {
      if (!id && method === 'GET') return send(response, 200, await matches());
      if (!id && method === 'POST') {
        const body = await readJson(request);
        const sign = (publicServer || request.headers['x-arena-key']) ? await ownerSigner() : null;
        const training = await launch(body);
        return send(response, 202, sign ? { ...training, ownerToken: sign('training', training.id) } : training);
      }
      if (id && method === 'GET') return send(response, 200, await match(id));
      if (id && method === 'DELETE') {
        if (publicServer) await requireOwner(request, 'training', id);
        return send(response, 200, await deleteMatch(id));
      }
    }
    if (resource === 'live') {
      if (publicServer && method === 'POST') throw new InputError('真人对战请从房间大厅创建或加入', 403);
      if (!id && method === 'POST') return send(response, 202, await launchLive(await readJson(request), failJob));
      if (id && !action && method === 'GET') {
        const job = await match(id);
        if (job.mode === 'human') return send(response, 200, job);
      }
      const room = findLive(id);
      if (room && action === 'events' && method === 'GET') return streamLive(room, response);
      if (room && action === 'input' && method === 'POST') {
        liveInput(room, await readJson(request));
        return send(response, 200, { started: room.started });
      }
    }
    throw new InputError('接口不存在', 404);
  } catch (error) {
    if (!error.status) console.error(error);
    send(response, error.status ?? 500, { error: error.status ? error.message : '竞技场服务出错' });
  }
}
