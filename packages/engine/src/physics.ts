import type { ActionInput, BulletSnapshot, PhysicsRules, TankSnapshot } from '@ricochet/shared';
import { circleHit, reflectWall, wallHit } from './geometry.js';
import { cellAt, centerOf, type ArenaMap } from './maze.js';
import type { GameState, HitEvent } from './mode.js';

export const HZ = 60, DECISION_TICKS = 4, MIN_PLAYERS = 2, MAX_PLAYERS = 6, HEADINGS = 4096;
export const BASE_RULES: Readonly<PhysicsRules> = Object.freeze({
  hz: HZ, decisionTicks: DECISION_TICKS, tickLimit: HZ * 60,
  tankRadius: 32 / 3, speed: 80, reverseSpeed: 80, turnSpeed: 3,
  bulletRadius: 2, bulletSpeed: 120, cooldownTicks: 9, maxShots: 5, muzzleDistance: 24,
  maxBounces: null, bulletLifeTicks: HZ * 10, selfHitGraceTicks: 15, settleTicks: HZ * 3,
});
const TWO_PI = Math.PI * 2;
const sin = Float64Array.from({ length: HEADINGS }, (_, i) => Math.round(Math.sin(i * TWO_PI / HEADINGS) * 1e7) / 1e7);
const cosine = (heading: number) => sin[(heading + HEADINGS / 4) & (HEADINGS - 1)]!;
const snap = (v: number) => Math.round(v * 4096) / 4096;
const SHOT_GRID = 2 ** 22;
const snapShot = (v: number) => Math.round(v * SHOT_GRID) / SHOT_GRID;
export const radians = (heading: number) => heading * TWO_PI / HEADINGS;
export const headingOf = (angle: number) => Math.round(angle * HEADINGS / TWO_PI) & (HEADINGS - 1);

export function packAction(action?: ActionInput | null) {
  const axis = (v?: number) => Math.round(Math.max(-1, Math.min(1, v !== undefined && Number.isFinite(v) ? v : 0)) * 127) + 127;
  return axis(action?.move) | (axis(action?.turn) << 8) | (action?.fire === true ? 65536 : 0);
}
export const IDLE = packAction();

const binsByMap = new WeakMap<ArenaMap, GameState['bins']>();
export function wallBins(map: ArenaMap) {
  const cached = binsByMap.get(map);
  if (cached) return cached;
  const bins = Object.freeze(map.links.map((_, id) => {
    const { x, y } = centerOf(map, id), half = map.cell / 2 + 24;
    return Object.freeze(map.walls.filter(w => w.x1 <= x + half && w.x2 >= x - half && w.y1 <= y + half && w.y2 >= y - half));
  }));
  binsByMap.set(map, bins);
  return bins;
}
export const isIndexedMap = (map: ArenaMap) => binsByMap.has(map);

