import { createGame, ENGINE, LEGACY_ENGINE, PREVIOUS_ENGINE, REFERENCE_ENGINE, ROUNDED_ENGINE, fingerprint, HZ, step } from './game.mjs';

function copyState(game) {
  return {
    tick: game.tick, serial: game.serial, outcome: game.outcome, settling: game.settling,
    controlPoint: game.controlPoint && { ...game.controlPoint },
    tanks: game.tanks.map(t => ({ ...t })), bullets: game.bullets.map(b => ({ ...b })),
    eliminations: [...game.eliminations],
  };
}

export class Replay {
  constructor(record) {
    if (![ENGINE, ROUNDED_ENGINE, REFERENCE_ENGINE, PREVIOUS_ENGINE, LEGACY_ENGINE].includes(record.engine)) throw new Error('此回放需要引擎 ' + record.engine);
    if (!record.inputs?.length || record.inputs[0][0] !== 0) throw new Error('缺少起始动作');
    this.record = record;
    this.game = createGame(record.seed, record.rotation ?? Number(record.swapped), record.bots?.length ?? 2, record.engine);
    this.cursor = 0;
    this.checkpoints = [{ state: copyState(this.game), cursor: 0 }];
    this.events = [];
    // Index once. Scrubbing any distance then costs at most two seconds of physics.
    while (!this.game.outcome && this.game.tick < record.ticks) {
      this.next();
      for (const event of this.game.events) this.events.push({ ...event, tick: this.game.tick });
      if (this.game.tick % (2 * HZ) === 0) {
        this.checkpoints.push({ state: copyState(this.game), cursor: this.cursor });
      }
    }
    if (!this.game.outcome || this.game.tick !== record.ticks || fingerprint(this.game) !== record.digest) {
      throw new Error('回放终局与战报校验不一致');
    }
    this.seek(0);
  }

  next() {
    const { inputs } = this.record;
    while (this.cursor + 1 < inputs.length && inputs[this.cursor + 1][0] <= this.game.tick) this.cursor++;
    step(this.game, inputs[this.cursor].slice(1));
  }

  seek(position) {
    const target = Math.max(0, Math.min(this.record.ticks, Math.floor(position)));
    const checkpoint = this.checkpoints[Math.floor(target / (2 * HZ))];
    if (target < this.game.tick || checkpoint.state.tick > this.game.tick) {
      Object.assign(this.game, copyState(checkpoint.state));
      this.game.events.length = 0;
      this.cursor = checkpoint.cursor;
    }
    while (this.game.tick < target) this.next();
    return this.game;
  }
}
