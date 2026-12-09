import { Worker } from 'node:worker_threads';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { packAction } from '../engine/game.mjs';
import { makeReport, prepareBatch, publishReport } from './battle.mjs';
import { RUNS } from './paths.mjs';
import { InputError } from './tanks.mjs';

const rooms = new Map();
export const liveJobs = () => [...rooms.values()].map(room => room.job);
export const findLive = id => rooms.get(id);

function publishEvent(response, event, data) {
  response.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
}

export async function launchLive(body, failJob) {
  if (!Array.isArray(body.tanks) || !body.tanks.includes(body.human)) {
    throw new InputError('请从参赛坦克中选择一辆由你驾驶');
  }
  const prepared = await prepareBatch({ tank: body.tanks, rounds: 1, seed: body.seed, jobs: 1 });
  const { id, seed, engine, startedAt, roster } = prepared, human = body.tanks.indexOf(body.human);
  const bots = roster.map(({ script, ...metadata }, side) => side === human
    ? { id: metadata.id, name: metadata.name, avatar: metadata.avatar, control: 'human' }
    : metadata);
  const job = { id, seed, startedAt, mode: 'human', engine, human, bots,
    count: 1, done: 0, status: 'running', play: '/play.html?match=' + id };
  const worker = new Worker(new URL('./live-worker.mjs', import.meta.url), { workerData: { seed, roster, human, engine } });
  const room = { job, worker, streams: new Set(), frame: null, started: false, inputSequence: -1 };
  rooms.set(id, room);
  let ending = false;
  let timer = setTimeout(() => finish('failed', { error: '策略加载超时' }), 30_000);
  function finish(event, data) {
    clearTimeout(timer);
    rooms.delete(id);
    worker.terminate();
    if (event === 'failed') failJob({ ...job, status: 'failed', ...data });
    for (const response of room.streams) {
      if (response.destroyed) continue;
      publishEvent(response, event, data);
      response.end();
    }
    room.streams.clear();
  }

  worker.on('message', async message => {
    if (message.type === 'frame') {
      const first = room.frame === null;
      room.frame = message.frame;
      if (first) {
        clearTimeout(timer);
        timer = setTimeout(() => finish('failed', { error: '等待开赛超时' }), 5 * 60_000);
      }
      if (room.started) timer.refresh();
      for (const response of room.streams) {
        if (!response.destroyed && !response.writableNeedDrain) publishEvent(response, 'frame', room.frame);
      }
      return;
    }
    if (message.type !== 'round') return;
    ending = true;
    clearTimeout(timer);
    const { round, replay } = message.result;
    let directory;
    try {
      await mkdir(RUNS, { recursive: true });
      directory = await mkdtemp(join(RUNS, '.building-'));
      await mkdir(join(directory, 'replays'));
      await writeFile(join(directory, 'replays', '1.json'), JSON.stringify(replay));
      const report = makeReport({ ...prepared, mode: 'human' }, bots, [round], Math.max(1, message.elapsedMs));
      await publishReport(directory, report);
      finish('done', { replay: '/?run=' + id });
    } catch (error) {
      finish('failed', { error: '保存回放失败 · ' + error.message });
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  });
  worker.once('error', error => { if (rooms.has(id) && !ending) finish('failed', { error: error.message }); });
  worker.once('exit', code => {
    if (rooms.has(id) && !ending) finish('failed', { error: '比赛线程提前退出 · ' + code });
  });
  room.start = () => {
    if (room.started) return;
    if (!room.frame) throw new InputError('策略仍在载入', 409);
    room.started = true;
    clearTimeout(timer);
    timer = setTimeout(() => finish('failed', { error: '策略计算超时' }), 30_000);
    worker.postMessage({ start: true });
  };
  return job;
}

export function streamLive(room, response) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no',
  });
  response.flushHeaders();
  room.streams.add(response);
  if (room.frame) publishEvent(response, 'frame', room.frame);
  response.once('close', () => {
    room.streams.delete(response);
    if (!room.streams.size && rooms.has(room.job.id)) room.worker.postMessage({ reset: true });
  });
}

export function liveInput(room, body) {
  if (body.start === true) room.start();
  if (room.started && Number.isSafeInteger(body.sequence) && body.sequence > room.inputSequence) {
    room.inputSequence = body.sequence;
    room.worker.postMessage({ action: packAction(body) });
  }
}
