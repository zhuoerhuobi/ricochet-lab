import {
  DEFAULT_MODE_ID, ENGINE_VERSION, type GameOutcome, type ModeId,
  type ObservationV2, type PhysicsRules, type RulesDescriptorDto, type TankSnapshot,
} from '@ricochet/shared';
import { copyData, freezeData } from './data.js';
import { CELL, MAZE_STYLES, centerOf, createMaze, mazeDimensions } from './maze.js';
import { getMode, type GameState } from './mode.js';
import {
  BASE_RULES, MAX_PLAYERS, MIN_PLAYERS, fire, headingOf, isIndexedMap, moveTanks, radians, resolveProjectiles, wallBins,
} from './physics.js';
export { BASE_RULES, HZ, DECISION_TICKS, MIN_PLAYERS, MAX_PLAYERS, HEADINGS, radians, packAction, IDLE } from './physics.js';

export interface GameOptions {
  seed: number; rotation?: number; players?: number; modeId?: ModeId; modeConfig?: Record<string, unknown>;
}
export function createGame({ seed, rotation = 0, players = 2, modeId = DEFAULT_MODE_ID, modeConfig }: GameOptions): GameState {
  const mode = getMode(modeId);
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('Expected a uint32 seed');
  if (!Number.isSafeInteger(rotation)) throw new RangeError('Expected an integer seat rotation');
  if (!Number.isInteger(players) || players < Math.max(MIN_PLAYERS, mode.playerRange.min)
      || players > Math.min(MAX_PLAYERS, mode.playerRange.max)) throw new RangeError('Unsupported player count for ' + modeId);
  const config = freezeData(copyData({ ...mode.defaultConfig, ...modeConfig }));
  const map = createMaze(seed, players);
  const offset = ((rotation % players) + players) % players;
  const starts = map.spawns.map((_, id) => centerOf(map, map.spawns[(id + offset) % players]!));
  const tanks: TankSnapshot[] = starts.map((p, id) => {
    const enemy = starts.reduce<(typeof p) | null>((closest, other) => {
      if (other === p) return closest;
      return !closest || Math.hypot(other.x - p.x, other.y - p.y) < Math.hypot(closest.x - p.x, closest.y - p.y) ? other : closest;
    }, null)!;
    const heading = headingOf(Math.atan2(enemy.y - p.y, enemy.x - p.x));
    return { id, team: null, ...p, vx: 0, vy: 0, speed: 0, angle: radians(heading), heading, headingDelta: 0,
      cooldown: 0, alive: true, level: 1, maxShots: BASE_RULES.maxShots, shotsPerFire: 1, volleySpread: 0, effects: [],
      stats: { shots: 0, bounces: 0, selfHits: 0, kills: 0, upgrades: 0, distance: 0 } };
  });
  const state = mode.createState({ map, rules: BASE_RULES, config, tanks });
  const game: GameState = { mode, modeConfig: config, ...state, map, bins: wallBins(map), rules: BASE_RULES, tanks,
    bullets: [], tick: 0, serial: 0, settling: null, outcome: null, events: [], eliminations: [] };
  for (const tank of tanks) Object.assign(tank, mode.getLoadout(tank, game));
  return game;
}

export function lastTankStanding(game: Pick<GameState, 'tanks' | 'eliminations' | 'tick' | 'rules' | 'settling'>): GameOutcome | null {
  const last = game.eliminations.at(-1);
  if (last?.tick === game.tick && game.tanks.filter(t => t.alive).length <= 1) game.settling = game.tick + game.rules.settleTicks;
  if (game.settling !== null) {
    if (game.tick < game.settling) return null;
    const winner = game.tanks.find(t => t.alive);
    return { winner: winner?.id ?? null, winnerTeam: winner?.team ?? null, reason: winner ? last!.reason : 'mutual', tick: game.tick };
  }
  return game.tick >= game.rules.tickLimit ? { winner: null, winnerTeam: null, reason: 'timeout', tick: game.tick } : null;
}

export function step(game: GameState, packedActions: readonly number[] = []): void {
  if (game.outcome) return;
  game.tick++;
  game.events.length = 0;
  const { mode } = game;
  mode.onBeforeStep?.(game);
  moveTanks(game, packedActions);
  mode.onAfterMove?.(game);
  for (const tank of game.tanks) {
    if (!tank.alive) continue;
    Object.assign(tank, mode.getLoadout(tank, game));
    if ((packedActions[tank.id] ?? 0) & 65536) fire(game, tank);
  }
  resolveProjectiles(game);
  mode.onAfterStep?.(game);
  game.outcome = mode.evaluateOutcome ? mode.evaluateOutcome(game) : lastTankStanding(game);
}

