import { expect, it } from 'vitest';
import { centerOf, fingerprint, IDLE, packAction, Replay } from '@ricochet/engine';
import { LiveFrameDto, MatchReportV2Schema, ReplayRoundV2Schema, TrialResultDto } from '@ricochet/shared';
import {
  advanceRound, extractLiveFrame, finishRound, prepareRound, runBatchMatch, runRound, sha256Hex,
  validateStrategyInWorker, validateStrategySource, type RuntimeEntrant,
} from '@ricochet/runtime';

const source = 'export default (obs, m, random) => ({move: random() * 2 - 1, fire: obs.tick % 16 === 0})';
const draft: RuntimeEntrant = { id: 'draft', name: 'Draft', kind: 'bot', runtime: 'quickjs', source };
const easy: RuntimeEntrant = { id: 'practice-easy', name: 'Easy', kind: 'bot', runtime: 'module', modulePath: 'bots/easy.mjs' };
const human: RuntimeEntrant = { id: 'driver', name: 'Driver', kind: 'human' };

it('plays a full Workshop trial against practice-easy, and validates without a round when trial is off', async () => {
  const trial = await validateStrategySource(source, { trial: true, seed: 51 });
  if (!trial.ok) throw Error(trial.error);
  expect(TrialResultDto.parse(trial)).toEqual({ sha256: sha256Hex(source), round: trial.round });
  expect(trial.round.bots[1]!.id).toBe('practice-easy');
  expect(trial.round.bots[0]!.strategySha256).toBe(trial.sha256);
  expect(trial.round.seed).toBe(51);
  expect(fingerprint(new Replay(trial.round).seek(trial.round.ticks))).toBe(trial.round.digest);
  expect(await validateStrategyInWorker(source)).toEqual({ ok: true, sha256: trial.sha256 });
});

it.each([
  ['export default )', /unexpected|syntax/i],
  ['export default () => { while (true) {} }', /timed out/i],
  ['export default () => { new ArrayBuffer(64 * 1024 * 1024); return {} }', /out of memory|allocation/i],
  ['export default async () => ({})', /async|synchronous/i],
] as const)('contains a rejected upload in its worker: %s', async (code, message) => {
  const result = await validateStrategyInWorker(code);
  expect(result).toMatchObject({ ok: false, error: expect.stringMatching(message) });
});

it('terminates on the independent wall clock and can immediately validate another upload', async () => {
  expect(await validateStrategyInWorker(source, { timeoutMs: 1 })).toMatchObject({ ok: false, error: expect.stringMatching(/timed out/) });
  expect((await validateStrategyInWorker('export default () => ({})')).ok).toBe(true);
});

it('holds human inputs between updates, polls bots on decision ticks and snapshots live frames', async () => {
  const options = { entrants: [human, draft, easy], seed: 77 };
  const sim = await prepareRound(options);
  const driving = { move: 1, turn: 0.5, fire: true };
  try {
    expect(() => finishRound(sim)).toThrow(/incomplete/);
    advanceRound(sim, [driving]);
    const frame = extractLiveFrame(sim.game, sim.game.events);
    expect(LiveFrameDto.parse(frame)).toEqual(frame);
    const t = sim.game.tanks[0]!;
    expect(frame.tanks[0]).toEqual({
      id: 0, team: t.team, x: t.x, y: t.y, vx: t.vx, vy: t.vy, headingDelta: t.headingDelta, heading: t.heading,
      alive: t.alive, cooldown: t.cooldown, level: t.level, maxShots: t.maxShots, shotsPerFire: t.shotsPerFire,
      distance: t.stats.distance, effects: [],
    });
    expect(t.stats.distance).toBeGreaterThan(0);
    expect(frame.bullets[0]).toEqual(sim.game.bullets[0]);
    expect(frame.bullets[0]).toMatchObject({ owner: 0, age: 1, bounces: 0, armed: false });
    expect(frame.events.some(e => e.type === 'fire')).toBe(true);
    const wire = JSON.stringify(frame);
    advanceRound(sim);
    expect(sim.inputs).toHaveLength(1);
    expect(sim.actions[0]).toBe(packAction(driving));
    advanceRound(sim, [IDLE]);
    expect(sim.inputs.map(r => r[0])).toEqual([0, 2]);
    expect(sim.inputs[1]!.slice(2)).toEqual(sim.inputs[0]!.slice(2));
    expect(JSON.stringify(frame)).toBe(wire);
    while (!sim.game.outcome) advanceRound(sim);
    const round = finishRound(sim);
    expect(sim.disposed).toBe(true);
    expect(round.bots.map(b => b.kind)).toEqual(['human', 'bot', 'bot']);
    expect(round.bots[0]!.strategySha256).toBeNull();
    expect(round.bots[1]!.strategySha256).toBe(sha256Hex(source));
    expect(new Replay(round).seek(round.ticks).outcome).toEqual(round.outcome);
    expect(await runRound(options, tick => tick === 0 ? [driving] : tick === 2 ? [IDLE] : [])).toEqual(round);
  } finally { sim.dispose(); }
});

