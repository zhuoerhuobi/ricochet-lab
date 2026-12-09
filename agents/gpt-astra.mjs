import {
  canSee, cellAt, centerOf, clamp, forkGame, IDLE, packAction, shortestAngle, step, wallHit,
} from 'ricochet-lab/bot';

export const name = 'GPT Astra';

const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const bearing = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const horizon = 72;

function hasAmmo(tank, active, rules) {
  return active.length + (tank.shotsPerFire ?? 1) <= (tank.maxShots ?? rules.maxShots);
}

function enemyReadyIn(tank, active, rules) {
  const cooldown = Math.max(1, tank.cooldown);
  if (hasAmmo(tank, active, rules)) return cooldown;
  const missing = active.length + (tank.shotsPerFire ?? 1) - (tank.maxShots ?? rules.maxShots);
  const ages = active.map(b => b.age).sort((a, b) => b - a);
  // Firing precedes expiry within a frame. Each side pellet also needs a free slot.
  return Math.max(cooldown, rules.bulletLifeTicks - ages[missing - 1] + 1);
}

function volleyError(axis, target, spread) {
  const error = Math.abs(shortestAngle(target - axis));
  return Math.min(error, Math.abs(error - spread));
}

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

function waypointTo(obs, goal, hops) {
  const { map, self, rules } = obs;
  if (canSee(map, self, goal, rules.tankRadius + 0.4)) return goal;
  let cell = cellAt(map, self.x, self.y);
  let waypoint = centerOf(map, cell);
  for (let i = 0; i < 4 && hops[cell] > 0; i++) {
    let best = null, cost = Infinity;
    for (const next of map.links[cell]) {
      if (hops[next] !== hops[cell] - 1) continue;
      const point = centerOf(map, next);
      if (!canSee(map, self, point, rules.tankRadius + 0.4)) continue;
      const score = distance(point, goal) - 9 * map.links[next].length;
      if (score < cost) { best = next; cost = score; }
    }
    if (best === null) break;
    cell = best;
    waypoint = centerOf(map, cell);
  }
  return waypoint;
}

function approach(obs, goal, hops, shot) {
  const { self } = obs, waypoint = waypointTo(obs, goal, hops);
  let angle = bearing(self, waypoint), delta = shortestAngle(angle - self.angle);
  if (shot && Math.abs(shortestAngle(shot.angle - self.angle)) < 0.45) {
    const along = Math.cos(shot.angle - angle);
    const travel = Math.sign(along) * Math.min(24, distance(self, waypoint));
    if (Math.abs(along) > 0.88 && !wallHit(obs.map.walls, self.x, self.y,
      Math.cos(shot.angle) * travel, Math.sin(shot.angle) * travel, obs.rules.tankRadius + 0.4)) {
      return steer(obs, shot.angle, Math.sign(along));
    }
  }
  const gear = Math.abs(delta) > 1.88 ? -1 : 1;
  if (gear < 0) { angle += Math.PI; delta = shortestAngle(angle - self.angle); }
  return steer(obs, angle, gear * clamp(1.35 * Math.cos(delta), 0, 1));
}

function hullPoint(obs, tank, dx, dy) {
  const wall = wallHit(obs.map.walls, tank.x, tank.y, dx, dy, obs.rules.tankRadius);
  const travel = wall?.t ?? 1;
  return { x: tank.x + dx * travel, y: tank.y + dy * travel };
}

function leadPoint(obs, enemy, length) {
  const { rules, self } = obs;
  const limit = Math.abs(enemy.headingDelta) > 10 ? 0.42 : 0.92;
  let time = clamp((length - rules.muzzleDistance) / rules.bulletSpeed, 0, limit);
  // One correction for a target approaching or running away from the muzzle.
  const future = { x: enemy.x + enemy.vx * time, y: enemy.y + enemy.vy * time };
  time = clamp(time + (distance(self, future) - distance(self, enemy)) / rules.bulletSpeed, 0, limit);
  return hullPoint(obs, enemy, enemy.vx * time, enemy.vy * time);
}