function resolveWalls(game: GameState, tank: TankSnapshot) {
  const radius = game.rules.tankRadius;
  for (const w of game.bins[cellAt(game.map, tank.x, tank.y)]!) {
    const cx = Math.max(w.x1, Math.min(w.x2, tank.x)), cy = Math.max(w.y1, Math.min(w.y2, tank.y));
    const dx = tank.x - cx, dy = tank.y - cy, sq = dx * dx + dy * dy;
    if (sq >= radius ** 2) continue;
    if (sq > 0) {
      const offset = (radius + 0.001) / Math.sqrt(sq) - 1;
      tank.x += dx * offset; tank.y += dy * offset;
    } else {
      const distances = [tank.x - w.x1, w.x2 - tank.x, tank.y - w.y1, w.y2 - tank.y];
      const side = distances.indexOf(Math.min(...distances));
      if (side === 0) tank.x = w.x1 - radius;
      if (side === 1) tank.x = w.x2 + radius;
      if (side === 2) tank.y = w.y1 - radius;
      if (side === 3) tank.y = w.y2 + radius;
    }
  }
}
function move(game: GameState, tank: TankSnapshot, input: number) {
  const rules = game.rules;
  const thrust = ((input & 255) - 127) / 127, steering = (((input >> 8) & 255) - 127) / 127;
  const turnStep = rules.turnSpeed * HEADINGS / (TWO_PI * HZ);
  tank.headingDelta = Math.round(steering * turnStep);
  tank.heading = (tank.heading + tank.headingDelta) & (HEADINGS - 1);
  tank.angle = radians(tank.heading);
  tank.speed = thrust * (thrust >= 0 ? rules.speed : rules.reverseSpeed);
  tank.x += cosine(tank.heading) * tank.speed / HZ;
  tank.y += sin[tank.heading]! * tank.speed / HZ;
  resolveWalls(game, tank);
  if (tank.cooldown > 0) tank.cooldown--;
}
function separatePair(game: GameState, a: TankSnapshot, b: TankSnapshot) {
  const diameter = game.rules.tankRadius * 2;
  for (let i = 0; i < 3; i++) {
    const dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy);
    if (distance >= diameter) break;
    const overlap = (diameter - distance + 0.001) / 2;
    const nx = distance > 0 ? dx / distance : 1, ny = distance > 0 ? dy / distance : 0;
    a.x -= nx * overlap; a.y -= ny * overlap;
    b.x += nx * overlap; b.y += ny * overlap;
    resolveWalls(game, a); resolveWalls(game, b);
  }
}
export function moveTanks(game: GameState, actions: readonly number[]) {
  const alive = game.tanks.filter(t => t.alive);
  const previous = alive.map(({ x, y }) => ({ x, y }));
  for (const tank of alive) move(game, tank, actions[tank.id] ?? IDLE);
  for (let a = 0; a < alive.length; a++) {
    for (let b = a + 1; b < alive.length; b++) separatePair(game, alive[a]!, alive[b]!);
  }
  alive.forEach((tank, i) => {
    tank.x = snap(tank.x); tank.y = snap(tank.y);
    const dx = tank.x - previous[i]!.x, dy = tank.y - previous[i]!.y;
    tank.vx = dx * HZ; tank.vy = dy * HZ;
    tank.stats.distance += Math.hypot(dx, dy);
  });
}

function spawnShot(game: GameState, tank: TankSnapshot, heading: number) {
  const dx = cosine(heading), dy = sin[heading]!, rules = game.rules;
  let distance = rules.muzzleDistance;
  const barrier = wallHit(game.map.walls, tank.x, tank.y, dx * distance, dy * distance, rules.bulletRadius);
  if (barrier) distance = Math.max(0, distance * barrier.t - 0.01);
  const shot: BulletSnapshot = { id: ++game.serial, owner: tank.id, team: tank.team,
    x: tank.x + dx * distance, y: tank.y + dy * distance, vx: dx * rules.bulletSpeed, vy: dy * rules.bulletSpeed,
    age: 0, bounces: 0, armed: false };
  game.bullets.push(shot);
  return shot;
}
export function fire(game: GameState, tank: TankSnapshot) {
  if (tank.cooldown) return;
  const count = tank.shotsPerFire;
  let active = 0;
  for (const shot of game.bullets) if (shot.owner === tank.id) active++;
  if (active + count > tank.maxShots) return;
  // 5.0 gives the center projectile the first serial, followed by the negative and positive offsets.
  const spread = tank.volleySpread * HEADINGS / TWO_PI;
  let first = count % 2 ? spawnShot(game, tank, tank.heading) : undefined;
  for (let i = 0; i < Math.floor(count / 2); i++) {
    const offset = Math.round(spread * (2 * i + (count % 2 ? 2 : 1)) / (count - 1));
    const left = spawnShot(game, tank, (tank.heading - offset) & (HEADINGS - 1));
    first ??= left;
    spawnShot(game, tank, (tank.heading + offset) & (HEADINGS - 1));
  }
  tank.cooldown = game.rules.cooldownTicks;
  tank.stats.shots += count;
  game.events.push({ type: 'fire', tick: game.tick, owner: tank.id, count, x: first!.x, y: first!.y, heading: tank.heading });
}

