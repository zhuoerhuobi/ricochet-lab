import { parentPort, workerData } from 'node:worker_threads';
import { createGame, observe } from '../engine/game.mjs';
import { checkSingleFile, hostedBot } from './strategy-runtime.mjs';

try {
  checkSingleFile(workerData);
  const bot = await hostedBot(workerData, '上传的坦克', 1);
  try { bot.packed(observe(createGame(1))[0]); } finally { bot.dispose(); }
  parentPort.postMessage(null);
} catch (error) { parentPort.postMessage(String(error.message).slice(0, 300)); }