// Favor a different escape lane when one of our earlier rounds will already cross it.
function coversLane(obs, bullet, point, arrival) {
  const dx = point.x - bullet.x, dy = point.y - bullet.y;
  const time = (dx * bullet.vx + dy * bullet.vy) / (bullet.vx ** 2 + bullet.vy ** 2);
  if (time < Math.max(0, arrival - 0.4) || time > arrival + 0.22) return false;
  const { rules } = obs;
  if (bullet.age + time * rules.hz >= rules.bulletLifeTicks) return false;
  const bx = bullet.vx * time, by = bullet.vy * time;
  return Math.hypot(dx - bx, dy - by) < rules.tankRadius + rules.bulletRadius
    && !wallHit(obs.map.walls, bullet.x, bullet.y, bx, by, rules.bulletRadius);
}

function directShot(obs, enemy, lead, active) {
  const { self, rules } = obs;
  const spread = self.shotsPerFire === 3 ? rules.volleySpread : 0;
  const offsets = spread ? [0, -spread, spread] : [0];
  const aims = [];
  function add(point, weight) {
    if (!canSee(obs.map, self, point, rules.bulletRadius)) return;
    const same = aims.find(a => distance(a.point, point) < 3);
    if (same) { same.weight += weight; return; }
    const length = distance(self, point);
    const arrival = Math.max(0, length - rules.muzzleDistance) / rules.bulletSpeed;
    const covered = active.some(b => coversLane(obs, b, point, arrival));
    aims.push({ point, angle: bearing(self, point), weight, covered,
      tolerance: Math.atan2(0.88 * (rules.tankRadius + rules.bulletRadius), length) });
  }
  add(lead, 2);
  const holding = obs.controlPoint?.occupant === enemy.id && enemy.level <= obs.controlPoint.level;
  add(enemy, holding ? 2.6 : 1.3);
  const line = bearing(self, enemy);
  const flight = clamp((distance(self, enemy) - rules.muzzleDistance) / rules.bulletSpeed, 0, 0.8);
  const lateral = Math.min(32, rules.speed * flight * Math.min(1,
    Math.abs(Math.sin(enemy.angle - line)) + 0.5 * rules.turnSpeed * flight));
  for (const side of [-lateral, lateral]) {
    add(hullPoint(obs, enemy, -Math.sin(line) * side, Math.cos(line) * side), holding ? 0.45 : 0.85);
  }
  let angle = line, best = -Infinity;
  for (const aim of aims) {
    for (const offset of offsets) {
      const axis = aim.angle + offset;
      let score = -0.10 * Math.abs(shortestAngle(axis - self.angle));
      for (const a of aims) {
        const error = volleyError(axis, a.angle, spread) / a.tolerance;
        score += a.weight * (a.covered ? 0.22 : 1) * Math.max(0, 1 - error * error);
      }
      if (score > best) { best = score; angle = axis; }
    }
  }
  const lanes = aims.filter(a => volleyError(angle, a.angle, spread) <= a.tolerance);
  return { angle, length: distance(self, lead), bank: false, lanes, covered: lanes.every(a => a.covered) };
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
    best = { angle: Math.atan2(dy, dx), point: { x: self.x + dx, y: self.y + dy }, length, bank: true };
    limit = length;
  }
  return best;
}

function controlPlan(obs, memory, enemy, shot, range, facing) {
  const { controlPoint: point, self, rules, map } = obs;
  if (!point) return null;
  const hops = distancesTo(map, point.cell, memory);
  const toCenter = distance(self, point), inside = toCenter <= rules.controlRadius;
  const route = canSee(map, self, point, rules.tankRadius + 0.4) ? toCenter
    : Math.max(toCenter, hops[cellAt(map, self.x, self.y)] * map.cell);
  const arrival = Math.ceil(Math.max(0, route - rules.controlRadius) * rules.hz / rules.speed);
  const flightTicks = shot ? Math.ceil(Math.max(0, shot.length - rules.muzzleDistance) * rules.hz / rules.bulletSpeed)
    : 2 * rules.hz;
  const deadline = point.level === 1 ? rules.controlChangeTick : rules.tickLimit - rules.decisionTicks - flightTicks;
  const held = point.occupant === self.id ? point.heldTicks : 0;
  const canClaim = self.level <= point.level && obs.tick + arrival + rules.captureTicks - held <= deadline;
  const holder = obs.enemies.find(e => e.id === point.occupant && e.level <= point.level);
  const theirUpgradeIn = rules.captureTicks - point.heldTicks;
  const canDeny = holder && arrival <= theirUpgradeIn && obs.tick + theirUpgradeIn <= deadline;
  if (!canClaim && !canDeny) return null;

  if (inside) {
    if (point.contested) return null;
    // Cover the entrance on a shortest route from the selected rival.
    const towards = distancesTo(map, cellAt(map, enemy.x, enemy.y), memory);
    const entrance = map.links[point.cell].reduce((best, n) => towards[n] < towards[best] ? n : best, point.cell);
    const angle = shot?.angle ?? bearing(self, centerOf(map, entrance));
    return { plan: steer(obs, angle, 0), anchor: point, shot };
  }
  if (shot && !shot.bank && (range < 72 || (range < 100 && facing < 0.7))) return null;
  const rivalsNear = obs.enemies.filter(e => hops[cellAt(map, e.x, e.y)] <= 1).length;
  if (rivalsNear >= 2 && arrival > rules.hz && !canDeny) return null;
  return { plan: approach(obs, point, hops, shot), shot };
}