interface TimedHit { time: number; event: HitEvent }
function advanceBullet(game: GameState, shot: BulletSnapshot, hits: TimedHit[]) {
  const { maxBounces, bulletLifeTicks, selfHitGraceTicks, bulletRadius, tankRadius } = game.rules;
  const hitRadius = tankRadius + bulletRadius, clearance = 4 / SHOT_GRID;
  let remaining = 1 / HZ;
  for (let contact = 0; remaining > 1e-9 && contact < 8; contact++) {
    const dx = shot.vx * remaining, dy = shot.vy * remaining;
    const wall = wallHit(game.bins[cellAt(game.map, shot.x, shot.y)]!, shot.x, shot.y, dx, dy, bulletRadius);
    let target: TankSnapshot | null = null, fraction = Infinity;
    for (const tank of game.tanks) {
      if (!tank.alive || (tank.id === shot.owner && !shot.armed)) continue;
      const tx = shot.age > 0 ? tank.vx * remaining : 0, ty = shot.age > 0 ? tank.vy * remaining : 0;
      const t = circleHit(shot.x, shot.y, dx - tx, dy - ty, tank.x - tx, tank.y - ty, hitRadius);
      if (t < fraction) { fraction = t; target = tank; }
    }
    if (target && fraction < (wall?.t ?? Infinity)) {
      hits.push({ time: 1 / HZ - remaining + remaining * fraction, event: {
        type: 'hit', tick: game.tick, owner: shot.owner, target: target.id, bulletId: shot.id, bounces: shot.bounces,
        reason: shot.owner === target.id ? 'self' : shot.bounces ? 'ricochet' : 'direct',
        x: shot.x + dx * fraction, y: shot.y + dy * fraction, vx: shot.vx, vy: shot.vy,
        tankX: target.x, tankY: target.y, heading: target.heading,
      } });
      return false;
    }
    if (!wall) {
      shot.x = snapShot(shot.x + dx); shot.y = snapShot(shot.y + dy);
      break;
    }
    shot.x = snapShot(shot.x + dx * wall.t + wall.nx * clearance);
    shot.y = snapShot(shot.y + dy * wall.t + wall.ny * clearance);
    const reflected = reflectWall(shot.vx, shot.vy, wall);
    shot.vx = snapShot(reflected.vx); shot.vy = snapShot(reflected.vy);
    shot.armed = true; shot.bounces++;
    game.events.push({ type: 'bounce', tick: game.tick, bulletId: shot.id, owner: shot.owner, x: shot.x, y: shot.y,
      nx: wall.nx, ny: wall.ny, bounces: shot.bounces });
    if (maxBounces !== null && shot.bounces > maxBounces) return false;
    game.tanks[shot.owner]!.stats.bounces++;
    remaining *= 1 - wall.t;
  }
  shot.age++;
  if (shot.age >= selfHitGraceTicks) shot.armed = true;
  return shot.age < bulletLifeTicks;
}
export function resolveProjectiles(game: GameState) {
  const hits: TimedHit[] = [];
  let keep = 0;
  for (const shot of game.bullets) if (advanceBullet(game, shot, hits)) game.bullets[keep++] = shot;
  game.bullets.length = keep;
  // Trace against the same alive set, then apply impacts in time order. Dead owners' shots still count.
  hits.sort((a, b) => a.time - b.time);
  for (const { event } of hits) {
    const victim = game.tanks[event.target]!;
    if (!victim.alive || game.mode.onBulletHit?.(game, event) === false) continue;
    victim.alive = false;
    if (event.reason === 'self') victim.stats.selfHits++;
    else game.tanks[event.owner]!.stats.kills++;
    const { tick, target, owner, bulletId, bounces, reason, x, y } = event;
    const elimination = { tick, target, owner, bulletId, bounces, reason, x, y };
    game.eliminations.push(elimination);
    game.events.push(event);
    game.mode.onTankEliminated?.(game, elimination);
  }
}
