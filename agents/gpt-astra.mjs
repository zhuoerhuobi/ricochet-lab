import {
  canSee, cellAt, centerOf, clamp, forkGame, IDLE, packAction, shortestAngle, step, wallHit,
} from 'ricochet-lab/bot';

export const name = 'GPT Astra';

const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const bearing = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const horizon = 72;

// Each maneuver can be issued in whole decision intervals, including its braking point.
function maneuver(move, turn = 0, bend = 0, stop = Infinity) {
  return { move, turn, bend, stop, curve: packAction({ move, turn }), straight: packAction({ move }) };
}

function inputAt(plan, elapsed) {
  if (elapsed >= plan.stop) return IDLE;
  return elapsed < plan.bend ? plan.curve : plan.straight;
}

function commandAt(plan, elapsed) {
  return {
    move: elapsed < plan.stop ? plan.move : 0,
    turn: elapsed < Math.min(plan.bend, plan.stop) ? plan.turn : 0,
    fire: false,
  };
}

function steer(obs, angle, move) {
  const delta = shortestAngle(angle - obs.self.angle);
  const block = obs.rules.decisionTicks;
  const perBlock = obs.rules.turnSpeed * block / obs.rules.hz;
  const blocks = Math.max(1, Math.ceil(Math.abs(delta) / perBlock));
  return maneuver(move, delta / (blocks * perBlock), blocks * block);
}

function distancesTo(map, goal, memory) {
  const cache = memory.routes ??= new Map();
  if (cache.has(goal)) return cache.get(goal);
  const hops = new Int16Array(map.links.length).fill(-1);
  const queue = [goal];
  hops[goal] = 0;
  for (let i = 0; i < queue.length; i++) {
    for (const next of map.links[queue[i]]) {
      if (hops[next] >= 0) continue;
      hops[next] = hops[queue[i]] + 1;
      queue.push(next);
    }
  }
  cache.set(goal, hops);
  return hops;
}

function approach(obs, enemy, hops) {
  const { map, self, rules } = obs;
  let cell = cellAt(map, self.x, self.y);
  let waypoint = centerOf(map, cell);
  for (let i = 0; i < 4 && hops[cell] > 0; i++) {
    let best = null, cost = Infinity;
    for (const next of map.links[cell]) {
      if (hops[next] !== hops[cell] - 1) continue;
      const point = centerOf(map, next);
      if (!canSee(map, self, point, rules.tankRadius + 0.4)) continue;
      const score = distance(point, enemy) - 9 * map.links[next].length;
      if (score < cost) { best = next; cost = score; }
    }
    if (best === null) break;
    cell = best;
    waypoint = centerOf(map, cell);
  }
  let angle = bearing(self, waypoint), delta = shortestAngle(angle - self.angle);
  const gear = Math.abs(delta) > 1.88 ? -1 : 1;
  if (gear < 0) { angle += Math.PI; delta = shortestAngle(angle - self.angle); }
  return steer(obs, angle, gear * clamp(1.35 * Math.cos(delta), 0, 1));
}

function leadPoint(obs, enemy, length) {
  const { rules, self, map } = obs;
  const limit = Math.abs(enemy.headingDelta) > 10 ? 0.42 : 0.92;
  let time = clamp((length - rules.muzzleDistance) / rules.bulletSpeed, 0, limit);
  // One correction for a target approaching or running away from the muzzle.
  const future = { x: enemy.x + enemy.vx * time, y: enemy.y + enemy.vy * time };
  time = clamp(time + (distance(self, future) - distance(self, enemy)) / rules.bulletSpeed, 0, limit);
  const dx = enemy.vx * time, dy = enemy.vy * time;
  const wall = wallHit(map.walls, enemy.x, enemy.y, dx, dy, rules.tankRadius);
  const fraction = wall?.t ?? 1;
  return { x: enemy.x + dx * fraction, y: enemy.y + dy * fraction };
}