it('releases seats on a failed decision or a cancelled room', async () => {
  const sim = await prepareRound({ entrants: [easy, { ...draft, source: 'export default () => { throw Error("no drive") }' }], seed: 0 });
  expect(() => advanceRound(sim)).toThrow(/Draft at tick 0.*no drive/);
  expect(sim.disposed).toBe(true);
  const cancelled = await prepareRound({ entrants: [human, easy], seed: 0 });
  cancelled.dispose();
  expect(() => advanceRound(cancelled)).toThrow(/disposed/);
});

it('reproduces a parallel four-round batch, ordered by index with rotating spawns and complete totals', async () => {
  const progress: number[][] = [];
  const options = { id: 'm2', startedAt: '2026-12-11T00:00:00Z', entrants: [draft, easy], rounds: 4, seed: 0xffffffff,
    modeId: 'control-point-ffa', modeConfig: { captureTicks: 30 } };
  const result = await runBatchMatch({ ...options, jobs: 2, onProgress: (done, count) => progress.push([done, count]) });
  expect(progress).toEqual([[1, 4], [2, 4], [3, 4], [4, 4]]);
  expect(await runBatchMatch({ ...options, jobs: 1 })).toEqual(result);
  const { rounds, report } = result;
  expect(MatchReportV2Schema.parse(report)).toEqual(report);
  expect(report.modeConfig?.captureTicks).toBe(30);
  expect(rounds.map(r => r.rotation)).toEqual([0, 1, 0, 1]);
  for (const [i, round] of rounds.entries()) {
    expect(round.roundIndex).toBe(i);
    expect(round.seed).toBe((options.seed + Math.imul(i, 0x9e3779b1)) >>> 0);
    const replay = new Replay(ReplayRoundV2Schema.parse(round)), { map, tanks } = replay.game;
    tanks.forEach((tank, seat) => expect(tank).toMatchObject(centerOf(map, map.spawns[(seat + round.rotation) % tanks.length]!)));
    expect(fingerprint(replay.seek(round.ticks))).toBe(round.digest);
    expect(report.rounds[i]).not.toHaveProperty('inputs');
  }
  expect(report.summary.wins).toEqual([0, 1].map(i => rounds.filter(r => r.outcome.winner === i).length));
  expect(report.summary.draws).toBe(rounds.filter(r => r.outcome.winner === null).length);
  report.summary.totals.forEach((total, i) => {
    for (const key of Object.keys(total) as (keyof typeof total)[]) expect(total[key]).toBe(rounds.reduce((n, r) => n + r.stats[i]![key], 0));
  });
}, 30_000);

it('rejects a failed batch worker without returning a partial report', async () => {
  await expect(runBatchMatch({ id: 'failed', startedAt: '', rounds: 4, jobs: 2, seed: 0,
    entrants: [easy, { ...draft, source: 'export default () => { while (true) {} }' }] })).rejects.toThrow(/Round .*timed out/);
});
