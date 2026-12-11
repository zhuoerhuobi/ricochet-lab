import { ENGINE_VERSION, type DeepReadonly, type GameEvent, type ReplayRoundV2 } from '@ricochet/shared';
import { copyData, freezeData } from './data.js';
import { cloneGame, createGame, fingerprint, HZ, step } from './game.js';
import type { GameState } from './mode.js';

const INTERVAL = 2 * HZ;
interface Checkpoint { state: GameState; cursor: number }

export class Replay {
  readonly record: DeepReadonly<ReplayRoundV2>;
  readonly game: GameState;
  readonly events: DeepReadonly<GameEvent[]>;
  private readonly checkpoints: Checkpoint[] = [];
  private cursor = 0;

  constructor(record: ReplayRoundV2) {
    if (record.version !== ENGINE_VERSION || record.hz !== HZ) throw new Error('Unsupported replay version or clock rate');
    if (!Number.isSafeInteger(record.ticks) || record.ticks < 1 || record.inputs[0]?.[0] !== 0) throw new Error('Invalid replay timeline');
    const players = record.bots.length;
    let previous = -1;
    for (const [tick, ...actions] of record.inputs) {
      if (tick === undefined || !Number.isSafeInteger(tick) || tick <= previous || tick >= record.ticks
        || actions.length !== players || !actions.every(Number.isSafeInteger)) throw new Error('Invalid replay input row');
      previous = tick;
    }
    this.record = freezeData(copyData(record));
    this.game = createGame({ seed: record.seed, rotation: record.rotation, players, modeId: record.modeId, modeConfig: record.modeConfig });
    if (this.game.map.style !== record.mapStyle) throw new Error('Replay map style mismatch');
    const events: GameEvent[] = [];
    this.checkpoints.push({ state: cloneGame(this.game), cursor: 0 });
    while (!this.game.outcome && this.game.tick < record.ticks) {
      this.next();
      events.push(...copyData(this.game.events));
      if (this.game.tick % INTERVAL === 0) this.checkpoints.push({ state: cloneGame(this.game), cursor: this.cursor });
    }
    const outcome = this.game.outcome;
    if (!outcome || this.game.tick !== record.ticks || fingerprint(this.game) !== record.digest
      || outcome.tick !== record.outcome.tick || outcome.reason !== record.outcome.reason
      || outcome.winner !== record.outcome.winner || outcome.winnerTeam !== record.outcome.winnerTeam) {
      throw new Error('Replay ticks, outcome or digest mismatch');
    }
    this.events = freezeData(events);
    this.seek(0);
  }

  next(): GameState {
    if (this.game.outcome) return this.game;
    const { inputs } = this.record;
    while (this.cursor + 1 < inputs.length && inputs[this.cursor + 1]![0]! <= this.game.tick) this.cursor++;
    step(this.game, inputs[this.cursor]!.slice(1));
    return this.game;
  }

  seek(position: number): GameState {
    const target = Math.max(0, Math.min(this.record.ticks, Math.floor(position)));
    if (Number.isNaN(target)) throw new RangeError('Invalid replay tick');
    const checkpoint = this.checkpoints[Math.floor(target / INTERVAL)]!;
    if (target < this.game.tick || checkpoint.state.tick > this.game.tick) {
      Object.assign(this.game, cloneGame(checkpoint.state));
      this.cursor = checkpoint.cursor;
    }
    while (this.game.tick < target) this.next();
    return this.game;
  }
}
