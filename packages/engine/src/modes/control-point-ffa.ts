import { DEFAULT_MODE_ID, type TankLoadout, type TankSnapshot, type ZoneState } from '@ricochet/shared';
import { cellAt, centerOf, type ArenaMap } from '../maze.js';
import type { ModePlugin } from '../mode.js';
import { BASE_RULES } from '../physics.js';

export const CONTROL_DEFAULTS = Object.freeze({
  controlChangeTick: 1800, captureTicks: 300, controlRadius: 24, upgradedMaxShots: 15, volleySpread: 7 * Math.PI / 180,
});
export type ControlPointConfig = { [K in keyof typeof CONTROL_DEFAULTS]: number };
const distanceTables = new WeakMap<ArenaMap, Map<number, Int16Array>>();

function distances(map: ArenaMap, start: number) {
  let table = distanceTables.get(map);
  if (!table) { table = new Map(); distanceTables.set(map, table); }
  const cached = table.get(start);
  if (cached) return cached;
  const result = new Int16Array(map.links.length).fill(-1), queue = [start];
  result[start] = 0;
  for (let i = 0; i < queue.length; i++) {
    const from = queue[i]!;
    for (const next of map.links[from]!) {
      if (result[next] !== -1) continue;
      result[next] = result[from]! + 1;
      queue.push(next);
    }
  }
  table.set(start, result);
  return result;
}

export function placeControlPoint(map: ArenaMap, tanks: readonly Pick<TankSnapshot, 'alive' | 'x' | 'y'>[],
  level: number, config: ControlPointConfig = CONTROL_DEFAULTS): ZoneState {
  const routes = tanks.filter(t => t.alive).map(t => distances(map, cellAt(map, t.x, t.y)));
  let cell = 0, smallestSpread = Infinity, shortestTrip = Infinity;
  for (let id = 0; id < map.links.length; id++) {
    let near = Infinity, far = 0;
    for (const route of routes) { near = Math.min(near, route[id]!); far = Math.max(far, route[id]!); }
    const spread = far - near;
    if (spread < smallestSpread || (spread === smallestSpread && far < shortestTrip)) {
      cell = id; smallestSpread = spread; shortestTrip = far;
    }
  }
  return { id: 'cp-' + level, kind: 'control_point', level, cell, ...centerOf(map, cell), radius: config.controlRadius,
    occupant: null, occupantTeam: null, contested: false, heldTicks: 0, targetTicks: config.captureTicks };
}

export function loadoutForLevel(level: number, baseMaxShots: number, config: ControlPointConfig): TankLoadout {
  return { level, maxShots: level === 1 ? baseMaxShots : config.upgradedMaxShots,
    shotsPerFire: level === 3 ? 3 : 1, volleySpread: level === 3 ? config.volleySpread : 0 };
}

export const controlPointFfa: ModePlugin<null, ControlPointConfig> = {
  id: DEFAULT_MODE_ID, name: '标准据点赛', playerRange: { min: 2, max: 6 }, defaultConfig: CONTROL_DEFAULTS,
  createState: ({ map, tanks, config }) => ({ modeState: null, zones: [placeControlPoint(map, tanks, 1, config)], pickups: [] }),
  cloneState: () => null,
  getLoadout: (tank, game) => loadoutForLevel(tank.level, game.rules.maxShots, game.modeConfig),
  onAfterStep(game) {
    const point = game.zones[0]!, { tanks, modeConfig: config } = game;
    let occupant: TankSnapshot | null = null, contested = false;
    // An elimination on this very tick already stops capture, before outcome evaluation sets the deadline.
    if (game.settling === null && tanks.filter(t => t.alive).length > 1) {
      for (const tank of tanks) {
        if (!tank.alive || (tank.x - point.x) ** 2 + (tank.y - point.y) ** 2 > point.radius ** 2) continue;
        if (occupant) { contested = true; occupant = null; break; }
        occupant = tank;
      }
    }
    const id = occupant?.id ?? null;
    if (id !== point.occupant || !occupant || occupant.level > point.level) point.heldTicks = 0;
    point.occupant = id;
    point.occupantTeam = occupant?.team ?? null;
    point.contested = contested;
    if (occupant && occupant.level <= point.level && ++point.heldTicks === point.targetTicks) {
      Object.assign(occupant, loadoutForLevel(point.level + 1, game.rules.maxShots, config));
      occupant.stats.upgrades++;
      point.heldTicks = 0;
      game.events.push({ type: 'upgrade', tick: game.tick, target: occupant.id, level: occupant.level, x: occupant.x, y: occupant.y });
    }
    if (game.tick === config.controlChangeTick && tanks.some(t => t.alive)) {
      const next = placeControlPoint(game.map, tanks, 2, config);
      game.zones[0] = next;
      game.events.push({ type: 'zone_change', tick: game.tick, zoneId: next.id, level: next.level, cell: next.cell, x: next.x, y: next.y });
    }
  },
  describeRules(config) {
    return {
      placement: '按存活坦克的最短通路，依次最小化距离差、最远距离、格号。',
      capture: '一辆存活坦克独占圈内才累计 heldTicks。争夺、离圈、换人和换点重置进度。残弹结算期间停止升级。',
      reward: '独占满 captureTicks 升到据点等级 + 1。controlChangeTick 当帧先结算一级据点，再放置二级据点。',
      loadouts: [1, 2, 3].map(level => loadoutForLevel(level, BASE_RULES.maxShots, config)),
    };
  },
};
