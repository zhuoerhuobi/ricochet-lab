import { cellAt, centerOf, createMaze, mazeStyle } from './maze.mjs';
import { circleHit, legacyWallHit, reflectWall, wallHit } from './geometry.mjs';
import { advanceControl, loadoutForLevel, placeControlPoint } from './control.mjs';

export const LEGACY_ENGINE = '1.0';
export const PREVIOUS_ENGINE = '2.0';
export const REFERENCE_ENGINE = '3.0';
export const ROUNDED_ENGINE = '4.0';
export const ENGINE = '5.0';
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
export const HZ = 60;
export const DECISION_TICKS = 4;
const OLD_RULES = Object.freeze({
  hz: HZ, decisionTicks: DECISION_TICKS, tickLimit: HZ * 45,
  tankRadius: 12, speed: 118, reverseSpeed: 87, turnSpeed: 3.65, acceleration: 620,
  bulletRadius: 2.6, bulletSpeed: 295, cooldownTicks: 39, maxShots: 4,
  maxBounces: 5, bulletLifeTicks: 240, settleTicks: 0, selfHitGraceTicks: null, muzzleDistance: 7,
});
const CLASSIC_RULES = Object.freeze({
  ...OLD_RULES,
  // Rescale Tank Corridor's 96-unit grid to this engine's 64-unit grid.
  tankRadius: 32 / 3, speed: 80, reverseSpeed: 80, turnSpeed: 3, acceleration: null,
  bulletRadius: 2, bulletSpeed: 120, cooldownTicks: 9, maxShots: 5, muzzleDistance: 24,
  maxBounces: null, bulletLifeTicks: HZ * 10, selfHitGraceTicks: 15, settleTicks: HZ * 3,
});
export const RULES = Object.freeze({
  ...CLASSIC_RULES, tickLimit: HZ * 60, controlChangeTick: HZ * 30, captureTicks: HZ * 5,
  controlRadius: 24, upgradedMaxShots: 15, volleySpread: 7 * Math.PI / 180,
});
const upgradedViewRules = Object.freeze({ ...RULES, maxShots: RULES.upgradedMaxShots });
const roundedWalls = engine => engine === ENGINE || engine === ROUNDED_ENGINE;
const classicPhysics = engine => roundedWalls(engine) || engine === REFERENCE_ENGINE;

function magazineRules(rules, capacity) {
  if (capacity === undefined || capacity === rules.maxShots) return rules;
  if (rules === RULES && capacity === RULES.upgradedMaxShots) return upgradedViewRules;
  if (rules === upgradedViewRules && capacity === RULES.maxShots) return RULES;
  return Object.freeze({ ...rules, maxShots: capacity });
}

const HEADINGS = 4096;
const TWO_PI = Math.PI * 2;
const sin = Float64Array.from({ length: HEADINGS }, (_, i) => Math.round(Math.sin(i * TWO_PI / HEADINGS) * 1e7) / 1e7);
const cosine = heading => sin[(heading + HEADINGS / 4) & (HEADINGS - 1)];
const snap = value => Math.round(value * 4096) / 4096;
const SHOT_GRID = 2 ** 22;
const snapShot = value => Math.round(value * SHOT_GRID) / SHOT_GRID;
const mapBins = new WeakMap();
export const radians = heading => heading * TWO_PI / HEADINGS;

// One integer preserves the exact input used by physics, including analog steering.
export function packAction(action) {
  const axis = v => Math.round(Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0)) * 127) + 127;
  return axis(action?.move) | (axis(action?.turn) << 8) | (action?.fire === true ? 65536 : 0);
}
export const IDLE = packAction({});

function wallBins(map) {
  const cached = mapBins.get(map);
  if (cached) return cached;
  // Per-tick motion is under 5 units. Padding covers a tank radius and separation.
  const pad = OLD_RULES.tankRadius * 2;
  const bins = map.links.map((_, id) => {
    const { x, y } = centerOf(map, id), half = map.cell / 2 + pad;
    return map.walls.filter(w => w.x1 <= x + half && w.x2 >= x - half && w.y1 <= y + half && w.y2 >= y - half);
  });
  mapBins.set(map, bins);
  return bins;
}

export function mazeDimensions(seed, players) {
  const large = seed >= 0x80000000;
  return players === 2 ? (large ? [9, 7] : [7, 5])
    : players > 4 || large ? [13, 8] : [9, 7];
}