function bankShot(obs, target) {
  const { self, map, rules } = obs;
  const radius = rules.bulletRadius;
  let best = null, limit = 265;
  for (const wall of map.walls) {
    const horizontal = wall.horizontal;
    const from = horizontal ? self.y : self.x, to = horizontal ? target.y : target.x;
    const lo = horizontal ? wall.y1 : wall.x1, hi = horizontal ? wall.y2 : wall.x2;
    const plane = from < lo ? lo - radius : hi + radius;
    if ((from - plane) * (to - plane) <= 0) continue;
    const dx = (horizontal ? target.x : 2 * plane - target.x) - self.x;
    const dy = (horizontal ? 2 * plane - target.y : target.y) - self.y;
    const fraction = (plane - from) / (horizontal ? dy : dx);
    const x = self.x + dx * fraction, y = self.y + dy * fraction;
    const along = horizontal ? x : y;
    if (along <= (horizontal ? wall.x1 : wall.y1) + 1 || along >= (horizontal ? wall.x2 : wall.y2) - 1) continue;
    const length = Math.hypot(dx, dy);
    if (length >= limit || length * fraction < rules.tankRadius + 2 * radius) continue;
    const hit = wallHit(map.walls, self.x, self.y, dx, dy, radius);
    if (!hit || hit.joint || Math.abs(hit.t - fraction) > 1e-6) continue;
    if (!canSee(map, { x: x + hit.nx * 0.01, y: y + hit.ny * 0.01 }, target, radius)) continue;
    best = { angle: Math.atan2(dy, dx), length, bank: true };
    limit = length;
  }
  return best;
}

function engagement(obs, memory, loaded) {
  const { self, map, rules } = obs;
  const here = cellAt(map, self.x, self.y);
  let best = null, bestCost = Infinity, exposed = 0;
  for (const enemy of obs.enemies) {
    const range = distance(self, enemy);
    const hops = distancesTo(map, cellAt(map, enemy.x, enemy.y), memory);
    const facing = Math.abs(shortestAngle(bearing(enemy, self) - enemy.angle));
    let shot = null;
    if (canSee(map, self, enemy, rules.bulletRadius)) {
      if (range < 220) exposed++;
      const lead = leadPoint(obs, enemy, range);
      const target = canSee(map, self, lead, rules.bulletRadius) ? lead : enemy;
      shot = { angle: bearing(self, target), length: distance(self, target), bank: false };
    } else if (range < 245) {
      shot = bankShot(obs, leadPoint(obs, enemy, range + 42));
    }
    const cost = (shot
      ? shot.length + (shot.bank ? 40 : 0) + 17 * Math.abs(shortestAngle(shot.angle - self.angle))
      : 105 + hops[here] * map.cell + 0.18 * range)
      - 7 * facing - (memory.target === enemy.id ? 14 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = { enemy, range, hops, shot, facing };
    }
  }
  const { enemy, range, hops, shot, facing } = best;
  memory.target = enemy.id;
  if (!shot || (shot.bank && loaded >= 3)) return { plan: approach(obs, enemy, hops), shot };
  if (shot.bank) return { plan: steer(obs, shot.angle, 0), shot };

  const late = obs.tick > rules.tickLimit * 0.75;
  const desired = (facing < 1 ? 109 : 67) + (exposed > 1 ? 29 : 0) - (late ? 17 : 0);
  const thrust = clamp((range - desired) / 39, -1, 1) * Math.cos(shot.angle - self.angle);
  return { plan: steer(obs, shot.angle, thrust), shot };
}

// With no hulls to absorb it, a projectile has one deterministic path up to expiry.
// Cache that path once and consult it only while the real projectile is still present.
function traceBullet(obs, bullet) {
  const sim = forkGame({ ...obs, bullets: [bullet] });
  for (const tank of sim.tanks) tank.alive = false;
  sim.tick = 0;
  const b = sim.bullets[0], life = obs.rules.bulletLifeTicks - b.age;
  const x = new Float32Array(life + 1), y = new Float32Array(life + 1);
  x[0] = b.x; y[0] = b.y;
  let armed = bullet.owner !== obs.self.id || bullet.armed ? 0 : Infinity;
  let end = 0;
  while (end < life && sim.bullets.length) {
    step(sim, []);
    end++;
    x[end] = b.x; y[end] = b.y;
    if (b.armed && armed === Infinity) armed = end;
  }
  return { tick: obs.tick, x, y, armed, end };
}

