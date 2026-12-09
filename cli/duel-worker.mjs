import { parentPort, workerData } from 'node:worker_threads';
import { writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createGame, DECISION_TICKS, ENGINE, fingerprint, IDLE, observe, packAction, step } from '../engine/game.mjs';
import { pairSeed, randomFrom } from '../engine/maze.mjs';

async function loadBot(file, round, side, seed) {
  const url = pathToFileURL(file);
  url.searchParams.set('match', round + '-' + side);
  const mod = await import(url);
  if (typeof mod.default !== 'function') throw new Error(basename(file) + ' 需要默认导出同步策略函数');
  return {
    decide: mod.default, name: typeof mod.name === 'string' && mod.name.trim() ? mod.name : basename(file),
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
  const { seed: baseSeed, scripts, directory } = workerData;
  const seed = pairSeed(baseSeed, Math.floor(index / 2)), swapped = index % 2 === 1;
  const game = createGame(seed, swapped);
  const bots = await Promise.all(scripts.map((file, side) => loadBot(file, index, side, seed ^ (side ? 0x51a2 : 0xb46d))));
  const inputs = [];
  let a = IDLE, b = IDLE;
  while (!game.outcome) {
    if (game.tick % DECISION_TICKS === 0) {
      const views = observe(game);
      const nextA = decision(bots[0], views[0]), nextB = decision(bots[1], views[1]);
      if (!inputs.length || nextA !== a || nextB !== b) inputs.push([game.tick, nextA, nextB]);
      a = nextA; b = nextB;
    }
    step(game, a, b);
  }
  const names = bots.map(bot => bot.name);
  const round = {
    id: index + 1, seed, swapped, ticks: game.tick, ...game.outcome, digest: fingerprint(game),
    stats: game.tanks.map(t => ({ shots: t.shots, bounces: t.bounces, selfHits: t.selfHits, distance: Math.round(t.distance) })),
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
