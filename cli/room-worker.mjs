import { parentPort, workerData } from 'node:worker_threads';
import { HZ, IDLE } from '../engine/game.mjs';
import { advanceRound, finishRound, prepareRound } from './simulation.mjs';

const { roster, seed, drivers } = workerData;
const sim = await prepareRound(roster, seed, 0, drivers);
const { game } = sim;
const tickMs = 1000 / HZ;
const controls = roster.map(() => ({ movement: IDLE, fire: false, lastInput: -Infinity }));
const actions = roster.map(() => IDLE);
let events = [], eventId = 0;

function frame() {
  const { tick, serial, tanks, bullets, controlPoint, settling, eliminations, outcome } = game;
  events = events.filter(event => event.tick > tick - HZ);
  return { tick, serial, tanks, bullets, controlPoint, settling, eliminations, outcome, events };
}

parentPort.on('message', ({ side, action }) => {
  const control = controls[side];
  control.movement = action & 65535;
  control.fire ||= Boolean(action & 65536);
  control.lastInput = performance.now();
});
parentPort.postMessage({ type: 'ready', map: game.map, frame: frame() });
const started = performance.now();
let last = started, carry = 0, published = 0;
const timer = setInterval(() => {
  const now = performance.now();
  carry += Math.min(250, now - last);
  last = now;
  while (carry >= tickMs && !game.outcome) {
    carry -= tickMs;
    for (const side of drivers) {
      const control = controls[side];
      actions[side] = now - control.lastInput < 1000
        ? control.movement | (control.fire ? 65536 : 0) : IDLE;
      control.fire = false;
    }
    advanceRound(sim, actions);
    for (const event of game.events) events.push({ ...event, tick: game.tick, eventId: ++eventId });
  }
  if (game.tick - published >= 2 || game.outcome) {
    published = game.tick;
    parentPort.postMessage({ type: 'frame', frame: frame() });
  }
  if (game.outcome) {
    clearInterval(timer);
    parentPort.postMessage({ type: 'round', result: finishRound(sim), elapsedMs: Math.max(1, Math.round(now - started)) });
    parentPort.close();
  }
}, Math.floor(tickMs / 2));
