import { describe, expect, it } from 'vitest';
import {
  IDLE, ModeRegistry, Replay, cellAt, cloneGame, createGame, describeRules, fingerprint,
  getMode, hasMode, listModes, observe, packAction, registerMode, type GameState, type ModePlugin,
} from '@ricochet/engine';
import { forkGame, step } from '@ricochet/engine/sdk';
import { LiveFrameDto, ObservationV2Schema, RoomWsServerEvent, RulesDescriptorDto } from '@ricochet/shared';
import { roundRecord } from './round.js';

interface ShieldState { collected: Set<number>; absorbed: number; elapsed: number; deaths: number[] }
interface ShieldConfig { deadline: number }
const shield: ModePlugin<ShieldState, ShieldConfig> = {
  id: 'test-shield-pickup', name: 'Shield', playerRange: { min: 2, max: 6 }, defaultConfig: { deadline: 365 },
  createState({ map, tanks }) {
    for (const tank of tanks) tank.team = tank.id % 2;
    const { x, y } = tanks[0]!;
    return { modeState: { collected: new Set(), absorbed: 0, elapsed: 0, deaths: [] }, zones: [],
      pickups: [{ id: 'one', kind: 'shield', cell: cellAt(map, x, y), x, y, radius: 8, ttlTicks: null, meta: { charges: [1] } }] };
  },
  getLoadout: (tank, g) => ({ level: tank.level, maxShots: g.rules.maxShots, shotsPerFire: 1, volleySpread: 0 }),
  cloneState: s => ({ ...s, collected: new Set(s.collected), deaths: [...s.deaths] }),
  serializeModeState: s => ({ ...s, collected: [...s.collected] }),
  restoreModeState(wire) {
    const s = wire as Omit<ShieldState, 'collected'> & { collected: number[] };
    return { ...s, collected: new Set(s.collected) };
  },
  onBeforeStep(g) { g.modeState.elapsed++; },
  onAfterMove(g) {
    const pickup = g.pickups[0];
    if (!pickup) return;
    const tank = g.tanks.find(t => t.alive && Math.hypot(t.x - pickup.x, t.y - pickup.y) <= pickup.radius);
    if (!tank) return;
    g.pickups.shift();
    g.modeState.collected.add(tank.id);
    tank.effects.push({ id: 'shield-1', kind: 'shield', remainingTicks: null, meta: { charges: [1] } });
    const common = { tick: g.tick, target: tank.id, kind: 'shield', x: tank.x, y: tank.y };
    g.events.push({ type: 'pickup', ...common, pickupId: pickup.id }, { type: 'effect', ...common, action: 'applied' });
  },
  onBulletHit(g, hit) {
    const target = g.tanks[hit.target]!;
    if (!target.effects.length) return;
    target.effects.pop();
    g.modeState.absorbed++;
    g.events.push({ type: 'effect', tick: g.tick, target: target.id, kind: 'shield', action: 'absorbed', x: hit.x, y: hit.y });
    return false;
  },
  onTankEliminated(g, e) { g.modeState.deaths.push(e.target); },
  evaluateOutcome(g) {
    const alive = g.tanks.filter(t => t.alive);
    if (new Set(alive.map(t => t.team)).size === 1) {
      const winner = alive[0]!;
      return { winner: null, winnerTeam: winner.team, reason: g.eliminations.at(-1)!.reason, tick: g.tick };
    }
    return g.tick >= g.modeConfig.deadline ? { winner: null, winnerTeam: null, reason: 'timeout', tick: g.tick } : null;
  },
  describeRules: config => ({ shieldCharges: 1, deadline: config.deadline }),
};
registerMode(shield);
function impact(g: GameState) {
  const { x, y } = g.tanks[0]!;
  g.bullets.push({ id: ++g.serial, owner: 1, team: 1, x, y, vx: 0, vy: 0, age: 0, armed: false, bounces: 0 });
}

