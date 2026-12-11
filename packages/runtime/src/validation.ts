import { Worker } from 'node:worker_threads';
import { checkSize } from './source.js';
import type { StrategyTrialResult, StrategyValidationResult, ValidationOptions } from './types.js';

export function validateStrategyInWorker(source: string, options: ValidationOptions & { trial: true }): Promise<StrategyTrialResult>;
export function validateStrategyInWorker(source: string, options?: ValidationOptions): Promise<StrategyValidationResult>;
export async function validateStrategyInWorker(source: string, { trial = false, seed = 42017, timeoutMs = 30_000, modeId, opponent }: ValidationOptions = {}):
  Promise<StrategyValidationResult> {
  try {
    checkSize(source); // Bound the structured clone before sending source to the worker.
    const worker = new Worker(new URL('./workers/trial-worker.js', import.meta.url), {
      workerData: { source, trial, seed, modeId, opponent }, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<StrategyValidationResult>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Strategy validation timed out (' + timeoutMs + ' ms)')), timeoutMs);
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', code => reject(new Error('Validation worker exited without a result (' + code + ')')));
      });
    } finally {
      clearTimeout(timer);
      await worker.terminate();
    }
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
}

export { validateStrategyInWorker as validateStrategySource };
