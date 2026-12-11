import { parentPort, workerData } from 'node:worker_threads';
import { createGame, observe } from '@ricochet/engine';
import { hostedBot } from '../sandbox.js';
import { runRound } from '../simulation.js';
import type { StrategyValidationResult, ValidationOptions } from '../types.js';

const { source, trial, seed, modeId, opponent } = workerData as ValidationOptions & { source: string; seed: number };
let result: StrategyValidationResult;
try {
  if (trial) {
    const round = await runRound({ seed, modeId, entrants: [
      { id: 'draft', name: 'Draft', kind: 'bot', runtime: 'quickjs', source },
      opponent ?? { id: 'practice-easy', name: 'Practice Easy', kind: 'bot', runtime: 'module', modulePath: 'bots/easy.mjs' },
    ] });
    result = { ok: true, sha256: round.bots[0]!.strategySha256!, round };
  } else {
    const bot = await hostedBot(source, 'Draft', seed);
    try { bot.packed(observe(createGame({ seed }))[0]!); result = { ok: true, sha256: bot.sha256 }; }
    finally { bot.dispose(); }
  }
} catch (error) {
  result = { ok: false, error: (error instanceof Error ? error.message : String(error)).slice(0, 400) };
}
parentPort!.postMessage(result);