describe('mode plugins', () => {
  it('registers modes, exposes their metadata and resolves them through the SDK', () => {
    expect(hasMode(shield.id)).toBe(true);
    expect(getMode(shield.id)).toBe(shield);
    expect(listModes().map(m => m.id)).toContain('control-point-ffa');
    const local = new ModeRegistry();
    local.register(shield);
    expect(() => local.register(shield)).toThrow(/already registered/);
    expect(() => local.get('absent')).toThrow(/unknown mode/i);
    expect(RulesDescriptorDto.parse(describeRules(shield.id)).mode.rules).toEqual({ shieldCharges: 1, deadline: 365 });
  });
  it('observes pickups, nested effects and opposing teams, and transports compact live frames', () => {
    const g = createGame({ seed: 8, players: 4, modeId: shield.id });
    const before = observe(g)[0]!;
    expect(before.pickups[0]!.kind).toBe('shield');
    expect(before.enemies.map(t => t.id).sort()).toEqual([1, 3]);
    expect(before.enemy).toBe(before.enemies[0]);
    expect(Object.isFrozen(before.pickups[0]!.meta!['charges'])).toBe(true);
    step(g, [packAction({ fire: true })]);
    expect(g.events.map(e => e.type)).toEqual(['pickup', 'effect', 'fire']);
    expect(g.bullets[0]!.team).toBe(0);
    const after = observe(g)[0]!;
    expect(after.self.effects[0]).toMatchObject({ kind: 'shield' });
    expect(after.pickups).toHaveLength(0);
    expect(before.self.effects).toHaveLength(0);
    expect(Object.isFrozen(after.self.stats)).toBe(true);
    const wire = RoomWsServerEvent.parse({ type: 'frame', frame: { ...after, events: g.events,
      tanks: after.tanks.map(t => ({ ...t, distance: t.stats.distance })) } });
    if (wire.type !== 'frame') throw Error('Expected a frame');
    expect(LiveFrameDto.parse(wire.frame)).toEqual(wire.frame);
    expect(wire.frame.tanks[0]).not.toHaveProperty('stats');
    expect(wire.frame).not.toHaveProperty('map');
  });
  it('absorbs exactly one hit, round-trips mode state through JSON and isolates mutable descendants', () => {
    const g = createGame({ seed: 5, modeId: shield.id });
    step(g);
    impact(g);
    const dto = ObservationV2Schema.parse(JSON.parse(JSON.stringify(observe(g)[1])));
    const branch = forkGame(dto);
    expect(fingerprint(branch)).toBe(fingerprint(g));
    expect((branch.modeState as ShieldState).collected).toBeInstanceOf(Set);
    const charges = branch.tanks[0]!.effects[0]!.meta!['charges'] as number[];
    charges.push(2);
    expect(g.tanks[0]!.effects[0]!.meta!['charges']).toEqual([1]);
    charges.pop();
    step(branch);
    expect(branch.tanks[0]).toMatchObject({ alive: true, effects: [] });
    expect(branch.events.map(e => e.type)).toEqual(['effect']);
    expect(branch.events[0]).toMatchObject({ action: 'absorbed', tick: 2 });
    expect(branch.bullets).toHaveLength(0);
    expect(branch.eliminations).toHaveLength(0);
    expect(g.bullets).toHaveLength(1);
    expect((g.modeState as ShieldState).absorbed).toBe(0);
    step(g);
    expect(fingerprint(g)).toBe(fingerprint(branch));
    impact(branch); step(branch);
    expect(branch.outcome).toEqual({ winner: null, winnerTeam: 1, reason: 'direct', tick: 3 });
    expect((branch.modeState as ShieldState).deaths).toEqual([0]);
    expect(g.outcome).toBeNull();
    const another = cloneGame(g);
    (another.modeState as ShieldState).collected.clear();
    expect((g.modeState as ShieldState).collected.size).toBe(1);
  });
  it('preserves non-JSON internal state in replay checkpoints through the plugin clone hook', () => {
    const g = createGame({ seed: 2, modeId: shield.id });
    while (!g.outcome) step(g);
    const replay = new Replay(roundRecord(g, 0, [[0, IDLE, IDLE]]));
    for (const tick of [360, 120, 240, 1, 365]) {
      const state = replay.seek(tick).modeState as ShieldState;
      expect(state.elapsed).toBe(tick);
      expect(state.collected.has(0)).toBe(true);
    }
    expect(fingerprint(replay.game)).toBe(fingerprint(g));
  });
  it('forks a mode using plain JSON state without installing a codec', () => {
    const plain: ModePlugin<{ nested: number[] }> = {
      id: 'test-json-state', name: 'Plain', defaultConfig: {}, playerRange: { min: 2, max: 2 },
      createState: () => ({ modeState: { nested: [0] }, zones: [], pickups: [] }),
      cloneState: s => ({ nested: [...s.nested] }), onAfterStep: g => { g.modeState.nested.push(g.tick); },
      getLoadout: () => ({ level: 1, shotsPerFire: 1, maxShots: 5, volleySpread: 0 }), describeRules: () => ({}),
    };
    registerMode(plain);
    const g = createGame({ seed: 1, modeId: plain.id });
    step(g);
    const branch = forkGame(JSON.parse(JSON.stringify(observe(g)[0])));
    step(branch);
    expect(branch.modeState).toEqual({ nested: [0, 1, 2] });
    expect(g.modeState).toEqual({ nested: [0, 1] });
  });
});
