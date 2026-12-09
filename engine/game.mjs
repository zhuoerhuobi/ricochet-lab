import { cellAt, centerOf, createMaze } from './maze.mjs';
import { circleHit, wallHit } from './geometry.mjs';

export const ENGINE = '1.0';
export const HZ = 60;
export const DECISION_TICKS = 4;
export const RULES = Object.freeze({
  hz: HZ, decisionTicks: DECISION_TICKS, tickLimit: HZ * 45,
  tankRadius: 12, speed: 118, reverseSpeed: 87, turnSpeed: 3.65,
  bulletRadius: 2.6, bulletSpeed: 295, cooldownTicks: 39, maxShots: 4,
  maxBounces: 5, bulletLifeTicks: 240,
});

const HEADINGS = 4096;
const TWO_PI = Math.PI * 2;
const turnStep = RULES.turnSpeed * HEADINGS / (TWO_PI * HZ);
const sin = Float64Array.from({ length: HEADINGS }, (_, i) => Math.round(Math.sin(i * TWO_PI / HEADINGS) * 1e7) / 1e7);
const cosine = heading => sin[(heading + HEADINGS / 4) & (HEADINGS - 1)];
const snap = value => Math.round(value * 4096) / 4096;
export const radians = heading => heading * TWO_PI / HEADINGS;

// One integer preserves the exact input used by physics, including analog steering.
export function packAction(action) {
  const axis = v => Math.round(Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0)) * 127) + 127;
  return axis(action?.move) | (axis(action?.turn) << 8) | (action?.fire === true ? 65536 : 0);
}
export const IDLE = packAction({});

function wallBins(map) {
  // Per-tick motion is under 5 units. Padding covers a tank radius and separation.
  const pad = RULES.tankRadius * 2;
  return map.links.map((_, id) => {
    const { x, y } = centerOf(map, id), half = map.cell / 2 + pad;
    return map.walls.filter(w => w.x1 <= x + half && w.x2 >= x - half && w.y1 <= y + half && w.y2 >= y - half);
  });
}

export function createGame(seed, swapped = false) {
  const map = createMaze(seed);
  const starts = map.spawns.map(cell => centerOf(map, cell));
  if (swapped) starts.reverse();
  const tanks = starts.map((p, id) => {
    const enemy = starts[1 - id];
    const a = Math.atan2(enemy.y - p.y, enemy.x - p.x);
    return {
      id, x: p.x, y: p.y, heading: Math.round(a * HEADINGS / TWO_PI) & (HEADINGS - 1),
      speed: 0, vx: 0, vy: 0, headingDelta: 0, cooldown: 0, alive: true,
      shots: 0, bounces: 0, selfHits: 0, distance: 0,
    };
  });
  return { map, bins: wallBins(map), tanks, bullets: [], tick: 0, serial: 0, outcome: null, events: [] };
}

function resolveWalls(game, tank) {
  const walls = game.bins[cellAt(game.map, tank.x, tank.y)];
  for (const w of walls) {
    const cx = Math.max(w.x1, Math.min(w.x2, tank.x));
    const cy = Math.max(w.y1, Math.min(w.y2, tank.y));
    const dx = tank.x - cx, dy = tank.y - cy, sq = dx * dx + dy * dy;
    if (sq >= RULES.tankRadius ** 2) continue;
    if (sq > 0) {
      const offset = (RULES.tankRadius + 0.001) / Math.sqrt(sq) - 1;
      tank.x += dx * offset; tank.y += dy * offset;
    } else {
      const distances = [tank.x - w.x1, w.x2 - tank.x, tank.y - w.y1, w.y2 - tank.y];
      const side = distances.indexOf(Math.min(...distances));
      if (side === 0) tank.x = w.x1 - RULES.tankRadius;
      if (side === 1) tank.x = w.x2 + RULES.tankRadius;
      if (side === 2) tank.y = w.y1 - RULES.tankRadius;
      if (side === 3) tank.y = w.y2 + RULES.tankRadius;
    }
  }
}

function move(game, tank, input) {
  const thrust = ((input & 255) - 127) / 127;
  const steering = (((input >> 8) & 255) - 127) / 127;
  tank.headingDelta = Math.round(steering * turnStep);
  tank.heading = (tank.heading + tank.headingDelta) & (HEADINGS - 1);
  const target = thrust * (thrust >= 0 ? RULES.speed : RULES.reverseSpeed);
  const acceleration = 620 / HZ;
  tank.speed = snap(tank.speed + Math.max(-acceleration, Math.min(acceleration, target - tank.speed)));
  tank.x += cosine(tank.heading) * tank.speed / HZ;
  tank.y += sin[tank.heading] * tank.speed / HZ;
  resolveWalls(game, tank);
  if (tank.cooldown > 0) tank.cooldown--;
}

function separateTanks(game) {
  const [a, b] = game.tanks;
  for (let i = 0; i < 3; i++) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const distance = Math.hypot(dx, dy);
    if (distance >= RULES.tankRadius * 2) break;
    const overlap = (RULES.tankRadius * 2 - distance + 0.001) / 2;
    const nx = distance > 0 ? dx / distance : 1, ny = distance > 0 ? dy / distance : 0;
    a.x -= nx * overlap; a.y -= ny * overlap;
    b.x += nx * overlap; b.y += ny * overlap;
    resolveWalls(game, a); resolveWalls(game, b);
  }
}

