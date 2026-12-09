import { readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { prepareBatch, runPrepared } from './battle.mjs';
import { findLive, launchLive, liveInput, liveJobs, streamLive } from './live.mjs';
import { RUNS } from './paths.mjs';
import { AVATAR_LIMIT, InputError, createTank, listTanks, publicTank, readTank, renameTank, setAvatar } from './tanks.mjs';

const active = new Map();
const failures = new Map();
const batchPattern = /^\d{17}-[a-zA-Z0-9-]{6,36}$/;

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

async function launch(body) {
  if (!Array.isArray(body.tanks)) throw new InputError('请选择 2–6 个坦克实例');
  const prepared = await prepareBatch({ tank: body.tanks, rounds: body.rounds, seed: body.seed, jobs: body.jobs });
  const { id, startedAt, rounds: count, roster, seed } = prepared;
  const job = { id, startedAt, count, seed, done: 0, status: 'running', bots: roster.map(({ id, name }) => ({ id, name })) };
  active.set(id, job);
  void runPrepared(prepared, done => { job.done = done; }).catch(error => {
    failJob({ ...job, status: 'failed', error: error.message });
  }).finally(() => active.delete(id));
  return job;
}

export async function api(request, response, parts) {
  const [resource, id, action, ...rest] = parts;
  const method = request.method;
  try {
    if (request.headers.origin && request.headers.origin !== 'http://' + request.headers.host) {
      throw new InputError('请从竞技场本地页面发起请求', 403);
    }
    if (rest.length) throw new InputError('接口不存在', 404);
    if (resource === 'tanks') {
      if (!id && method === 'GET') return send(response, 200, await listTanks());
      if (!id && method === 'POST') {
        const body = await readJson(request);
        return send(response, 201, await createTank(body.id, body.name, body.difficulty));
      }
      if (id && !action && method === 'GET') return send(response, 200, publicTank(await readTank(id)));
      if (id && !action && method === 'PATCH') return send(response, 200, await renameTank(id, (await readJson(request)).name));
      if (id && action === 'avatar' && method === 'PUT') return send(response, 200, await setAvatar(id, await readBody(request, AVATAR_LIMIT)));
    }
    if (resource === 'matches' && !action) {
      if (!id && method === 'GET') return send(response, 200, await matches());
      if (!id && method === 'POST') return send(response, 202, await launch(await readJson(request)));
      if (id && method === 'GET') return send(response, 200, await match(id));
      if (id && method === 'DELETE') return send(response, 200, await deleteMatch(id));
    }
    if (resource === 'live') {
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
