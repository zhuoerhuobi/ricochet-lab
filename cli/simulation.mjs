import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createGame, DECISION_TICKS, ENGINE, fingerprint, IDLE, observe, packAction, step } from '../engine/game.mjs';
import { pairSeed, randomFrom } from '../engine/maze.mjs';

async function loadBot(entry, round, side, seed) {
  const url = pathToFileURL(entry.script);
  url.searchParams.set('match', round + '-' + side);
  const mod = await import(url);
  if (typeof mod.default !== 'function') throw new Error(entry.file + ' 需要默认导出同步策略函数');
  return {
    decide: mod.default, name: entry.name ?? (typeof mod.name === 'string' && mod.name.trim() ? mod.name : basename(entry.script)),
    memory: Object.create(null), random: randomFrom(seed),
  };
}

function decision(bot, view) {
  try {
    const action = bot.decide(view, bot.memory, bot.random);
    if (!action || typeof action !== 'object' || typeof action.then === 'function') {
      throw new Error('策略需要同步返回 { move, turn, fire }');
    }
    return packAction(action);
  } catch (cause) {
    throw new Error(bot.name + ' 在第 ' + view.tick + ' 帧出错 · ' + cause.message, { cause });
  }
}

export async function prepareRound(roster, baseSeed, index, human = -1, engine = ENGINE) {
  const seed = pairSeed(baseSeed, index), rotation = index % roster.length;
  const game = createGame(seed, rotation, roster.length, engine);
  const bots = await Promise.all(roster.map((entry, side) => side === human
    ? { name: entry.name } : loadBot(entry, index, side, seed ^ pairSeed(0xb46d, side))));
  return { index, game, seed, rotation, human, bots, inputs: [], actions: bots.map(() => IDLE) };
}

export function advanceRound(sim, humanAction = IDLE) {
  const { game, bots, human, inputs } = sim;
  const decide = game.tick % DECISION_TICKS === 0;
  if (decide || human !== -1) {
    const views = decide ? observe(game) : null;
    const next = bots.map((bot, side) => {
      if (!game.tanks[side].alive) return IDLE;
      if (side === human) return humanAction;
      return decide ? decision(bot, views[side]) : sim.actions[side];
    });
    if (!inputs.length || next.some((action, side) => action !== sim.actions[side])) inputs.push([game.tick, ...next]);
    sim.actions = next;
  }
  step(game, sim.actions);
}

export function finishRound({ game, index, seed, rotation, bots, inputs }) {
  const names = bots.map(bot => bot.name);
  const round = {
    id: index + 1, seed, rotation, mapStyle: game.map.style, ticks: game.tick, ...game.outcome, digest: fingerprint(game),
    eliminations: game.eliminations,
    stats: game.tanks.map(t => ({ level: t.level, shots: t.shots, bounces: t.bounces, selfHits: t.selfHits, kills: t.kills, distance: Math.round(t.distance) })),
  };
  return { round, names, replay: { engine: game.engine, ...round, bots: names, inputs } };
}