export function createGame(seed, rotation = 0, players = 2, engine = ENGINE) {
  const classicRules = classicPhysics(engine);
  const rules = engine === ENGINE ? RULES : classicRules ? CLASSIC_RULES : OLD_RULES;
  const dimensions = classicRules ? mazeDimensions(seed, players) : undefined;
  const map = createMaze(seed, players, dimensions, roundedWalls(engine) ? mazeStyle(seed) : undefined);
  const starts = map.spawns.map((_, seat) => centerOf(map, map.spawns[(seat + Number(rotation)) % players]));
  const tanks = starts.map((p, id) => {
    const enemy = starts.reduce((closest, other) => {
      if (other === p) return closest;
      return !closest || Math.hypot(other.x - p.x, other.y - p.y) < Math.hypot(closest.x - p.x, closest.y - p.y)
        ? other : closest;
    }, null);
    const a = Math.atan2(enemy.y - p.y, enemy.x - p.x);
    return {
      id, x: p.x, y: p.y, heading: Math.round(a * HEADINGS / TWO_PI) & (HEADINGS - 1),
      ...(engine === ENGINE ? loadoutForLevel(1, rules) : {}),
      speed: 0, vx: 0, vy: 0, headingDelta: 0, cooldown: 0, alive: true,
      shots: 0, bounces: 0, selfHits: 0, kills: 0, distance: 0,
    };
  });
  return { engine, rules, map, bins: wallBins(map), tanks, bullets: [], tick: 0, serial: 0,
    controlPoint: engine === ENGINE ? placeControlPoint(map, tanks, 1) : null,
    settling: null, outcome: null, events: [], eliminations: [] };
}