function dangerField(obs, memory, ticks) {
  const { self, rules, map } = obs;
  const cache = memory.traces ??= new Map();
  const live = new Set(obs.bullets.map(b => b.id));
  for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
  const margin = rules.tankRadius + rules.bulletRadius + 17;
  const field = Array.from({ length: ticks + 1 }, () => []);
  let active = false;
  function add(t, x, y, possible) {
    const reach = margin + rules.speed * t / rules.hz;
    if ((x - self.x) ** 2 + (y - self.y) ** 2 > reach ** 2) return;
    field[t].push({ x, y, possible });
    active = true;
  }
  for (const b of obs.bullets) {
    if (distance(self, b) > margin + (rules.speed + rules.bulletSpeed) * ticks / rules.hz) continue;
    if (!cache.has(b.id)) cache.set(b.id, traceBullet(obs, b));
    const path = cache.get(b.id), offset = obs.tick - path.tick;
    for (let t = 2; t <= ticks && t + offset <= path.end; t += 2) {
      if (t + offset >= path.armed) add(t, path.x[t + offset], path.y[t + offset], false);
    }
  }

  // An exposed opponent can fire before their next projectile appears in our view.
  for (const enemy of obs.enemies) {
    const range = distance(enemy, self), angle = bearing(enemy, self);
    const error = Math.abs(shortestAngle(angle - enemy.angle));
    if (range > 175 || error > 0.94 || !canSee(map, enemy, self, rules.bulletRadius)) continue;
    if (obs.bullets.filter(b => b.owner === enemy.id).length >= rules.maxShots) continue;
    const delay = Math.max(1, enemy.cooldown, error * rules.hz / rules.turnSpeed);
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const reach = rules.muzzleDistance + ticks * rules.bulletSpeed / rules.hz;
    const wall = wallHit(map.walls, enemy.x, enemy.y, dx * reach, dy * reach, rules.bulletRadius);
    for (let t = Math.max(2, Math.ceil(delay / 2) * 2); t <= ticks; t += 2) {
      const travel = rules.muzzleDistance + (t - delay) * rules.bulletSpeed / rules.hz;
      if (travel > reach * (wall?.t ?? 1)) break;
      add(t, enemy.x + dx * travel, enemy.y + dy * travel, true);
    }
  }
  return active ? field : null;
}

function risk(obs, field, plan) {
  const sim = forkGame({ ...obs, bullets: [] });
  const tank = sim.tanks[obs.self.id], inputs = [];
  for (const other of sim.tanks) {
    if (distance(tank, other) > 120) other.alive = false;
  }
  const radius = obs.rules.tankRadius + obs.rules.bulletRadius;
  const ticks = field.length - 1;
  let worst = 0, exposure = 0;
  for (let t = 1; t <= ticks; t++) {
    inputs[tank.id] = inputAt(plan, t - 1);
    step(sim, inputs);
    if (t % 2) continue;
    for (const point of field[t]) {
      const sq = (tank.x - point.x) ** 2 + (tank.y - point.y) ** 2;
      if (sq >= (radius + 15) ** 2) continue;
      const clearance = Math.sqrt(sq) - radius;
      if (!point.possible && clearance < 1.4) return 180 + 2 * (ticks - t);
      const severity = point.possible ? 27 : 47;
      const cost = severity * clamp((15 - clearance) / (point.possible ? 23 : 15), 0, 1) * (1 - 0.48 * t / ticks);
      worst = Math.max(worst, cost);
      exposure += cost;
    }
  }
  return worst + 0.009 * exposure;
}

