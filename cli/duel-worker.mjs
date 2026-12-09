import { parentPort, workerData } from 'node:worker_threads';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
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
    throw new Error(bot.name + ' 在第 ' + view.tick + ' 帧出错', { cause });
  }
}

async function duel(index) {
  const { seed: baseSeed, roster, directory } = workerData;
  const players = roster.length;
  const seed = pairSeed(baseSeed, Math.floor(index / players)), rotation = index % players;
  const game = createGame(seed, rotation, players);
  const bots = await Promise.all(roster.map((entry, side) => loadBot(entry, index, side, seed ^ pairSeed(0xb46d, side))));
  const inputs = [];
  let actions = bots.map(() => IDLE);
  while (!game.outcome) {
    if (game.tick % DECISION_TICKS === 0) {
      const views = observe(game);
      const next = bots.map((bot, side) => views[side].self.alive ? decision(bot, views[side]) : IDLE);
      if (!inputs.length || next.some((action, side) => action !== actions[side])) inputs.push([game.tick, ...next]);
      actions = next;
    }
    step(game, actions);
  }
  const names = bots.map(bot => bot.name);
  const round = {
    id: index + 1, seed, rotation, ticks: game.tick, ...game.outcome, digest: fingerprint(game),
    eliminations: game.eliminations,
    stats: game.tanks.map(t => ({ shots: t.shots, bounces: t.bounces, selfHits: t.selfHits, kills: t.kills, distance: Math.round(t.distance) })),
  };
  const replay = { engine: ENGINE, ...round, bots: names, inputs };
  await writeFile(join(directory, 'replays', round.id + '.json'), JSON.stringify(replay));
  parentPort.postMessage({ round, names });
}

for (let i = workerData.lane; i < workerData.rounds; i += workerData.jobs) {
  try { await duel(i); }
  catch (error) {
    const messages = [];
    for (let e = error; e; e = e.cause) messages.push(e.message ?? String(e));
    throw new Error('对局 ' + (i + 1) + ' · ' + messages.join(' / '));
  }
}
