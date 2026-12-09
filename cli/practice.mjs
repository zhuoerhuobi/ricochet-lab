import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { DECISION_TICKS, ENGINE, MAX_PLAYERS, observe, packAction } from '../engine/game.mjs';
import { advanceRound, finishRound, prepareRound } from './simulation.mjs';
import { InputError, readTank } from './tanks.mjs';

async function drivePractice({ roster, seed, side }) {
  const sim = await prepareRound(roster, seed, 0, side);
  const game = sim.game;
  function publish() {
    const observation = observe(game)[side];
    if (game.outcome) {
      const { round, replay } = finishRound(sim);
      parentPort.postMessage({ observation, result: round, replay });
      parentPort.close();
    } else parentPort.postMessage({ observation });
  }
  parentPort.on('message', ({ input, repeat }) => {
    const until = game.tick + DECISION_TICKS * repeat;
    // Once this driver is eliminated, only registered bots can change the outcome.
    while (!game.outcome && (game.tick < until || !game.tanks[side].alive)) advanceRound(sim, input);
    publish();
  });
  publish();
}

const sessions = new Map();
const capacity = Number(process.env.PRACTICE_SESSIONS ?? Math.min(4, availableParallelism()));
const ttl = 10 * 60 * 1000;

function stop(session, error) {
  const worker = session.worker;
  session.worker = null;
  if (worker) void worker.terminate();
  if (error) {
    session.error = error.message;
    session.pending?.reject(error);
    session.pending = null;
  }
}

function dispose(session) {
  sessions.delete(session.id);
  stop(session, new InputError('训练会话已释放', 410));
}

if (isMainThread) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw Error('PRACTICE_SESSIONS 需要是正整数');
  setInterval(() => {
    for (const session of sessions.values()) if (Date.now() - session.touched >= ttl) dispose(session);
  }, 30_000).unref();
} else if (workerData?.practice) await drivePractice(workerData);

function state(session) {
  return {
    id: session.id, engine: ENGINE, seed: session.seed, side: session.side, roster: session.roster,
    tick: session.observation?.tick ?? 0, status: session.error ? 'failed' : session.result ? 'complete' : 'running',
    observation: session.observation, result: session.result ?? null, error: session.error,
  };
}

function awaitStep(session) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => stop(session, new InputError('训练策略计算超时', 503)), 30_000);
    session.pending = {
      resolve() { clearTimeout(timeout); resolve(); },
      reject(error) { clearTimeout(timeout); reject(error); },
    };
  });
}

async function createPractice(body) {
  const { opponents = ['practice-easy'], seed = randomInt(0x100000000), side = 0, name = '外部策略' } = body;
  if (!Array.isArray(opponents) || !opponents.length || opponents.length >= MAX_PLAYERS) throw new InputError('请选择 1–5 个已注册对手');
  if (!Number.isInteger(side) || side < 0 || side > opponents.length) throw new InputError('驾驶席超出阵容范围');
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new InputError('地图种子需要是 32 位无符号整数');
  if (typeof name !== 'string' || !name.trim() || [...name].length > 36) throw new InputError('驾驶员名称需要 1–36 个字符');
  const roster = await Promise.all(opponents.map(async id => {
    const tank = await readTank(id);
    return { id, name: tank.name, script: tank.script, ...tank.strategy };
  }));
  roster.splice(side, 0, { id: null, name: name.trim() });
  const used = [...sessions.values()].filter(session => session.worker).length;
  if (used >= capacity) throw new InputError('训练席位已满，请稍后再试', 429);
  const worker = new Worker(new URL(import.meta.url), { execArgv: [], workerData: { practice: true, roster, seed, side } });
  const session = {
    id: randomUUID(), token: randomBytes(24).toString('base64url'), side, seed, touched: Date.now(), worker,
    roster: roster.map(({ script, ...metadata }) => metadata), observation: null,
  };
  sessions.set(session.id, session);
  worker.on('message', ({ observation, result, replay }) => {
    session.observation = observation;
    if (result) {
      session.result = result;
      session.replay = replay;
      session.worker = null;
    }
    session.pending?.resolve();
    session.pending = null;
  });
  worker.on('error', error => stop(session, new InputError('训练策略出错 · ' + error.message, 500)));
  worker.on('exit', () => {
    if (session.worker) stop(session, new InputError('训练线程提前退出', 500));
  });
  try { await awaitStep(session); }
  catch (error) { dispose(session); throw error; }
  return { ...state(session), token: session.token };
}

export async function practiceApi(request, response, parts, { readJson, send }) {
  const [, id, action] = parts, method = request.method;
  if (parts.length > 3) throw new InputError('接口不存在', 404);
  if (!id && method === 'POST') return send(response, 201, await createPractice(await readJson(request)));
  const session = sessions.get(id);
  if (!session) throw new InputError('训练会话不存在或已过期', 404);
  if (request.headers.authorization !== 'Bearer ' + session.token) throw new InputError('需要训练会话凭证', 403);
  session.touched = Date.now();
  if (!action && method === 'GET') return send(response, 200, state(session));
  if (!action && method === 'DELETE') {
    dispose(session);
    return send(response, 200, { id });
  }
  if (action === 'replay' && method === 'GET') {
    if (!session.replay) throw new InputError('尚无终局回放', 409);
    return send(response, 200, session.replay);
  }
  if (action !== 'step' || method !== 'POST') throw new InputError('接口不存在', 404);
  const body = await readJson(request);
  const repeat = body.repeat ?? 1;
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 60) throw new InputError('repeat 需要为 1–60 个决策周期');
  if (!Number.isSafeInteger(body.tick) || !body.action || typeof body.action !== 'object' || Array.isArray(body.action)) {
    throw new InputError('请提供观测的 tick 和 action 对象');
  }
  if (!sessions.has(id) || !session.worker || session.pending || body.tick !== session.observation.tick) {
    throw new InputError('当前帧已变更、正在推进或训练已结束，请重新读取状态', 409);
  }
  const ready = awaitStep(session);
  session.worker.postMessage({ input: packAction(body.action), repeat });
  await ready;
  return send(response, 200, state(session));
}
