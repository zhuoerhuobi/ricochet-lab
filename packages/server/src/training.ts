import type { Worker } from 'node:worker_threads';
import type { LaunchTraining, MatchReportV2 } from '@ricochet/shared';
import type { Catalog } from './catalog.js';
import { ApiError } from './errors.js';
import { Matches, type Participant, type RoundResult, type Work } from './matches.js';
import { modeOptions, newSeed } from './modes.js';
import { spawnRunner, type RoundMessage } from './workers/runner.js';

export function botParticipant(catalog: Catalog, id: string): Participant {
  const tank = catalog.tank(id);
  return { entrant: catalog.bot(id), tankId: id, pilotId: tank.pilotId, sha256: tank.strategySha256 };
}
interface Job { work: Work; lanes: number }
interface Active { workers: Worker[]; lanes: number; finished: Promise<void> }

export class Training {
  private queue: Job[] = [];
  private active = new Set<Active>();
  private stopped = false;
  constructor(private matches: Matches, private catalog: Catalog, private limit: number) {}
  launch(body: LaunchTraining, creator: string | null) {
    if (this.stopped) throw new ApiError(503, 'STOPPING', 'Server is stopping');
    if (this.queue.length >= 32) throw new ApiError(429, 'QUEUE_FULL', 'Training queue is full');
    const participants = body.tanks.map(id => botParticipant(this.catalog, id));
    const work = this.matches.create({ ...modeOptions(body.modeId, body.modeConfig), seed: body.seed ?? newSeed(),
      rounds: body.rounds, kind: 'training', creator, participants });
    this.queue.push({ work, lanes: Math.min(body.jobs ?? 1, body.rounds, this.limit) });
    this.dispatch();
    return this.matches.get(work.id);
  }
  private dispatch() {
    let available = this.limit - [...this.active].reduce((n, a) => n + a.lanes, 0);
    while (!this.stopped && this.queue.length && this.queue[0]!.lanes <= available) {
      const job = this.queue.shift()!;
      const active: Active = { lanes: job.lanes, workers: [], finished: Promise.resolve() };
      this.active.add(active);
      available -= job.lanes;
      active.finished = this.run(job, active);
    }
  }
  private async run({ work, lanes }: Job, active: Active) {
    const rounds: RoundResult[] = new Array(work.count);
    let bots: MatchReportV2['bots'] | undefined;
    try {
      this.matches.running(work);
      await Promise.all(Array.from({ length: lanes }, (_, lane) => new Promise<void>((resolve, reject) => {
        const worker = spawnRunner('training', { work, lane, lanes });
        active.workers.push(worker);
        let next = lane;
        const timeout = setTimeout(() => reject(new Error('Training round timed out')), 30_000 * (1 + work.entrants.length));
        worker.on('message', ({ round, bots: roster }: RoundMessage) => {
          try {
            if (round.roundIndex !== next || next >= work.count) throw new Error('Unexpected training round index');
            rounds[next] = round;
            next += lanes;
            bots ??= roster;
            this.matches.record(work.id, round);
            timeout.refresh();
          } catch (error) { reject(error); }
        });
        worker.once('error', reject);
        worker.once('exit', code => {
          clearTimeout(timeout);
          if (code || next < work.count) reject(new Error('Training worker exited before completing the match'));
          else resolve();
        });
      })));
      if (!bots || this.stopped) throw new Error('Server stopped before match completion');
      this.matches.complete(work, rounds, bots);
    } catch (error) {
      await Promise.allSettled(active.workers.map(w => w.terminate()));
      this.matches.fail(work.id, this.stopped ? 'Server stopped before match completion' : String(error instanceof Error ? error.message : error));
    } finally {
      this.active.delete(active);
      this.dispatch();
    }
  }
  async shutdown() {
    this.stopped = true;
    for (const { work } of this.queue.splice(0)) this.matches.fail(work.id, 'Server stopped before match completion');
    await Promise.all([...this.active].map(async a => {
      await Promise.allSettled(a.workers.map(w => w.terminate()));
      await a.finished;
    }));
  }
}