function resolveWalls(game, tank) {
  const walls = game.bins[cellAt(game.map, tank.x, tank.y)];
  const radius = game.rules.tankRadius;
  for (const w of walls) {
    const cx = Math.max(w.x1, Math.min(w.x2, tank.x));
    const cy = Math.max(w.y1, Math.min(w.y2, tank.y));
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

function move(game, tank, input) {
  const rules = game.rules;
  const thrust = ((input & 255) - 127) / 127;
  const steering = (((input >> 8) & 255) - 127) / 127;
  const turnStep = rules.turnSpeed * HEADINGS / (TWO_PI * HZ);
  tank.headingDelta = Math.round(steering * turnStep);
  tank.heading = (tank.heading + tank.headingDelta) & (HEADINGS - 1);
  const target = thrust * (thrust >= 0 ? rules.speed : rules.reverseSpeed);
  if (rules.acceleration === null) tank.speed = target;
  else {
    const acceleration = rules.acceleration / HZ;
    tank.speed = snap(tank.speed + Math.max(-acceleration, Math.min(acceleration, target - tank.speed)));
  }
  tank.x += cosine(tank.heading) * tank.speed / HZ;
  tank.y += sin[tank.heading] * tank.speed / HZ;
  resolveWalls(game, tank);
  if (tank.cooldown > 0) tank.cooldown--;
}

function separatePair(game, a, b) {
  const diameter = game.rules.tankRadius * 2;
  for (let i = 0; i < 3; i++) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const distance = Math.hypot(dx, dy);
    if (distance >= diameter) break;
    const overlap = (diameter - distance + 0.001) / 2;
    const nx = distance > 0 ? dx / distance : 1, ny = distance > 0 ? dy / distance : 0;
    a.x -= nx * overlap; a.y -= ny * overlap;
    b.x += nx * overlap; b.y += ny * overlap;
    resolveWalls(game, a); resolveWalls(game, b);
  }
}

function spawnShot(game, tank, heading) {
  const rules = game.rules;
  const dx = cosine(heading), dy = sin[heading];
  let distance = rules.muzzleDistance;
  if (classicPhysics(game.engine)) {
    const sweep = roundedWalls(game.engine) ? wallHit : legacyWallHit;
    const barrier = sweep(game.map.walls, tank.x, tank.y, dx * distance, dy * distance, rules.bulletRadius);
    if (barrier) distance = Math.max(0, distance * barrier.t - 0.01);
  }
  const x = tank.x + dx * distance, y = tank.y + dy * distance;
  const shot = {
    id: ++game.serial, owner: tank.id, x, y, vx: dx * rules.bulletSpeed, vy: dy * rules.bulletSpeed,
    age: 0, bounces: 0, armed: false,
  };
  game.bullets.push(shot);
  return shot;
}

function fire(game, tank) {
  if (tank.cooldown) return;
  const count = tank.shotsPerFire ?? 1;
  let active = 0;
  for (const shot of game.bullets) if (shot.owner === tank.id) active++;
  if (active + count > (tank.maxShots ?? game.rules.maxShots)) return;
  const center = spawnShot(game, tank, tank.heading);
  if (count === 3) {
    const spread = Math.round(game.rules.volleySpread * HEADINGS / TWO_PI);
    spawnShot(game, tank, (tank.heading - spread) & (HEADINGS - 1));
    spawnShot(game, tank, (tank.heading + spread) & (HEADINGS - 1));
  }
  tank.cooldown = game.rules.cooldownTicks;
  tank.shots += count;
  game.events.push({ type: 'fire', owner: tank.id, count, x: center.x, y: center.y });
}

function advanceBullet(game, shot, hits) {
  const { maxBounces, bulletLifeTicks, selfHitGraceTicks, bulletRadius, tankRadius } = game.rules;
  const hitRadius = tankRadius + bulletRadius;
  const rounded = roundedWalls(game.engine);
  const sweep = rounded ? wallHit : legacyWallHit;
  const roundPosition = rounded ? snapShot : snap;
  const clearance = rounded ? 4 / SHOT_GRID : 0.002;
  let remaining = 1 / HZ;
  // Zero-distance contacts at a wall seam leave the rest of this step for the next tick.
  for (let contact = 0; remaining > 1e-9 && contact < 8; contact++) {
    const dx = shot.vx * remaining, dy = shot.vy * remaining;
    const walls = game.bins[cellAt(game.map, shot.x, shot.y)];
    const wall = sweep(walls, shot.x, shot.y, dx, dy, bulletRadius);
    let target = null, fraction = Infinity;
    for (const tank of game.tanks) {
      if (!tank.alive) continue;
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
        vx: shot.vx, vy: shot.vy,
        tankX: target.x, tankY: target.y, heading: target.heading,
        time: 1 / HZ - remaining + remaining * fraction,
      };
      game.events.push(event);
      hits.push(event);
      return false;
    }
    if (!wall) {
      shot.x = roundPosition(shot.x + dx); shot.y = roundPosition(shot.y + dy);
      break;
    }
    shot.x = roundPosition(shot.x + dx * wall.t + wall.nx * clearance);
    shot.y = roundPosition(shot.y + dy * wall.t + wall.ny * clearance);
    if (rounded) {
      const reflected = reflectWall(shot.vx, shot.vy, wall);
      shot.vx = snapShot(reflected.vx);
      shot.vy = snapShot(reflected.vy);
    } else {
      if (wall.nx) shot.vx *= -1;
      if (wall.ny) shot.vy *= -1;
    }
    shot.armed = true;
    game.events.push({ type: 'bounce', owner: shot.owner, x: shot.x, y: shot.y });
    shot.bounces++;
    if (maxBounces !== null && shot.bounces > maxBounces) return false;
    game.tanks[shot.owner].bounces++;
    remaining *= 1 - wall.t;
  }
  shot.age++;
  if (selfHitGraceTicks !== null && shot.age >= selfHitGraceTicks) shot.armed = true;
  return shot.age < bulletLifeTicks;
}

