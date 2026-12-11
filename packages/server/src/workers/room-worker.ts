import { parentPort, workerData } from 'node:worker_threads';
import { HZ, type GameEvent } from '@ricochet/engine';
import { advanceRound, extractLiveFrame, finishRound, prepareRound } from '@ricochet/runtime';
import { saveReplay, type Assignment, type Control } from './runner.js';

const port = parentPort!, { work } = workerData as Assignment;
const inputs: (number | undefined)[] = [];
let cancelled = false, timer: NodeJS.Timeout | undefined;
let sim: Awaited<ReturnType<typeof prepareRound>> | undefined;
function dispose() {
  clearInterval(timer);
  sim?.dispose();
  port.close();
}
port.on('message', (message: Control) => {
  if (message.type === 'cancel') { cancelled = true; dispose(); }
  else if (work.entrants[message.side]?.kind === 'human') inputs[message.side] = message.action;
});
sim = await prepareRound({ ...work, entrants: work.entrants });
if (cancelled) dispose();
else {
  const round = sim, { game } = round;
  port.postMessage({ type: 'ready', start: { type: 'start', map: game.map, modeId: game.mode.id, modeConfig: game.modeConfig }, frame: extractLiveFrame(game) });
  const interval = 1000 / HZ;
  let next = performance.now() + interval;
  const events: GameEvent[] = [];
  timer = setInterval(() => {
    try {
      const now = performance.now();
      // Bound the catch-up batch so input and cancellation get a turn after a stall.
      for (let i = 0; i < 8 && next <= now && !game.outcome; i++, next += interval) {
        advanceRound(round, inputs);
        events.push(...game.events);
        if (game.tick % 2 === 0 || game.outcome || game.events.some(e => ['hit', 'upgrade', 'zone_change'].includes(e.type))) {
          port.postMessage({ type: 'frame', frame: extractLiveFrame(game, events) });
          events.length = 0;
        }
      }
      if (game.outcome) { port.postMessage(saveReplay(work, finishRound(round))); dispose(); }
    } catch (error) { dispose(); throw error; }
  }, Math.floor(interval / 2));
}
