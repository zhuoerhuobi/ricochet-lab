import { parentPort, workerData } from 'node:worker_threads';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { advanceRound, finishRound, prepareRound } from './simulation.mjs';

async function duel(index) {
  const { seed: baseSeed, roster, directory, engine } = workerData;
  const sim = await prepareRound(roster, baseSeed, index, -1, engine);
  while (!sim.game.outcome) advanceRound(sim);
  const { round, names, replay } = finishRound(sim);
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
