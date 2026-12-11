import { describe, expect, it } from 'vitest';
import {
  BASE_RULES, HEADINGS, HZ, IDLE, centerOf, createGame, describeRules, fingerprint, forkGame, observe, packAction,
  placeControlPoint, radians, step, type BulletSnapshot, type GameState, type TankSnapshot,
} from '@ricochet/engine';
import { ObservationV2Schema, RulesDescriptorDto } from '@ricochet/shared';

function park(tank: TankSnapshot, x: number, y: number, heading = 0) {
  Object.assign(tank, { x, y, heading, angle: radians(heading) });
}
function arena() {
  const g = createGame({ seed: 0 });
  park(g.tanks[0]!, 32, 32);
  park(g.tanks[1]!, g.map.width - 32, g.map.height - 32);
  return g;
}
function shot(g: GameState, owner: number, x: number, y: number, overrides: Partial<BulletSnapshot> = {}) {
  const b = { id: ++g.serial, owner, team: null, x, y, vx: 0, vy: 0, age: 0, bounces: 0, armed: false, ...overrides };
  g.bullets.push(b);
  return b;
}
function occupy(g: GameState) {
  const zone = g.zones[0]!;
  park(g.tanks[0]!, zone.x, zone.y);
  const far = g.map.links.map((_, id) => centerOf(g.map, id))
    .sort((a, b) => Math.hypot(b.x - zone.x, b.y - zone.y) - Math.hypot(a.x - zone.x, a.y - zone.y))[0]!;
  park(g.tanks[1]!, far.x, far.y);
  return zone;
}
function advance(g: GameState, ticks: number) { for (let i = 0; i < ticks; i++) step(g, []); }
const trigger = packAction({ fire: true });

describe('5.0 fixed-step physics', () => {
  it('packs analog axes and applies the heading LUT, speed, grid and cooldown', () => {
    expect(packAction({ move: NaN, turn: Infinity })).toBe(IDLE);
    expect(packAction({ move: 2, turn: -4, fire: true })).toBe(65536 + 254);
    const g = arena(), tank = g.tanks[0]!;
    tank.cooldown = 2;
    step(g, [packAction({ move: 1 })]);
    const x = Math.round((32 + 80 / HZ) * 4096) / 4096;
    expect(tank).toMatchObject({ x, y: 32, speed: 80, vx: (x - 32) * HZ, vy: 0, cooldown: 1 });
    expect(tank.stats.distance).toBe(x - 32);
    step(g, [packAction({ move: -1, turn: 1 })]);
    const delta = Math.round(3 * HEADINGS / (2 * Math.PI * HZ));
    expect(tank).toMatchObject({ speed: -80, heading: delta, headingDelta: delta, angle: radians(delta), cooldown: 0 });
  });
  it('slides along a solid face and separates coincident tanks in stable seat order', () => {
    const g = arena(), a = g.tanks[0]!, b = g.tanks[1]!;
    park(a, 14.168, 32, 1536);
    for (let i = 0; i < 5; i++) step(g, [packAction({ move: 1 })]);
    expect(a.x).toBeCloseTo(3.5 + BASE_RULES.tankRadius + 0.001, 3);
    expect(a.y).toBeGreaterThan(36);
    park(a, 32, 32); park(b, 32, 32);
    step(g, []);
    expect(b.x - a.x).toBeCloseTo(2 * BASE_RULES.tankRadius + 0.001, 3);
    expect(a.y).toBe(b.y);
    expect((a.x + b.x) / 2).toBe(32);
  });
  it('reflects the full remaining segment and emits the actual contact normal and serial', () => {
    const g = arena(), b = shot(g, 0, 6.5, 32, { vx: -120 });
    step(g, []);
    expect(b).toMatchObject({ vx: 120, vy: 0, bounces: 1, armed: true, age: 1 });
    expect(b.x).toBeCloseTo(6.5, 5);
    expect(g.events).toEqual([{ type: 'bounce', bulletId: b.id, owner: 0, tick: 1, x: 5.5 + 4 / 2 ** 22, y: 32, nx: 1, ny: 0, bounces: 1 }]);
    expect(g.tanks[0]!.stats.bounces).toBe(1);
  });
  it('clamps a muzzle before a nearby wall, then reflects during the firing tick', () => {
    const g = arena();
    park(g.tanks[0]!, 25, 32, HEADINGS / 2);
    step(g, [trigger]);
    expect(g.events.map(e => e.type)).toEqual(['fire', 'bounce']);
    expect(g.events[0]).toMatchObject({ type: 'fire', count: 1, heading: 2048, y: 32, owner: 0, tick: 1 });
    expect(g.events[0]!.x).toBeCloseTo(5.51, 12);
    expect(g.bullets[0]!.vx).toBe(120);
  });
  it('arms an unreflected self shot after 15 advances and expires at 600', () => {
    const g = arena(), a = g.tanks[0]!, b = shot(g, 0, a.x, a.y);
    advance(g, 14);
    expect(b.armed).toBe(false);
    step(g);
    expect(b.armed).toBe(true);
    expect(a.alive).toBe(true);
    step(g);
    expect(g.eliminations[0]).toMatchObject({ tick: 16, reason: 'self', bulletId: b.id });
    expect(a.stats.selfHits).toBe(1);
    const h = arena();
    shot(h, 0, 32, 32, { age: 599 });
    step(h);
    expect(h.bullets).toHaveLength(0);
  });
  it('permits an immediate self-hit after the first bounce', () => {
    const g = arena();
    park(g.tanks[0]!, 17, 32, HEADINGS / 2);
    step(g, [trigger]);
    expect(g.events.map(e => e.type)).toEqual(['fire', 'bounce', 'hit']);
    expect(g.eliminations[0]).toMatchObject({ tick: 1, owner: 0, target: 0, bulletId: 1, bounces: 1, reason: 'self' });
  });
  it('sweeps a moving tank and credits the earliest impact even when that bullet was inserted last', () => {
    const g = arena(), target = g.tanks[1]!;
    park(target, 32, 96);
    const radius = BASE_RULES.bulletRadius + BASE_RULES.tankRadius;
    const behind = shot(g, 0, 32 - radius - 0.1, 96, { vx: 120, age: 1 });
    // The disk overlaps this shot at t=0 but has left it behind by the end of the tick.
    const first = shot(g, 0, 32 - radius + 0.1, 96, { age: 1 });
    step(g, [IDLE, packAction({ move: 1 })]);
    expect(target.x).toBeGreaterThan(33);
    expect(g.eliminations).toHaveLength(1);
    expect(g.eliminations[0]!.bulletId).toBe(first.id);
    expect(g.eliminations[0]!.bulletId).not.toBe(behind.id);
    expect(g.bullets).toHaveLength(0);
    expect(g.tanks[0]!.stats.kills).toBe(1);
  });
  it('settles exactly 180 ticks after elimination, even past the round limit', () => {
    const g = arena(), target = g.tanks[1]!;
    g.tick = BASE_RULES.tickLimit - 2;
    shot(g, 0, target.x, target.y);
    step(g);
    const deadline = g.tick + 180;
    expect(g.settling).toBe(deadline);
    advance(g, 179);
    expect(g.outcome).toBeNull();
    step(g);
    expect(g.outcome).toEqual({ winner: 0, winnerTeam: null, reason: 'direct', tick: deadline });
    step(g, [trigger]);
    expect(g.tick).toBe(deadline);
  });
  it('keeps simultaneous cross-kills and restarts settlement on a later residual kill', () => {
    for (const gap of [0, 70]) {
      const g = arena(), a = g.tanks[0]!, b = g.tanks[1]!;
      shot(g, 0, b.x, b.y);
      if (gap) advance(g, gap);
      shot(g, 1, a.x, a.y);
      step(g);
      expect(g.eliminations.map(e => [e.owner, e.target])).toEqual([[0, 1], [1, 0]]);
      expect(g.settling).toBe(gap + 181);
      advance(g, 180);
      expect(g.outcome).toEqual({ winner: null, winnerTeam: null, reason: 'mutual', tick: gap + 181 });
    }
  });
  it('draws on tick 3600 when several tanks survive', () => {
    const g = arena();
    advance(g, 3599);
    expect(g.outcome).toBeNull();
    step(g);
    expect(g.outcome).toEqual({ winner: null, winnerTeam: null, reason: 'timeout', tick: 3600 });
  });
});

