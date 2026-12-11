import { expect, it } from 'vitest';
import { createGame, describeRules, observe } from '@ricochet/engine';
import { canSee, clamp, evade, face, incoming, primaryControlZone, pursue, shortestAngle } from '@ricochet/engine/sdk';

it('selects the first control zone by kind and exposes the configured rules consistently', () => {
  const modeConfig = { controlRadius: 31, captureTicks: 17, controlChangeTick: 42, upgradedMaxShots: 11, volleySpread: 0.3 };
  const obs = observe(createGame({ seed: 7, modeConfig }))[0]!, zone = obs.zones[0]!;
  expect(obs.mode.config).toMatchObject(modeConfig);
  expect(obs.rules).toMatchObject(modeConfig);
  expect(describeRules(obs.mode.id, modeConfig).rules).toMatchObject(modeConfig);
  expect(primaryControlZone({ zones: [{ ...zone, kind: 'other' }, zone] })).toBe(zone);
  expect(zone).toMatchObject({ radius: 31, targetTicks: 17 });
  expect(primaryControlZone({ zones: [] })).toBeNull();
});

it('wraps angles, clamps steering and checks line of sight at the requested clearance', () => {
  const map = { walls: [{ x1: 20, y1: 3, x2: 24, y2: 20, horizontal: false }] };
  const self = { x: 0, y: 0, angle: Math.PI * 2 - 0.1 }, target = { x: 40, y: 0 };
  expect(shortestAngle(2 * Math.PI + 0.2)).toBeCloseTo(0.2);
  expect(clamp(-4, -1, 1)).toBe(-1);
  expect(face(self, target).turn).toBeCloseTo(0.41);
  expect(canSee(map, self, target, 0)).toBe(true);
  expect(canSee(map, self, target, 4)).toBe(false);
});

it('caches reverse BFS routes per goal and accepts a zone or a missing target', () => {
  const obs = observe(createGame({ seed: 42 }))[0]!;
  const memory: { goal?: number; distance?: number[] } = {};
  const action = pursue(obs, memory), routes = memory.distance;
  expect(action.move).toBeGreaterThan(0);
  expect(routes![memory.goal!]).toBe(0);
  expect(pursue(obs, memory)).toEqual(action);
  expect(memory.distance).toBe(routes);
  const zone = primaryControlZone(obs)!;
  pursue({ ...obs, enemy: zone }, memory);
  expect(memory.goal).toBe(zone.cell);
  expect(pursue({ ...obs, enemy: null }, memory)).toEqual({ turn: 0, move: 0, fire: false });
});

it('ignores unarmed own shots, selects the earliest incoming projectile and steers away', () => {
  const obs = observe(createGame({ seed: 42 }))[0]!, self = { ...obs.self, x: 100, y: 100, angle: 0 };
  const own = { id: 1, owner: self.id, team: null, x: 90, y: 100, vx: 100, vy: 0, age: 1, bounces: 0, armed: false };
  const far = { ...own, id: 2, owner: 1, x: 60 }, near = { ...far, id: 3, x: 80 };
  expect(incoming({ self, bullets: [own, far, near] })).toBe(near);
  expect(incoming({ self, bullets: [own, { ...far, vx: -100 }] })).toBeNull();
  expect(incoming({ self, bullets: [{ ...own, armed: true }] })?.id).toBe(own.id);
  expect(evade({ ...obs, self, map: { ...obs.map, walls: [] } }, near)).toEqual({ move: 1, turn: 1, fire: false });
});