function engagement(obs, memory, ammo) {
  const { self, map, rules } = obs;
  const active = ammo[self.id];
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
      shot = { angle: bearing(self, target), length: distance(self, target), point: target, bank: false };
    } else if (range < 245) {
      shot = bankShot(obs, leadPoint(obs, enemy, range + 42));
    }
    const point = obs.controlPoint;
    const capturePriority = point?.occupant === enemy.id && enemy.level <= point.level
      ? 22 + 55 * point.heldTicks / rules.captureTicks : 0;
    const cost = (shot
      ? shot.length + (shot.bank ? 40 : 0) + 17 * Math.abs(shortestAngle(shot.angle - self.angle))
      : 105 + hops[here] * map.cell + 0.18 * range)
      - 7 * facing - capturePriority - (memory.target === enemy.id ? 14 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = { enemy, range, hops, shot, facing };
    }
  }
  const { enemy, range, hops, facing } = best;
  const shot = best.shot && !best.shot.bank ? directShot(obs, enemy, best.shot.point, active) : best.shot;
  memory.target = enemy.id;
  const objective = controlPlan(obs, memory, enemy, shot, range, facing);
  if (objective) return objective;
  if (!shot || (shot.bank && active.length >= 0.6 * (self.maxShots ?? rules.maxShots))) {
    return { plan: approach(obs, enemy, hops), shot };
  }
  if (shot.bank) return { plan: steer(obs, shot.angle, 0), shot };

  const duel = obs.enemies.length === 1;
  const threatened = facing < 1 && enemyReadyIn(enemy, ammo[enemy.id], rules) <= 0.45 * rules.hz;
  const desired = (threatened ? (duel ? 92 : 112) : (duel ? 47 : 61))
    + (exposed > 1 ? 27 : 0) - (obs.tick > rules.tickLimit * 0.75 ? 12 : 0);
  const thrust = clamp((range - desired) / 39, -1, 1) * Math.cos(shot.angle - self.angle);
  return { plan: steer(obs, shot.angle, thrust), shot };
}

