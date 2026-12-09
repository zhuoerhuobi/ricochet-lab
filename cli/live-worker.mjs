import { parentPort, workerData } from 'node:worker_threads';
import { HZ, IDLE } from '../engine/game.mjs';
import { advanceRound, finishRound, prepareRound } from './simulation.mjs';

const { roster, seed, human, engine } = workerData;
const sim = await prepareRound(roster, seed, 0, human, engine);
const game = sim.game;
const tickMs = 1000 / HZ;
let timer, started, last, carry = 0, movement = IDLE, fire = false;
let recent = [];
let eventId = 0;

function sendFrame() {
  const { tick, tanks, bullets, controlPoint, settling, outcome } = game;
  recent = recent.filter(event => event.tick >= tick - HZ);
  parentPort.postMessage({ type: 'frame', frame: { tick, tanks, bullets, controlPoint, settling, outcome, events: recent } });
}

function advance() {
  const now = performance.now();
  carry += Math.min(100, now - last);
  last = now;
  if (carry < tickMs) return;
  while (carry >= tickMs && !game.outcome) {
    carry -= tickMs;
    const action = movement | (fire ? 65536 : 0);
    fire = false;
    advanceRound(sim, action);
    for (const event of game.events) recent.push({ ...event, tick: game.tick, eventId: ++eventId });
  }
  sendFrame();
  if (game.outcome) {
    clearInterval(timer);
    parentPort.postMessage({ type: 'round', result: finishRound(sim), elapsedMs: Math.round(now - started) });
    parentPort.close();
  }
}

sendFrame();
parentPort.on('message', message => {
  if (message.start && !timer) {
    started = last = performance.now();
    timer = setInterval(advance, Math.floor(tickMs / 2));
  }
  if (message.action !== undefined) {
    movement = message.action & 65535;
    fire ||= Boolean(message.action & 65536);
  }
  if (message.reset) { movement = IDLE; fire = false; }
});
