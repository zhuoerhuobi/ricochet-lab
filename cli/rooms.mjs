import { requireTankAccess } from './cli-access.mjs';
import { requireOwner } from './ownership.mjs';
import { Worker } from 'node:worker_threads';
import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { ENGINE, MAX_PLAYERS, MIN_PLAYERS, packAction } from '../engine/game.mjs';
import { makeReport, publishReport } from './battle.mjs';
import { RUNS } from './paths.mjs';
import { InputError, readTank } from './tanks.mjs';

const rooms = new Map();
const workerLimit = Number(process.env.ROOM_WORKERS ?? Math.min(8, availableParallelism()));
if (!Number.isSafeInteger(workerLimit) || workerLimit < 1) throw new Error('ROOM_WORKERS 需要是正整数');
const passwordKey = randomBytes(32);
const newToken = () => randomBytes(24).toString('base64url');
const newSeed = () => randomInt(0x100000000);
const passwordHash = (id, value) => createHmac('sha256', passwordKey).update(id).update(value).digest();
const terminal = room => room.status === 'complete' || room.status === 'failed' || room.status === 'closed';

function title(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string' || !value.trim() || [...value.trim()].length > 36 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new InputError('名称需要 1–36 个可显示字符');
  }
  return value.trim();
}

function publicRoom(room) {
  return {
    id: room.id, name: room.name, createdAt: room.createdAt, locked: Boolean(room.password),
    capacity: room.capacity, status: room.status, engine: ENGINE, seed: room.seed,
    seats: room.seats.map(({ id, kind, name, tankId, avatar }, side) => ({ id, kind, name, tankId, avatar, side })),
    matchId: room.matchId, report: room.report, replay: room.replay, error: room.error,
  };
}

function createRoom(body) {
  const id = randomUUID(), name = title(body.name, '自由对战');
  const { capacity = MAX_PLAYERS, password = '', seed = newSeed() } = body;
  if (!Number.isInteger(capacity) || capacity < MIN_PLAYERS || capacity > MAX_PLAYERS) throw new InputError('房间支持 2–6 辆坦克');
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new InputError('地图种子需要是 32 位无符号整数');
  if (typeof password !== 'string' || Buffer.byteLength(password) > 256) throw new InputError('房间密码最长为 256 字节');
  const room = {
    id, name, capacity, seed, createdAt: new Date().toISOString(), status: 'waiting',
    hostToken: newToken(), spectatorToken: newToken(), password: password ? passwordHash(id, password) : null,
    seats: [], streams: new Map(), matchId: null, report: null, replay: null, frame: null,
    map: null, worker: null, error: null, touched: Date.now(),
  };
  rooms.set(id, room);
  return { room: publicRoom(room), hostToken: room.hostToken };
}

function requireHost(room, token) {
  if (room.hostToken !== token) throw new InputError('需要房主凭证', 403);
}

function requireWaiting(room) {
  if (room.status !== 'waiting') throw new InputError('房间当前不在等待入场', 409);
}

function allowedToWatch(room, token) {
  return !room.password || token === room.hostToken || token === room.spectatorToken ||
    room.seats.some(seat => seat.token && seat.token === token);
}

function requireDriver(room, token) {
  const side = room.seats.findIndex(seat => seat.token && seat.token === token);
  if (side < 0) throw new InputError('需要驾驶席凭证', 403);
  return side;
}

function emit(room, type, data) {
  if (!room.streams.size) return;
  const message = 'event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const response of room.streams.keys()) {
    if (response.destroyed || (type === 'frame' && response.writableNeedDrain)) continue;
    response.write(message);
  }
}

function changed(room) {
  room.touched = Date.now();
  emit(room, 'room', publicRoom(room));
}