// With no hulls to absorb it, a projectile has one deterministic path up to expiry.
// Cache that path once and consult it only while the real projectile is still present.
function traceBullet(obs, bullet) {
  const sim = forkGame({ ...obs, bullets: [bullet], controlPoint: null });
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

function dangerField(obs, memory, ticks, ammo) {
  const { self, rules, map } = obs;
  const cache = memory.traces ??= new Map();
  const live = new Set(obs.bullets.map(b => b.id));
  for (const id of cache.keys()) if (!live.has(id)) cache.delete(id);
  const margin = rules.tankRadius + rules.bulletRadius + 17;
  const field = Array.from({ length: ticks + 1 }, () => []);
  let active = false;
  function add(t, x, y, assumedWeight = null) {
    const reach = margin + rules.speed * t / rules.hz;
    if ((x - self.x) ** 2 + (y - self.y) ** 2 > reach ** 2) return;
    field[t].push({ x, y, assumedWeight });
    active = true;
  }
  for (const b of obs.bullets) {
    if (distance(self, b) > margin + (rules.speed + rules.bulletSpeed) * ticks / rules.hz) continue;
    if (!cache.has(b.id)) cache.set(b.id, traceBullet(obs, b));
    const path = cache.get(b.id), offset = obs.tick - path.tick;
    for (let t = 2; t <= ticks && t + offset <= path.end; t += 2) {
      if (t + offset >= path.armed) add(t, path.x[t + offset], path.y[t + offset]);
    }
  }

  function addVolley(enemy, axis, delay, confidence) {
    if (delay > ticks) return;
    const origin = hullPoint(obs, enemy, enemy.vx * delay / rules.hz, enemy.vy * delay / rules.hz);
    const offsets = enemy.shotsPerFire === 3 ? [0, -rules.volleySpread, rules.volleySpread] : [0];
    const reach = rules.muzzleDistance + (ticks - delay + 1) * rules.bulletSpeed / rules.hz;
    for (const offset of offsets) {
      const dx = Math.cos(axis + offset), dy = Math.sin(axis + offset);
      const wall = wallHit(map.walls, origin.x, origin.y, dx * reach, dy * reach, rules.bulletRadius);
      const limit = reach * (wall?.t ?? 1);
      for (let t = Math.max(2, Math.ceil(delay / 2) * 2); t <= ticks; t += 2) {
        const travel = rules.muzzleDistance + (t - delay + 1) * rules.bulletSpeed / rules.hz;
        if (travel > limit) break;
        add(t, origin.x + dx * travel, origin.y + dy * travel, confidence);
      }
    }
  }

  // The present barrel can fire immediately. A shot leading our motion needs time to turn.
  for (const enemy of obs.enemies) {
    const range = distance(enemy, self);
    if (range > 205) continue;
    const ready = enemyReadyIn(enemy, ammo[enemy.id], rules);
    if (ready > ticks) continue;
    const flight = clamp((range - rules.muzzleDistance) / rules.bulletSpeed + ready / rules.hz, 0, 0.85);
    const future = hullPoint(obs, self, self.vx * flight, self.vy * flight);
    const target = canSee(map, enemy, future, rules.bulletRadius) ? future : self;
    const angle = bearing(enemy, target), error = Math.abs(shortestAngle(angle - enemy.angle));
    // Sweep each lane to its first wall, including barrels pointed around an upcoming corner.
    if (Math.abs(shortestAngle(bearing(enemy, self) - enemy.angle)) < 1.2 || error < 1.2) {
      addVolley(enemy, enemy.angle, ready, 1);
    }
    if (error > 0.04 && error < 1.2) {
      addVolley(enemy, angle, Math.max(ready, Math.ceil(error * rules.hz / rules.turnSpeed)), 0.66);
    }
  }
  return active ? field : null;
}

function risk(obs, field, plan, anchor) {
  const sim = forkGame({ ...obs, bullets: [], controlPoint: null });
  const tank = sim.tanks[obs.self.id], inputs = [];
  for (const other of sim.tanks) {
    if (distance(tank, other) > 120) other.alive = false;
    else if (other.id !== tank.id && other.alive) {
      inputs[other.id] = packAction({ move: other.speed / (other.speed < 0 ? obs.rules.reverseSpeed : obs.rules.speed) });
    }
  }
  const radius = obs.rules.tankRadius + obs.rules.bulletRadius;
  const ticks = field.length - 1;
  let worst = 0, exposure = 0, abandoned = 0;
  for (let t = 1; t <= ticks; t++) {
    if (t === 3 * obs.rules.decisionTicks + 1) inputs.fill(IDLE);
    inputs[tank.id] = inputAt(plan, t - 1);
    step(sim, inputs);
    if (anchor && t <= obs.rules.captureTicks - anchor.heldTicks && distance(tank, anchor) > obs.rules.controlRadius) {
      abandoned = 3 + 6 * anchor.heldTicks / obs.rules.captureTicks;
    }
    if (t % 2) continue;
    let instant = 0;
    for (const point of field[t]) {
      const sq = (tank.x - point.x) ** 2 + (tank.y - point.y) ** 2;
      if (sq >= (radius + 15) ** 2) continue;
      const clearance = Math.sqrt(sq) - radius;
      const observed = point.assumedWeight === null;
      if (observed && clearance < 1.4) return 180 + 2 * (ticks - t);
      const severity = observed ? 47 : 40 * point.assumedWeight;
      const cost = severity * clamp((15 - clearance) / (observed ? 15 : 23), 0, 1) * (1 - 0.48 * t / ticks);
      instant = Math.max(instant, cost);
    }
    worst = Math.max(worst, instant);
    exposure += instant;
  }
  return worst + 0.009 * exposure + abandoned;
}

function evade(obs, memory, primary, anchor, ammo) {
  const ticks = Math.min(horizon, obs.rules.tickLimit - obs.tick);
  const field = dangerField(obs, memory, ticks, ammo);
  if (!field) return primary;
  let best = primary, cost = risk(obs, field, primary, anchor);
  if (cost < 2) return primary;
  const alternatives = [maneuver(0, primary.turn, primary.bend)];
  const previous = memory.dodge;
  if (previous && previous.tick + obs.rules.decisionTicks === obs.tick && previous.plan.stop > obs.rules.decisionTicks) {
    const p = previous.plan, elapsed = obs.rules.decisionTicks;
    alternatives.unshift(maneuver(p.move, p.bend > elapsed ? p.turn : 0, Math.max(0, p.bend - elapsed),
      Math.max(0, p.stop - elapsed)));
  }
  for (const gear of [1, -1]) {
    alternatives.push(maneuver(gear), maneuver(gear, primary.turn, primary.bend));
    if (anchor) alternatives.push(maneuver(gear, primary.turn, primary.bend, 12));
    for (const turn of [-1, 1]) {
      alternatives.push(maneuver(gear, turn, 12), maneuver(gear, turn, 28));
    }
  }
  for (const plan of alternatives) {
    const steering = Math.abs(plan.turn - primary.turn) + 0.047 * Math.abs(plan.turn * plan.bend - primary.turn * primary.bend);
    const reversal = plan.move * memory.gear < 0 ? 0.9 : 0;
    const score = risk(obs, field, plan, anchor) + 1.7 * Math.abs(plan.move - primary.move) + steering + reversal;
    if (score < cost) { best = plan; cost = score; }
  }
  return best;
}

function clearToFire(obs, shot, plan, active) {
  const { rules, self } = obs;
  if (!shot || !hasAmmo(self, active, rules) || self.cooldown > rules.decisionTicks) return false;
  const burst = self.shotsPerFire ?? 1;
  if (shot.covered && shot.length > 110 && active.length + 2 * burst > (self.maxShots ?? rules.maxShots)) return false;
  const spread = burst === 3 ? rules.volleySpread : 0;
  const launch = Math.max(1, self.cooldown);
  const command = commandAt(plan, 0);
  const angle = self.angle + command.turn * rules.turnSpeed * launch / rules.hz;
  const tolerance = Math.atan2(0.88 * (rules.tankRadius + rules.bulletRadius), shot.length);
  const lanes = shot.lanes ?? [{ point: shot.point, angle: shot.angle, tolerance }];
  if (!lanes.some(a => volleyError(angle, a.angle, spread) <= a.tolerance + 0.03)) return false;

  // Check the actual muzzle pose and every round of the volley even if the target dodges.
  const sim = forkGame({ ...obs, bullets: [] }), inputs = [];
  for (const tank of sim.tanks) tank.alive = tank.id === self.id;
  const tank = sim.tanks[self.id], firing = packAction({ ...command, fire: true });
  let checked = false, safetyTicks = 38;
  for (let t = 0; t < safetyTicks && !sim.outcome; t++) {
    inputs[self.id] = t < rules.decisionTicks ? firing : inputAt(plan, t);
    step(sim, inputs);
    if (!tank.alive) return false;
    if (t + 1 === launch) {
      const fired = sim.events.find(e => e.type === 'fire' && e.owner === self.id);
      if (!fired || active.length + (fired.count ?? 1) > (tank.maxShots ?? rules.maxShots)) return false;
      const actualSpread = fired.count === 3 ? rules.volleySpread : 0;
      if (actualSpread) safetyTicks = rules.hz;
      const axis = bearing(tank, fired);
      checked = lanes.some(a => volleyError(axis, bearing(tank, a.point), actualSpread) <= a.tolerance
        && (shot.bank || canSee(obs.map, tank, a.point, rules.bulletRadius)));
      if (!checked) return false;
    }
  }
  return checked;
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
  const ammo = obs.tanks.map(() => []);
  for (const bullet of obs.bullets) ammo[bullet.owner].push(bullet);
  const { plan, shot, anchor } = engagement(obs, memory, ammo);
  const chosen = evade(obs, memory, plan, anchor, ammo);
  memory.dodge = chosen === plan ? null : { plan: chosen, tick: obs.tick };
  const command = commandAt(chosen, 0);
  memory.gear = Math.sign(command.move);
  command.fire = clearToFire(obs, shot, chosen, ammo[obs.self.id]);
  return command;
}
