import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { ENGINE_VERSION, RoundMetadataSchema, type MatchReportV2, type ReplayRoundV2, type TankStats } from '@ricochet/shared';
import { checkSize } from './source.js';
import type { BatchMatchOptions, BatchMatchResult, RoundOptions } from './types.js';

export interface BatchLane extends RoundOptions { lane: number; lanes: number; rounds: number }

export async function runBatchMatch({ id, startedAt, entrants, rounds: count, seed, modeId, modeConfig,
  jobs = 6, onProgress }: BatchMatchOptions): Promise<BatchMatchResult> {
  if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('Expected a positive round count');
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new RangeError('Expected a positive worker count');
  for (const entry of entrants) if (entry.kind === 'bot' && entry.runtime === 'quickjs') checkSize(entry.source);
  const lanes = Math.min(jobs, count, availableParallelism(), 6), workers: Worker[] = [];
  const rounds = new Array<ReplayRoundV2>(count);
  const timers: ReturnType<typeof setTimeout>[] = [];
  let done = 0;
  try {
    await Promise.all(Array.from({ length: lanes }, (_, lane) => new Promise<void>((resolve, reject) => {
      const workerData: BatchLane = { entrants, rounds: count, seed, modeId, modeConfig, lane, lanes };
      const worker = new Worker(new URL('./workers/batch-worker.js', import.meta.url), {
        workerData, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 },
      });
      workers.push(worker);
      let expected = lane;
      // Allow a full minute of play, including every seat using its QuickJS decision budget.
      const timer = setTimeout(() => reject(new Error('Round ' + expected + ' timed out')), 30_000 * (entrants.length + 1));
      timers.push(timer);
      worker.on('message', (round: ReplayRoundV2) => {
        try {
          if (round.roundIndex !== expected) throw new Error('Unexpected batch round index');
          rounds[expected] = round;
          expected += lanes;
          timer.refresh();
          done++;
          onProgress?.(done, count);
        } catch (error) { reject(error); }
      });
      worker.once('error', reject);
      worker.once('exit', code => {
        clearTimeout(timer);
        if (code !== 0 || expected < count) reject(new Error('Batch worker exited before completing round ' + expected + ' (' + code + ')'));
        else resolve();
      });
    })));
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await Promise.allSettled(workers.map(worker => worker.terminate()));
  }
  const first = rounds[0]!, wins = entrants.map(() => 0);
  const totals: TankStats[] = entrants.map(() => ({ shots: 0, bounces: 0, kills: 0, selfHits: 0, upgrades: 0, distance: 0 }));
  let draws = 0;
  for (const round of rounds) {
    const winner = round.outcome.winner;
    if (winner === null) draws++;
    else wins[winner] = wins[winner]! + 1;
    round.stats.forEach((stat, i) => {
      const total = totals[i]!;
      for (const key of Object.keys(total) as (keyof TankStats)[]) total[key] += stat[key];
    });
  }
  const report: MatchReportV2 = { version: ENGINE_VERSION, id, startedAt, modeId: first.modeId, modeConfig: first.modeConfig,
    seed, bots: first.bots, count, rounds: rounds.map(round => RoundMetadataSchema.parse(round)), summary: { wins, draws, totals } };
  return { report, rounds };
}