async function joinRoom(room, token, body, request) {
  const { kind = 'human', tankId = null, password = '' } = body;
  if (!['human', 'bot', 'spectator'].includes(kind)) throw new InputError('席位类型无效');
  const entrant = kind === 'bot' && token !== room.hostToken;
  if (entrant) {
    if (request.headers['x-arena-key']) await requireTankAccess(request, tankId);
    else await requireOwner(request, 'tanks', tankId);
  }
  if (!allowedToWatch(room, token) && (typeof password !== 'string' ||
    !timingSafeEqual(room.password, passwordHash(room.id, password)))) throw new InputError('房间密码不正确', 403);
  if (kind === 'spectator') return { room: publicRoom(room), seatId: null, seatToken: room.spectatorToken };
  requireWaiting(room);
  if (kind === 'bot' && !tankId) throw new InputError('请选择陪练坦克');
  const tank = tankId == null ? null : await readTank(tankId);
  const seat = {
    id: randomUUID(), token: kind === 'bot' && !entrant ? null : newToken(), sequence: -1,
    name: title(body.name, tank?.name ?? '匿名车手'),
    kind, tankId, avatar: tank?.avatar ?? null,
    strategy: kind === 'bot' ? { ...tank.strategy, script: tank.script } : null,
  };
  requireWaiting(room); // A host may have started while the tank profile was loading.
  if (!rooms.has(room.id)) throw new InputError('房间已关闭', 404);
  if (room.seats.length >= room.capacity) throw new InputError('房间已满', 409);
  room.seats.push(seat);
  changed(room);
  return { room: publicRoom(room), seatId: seat.id, seatToken: seat.token };
}

function leaveRoom(room, token, body) {
  requireWaiting(room);
  let side;
  if (token === room.hostToken) {
    side = room.seats.findIndex(seat => seat.id === body.seatId);
    if (side < 0) throw new InputError('找不到该席位', 404);
  } else side = requireDriver(room, token);
  const [removed] = room.seats.splice(side, 1);
  changed(room);
  if (room.password && removed.token) {
    for (const [response, streamToken] of room.streams) {
      if (streamToken === removed.token) response.end();
    }
  }
}

function stream(room, response, token) {
  if (!allowedToWatch(room, token)) throw new InputError('请先输入房间密码入场', 403);
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no',
  });
  response.flushHeaders();
  room.streams.set(response, token);
  response.once('close', () => room.streams.delete(response));
  const write = (type, data) => response.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n');
  write('room', publicRoom(room));
  if (room.frame) write('frame', room.frame);
  if (room.status === 'complete') write('done', { room: publicRoom(room), replay: room.replay, report: room.report });
  if (room.status === 'failed') write('failed', { error: room.error });
}

function closeRoom(room) {
  room.status = 'closed';
  changed(room);
  for (const response of room.streams.keys()) response.end();
  rooms.delete(room.id);
}

// Idle lobbies expire. Live games finish independently of any clients; reports stay on disk.
setInterval(() => {
  for (const room of rooms.values()) {
    if (!room.streams.size && (room.status === 'waiting' || terminal(room)) && Date.now() - room.touched > 3600000) {
      closeRoom(room);
    } else {
      for (const response of room.streams.keys()) {
        if (!response.destroyed && !response.writableNeedDrain) response.write(': ping\n\n');
      }
    }
  }
}, 15000).unref();

async function saveRound(room, startedAt, result, elapsedMs) {
  const bots = room.seats.map(({ id, name, tankId, avatar, kind, strategy }) => ({
    id: tankId ?? id, name, avatar, control: kind,
    ...(strategy ? { file: strategy.file, sha256: strategy.sha256 } : {}),
  }));
  const report = makeReport({ id: room.matchId, startedAt, engine: ENGINE, seed: room.seed, jobs: 1, mode: 'room' }, bots, [result.round], elapsedMs);
  report.room = { id: room.id, name: room.name };
  await mkdir(RUNS, { recursive: true });
  const draft = await mkdtemp(join(RUNS, '.building-'));
  try {
    await mkdir(join(draft, 'replays'));
    await writeFile(join(draft, 'replays', '1.json'), JSON.stringify(result.replay));
    await publishReport(draft, report);
  } finally { await rm(draft, { recursive: true, force: true }); }
}

