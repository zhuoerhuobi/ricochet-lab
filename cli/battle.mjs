import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ENGINE, HZ } from '../engine/game.mjs';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const RUNS = join(ROOT, 'runs');
export const VIEWER_HOST = 'ricochet.localhost';

function integer(value, label, min, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error(label + ' 的取值超出范围');
  return number;
}

export async function runBatch(options = {}) {
  const rounds = integer(options.rounds ?? 200, 'rounds', 1);
  const seed = integer(options.seed ?? 42017, 'seed', 0, 0xffffffff);
  const jobs = Math.min(rounds, integer(options.jobs ?? Math.min(6, availableParallelism()), 'jobs', 1));
  const scripts = [options.a ?? join(ROOT, 'bots/ember.mjs'), options.b ?? join(ROOT, 'bots/vector.mjs')].map(f => resolve(f));
  const bots = await Promise.all(scripts.map(async file => ({
    file: basename(file), sha256: createHash('sha256').update(await readFile(file)).digest('hex'),
  })));
  await mkdir(RUNS, { recursive: true });
  const directory = await mkdtemp(join(RUNS, '.building-'));
  const workers = [], timers = [];
  const startedAt = new Date();
  const id = startedAt.toISOString().replace(/[^0-9]/g, '').slice(0, 17) + '-' + directory.slice(-6);
  const pointer = join(RUNS, '.latest-' + id);
  try {
    await mkdir(join(directory, 'replays'));
    const results = new Array(rounds);
    let done = 0;
    console.log('开始 ' + rounds + ' 局 · 种子 ' + seed + ' · ' + jobs + ' 个工作线程');
    const start = performance.now();
    const tasks = Array.from({ length: jobs }, (_, lane) => new Promise((complete, fail) => {
      const worker = new Worker(new URL('./duel-worker.mjs', import.meta.url), {
        workerData: { lane, jobs, rounds, seed, scripts, directory },
      });
      workers.push(worker);
      let expected = lane;
      const timer = setTimeout(() => fail(new Error('第 ' + (expected + 1) + ' 局超过 30 秒实际计算时间，请检查脚本')), 30_000);
      timers.push(timer);
      worker.on('message', ({ round, names }) => {
        results[round.id - 1] = round;
        bots.forEach((bot, side) => { bot.name = names[side]; });
        expected += jobs; done++;
        timer.refresh();
        if (done % 50 === 0 || done === rounds) console.log('已结算 ' + done + '/' + rounds);
      });
      worker.once('error', fail);
      worker.once('exit', code => {
        clearTimeout(timer);
        if (code === 0 && expected >= rounds) complete();
        else fail(new Error('对局线程提前退出 · ' + code));
      });
    }));
    await Promise.all(tasks);
    const elapsedMs = Math.max(1, Math.round(performance.now() - start));
    const wins = [0, 0], totals = bots.map(() => ({ shots: 0, bounces: 0, selfHits: 0, distance: 0 }));
    const reasons = { direct: 0, ricochet: 0, self: 0, mutual: 0, timeout: 0 };
    let ticks = 0;
    for (const round of results) {
      if (round.winner !== null) wins[round.winner]++;
      reasons[round.reason]++; ticks += round.ticks;
      round.stats.forEach((stat, side) => {
        for (const key of Object.keys(totals[side])) totals[side][key] += stat[key];
      });
    }
    const report = {
      id, engine: ENGINE, startedAt: startedAt.toISOString(), seed, hz: HZ, count: rounds, jobs, bots,
      summary: { wins, draws: rounds - wins[0] - wins[1], reasons, totals, ticks, elapsedMs, ticksPerSecond: Math.round(ticks * 1000 / elapsedMs) },
      rounds: results,
    };
    await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2));
    await rename(directory, join(RUNS, id));
    await writeFile(pointer, JSON.stringify({ id }));
    await rename(pointer, join(RUNS, 'latest.json'));
    console.log(bots[0].name + ' ' + wins[0] + ' 胜 · ' + bots[1].name + ' ' + wins[1] + ' 胜 · 平局 ' + report.summary.draws);
    console.log((elapsedMs / 1000).toFixed(2) + ' 秒 · ' + report.summary.ticksPerSecond + ' 模拟帧/秒');
    console.log('战报 ' + join(RUNS, id, 'report.json'));
    return report;
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await Promise.allSettled(workers.map(worker => worker.terminate()));
    await rm(directory, { recursive: true, force: true });
    await rm(pointer, { force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: {
      a: { type: 'string' }, b: { type: 'string' }, rounds: { type: 'string' },
      seed: { type: 'string' }, jobs: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) console.log('npm run battle -- --a ./bots/ember.mjs --b ./bots/vector.mjs --rounds 200 --seed 42017 [--jobs 4]');
    else {
      const report = await runBatch(values);
      console.log('回放（默认服务） http://' + VIEWER_HOST + ':' + (process.env.PORT ?? 4173) + '/?run=' + report.id);
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
