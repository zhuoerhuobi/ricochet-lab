import { parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { createGame, observe } from '../engine/game.mjs';
import { checkSingleFile, hostedBot } from './strategy-runtime.mjs';
import { advanceRound, finishRound, prepareRound } from './simulation.mjs';

const { source, trial } = workerData;
try {
  checkSingleFile(source);
  if (trial) {
    // Drafts never enter the public match history or the file-backed roster.
    const sim = await prepareRound([
      { name: '新战术', runtime: 'quickjs', source },
      { name: '简单陪练', script: fileURLToPath(new URL('../bots/easy.mjs', import.meta.url)) },
    ], 42017, 0);
    while (!sim.game.outcome) advanceRound(sim);
    parentPort.postMessage({ round: finishRound(sim).round });
  } else {
    const bot = await hostedBot(source, '上传的坦克', 1);
    try { bot.packed(observe(createGame(1))[0]); } finally { bot.dispose(); }
    parentPort.postMessage({});
  }
} catch (error) {
  const message = error.loc ? '第 ' + error.loc.line + ' 行有语法错误 · ' + error.message : error.message;
  parentPort.postMessage({ error: String(message || '无法运行战术').slice(0, 300) });
}