async function startRoom(room) {
  requireWaiting(room);
  if (room.seats.length < MIN_PLAYERS) throw new InputError('至少需要两辆坦克才能开赛', 409);
  const seats = [...room.seats];
  const versions = await Promise.all(seats.map(seat => seat.kind === 'bot' ? readTank(seat.tankId) : null));
  requireWaiting(room);
  if (!rooms.has(room.id) || seats.length !== room.seats.length || seats.some((seat, i) => seat !== room.seats[i])) {
    throw new InputError('席位已变化，请重新开赛', 409);
  }
  versions.forEach((tank, side) => { if (tank) seats[side].strategy = { ...tank.strategy, script: tank.script }; });
  let inUse = 0;
  for (const other of rooms.values()) if (other.worker) inUse++;
  if (inUse >= workerLimit) throw new InputError('对战服务器已满，请稍后开赛', 429);
  const startedAt = new Date().toISOString();
  const roster = room.seats.map(seat => ({ name: seat.name, ...seat.strategy }));
  const drivers = room.seats.flatMap((seat, side) => seat.kind === 'bot' ? [] : [side]);
  const worker = new Worker(new URL('./room-worker.mjs', import.meta.url), { workerData: { roster, drivers, seed: room.seed } });
  room.worker = worker;
  room.matchId = startedAt.replace(/[^0-9]/g, '').slice(0, 17) + '-' + randomUUID();
  room.status = 'starting';
  changed(room);
  const watchdog = setTimeout(() => fail(new Error('比赛线程响应超时')), 30000);
  function fail(error) {
    if (room.worker !== worker) return;
    clearTimeout(watchdog);
    room.worker = null;
    void worker.terminate();
    room.status = 'failed';
    room.error = error.message;
    changed(room);
    emit(room, 'failed', { error: room.error });
  }
  let saving = false;
  worker.on('message', async message => {
    if (room.worker !== worker) return;
    if (message.type === 'ready' || message.type === 'frame') {
      watchdog.refresh();
      room.frame = message.frame;
      if (message.type === 'ready') {
        room.map = message.map;
        room.status = 'running';
        changed(room);
      }
      emit(room, 'frame', room.frame);
    } else if (message.type === 'round' && !saving) {
      saving = true;
      clearTimeout(watchdog);
      try {
        await saveRound(room, startedAt, message.result, message.elapsedMs);
        room.worker = null;
        room.status = 'complete';
        room.replay = '/?run=' + room.matchId;
        room.report = '/runs/' + room.matchId + '/report.json';
        changed(room);
        emit(room, 'done', { room: publicRoom(room), replay: room.replay, report: room.report });
      } catch (error) { fail(error); }
    }
  });
  worker.on('error', fail);
  worker.on('exit', code => { if (!saving) fail(new Error('比赛线程提前退出 · ' + code)); });
}

export async function roomsApi(request, response, parts, { send, readJson }) {
  const [, id, action] = parts, { method } = request;
  if (parts.length > 3) throw new InputError('接口不存在', 404);
  if (!id && method === 'GET') return send(response, 200, [...rooms.values()].reverse().map(publicRoom));
  if (!id && method === 'POST') return send(response, 201, createRoom(await readJson(request)));
  const room = rooms.get(id);
  if (!room) throw new InputError('房间不存在或已关闭', 404);
  const token = request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
  if (!action && method === 'GET') return send(response, 200, publicRoom(room));
  if (action === 'events' && method === 'GET') {
    const streamToken = token ?? new URL(request.url, 'http://localhost').searchParams.get('token');
    return stream(room, response, streamToken);
  }
  if (method !== 'POST') throw new InputError('接口不存在', 404);
  const body = request.headers['transfer-encoding'] || Number(request.headers['content-length']) ? await readJson(request) : {};
  // Reading a request can yield while another request closes this room.
  if (!rooms.has(id)) throw new InputError('房间已关闭', 404);
  if (action === 'join') return send(response, 201, await joinRoom(room, token, body, request));
  if (action === 'input') {
    const side = requireDriver(room, token);
    if (room.seats[side].kind !== 'human') throw new InputError('策略席由服务器驾驶', 403);
    if (room.status !== 'running' || room.frame.outcome) throw new InputError('比赛未在进行中', 409);
    if (!Number.isSafeInteger(body.sequence) || body.sequence < 0) throw new InputError('sequence 需要是非负安全整数');
    const seat = room.seats[side], accepted = body.sequence > seat.sequence;
    if (accepted) {
      seat.sequence = body.sequence;
      room.worker.postMessage({ side, action: packAction(body) });
    }
    return send(response, 200, { accepted, sequence: seat.sequence, tick: room.frame.tick });
  }
  if (action === 'leave') leaveRoom(room, token, body);
  else {
    requireHost(room, token);
    if (action === 'start') await startRoom(room);
    else if (action === 'close') {
      if (room.status !== 'waiting' && !terminal(room)) throw new InputError('请等待本局结束', 409);
      closeRoom(room);
    } else if (action === 'rematch') {
      if (!terminal(room)) throw new InputError('请等待本局结束', 409);
      Object.assign(room, { seed: newSeed(), status: 'waiting', frame: null, map: null, matchId: null, report: null, replay: null, error: null });
      room.seats.forEach(seat => { seat.sequence = -1; });
      changed(room);
    } else throw new InputError('接口不存在', 404);
  }
  return send(response, 200, publicRoom(room));
}