function evade(obs, memory, primary) {
  const ticks = Math.min(horizon, obs.rules.tickLimit - obs.tick);
  const field = dangerField(obs, memory, ticks);
  if (!field) return primary;
  let best = primary, cost = risk(obs, field, primary);
  if (cost < 2) return primary;
  const alternatives = [maneuver(0, primary.turn, primary.bend)];
  for (const gear of [1, -1]) {
    alternatives.push(maneuver(gear), maneuver(gear, primary.turn, primary.bend));
    for (const turn of [-1, 1]) {
      alternatives.push(maneuver(gear, turn, 12), maneuver(gear, turn, 28));
    }
  }
  for (const plan of alternatives) {
    const steering = Math.abs(plan.turn - primary.turn) + 0.047 * Math.abs(plan.turn * plan.bend - primary.turn * primary.bend);
    const reversal = plan.move * memory.gear < 0 ? 0.9 : 0;
    const score = risk(obs, field, plan) + 1.7 * Math.abs(plan.move - primary.move) + steering + reversal;
    if (score < cost) { best = plan; cost = score; }
  }
  return best;
}

function clearToFire(obs, shot, plan, loaded) {
  const { rules, self } = obs;
  if (!shot || loaded >= rules.maxShots || self.cooldown > rules.decisionTicks) return false;
  const launch = Math.max(1, self.cooldown);
  const angle = self.angle + plan.turn * rules.turnSpeed * launch / rules.hz;
  const tolerance = Math.atan2(0.88 * (rules.tankRadius + rules.bulletRadius), shot.length);
  if (Math.abs(shortestAngle(angle - shot.angle)) > tolerance) return false;

  // Give the proposed shot a clear runway even if the intended target dodges.
  // This also tests muzzle clipping and immediate arming on a point-blank bank.
  const sim = forkGame({ ...obs, bullets: [] }), inputs = [];
  for (const tank of sim.tanks) tank.alive = tank.id === self.id;
  const firing = packAction({ ...commandAt(plan, 0), fire: true });
  for (let t = 0; t < 38; t++) {
    inputs[self.id] = t < rules.decisionTicks ? firing : inputAt(plan, t);
    step(sim, inputs);
    if (!sim.tanks[self.id].alive) return false;
  }
  return true;
}

function settle(obs, memory) {
  const until = obs.settling?.until ?? obs.tick + obs.rules.settleTicks;
  if (memory.escape?.until === until) return commandAt(memory.escape.plan, obs.tick - memory.escape.start);
  const wait = maneuver(0);
  if (!obs.bullets.length) return commandAt(wait, 0);
  const plans = [wait];
  for (const stop of [16, 36, 64, Infinity]) {
    for (const gear of [1, -1]) {
      plans.push(maneuver(gear, 0, 0, stop));
      for (const turn of [-1, 1]) plans.push(maneuver(gear, turn, 12, stop), maneuver(gear, turn, 28, stop));
    }
  }
  let longest = -1, best = wait;
  for (const plan of plans) {
    const sim = forkGame(obs), inputs = [];
    while (!sim.outcome && sim.tick < until && sim.tanks[obs.self.id].alive) {
      inputs[obs.self.id] = inputAt(plan, sim.tick - obs.tick);
      step(sim, inputs);
    }
    if (sim.tanks[obs.self.id].alive) {
      memory.escape = { until, start: obs.tick, plan };
      return commandAt(plan, 0);
    }
    if (sim.tick > longest) { best = plan; longest = sim.tick; }
  }
  return commandAt(best, 0);
}

export default function decide(obs, memory) {
  if (!obs.enemy) return settle(obs, memory);
  const loaded = obs.bullets.filter(b => b.owner === obs.self.id).length;
  const { plan, shot } = engagement(obs, memory, loaded);
  const chosen = evade(obs, memory, plan);
  memory.gear = Math.sign(chosen.move);
  const command = commandAt(chosen, 0);
  command.fire = clearToFire(obs, shot, chosen, loaded);
  return command;
}
