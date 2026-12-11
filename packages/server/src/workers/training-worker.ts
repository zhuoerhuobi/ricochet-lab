import { parentPort, workerData } from 'node:worker_threads';
import { runRound } from '@ricochet/runtime';
import { saveReplay, type Assignment } from './runner.js';

const { work, lane = 0, lanes = 1 } = workerData as Assignment;
for (let roundIndex = lane; roundIndex < work.count; roundIndex += lanes) {
  const replay = await runRound({ entrants: work.entrants, seed: work.seed, modeId: work.modeId, modeConfig: work.modeConfig, roundIndex });
  parentPort!.postMessage(saveReplay(work, replay));
}