describe('control-point-ffa', () => {
  it('uses BFS distance spread, then the shortest far trip, then the lowest cell ID', () => {
    const g = createGame({ seed: 0 });
    expect(g.zones[0]).toMatchObject({ id: 'cp-1', kind: 'control_point', cell: 16, targetTicks: 300, radius: 24 });
    const line = { ...g.map, cols: 4, rows: 1, links: [[1], [0, 2], [1, 3], [2]] };
    const tanks = [0, 3].map(i => ({ alive: true, ...centerOf(line, i) }));
    expect(placeControlPoint(line, tanks, 1).cell).toBe(1);
    expect(placeControlPoint(line, [...tanks].reverse(), 1).cell).toBe(1);
    tanks[1]!.alive = false;
    expect(placeControlPoint(line, tanks, 2).cell).toBe(0);
    const grid = { ...g.map, cols: 3, rows: 2, links: [[1, 3], [0, 2, 4], [1, 5], [0, 4], [1, 3, 5], [2, 4]] };
    expect(placeControlPoint(grid, [0, 2].map(i => ({ alive: true, ...centerOf(grid, i) })), 1).cell).toBe(1);
  });
  it('upgrades on the 300th solo frame and only changes the upgraded seat’s rules', () => {
    const g = arena(), zone = occupy(g);
    advance(g, 299);
    expect([zone.heldTicks, g.tanks[0]!.level]).toEqual([299, 1]);
    step(g);
    expect(g.tanks[0]).toMatchObject({ level: 2, maxShots: 15, shotsPerFire: 1, stats: { upgrades: 1 } });
    expect(g.events).toEqual([{ type: 'upgrade', tick: 300, target: 0, level: 2, x: zone.x, y: zone.y }]);
    step(g);
    expect(zone.heldTicks).toBe(0);
    const [a, b] = observe(g);
    expect([a!.rules.maxShots, b!.rules.maxShots]).toEqual([15, 5]);
    const branch = forkGame(ObservationV2Schema.parse(a));
    expect(branch.rules.maxShots).toBe(5);
    expect(branch.zones).toEqual(g.zones);
  });
  it('resets capture on contest, departure and change of occupant', () => {
    const g = arena(), zone = occupy(g), a = g.tanks[0]!, b = g.tanks[1]!;
    advance(g, 7);
    expect(zone.heldTicks).toBe(7);
    park(a, zone.x - 11, zone.y); park(b, zone.x + 11, zone.y);
    step(g);
    expect(zone).toMatchObject({ contested: true, occupant: null, heldTicks: 0 });
    park(a, 32, 32);
    step(g);
    expect(zone).toMatchObject({ contested: false, occupant: 1, heldTicks: 1 });
    park(b, g.map.width - 32, g.map.height - 32);
    step(g);
    expect(zone).toMatchObject({ occupant: null, heldTicks: 0 });
    occupy(g); advance(g, 5);
    park(a, 32, 32); park(b, zone.x, zone.y);
    step(g);
    expect(zone).toMatchObject({ occupant: 1, heldTicks: 1 });
  });
  it('finishes capture at the old site before placing the level-two site on tick 1800', () => {
    const g = arena(), old = occupy(g);
    g.tick = 1799; old.occupant = 0; old.heldTicks = 299;
    const next = placeControlPoint(g.map, g.tanks, 2);
    step(g);
    expect(g.zones).toEqual([next]);
    expect(g.events.map(e => e.type)).toEqual(['upgrade', 'zone_change']);
    expect(g.events[1]).toEqual({ type: 'zone_change', tick: 1800, zoneId: 'cp-2', level: 2, cell: next.cell, x: next.x, y: next.y });
  });
  it('awards level three and fires the center/negative/positive volley only with three free slots', () => {
    const g = arena(), a = g.tanks[0]!;
    g.tick = 1799; step(g); occupy(g); a.level = 2;
    advance(g, 300);
    expect(a).toMatchObject({ level: 3, maxShots: 15, shotsPerFire: 3, volleySpread: 7 * Math.PI / 180 });
    park(a, 32, 32); park(g.tanks[1]!, g.map.width - 32, g.map.height - 32);
    for (let i = 0; i < 13; i++) shot(g, 0, a.x, a.y);
    step(g, [trigger]);
    expect(g.bullets).toHaveLength(13);
    expect(a.cooldown).toBe(0);
    g.bullets.pop();
    step(g, [trigger]);
    expect(g.bullets).toHaveLength(15);
    expect(g.events[0]).toMatchObject({ type: 'fire', owner: 0, count: 3 });
    expect(a.cooldown).toBe(9);
    expect(a.stats.shots).toBe(3);
    const volley = g.bullets.slice(-3), offset = Math.round(7 / 360 * HEADINGS);
    for (const [i, angle] of [0, -radians(offset), radians(offset)].entries()) {
      expect(Math.atan2(volley[i]!.vy, volley[i]!.vx)).toBeCloseTo(angle, 6);
    }
  });
  it('stops capture on the elimination tick and throughout settlement', () => {
    const g = arena(), zone = occupy(g), other = g.tanks[1]!;
    advance(g, 299);
    shot(g, 0, other.x, other.y);
    step(g);
    expect([g.tanks[0]!.level, zone.heldTicks, zone.occupant]).toEqual([1, 0, null]);
    advance(g, 180);
    expect(g.tanks[0]!.stats.upgrades).toBe(0);
  });
  it('describes the same mode config, map sizes and rules that the game uses', () => {
    const d = RulesDescriptorDto.parse(describeRules(undefined, { captureTicks: 12 }));
    expect(d.mode).toMatchObject({ id: 'control-point-ffa', name: '标准据点赛', config: { captureTicks: 12 } });
    expect(d.rules).toMatchObject({ hz: 60, captureTicks: 12, maxShots: 5 });
    expect(d.map.dimensionsByPlayerCount['6']).toEqual([[13, 8]]);
    const g = createGame({ seed: 3, modeConfig: { captureTicks: 12 } });
    occupy(g); advance(g, 12);
    expect(g.tanks[0]!.level).toBe(2);
  });
  it('forks mid-capture from either seat using just the wire zones and mode config', () => {
    const g = createGame({ seed: 0, modeConfig: { captureTicks: 5, controlChangeTick: 8 } });
    occupy(g); advance(g, 4);
    const branches = observe(g).map(view => {
      expect(view.mode).not.toHaveProperty('state');
      return forkGame(ObservationV2Schema.parse(JSON.parse(JSON.stringify(view))));
    });
    for (let i = 0; i < 10; i++) {
      step(g);
      for (const branch of branches) {
        step(branch);
        expect(fingerprint(branch)).toBe(fingerprint(g));
        expect(branch.events).toEqual(g.events);
      }
    }
    expect(g.tanks[0]!.level).toBe(2);
    expect(g.zones[0]!.level).toBe(2);
  });
});
