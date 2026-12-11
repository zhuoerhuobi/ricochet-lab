import { describe, expect, it } from 'vitest';
import {
  IDLE, Replay, createGame, fingerprint, forkGame, observe, packAction, randomFrom, step,
  type GameEvent, type GameState,
} from '@ricochet/engine';
import { MatchReportV2Schema, ObservationV2Schema, ReplayRoundV2Schema } from '@ricochet/shared';
import { roundRecord } from './round.js';

function simulate(players: number) {
  const seed = players === 2 ? 1 : 0xffffffff, rotation = players - 1;
  const g = createGame({ seed, players, rotation }), random = randomFrom(seed);
  const frames = [fingerprint(g)], events: GameEvent[][] = [[]], inputs: number[][] = [];
  const idle = g.tanks.map(() => IDLE);
  let actions = idle, branch: GameState | undefined;
  while (!g.outcome) {
    let change: number[] | undefined;
    if (g.tick === 0) change = g.tanks.map((_, i) => packAction({ turn: (i % 2 ? 1 : -1) * 0.5 }));
    if (g.tick === 45 || g.tick === 360) change = idle;
    if (g.tick === 359) change = g.tanks.map(() => packAction({ fire: true }));
    if (g.tick > 480 && g.tick % 31 === 0) {
      change = g.tanks.map(() => packAction({ move: random() * 2 - 1, turn: random() * 2 - 1, fire: random() < 0.6 }));
    }
    if (change) { actions = change; inputs.push([g.tick, ...actions]); }
    if (g.tick === 240) branch = forkGame(ObservationV2Schema.parse(JSON.parse(JSON.stringify(observe(g)[players - 1]))));
    step(g, actions);
    frames.push(fingerprint(g));
    events.push([...g.events]);
    if (branch) { step(branch, actions); expect(fingerprint(branch)).toBe(frames[g.tick]); }
  }
  const record = ReplayRoundV2Schema.parse(roundRecord(g, rotation, inputs));
  return { frames, events, record };
}

describe('replay', () => {
  it.each([2, 4])('reconstructs every frame and event of a %i-player round, including checkpoint boundaries', players => {
    const { frames, events, record } = simulate(players);
    const replay = new Replay(record);
    expect(replay.game.tick).toBe(0);
    expect(replay.events).toEqual(events.flat());
    expect(events[360]!.some(e => e.type === 'fire')).toBe(true);
    for (let t = 1; t <= record.ticks; t++) {
      expect(fingerprint(replay.next())).toBe(frames[t]);
      expect(replay.game.events).toEqual(events[t]);
    }
    expect(replay.next().tick).toBe(record.ticks);
    for (const t of [0, 359, 240, 119, 360, 120, record.ticks - 1, 241, 121, record.ticks]) {
      expect(fingerprint(replay.seek(t))).toBe(frames[t]);
      expect(replay.game.events).toEqual(events[t]);
    }
    expect(replay.seek(-1).tick).toBe(0);
    expect(replay.seek(120.9).tick).toBe(120);
    expect(replay.seek(Infinity).tick).toBe(record.ticks);
    const report = MatchReportV2Schema.parse({
      version: record.version, id: 'trial', startedAt: '2026-12-11T00:00:00Z', modeId: record.modeId,
      seed: record.seed, bots: record.bots, count: 1, rounds: [record],
      summary: { wins: record.bots.map((_, i) => Number(record.outcome.winner === i)),
        draws: Number(record.outcome.winner === null), totals: record.stats },
    });
    expect(report.rounds[0]!.digest).toBe(record.digest);
    expect(report.rounds[0]).not.toHaveProperty('inputs');
  });
  it('rejects tampered digests, terminal ticks and transcripts without an initial action', () => {
    const g = createGame({ seed: 1 });
    const actions = [packAction({ fire: true }), IDLE];
    while (!g.outcome) step(g, actions);
    const record = roundRecord(g, 0, [[0, ...actions]]);
    expect(() => new Replay({ ...record, digest: 'tampered' })).toThrow(/digest/i);
    expect(() => new Replay({ ...record, ticks: record.ticks + 1 })).toThrow(/ticks/i);
    expect(() => new Replay({ ...record, inputs: [[1, ...actions]] })).toThrow(/timeline/i);
    expect(() => new Replay({ ...record, inputs: [[0, IDLE]] })).toThrow(/input row/i);
  });
  it('includes settlement, nested effects and mode entities in the digest, independent of object key order', () => {
    const g = createGame({ seed: 1 });
    const initial = fingerprint(g);
    g.settling = 42;
    expect(fingerprint(g)).not.toBe(initial);
    g.settling = null;
    g.tanks[0]!.effects.push({ kind: 'shield', id: 's', remainingTicks: 1 });
    expect(fingerprint(g)).not.toBe(initial);
    g.tanks[0]!.effects.pop();
    g.zones[0]!.heldTicks++;
    expect(fingerprint(g)).not.toBe(initial);
    g.zones[0]!.heldTicks--;
    g.pickups.push({ id: 'p', kind: 'ammo', cell: 0, x: 32, y: 32, radius: 5, ttlTicks: null, meta: { a: 1, b: 2 } });
    const withPickup = fingerprint(g);
    expect(withPickup).not.toBe(initial);
    g.pickups[0]!.meta = { b: 2, a: 1 };
    expect(fingerprint(g)).toBe(withPickup);
    expect(fingerprint(forkGame(ObservationV2Schema.parse(observe(g)[0])))).toBe(withPickup);
  });
});
