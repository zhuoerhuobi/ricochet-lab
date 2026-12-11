import { createGame, fingerprint, IDLE, observe, packAction, step, type GameState } from '@ricochet/engine';
import { ENGINE_VERSION, type ReplayRoundV2 } from '@ricochet/shared';
import { loadModuleBot } from './module-bot.js';
import { hostedBot } from './sandbox.js';
import type { BotHandle, HumanInputs, RoundOptions } from './types.js';

const roundSeed = (base: number, index: number) => (base + Math.imul(index, 0x9e3779b1)) >>> 0;

export interface PreparedRound {
  readonly game: GameState;
  readonly roundIndex: number;
  readonly rotation: number;
  readonly seats: ReplayRoundV2['bots'];
  readonly handles: readonly (BotHandle | null)[];
  readonly inputs: number[][];
  actions: number[];
  readonly disposed: boolean;
  /** Release the seat VMs when a live room is cancelled before the round ends. */
  dispose(): void;
}

export async function prepareRound({ entrants, seed: base, roundIndex = 0, modeId, modeConfig }: RoundOptions): Promise<PreparedRound> {
  if (!Number.isInteger(base) || base < 0 || base > 0xffffffff) throw new RangeError('Expected a uint32 seed');
  if (!Number.isSafeInteger(roundIndex) || roundIndex < 0) throw new RangeError('Expected a nonnegative round index');
  const seed = roundSeed(base, roundIndex), rotation = roundIndex % entrants.length;
  const game = createGame({ seed, rotation, players: entrants.length, modeId, modeConfig });
  const handles: (BotHandle | null)[] = [], seats: PreparedRound['seats'] = [];
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const bot of handles) bot?.dispose();
  }
  try {
    for (const [i, entry] of entrants.entries()) {
      const botSeed = (seed ^ roundSeed(0xb46d, i)) >>> 0;
      let bot: BotHandle | null = null;
      if (entry.kind === 'bot') {
        if (entry.runtime === 'quickjs') bot = await hostedBot(entry.source, entry.name, botSeed);
        else if (entry.runtime === 'module') bot = await loadModuleBot(entry.modulePath, entry.name, botSeed);
        else throw new Error('Unknown bot runtime');
      }
      handles.push(bot);
      seats.push({ id: entry.id, name: entry.name, avatar: entry.avatar ?? null, kind: entry.kind, strategySha256: bot?.sha256 ?? null });
    }
    return { game, roundIndex, rotation, seats, handles, inputs: [], actions: handles.map(() => IDLE),
      get disposed() { return disposed; }, dispose };
  } catch (error) { dispose(); throw error; }
}

export function advanceRound(sim: PreparedRound, humanInputs: HumanInputs = []): GameState {
  const { game } = sim;
  if (game.outcome) return game;
  if (sim.disposed) throw new Error('Round has been disposed');
  try {
    const decide = game.tick % game.rules.decisionTicks === 0;
    const views = decide && sim.handles.some((bot, i) => bot && game.tanks[i]!.alive) ? observe(game) : null;
    const next = sim.handles.map((bot, i) => {
      if (!game.tanks[i]!.alive) return IDLE;
      if (!bot) {
        const input = humanInputs[i];
        if (typeof input === 'number') {
          if (!Number.isInteger(input) || input < 0 || input > 0x1ffff) throw new RangeError('Invalid packed human input');
          return input;
        }
        return input === undefined ? sim.actions[i]! : packAction(input);
      }
      if (!views) return sim.actions[i]!;
      try { return bot.packed(views[i]!); }
      catch (cause) { throw new Error(bot.name + ' at tick ' + game.tick + ': ' + (cause instanceof Error ? cause.message : cause), { cause }); }
    });
    if (!sim.inputs.length || next.some((a, i) => a !== sim.actions[i])) sim.inputs.push([game.tick, ...next]);
    sim.actions = next;
    step(game, next);
    return game;
  } catch (error) { sim.dispose(); throw error; }
}

export function finishRound(sim: PreparedRound): ReplayRoundV2 {
  const { game } = sim;
  if (!game.outcome) throw new Error('Cannot finish an incomplete round');
  try {
    return {
      version: ENGINE_VERSION, modeId: game.mode.id, modeConfig: structuredClone(game.modeConfig),
      roundIndex: sim.roundIndex, seed: game.map.seed, rotation: sim.rotation, mapStyle: game.map.style,
      ticks: game.tick, hz: game.rules.hz, bots: sim.seats, outcome: { ...game.outcome }, digest: fingerprint(game),
      eliminations: structuredClone(game.eliminations), inputs: sim.inputs,
      stats: game.tanks.map(t => ({ ...t.stats, level: t.level, alive: t.alive })),
    };
  } finally { sim.dispose(); }
}

export async function runRound(options: RoundOptions, inputsAt?: (tick: number) => HumanInputs): Promise<ReplayRoundV2> {
  const sim = await prepareRound(options);
  try {
    while (!sim.game.outcome) advanceRound(sim, inputsAt?.(sim.game.tick));
    return finishRound(sim);
  } finally { sim.dispose(); }
}