function wireState(game: GameState) {
  return game.mode.serializeModeState ? game.mode.serializeModeState(game.modeState) : game.modeState;
}
export function observe(game: GameState): ObservationV2[] {
  const tanks = freezeData(copyData(game.tanks));
  const state = wireState(game);
  const mode = freezeData({ id: game.mode.id, name: game.mode.name, config: game.modeConfig,
    ...(state == null ? {} : { state: copyData(state) }) });
  const common = freezeData({
    version: ENGINE_VERSION, mode, tick: game.tick, serial: game.serial, tanks, map: game.map,
    zones: copyData(game.zones), pickups: copyData(game.pickups), bullets: copyData(game.bullets),
    eliminations: copyData(game.eliminations), settling: game.settling, outcome: copyData(game.outcome),
  });
  return tanks.map(self => {
    const enemies = tanks.filter(t => t.alive && t.id !== self.id && (self.team === null || self.team !== t.team));
    enemies.sort((a, b) => Math.hypot(a.x - self.x, a.y - self.y) - Math.hypot(b.x - self.x, b.y - self.y));
    const rules = { ...game.modeConfig, ...game.rules, maxShots: self.maxShots };
    return freezeData({ ...common, rules, self, enemy: enemies[0] ?? null, enemies });
  });
}

function basePhysics(view: ObservationV2['rules']): Readonly<PhysicsRules> {
  const keys = Object.keys(BASE_RULES) as (keyof PhysicsRules)[];
  if (keys.every(k => k === 'maxShots' || view[k] === BASE_RULES[k])) return BASE_RULES;
  return Object.freeze(Object.fromEntries(keys.map(k => [k, k === 'maxShots' ? BASE_RULES.maxShots : view[k]]))) as Readonly<PhysicsRules>;
}
export function forkGame(obs: ObservationV2): GameState {
  const mode = getMode(obs.mode.id), config = freezeData(copyData(obs.mode.config));
  // An observation may have travelled over JSON. Only share geometry indexed by this engine.
  const map = isIndexedMap(obs.map) ? obs.map : freezeData(copyData(obs.map));
  const rules = basePhysics(obs.rules), tanks = copyData(obs.tanks), zones = copyData(obs.zones), pickups = copyData(obs.pickups);
  const wire = copyData(obs.mode.state ?? null);
  const modeState = mode.restoreModeState ? mode.restoreModeState(wire, { map, rules, config, tanks, zones, pickups }) : mode.cloneState(wire);
  return { mode, modeConfig: config, modeState, rules, map, bins: wallBins(map), tanks, zones, pickups,
    bullets: copyData(obs.bullets), eliminations: copyData(obs.eliminations), events: [], tick: obs.tick, serial: obs.serial,
    settling: obs.settling, outcome: copyData(obs.outcome) };
}
export function cloneGame(game: GameState): GameState {
  return { ...game, modeState: game.mode.cloneState(game.modeState), tanks: copyData(game.tanks), bullets: copyData(game.bullets),
    zones: copyData(game.zones), pickups: copyData(game.pickups), eliminations: copyData(game.eliminations),
    events: copyData(game.events), outcome: copyData(game.outcome) };
}

export function fingerprint(game: GameState): string {
  const fields = [game.tick, game.serial, game.outcome, game.settling, game.tanks, game.bullets, game.zones, game.pickups,
    game.eliminations, game.mode.id, game.modeConfig, wireState(game), game.map.seed, game.map.style];
  // Object field insertion order can change at a schema or VM boundary. Array order is significant.
  const bytes = JSON.stringify(fields, (_, v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    const obj = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]]));
  });
  let hash = 2166136261;
  for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function describeRules(modeId: ModeId = DEFAULT_MODE_ID, modeConfig: Record<string, unknown> = {}): RulesDescriptorDto {
  const mode = getMode(modeId), config = copyData({ ...mode.defaultConfig, ...modeConfig });
  const dimensions: Record<string, [number, number][]> = {};
  for (let p = mode.playerRange.min; p <= mode.playerRange.max; p++) {
    const small = mazeDimensions(0, p), large = mazeDimensions(0xffffffff, p);
    dimensions[p] = small[0] === large[0] && small[1] === large[1] ? [small] : [small, large];
  }
  return {
    version: ENGINE_VERSION, mode: { id: mode.id, name: mode.name, playerRange: { ...mode.playerRange },
      defaultConfig: copyData(mode.defaultConfig), config, rules: mode.describeRules(config) },
    rules: { ...config, ...BASE_RULES }, players: { ...mode.playerRange },
    units: { tick: '1/hz 秒', position: '地图单位', speed: '地图单位/秒', angle: '弧度，零向右、顺时针为正', origin: '左上角，x 向右，y 向下' },
    action: { move: '[-1, 1]，正值前进', turn: '[-1, 1]，正值顺时针', fire: '布尔值' },
    map: { cellSize: CELL, styles: [...MAZE_STYLES], dimensionsByPlayerCount: dimensions, dimensionOrder: ['cols', 'rows'] },
    combat: { damage: '默认命中即出局，已发出的炮弹继续运动。炮弹之间互不碰撞。模式可以吸收命中。',
      magazine: '同时在场的本车炮弹数受 maxShots 限制。整个齐射都有空位且冷却完毕才开火。',
      ricochet: '按墙面和圆弧墙角法线反射。同时撞上两个面则反向。maxBounces 为空时仅受寿命限制。',
      selfHit: '自己的炮弹在首次反弹时或达到 selfHitGraceTicks 后可以自伤。' },
    outcome: { victory: '默认剩余至多一车时进入 settleTicks 帧清算。最后一车出局会重新计时，全灭为平。模式可以自定义胜负。',
      timeout: '默认到 tickLimit 仍有多车存活即平局，残弹清算可超过时限。',
      reasons: { direct: '直击', ricochet: '反弹击毁', self: '自伤', mutual: '全灭', timeout: '超时' } },
  };
}
