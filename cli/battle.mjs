import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ENGINE, HZ } from '../engine/game.mjs';
import { ROOT, RUNS, VIEWER_HOST } from './paths.mjs';
import { DEFAULT_TANK_IDS, InputError, selectTanks } from './tanks.mjs';

function integer(value, label, min, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new InputError(label + ' 的取值超出范围');
  return number;
}

export async function prepareBatch(options = {}) {
  const rounds = integer(options.rounds ?? 200, 'rounds', 1);
  const seed = integer(options.seed ?? randomInt(0x100000000), 'seed', 0, 0xffffffff);
  const jobs = Math.min(rounds, integer(options.jobs ?? Math.min(6, availableParallelism()), 'jobs', 1));
  if (options.tank && (options.a || options.b)) throw new InputError('--tank 和 --a/--b 需要分别使用');
  const roster = options.a || options.b ? await Promise.all([
    options.a ?? join(ROOT, 'bots/ember.mjs'), options.b ?? join(ROOT, 'bots/vector.mjs'),
  ].map(async file => ({
    script: resolve(file), file: basename(file), sha256: createHash('sha256').update(await readFile(file)).digest('hex'),
  }))) : await selectTanks(options.tank ?? DEFAULT_TANK_IDS);
  const startedAt = new Date().toISOString();
  const id = startedAt.replace(/[^0-9]/g, '').slice(0, 17) + '-' + randomUUID();
  return { id, startedAt, rounds, seed, jobs, roster };
}

export async function runBatch(options = {}) {
  return runPrepared(await prepareBatch(options));
}

export function makeReport({ id, startedAt, seed, jobs, mode }, bots, results, elapsedMs) {
  const wins = bots.map(() => 0);
  const totals = bots.map(() => ({ shots: 0, bounces: 0, selfHits: 0, kills: 0, distance: 0 }));
  const reasons = { direct: 0, ricochet: 0, self: 0, mutual: 0, timeout: 0 };
  let ticks = 0;
  for (const round of results) {
    if (round.winner !== null) wins[round.winner]++;
    reasons[round.reason]++; ticks += round.ticks;
    round.stats.forEach((stat, side) => {
      for (const key of Object.keys(totals[side])) totals[side][key] += stat[key];
    });
  }
  const count = results.length;
  return {
    id, engine: ENGINE, startedAt, seed, hz: HZ, count, jobs, mode, bots,
    summary: { wins, draws: count - wins.reduce((sum, n) => sum + n, 0), reasons, totals, ticks, elapsedMs,
      ticksPerSecond: Math.round(ticks * 1000 / elapsedMs) },
    rounds: results,
  };
}

export async function publishReport(directory, report) {
  const { id } = report, pointer = join(RUNS, '.latest-' + id);
  try {
    await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2));
    await rename(directory, join(RUNS, id));
    await writeFile(pointer, JSON.stringify({ id }));
    await rename(pointer, join(RUNS, 'latest.json'));
  } finally {
    await rm(pointer, { force: true });
  }
}

export async function runPrepared(prepared, progress = () => {}) {
  const { id, rounds, seed, jobs, roster } = prepared;
  const bots = roster.map(({ script, ...metadata }) => metadata);
  await mkdir(RUNS, { recursive: true });
  const directory = await mkdtemp(join(RUNS, '.building-'));
  const workers = [], timers = [];
  try {
    await mkdir(join(directory, 'replays'));
    const results = new Array(rounds);
    let done = 0;
    console.log('开始 ' + rounds + ' 局 · 种子 ' + seed + ' · ' + jobs + ' 个工作线程');
    const start = performance.now();
    const tasks = Array.from({ length: jobs }, (_, lane) => new Promise((complete, fail) => {
      const worker = new Worker(new URL('./duel-worker.mjs', import.meta.url), {
        workerData: { lane, jobs, rounds, seed, roster, directory },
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
        progress(done);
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
    const report = makeReport(prepared, bots, results, elapsedMs);
    const { wins } = report.summary;
    await publishReport(directory, report);
    console.log(bots.map((bot, index) => bot.name + ' ' + wins[index] + ' 胜').join(' · ') + ' · 平局 ' + report.summary.draws);
    console.log((elapsedMs / 1000).toFixed(2) + ' 秒 · ' + report.summary.ticksPerSecond + ' 模拟帧/秒');
    console.log('战报 ' + join(RUNS, id, 'report.json'));
    return report;
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await Promise.allSettled(workers.map(worker => worker.terminate()));
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: {
      a: { type: 'string' }, b: { type: 'string' }, rounds: { type: 'string' }, tank: { type: 'string', multiple: true },
      seed: { type: 'string' }, jobs: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) console.log('npm run battle -- --tank gpt-astra --tank gemini-carbon [--tank gpt-sol ...] --rounds 200 [--seed 42017] [--jobs 4]');
    else {
      const report = await runBatch(values);
      console.log('回放（默认服务） http://' + VIEWER_HOST + ':' + (process.env.PORT ?? 4173) + '/?run=' + report.id);
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