function fire(game, tank) {
  if (tank.cooldown || game.bullets.filter(b => b.owner === tank.id).length >= RULES.maxShots) return;
  const dx = cosine(tank.heading), dy = sin[tank.heading];
  // The projectile starts inside its own hull and sweeps out through the muzzle.
  // Firing into a nearby wall therefore rebounds on the near side of the wall.
  const x = tank.x + dx * 7, y = tank.y + dy * 7;
  game.bullets.push({
    id: ++game.serial, owner: tank.id, x, y, vx: dx * RULES.bulletSpeed, vy: dy * RULES.bulletSpeed,
    age: 0, bounces: 0, armed: false,
  });
  tank.cooldown = RULES.cooldownTicks;
  tank.shots++;
  game.events.push({ type: 'fire', owner: tank.id, x, y });
}

function advanceBullet(game, shot, hits) {
  const hitRadius = RULES.tankRadius + RULES.bulletRadius;
  let remaining = 1 / HZ;
  while (remaining > 1e-9) {
    const dx = shot.vx * remaining, dy = shot.vy * remaining;
    const walls = game.bins[cellAt(game.map, shot.x, shot.y)];
    const wall = wallHit(walls, shot.x, shot.y, dx, dy, RULES.bulletRadius);
    let target = null, fraction = Infinity;
    for (const tank of game.tanks) {
      if (tank.id === shot.owner && !shot.armed) continue;
      // Existing projectiles and tanks traverse this interval together.
      const tx = shot.age > 0 ? tank.vx * remaining : 0;
      const ty = shot.age > 0 ? tank.vy * remaining : 0;
      const t = circleHit(shot.x, shot.y, dx - tx, dy - ty, tank.x - tx, tank.y - ty, hitRadius);
      if (t < fraction) { fraction = t; target = tank; }
    }
    if (target && fraction < (wall?.t ?? Infinity)) {
      const event = {
        type: 'hit', owner: shot.owner, target: target.id, bounces: shot.bounces,
        x: shot.x + dx * fraction, y: shot.y + dy * fraction,
        time: 1 / HZ - remaining + remaining * fraction,
      };
      game.events.push(event);
      hits.push(event);
      return false;
    }
    if (!wall) {
      shot.x = snap(shot.x + dx); shot.y = snap(shot.y + dy);
      break;
    }
    shot.x = snap(shot.x + dx * wall.t + wall.nx * 0.002);
    shot.y = snap(shot.y + dy * wall.t + wall.ny * 0.002);
    if (wall.nx) shot.vx *= -1;
    if (wall.ny) shot.vy *= -1;
    shot.armed = true;
    game.events.push({ type: 'bounce', owner: shot.owner, x: shot.x, y: shot.y });
    if (++shot.bounces > RULES.maxBounces) return false;
    game.tanks[shot.owner].bounces++;
    remaining *= 1 - wall.t;
  }
  return ++shot.age < RULES.bulletLifeTicks;
}

export function step(game, a, b) {
  if (game.outcome) return;
  game.events.length = 0;
  const [first, second] = game.tanks;
  const ax = first.x, ay = first.y, bx = second.x, by = second.y;
  move(game, first, a); move(game, second, b);
  separateTanks(game);
  for (const tank of game.tanks) {
    tank.x = snap(tank.x); tank.y = snap(tank.y);
    const dx = tank.x - (tank.id === 0 ? ax : bx), dy = tank.y - (tank.id === 0 ? ay : by);
    tank.vx = dx * HZ; tank.vy = dy * HZ;
    tank.distance += Math.hypot(dx, dy);
  }
  if (a & 65536) fire(game, first);
  if (b & 65536) fire(game, second);
  const hits = [];
  let keep = 0;
  for (const shot of game.bullets) {
    if (advanceBullet(game, shot, hits)) game.bullets[keep++] = shot;
  }
  game.bullets.length = keep;
  game.tick++;
  if (hits.length) {
    hits.sort((u, v) => u.time - v.time);
    for (const hit of hits) {
      const victim = game.tanks[hit.target];
      if (!victim.alive) continue;
      victim.alive = false;
      if (hit.owner === hit.target) victim.selfHits++;
    }
    const winner = first.alive ? 0 : second.alive ? 1 : null;
    const hit = hits[0];
    const reason = winner === null ? 'mutual' : hit.owner === hit.target ? 'self' : hit.bounces ? 'ricochet' : 'direct';
    game.outcome = { winner, reason };
  } else if (game.tick >= RULES.tickLimit) {
    game.outcome = { winner: null, reason: 'timeout' };
  }
}

export function observe(game) {
  const tanks = game.tanks.map(t => Object.freeze({
    id: t.id, x: t.x, y: t.y, vx: t.vx, vy: t.vy, angle: radians(t.heading), cooldown: t.cooldown,
  }));
  const bullets = Object.freeze(game.bullets.map(b => Object.freeze({ ...b })));
  return tanks.map((self, id) => Object.freeze({
    tick: game.tick, map: game.map, rules: RULES, self, enemy: tanks[1 - id], bullets,
  }));
}

// A stable digest covers the final simulation state, not only who won the game.
export function fingerprint(game) {
  const fields = [game.tick, game.serial, game.outcome];
  for (const t of game.tanks) fields.push(t.x, t.y, t.heading, t.speed, t.cooldown, t.alive, t.shots, t.bounces, t.selfHits);
  for (const s of game.bullets) fields.push(s.id, s.owner, s.x, s.y, s.vx, s.vy, s.age, s.bounces, s.armed);
  let hash = 2166136261;
  const bytes = JSON.stringify(fields);
  for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}