export function step(game, actions, legacySecond) {
  if (game.outcome) return;
  if (typeof actions === 'number') actions = [actions, legacySecond];
  game.events.length = 0;
  const alive = game.tanks.filter(tank => tank.alive);
  const previous = alive.map(({ x, y }) => ({ x, y }));
  alive.forEach(tank => move(game, tank, actions[tank.id] ?? IDLE));
  for (let a = 0; a < alive.length; a++) {
    for (let b = a + 1; b < alive.length; b++) separatePair(game, alive[a], alive[b]);
  }
  alive.forEach((tank, i) => {
    tank.x = snap(tank.x); tank.y = snap(tank.y);
    const dx = tank.x - previous[i].x, dy = tank.y - previous[i].y;
    tank.vx = dx * HZ; tank.vy = dy * HZ;
    tank.distance += Math.hypot(dx, dy);
  });
  for (const tank of alive) if (actions[tank.id] & 65536) fire(game, tank);
  const hits = [];
  let keep = 0;
  for (const shot of game.bullets) {
    if (advanceBullet(game, shot, hits)) game.bullets[keep++] = shot;
  }
  game.bullets.length = keep;
  game.tick++;
  if (hits.length) {
    hits.sort((u, v) => u.time - v.time);
    let lastReason;
    for (const hit of hits) {
      const victim = game.tanks[hit.target];
      if (!victim.alive) continue;
      victim.alive = false;
      const self = hit.owner === hit.target;
      if (self) victim.selfHits++;
      else game.tanks[hit.owner].kills++;
      lastReason = self ? 'self' : hit.bounces ? 'ricochet' : 'direct';
      game.eliminations.push(Object.freeze({ tick: game.tick, target: hit.target, owner: hit.owner, reason: lastReason }));
    }
    const survivors = alive.filter(tank => tank.alive);
    if (survivors.length <= 1) {
      const winner = survivors[0]?.id ?? null;
      const reason = winner === null ? 'mutual' : lastReason;
      if (game.rules.settleTicks === 0) game.outcome = { winner, reason };
      else game.settling = Object.freeze({ winner, reason, until: game.tick + game.rules.settleTicks });
    }
  }
  if (game.controlPoint) advanceControl(game);
  if (!game.outcome) {
    if (game.settling && game.tick >= game.settling.until) {
      game.outcome = { winner: game.settling.winner, reason: game.settling.reason };
    } else if (!game.settling && game.tick >= game.rules.tickLimit) {
      game.outcome = { winner: null, reason: 'timeout' };
    }
  }
}

export function observe(game) {
  const tanks = Object.freeze(game.tanks.map(t => Object.freeze({ ...t, angle: radians(t.heading) })));
  const bullets = Object.freeze(game.bullets.map(b => Object.freeze({ ...b })));
  const eliminations = Object.freeze([...game.eliminations]);
  const outcome = game.outcome && Object.freeze({ ...game.outcome });
  const controlPoint = game.controlPoint && Object.freeze({ ...game.controlPoint });
  return tanks.map(self => {
    const opponents = tanks.filter(tank => tank.alive && tank.id !== self.id);
    opponents.sort((a, b) => Math.hypot(a.x - self.x, a.y - self.y) - Math.hypot(b.x - self.x, b.y - self.y));
    return Object.freeze({
      engine: game.engine, tick: game.tick, serial: game.serial, map: game.map,
      rules: magazineRules(game.rules, self.maxShots),
      self, enemy: opponents[0] ?? null, enemies: Object.freeze(opponents), tanks, bullets, controlPoint,
      eliminations, outcome, settling: game.settling,
    });
  });
}

// Bots can branch from the same observation using the real movement and ballistics.
export function forkGame({ engine, rules, map, tanks, bullets, controlPoint, tick, serial, outcome, settling, eliminations }) {
  return {
    engine, rules: engine === ENGINE ? magazineRules(rules, RULES.maxShots) : rules, map, bins: wallBins(map),
    tanks: tanks.map(tank => ({ ...tank })),
    bullets: bullets.map(bullet => ({ ...bullet })), tick, serial,
    controlPoint: controlPoint && { ...controlPoint }, outcome, settling, events: [], eliminations: [...eliminations],
  };
}

// A stable digest covers the final simulation state, not only who won the game.
export function fingerprint(game) {
  const fields = [game.tick, game.serial, game.outcome];
  for (const t of game.tanks) fields.push(t.x, t.y, t.heading, t.speed, t.cooldown, t.alive, t.shots, t.bounces, t.selfHits);
  for (const s of game.bullets) fields.push(s.id, s.owner, s.x, s.y, s.vx, s.vy, s.age, s.bounces, s.armed);
  if (game.engine !== LEGACY_ENGINE) fields.push(game.eliminations);
  if (classicPhysics(game.engine)) fields.push(game.settling);
  if (game.controlPoint) {
    const p = game.controlPoint;
    fields.push(p.level, p.cell, p.occupant, p.contested, p.heldTicks);
    for (const tank of game.tanks) fields.push(tank.level, tank.maxShots, tank.shotsPerFire);
  }
  let hash = 2166136261;
  const bytes = JSON.stringify(fields);
  for (let i = 0; i < bytes.length; i++) hash = Math.imul(hash ^ bytes.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}
