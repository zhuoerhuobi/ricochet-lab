import { parentPort, workerData } from 'node:worker_threads';
import { runRound } from '../simulation.js';
import type { BatchLane } from '../batch.js';

const { lane, lanes, rounds, ...options } = workerData as BatchLane;
for (let roundIndex = lane; roundIndex < rounds; roundIndex += lanes) {
  try { parentPort!.postMessage(await runRound({ ...options, roundIndex })); }
  catch (cause) { throw new Error('Round ' + roundIndex + ': ' + (cause instanceof Error ? cause.message : String(cause)), { cause }); }
}
