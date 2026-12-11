import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createGame, DECISION_TICKS, ENGINE, fingerprint, IDLE, observe, packAction, step } from '../engine/game.mjs';
import { pairSeed, randomFrom } from '../engine/maze.mjs';

async function loadBot(entry, round, side, seed) {
  if (entry.runtime === 'quickjs') {
    const { hostedBot } = await import('./strategy-runtime.mjs');
    return hostedBot(entry.source ?? await readFile(entry.script, 'utf8'), entry.name, seed);
  }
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
    if (bot.packed) return bot.packed(view);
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
  const drivers = new Set(Array.isArray(human) ? human : human === -1 ? [] : [human]);
  const bots = await Promise.all(roster.map((entry, side) => drivers.has(side)
    ? { name: entry.name } : loadBot(entry, index, side, seed ^ pairSeed(0xb46d, side))));
  return { index, game, seed, rotation, drivers, bots, inputs: [], actions: bots.map(() => IDLE) };
}

export function advanceRound(sim, humanAction = IDLE) {
  const { game, bots, drivers, inputs } = sim;
  const decide = game.tick % DECISION_TICKS === 0;
  if (decide || drivers.size) {
    const views = decide ? observe(game) : null;
    const next = bots.map((bot, side) => {
      if (!game.tanks[side].alive) return IDLE;
      if (drivers.has(side)) return Array.isArray(humanAction) ? humanAction[side] : humanAction;
      return decide ? decision(bot, views[side]) : sim.actions[side];
    });
    if (!inputs.length || next.some((action, side) => action !== sim.actions[side])) inputs.push([game.tick, ...next]);
    sim.actions = next;
  }
  step(game, sim.actions);
}

export function finishRound({ game, index, seed, rotation, bots, inputs }) {
  for (const bot of bots) bot.dispose?.();
  const names = bots.map(bot => bot.name);
  const round = {
    id: index + 1, seed, rotation, mapStyle: game.map.style, ticks: game.tick, ...game.outcome, digest: fingerprint(game),
    eliminations: game.eliminations,
    stats: game.tanks.map(t => ({ level: t.level, shots: t.shots, bounces: t.bounces, selfHits: t.selfHits, kills: t.kills, distance: Math.round(t.distance) })),
  };
  return { round, names, replay: { engine: game.engine, ...round, bots: names, inputs } };
}
