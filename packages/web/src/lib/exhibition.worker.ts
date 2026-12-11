import { createGame, HZ, IDLE, observe, packAction, randomFrom, step } from '@ricochet/engine';
import astra from '@agents/gpt-astra.mjs';
import sol from '@agents/gpt-sol.mjs';
import carbon from '@agents/gemini-carbon.mjs';
import neon from '@agents/gemini-neon.mjs';
import type { ExhibitionMessage } from './exhibition';

const drivers = [astra, sol, carbon, neon],
  interval = 1000 / HZ;
const post = (m: ExhibitionMessage) => self.postMessage(m);
let timer: ReturnType<typeof setTimeout>;
function start() {
  clearTimeout(timer);
  const seed = crypto.getRandomValues(new Uint32Array(1))[0]!;
  const g = createGame({ seed, players: drivers.length }),
    memory = drivers.map(() => Object.create(null) as Record<string, unknown>);
  const random = drivers.map((_, i) => randomFrom((seed ^ (0xb46d + Math.imul(i, 0x9e3779b1))) >>> 0));
  let inputs: number[] = [],
    deadline = performance.now() + interval;
  const publish = () => {
    const { tick, tanks, bullets, pickups, zones, settling, outcome } = g;
    post({
      type: 'state',
      state: { tick, tanks, bullets, pickups, zones, settling, outcome },
      events: g.events,
    });
  };
  post({ type: 'stage', map: g.map });
  publish();
  function advance() {
    const now = performance.now();
    // Bound catch-up after a suspended tab. Each simulated tick remains exactly 1/60 s.
    deadline = Math.max(deadline, now - interval * 4);
    while (deadline <= now && !g.outcome) {
      if (g.tick % g.rules.decisionTicks === 0) {
        const views = observe(g);
        inputs = drivers.map((drive, i) =>
          g.tanks[i]!.alive ? packAction(drive(views[i]!, memory[i]!, random[i]!)) : IDLE,
        );
      }
      step(g, inputs);
      publish();
      deadline += interval;
    }
    timer = g.outcome
      ? setTimeout(start, 3000)
      : setTimeout(advance, Math.max(0, deadline - performance.now()));
  }
  timer = setTimeout(advance, interval);
}
self.onmessage = start;
