import {
  canSee, cellAt, centerOf, clamp, forkGame, IDLE, packAction,
  primaryControlZone, shortestAngle, step, wallHit,
} from '@ricochet/engine/sdk';

export const name = 'GPT Sol';

const HOLD = { move: 0, turn: 0, fire: false };
const STEERING = [-1, -0.5, 0, 0.5, 1];
const TURN_TICKS = 22;
const SHOT_TICKS = 86;
const HEADING_ANGLE = Math.PI / 2048;

function angleTo(from, to) {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function distancesFrom(map, memory, goal) {
  const distances = memory.distances ??= new Map();
  if (distances.has(goal)) return distances.get(goal);
  const lengths = new Int16Array(map.links.length).fill(-1);
  const queue = [goal];
  lengths[goal] = 0;
  for (let i = 0; i < queue.length; i++) {
    const cell = queue[i];
    for (const next of map.links[cell]) {
      if (lengths[next] >= 0) continue;
      lengths[next] = lengths[cell] + 1;
      queue.push(next);
    }
  }
  distances.set(goal, lengths);
  return lengths;
}

function chooseOpponent(obs, memory, activeShots) {
  const { self, map, rules, enemies } = obs;
  const here = cellAt(map, self.x, self.y);
  const opponents = enemies.map(tank => {
    const gap = distance(self, tank);
    const visible = canSee(map, self, tank, rules.bulletRadius);
    const lengths = distancesFrom(map, memory, cellAt(map, tank.x, tank.y));
    const facingUs = Math.abs(shortestAngle(angleTo(tank, self) - tank.angle));
    const shotsPerFire = tank.shotsPerFire ?? 1;
    const loaded = activeShots[tank.id] + shotsPerFire <= (tank.maxShots ?? rules.maxShots);
    const readiness = loaded ? (tank.cooldown <= rules.decisionTicks ? 1 : 0.72) : 0.2;
    const spread = shotsPerFire > 1 ? Math.tan(tank.volleySpread) : 0;
    const cost = visible ? gap + (18 + 100 * spread) * Math.cos(facingUs) : 55 + map.cell * lengths[here];
    return {
      tank, visible, gap, lengths, readiness, spread, barrelX: Math.cos(tank.angle), barrelY: Math.sin(tank.angle),
      cost: cost - (tank.id === memory.target ? 14 : 0),
    };
  });
  const target = opponents.reduce((best, foe) => !best || foe.cost < best.cost ? foe : best, null);
  memory.target = target?.tank.id;
  return { target, opponents };
}

function routePoint({ self, map, rules }, goal, lengths) {
  const here = cellAt(map, self.x, self.y);
  const clearance = rules.tankRadius + 0.6;
  if (distance(self, goal) <= 2.6 * map.cell && canSee(map, self, goal, clearance)) return goal;
  let point = centerOf(map, here), cell = here;
  // Keep the farthest clear center on the route, so open junctions allow a diagonal cut.
  for (let look = 0; look < 3 && lengths[cell] > 0; look++) {
    let next = null;
    for (const neighbor of map.links[cell]) {
      if (lengths[neighbor] >= lengths[cell]) continue;
      if (next !== null && map.links[neighbor].length <= map.links[next].length) continue;
      const center = centerOf(map, neighbor);
      if (!canSee(map, self, center, clearance)) continue;
      next = neighbor;
      point = center;
    }
    if (next === null) break;
    cell = next;
  }
  return point;
}

function gunExposure({ map, rules }, opponents, point) {
  let exposure = 0;
  const hitRadius = rules.tankRadius + rules.bulletRadius;
  for (const foe of opponents) {
    if (foe.gap > 230) continue;
    const dx = point.x - foe.tank.x, dy = point.y - foe.tank.y;
    const forward = dx * foe.barrelX + dy * foe.barrelY;
    if (forward < rules.muzzleDistance - hitRadius || forward > 170) continue;
    const width = hitRadius + forward * (0.13 + foe.spread);
    const side = Math.abs(dy * foe.barrelX - dx * foe.barrelY);
    if (side >= width || !canSee(map, foe.tank, point, rules.bulletRadius)) continue;
    exposure += (1 - side / width) * (1 - forward / 220) * foe.readiness * (foe.spread ? 64 : 46);
  }
  return exposure;
}

function captureGoal(obs, memory, opponents) {
  const { self, rules, tick, map } = obs;
  const controlPoint = primaryControlZone(obs);
  if (!controlPoint || self.level > controlPoint.level) return null;
  const here = cellAt(map, self.x, self.y);
  const lengths = distancesFrom(map, memory, controlPoint.cell);
  const held = controlPoint.occupant === self.id ? controlPoint.heldTicks : 0;
  const gap = distance(self, controlPoint);
  const direct = gap <= 2.6 * map.cell && canSee(map, self, controlPoint, rules.tankRadius);
  const path = direct ? gap : Math.max(gap, lengths[here] * map.cell);
  const travel = Math.max(0, path - controlPoint.radius) * rules.hz / rules.speed;
  const deadline = controlPoint.level === 1 ? (obs.mode.config.controlChangeTick ?? rules.tickLimit) : rules.tickLimit;
  const holdLeft = controlPoint.targetTicks - held;
  const canUpgrade = tick + travel + holdLeft <= deadline;
  const canContest = controlPoint.occupant !== null && controlPoint.occupant !== self.id
    && tick + travel < Math.min(deadline, tick + controlPoint.targetTicks - controlPoint.heldTicks)
    && controlPoint.heldTicks > 0;
  if (!canUpgrade && !canContest) return null;

  let anchor = controlPoint;
  if (gap < 2 * map.cell) {
    let best = Infinity;
    function consider(point) {
      const score = 1.35 * gunExposure(obs, opponents, point) + 0.23 * distance(self, point);
      if (score >= best) return;
      best = score;
      anchor = point;
    }
    if (held && gap < controlPoint.radius - 2) consider({ x: self.x, y: self.y });
    const offset = controlPoint.radius * 0.55;
    for (const dx of [-offset, 0, offset]) {
      for (const dy of [-offset, 0, offset]) {
        const point = { x: controlPoint.x + dx, y: controlPoint.y + dy };
        if (!canSee(map, controlPoint, point, rules.tankRadius + 0.6)) continue;
        consider(point);
      }
    }
  }
  return { center: controlPoint, anchor, lengths, held };
}

function drift({ map, rules }, tank, seconds) {
  const dx = tank.vx * seconds, dy = tank.vy * seconds;
  const wall = wallHit(map.walls, tank.x, tank.y, dx, dy, rules.tankRadius);
  const fraction = wall ? Math.max(0, wall.t - 0.005) : 1;
  return { x: tank.x + dx * fraction, y: tank.y + dy * fraction };
}

function attackAngles(obs, opponents) {
  const { self, map, rules } = obs;
  const angles = [];
  function add(point, length, bank) {
    const angle = angleTo(self, point);
    const yaw = Math.abs(shortestAngle(angle - self.angle));
    const time = Math.max(0, length - rules.muzzleDistance) / rules.bulletSpeed;
    const cost = time + yaw * 0.18 + (bank ? 0.19 : 0);
    angles.push({ angle, cost });
    if (self.shotsPerFire > 1) {
      angles.push({ angle: angle - self.volleySpread, cost: cost + 0.07 });
      angles.push({ angle: angle + self.volleySpread, cost: cost + 0.07 });
    }
  }

  const range = rules.muzzleDistance + SHOT_TICKS * rules.bulletSpeed / rules.hz;
  for (const { tank, gap, visible } of opponents) {
    if (gap > range) continue;
    const travel = Math.max(0, gap - rules.muzzleDistance) / rules.bulletSpeed;
    for (const lead of [1, 0.5, 0]) {
      let point = tank;
      let time = travel;
      for (let i = 0; lead && i < 3; i++) {
        point = drift(obs, tank, Math.min(time, 1.3) * lead);
        time = Math.max(0, distance(self, point) - rules.muzzleDistance) / rules.bulletSpeed;
      }
      const length = distance(self, point);
      if (length <= range && canSee(map, self, point, rules.bulletRadius)) add(point, length, false);
    }

    if (gap > 150 || (visible && gap < 100)) continue;
    for (const wall of map.walls) {
      const across = wall.horizontal ? 'y' : 'x';
      const source = self[across], low = wall.horizontal ? wall.y1 : wall.x1;
      const high = wall.horizontal ? wall.y2 : wall.x2;
      const plane = source < low ? low - rules.bulletRadius : high + rules.bulletRadius;
      const expected = drift(obs, tank, Math.min(0.75, travel + 0.2));
      if ((source - plane) * (expected[across] - plane) <= 0) continue;
      const mirror = { ...expected, [across]: 2 * plane - expected[across] };
      const length = distance(self, mirror);
      if (length > range) continue;
      const fraction = (plane - source) / (mirror[across] - source);
      if (fraction <= 0 || fraction >= 1) continue;
      const dx = mirror.x - self.x, dy = mirror.y - self.y;
      const hit = wallHit(map.walls, self.x, self.y, dx, dy, rules.bulletRadius);
      if (!hit || hit.joint || Math.abs(hit.t - fraction) > 0.00001) continue;
      if (wall.horizontal ? hit.nx !== 0 : hit.ny !== 0) continue;
      const exit = { x: self.x + dx * hit.t + hit.nx * 0.01, y: self.y + dy * hit.t + hit.ny * 0.01 };
      if (canSee(map, exit, expected, rules.bulletRadius)) add(mirror, length, true);
    }
  }
  angles.sort((a, b) => a.cost - b.cost);
  return angles;
}

function traceBullet(obs, bullet) {
  const state = forkGame({ ...obs, bullets: [bullet] });
  // Precompute an unobstructed-by-tanks trajectory. Each frame checks which rounds still exist.
  for (const tank of state.tanks) tank.alive = false;
  state.settling = null;
  state.tick = 0;
  const shot = state.bullets[0];
  const frames = obs.rules.bulletLifeTicks - shot.age;
  const points = new Float32Array((frames + 1) * 2);
  let armed = shot.armed || shot.owner !== obs.self.id ? 0 : Infinity;
  points[0] = shot.x;
  points[1] = shot.y;
  let frame = 0;
  while (state.bullets.length && frame < frames) {
    step(state, []);
    frame++;
    if (shot.armed && armed === Infinity) armed = frame;
    points[2 * frame] = shot.x;
    points[2 * frame + 1] = shot.y;
  }
  return { tick: obs.tick, points, armed, frames: frame };
}

function nearbyTracks(obs, memory, horizon) {
  const { self, rules, bullets, tick } = obs;
  const range = (Math.max(rules.speed, rules.reverseSpeed) + rules.bulletSpeed) * horizon / rules.hz
    + rules.tankRadius + rules.bulletRadius + 17;
  const tracks = [], cache = new Map();
  for (const bullet of bullets) {
    let trace = memory.traces?.get(bullet.id);
    if (distance(self, bullet) <= range) {
      trace ??= traceBullet(obs, bullet);
      const offset = tick - trace.tick;
      if (offset + horizon >= trace.armed) tracks.push({ trace, offset });
    }
    if (trace) cache.set(bullet.id, trace);
  }
  memory.traces = cache;
  return tracks;
}

function closestApproachSquared(before, tank, points, index) {
  const dx = points[index - 2] - before.x, dy = points[index - 1] - before.y;
  const vx = points[index] - tank.x - dx, vy = points[index + 1] - tank.y - dy;
  const length = vx * vx + vy * vy;
  const t = length > 0 ? clamp(-(dx * vx + dy * vy) / length, 0, 1) : 0;
  return (dx + vx * t) ** 2 + (dy + vy * t) ** 2;
}

function followPoint({ self, rules }, point, aim) {
  const gap = distance(self, point);
  const traveling = gap >= 3;
  let yaw = shortestAngle((traveling ? angleTo(self, point) : aim ?? self.angle) - self.angle);
  const direction = traveling && Math.abs(yaw) > Math.PI / 2 ? -1 : 1;
  if (direction < 0) yaw = shortestAngle(yaw + Math.PI);
  const speed = traveling ? clamp(gap / 40, 0, 1) * Math.max(0, Math.cos(yaw)) : 0;
  const turn = clamp(yaw * 3.8, -1, 1);
  const turnTicks = Math.max(rules.decisionTicks, Math.round(Math.abs(yaw / (turn || 1)) * rules.hz / rules.turnSpeed));
  return { action: { move: direction * speed, turn }, point, aim, turnTicks };
}

function drivingPlan(obs, target, angles, control) {
  const { self, map, rules, enemies } = obs;
  if (!target) return { action: HOLD, turnTicks: TURN_TICKS };
  if (control) {
    const point = routePoint(obs, control.anchor, control.lengths);
    const approach = routePoint(obs, target.tank, target.lengths);
    const watching = angles[0]?.angle ?? angleTo(self, distance(self, approach) > 4 ? approach : target.tank);
    return { ...followPoint(obs, point, watching), control };
  }
  if (target.visible && target.gap < 175) {
    const outgunned = target.spread && !(self.shotsPerFire > 1);
    const late = rules.tickLimit - obs.tick < 9 * rules.hz;
    const range = map.cell * (outgunned ? 1.63 : enemies.length > 1 ? 1.36 : 1.24) - (late && !outgunned ? 12 : 0);
    const aim = angles[0]?.angle ?? angleTo(self, target.tank);
    const yaw = shortestAngle(aim - self.angle);
    const radial = Math.cos(angleTo(self, target.tank) - self.angle);
    const move = clamp((target.gap - range) / 47, -1, 1) * radial;
    return { action: { move, turn: clamp(yaw * 3.8, -1, 1) }, range, aim, turnTicks: 14 };
  }
  return followPoint(obs, routePoint(obs, target.tank, target.lengths), angles[0]?.angle);
}

function positionScore(obs, plan, target, tank) {
  const { self, map } = obs;
  if (!target) return -0.16 * distance(self, tank);
  const heading = tank.heading * HEADING_ANGLE;
  let score;
  if (plan.point) {
    const yaw = Math.abs(shortestAngle(angleTo(tank, plan.point) - heading));
    const left = distance(tank, plan.point);
    score = -left - Math.min(yaw, Math.PI - yaw) * Math.min(10, left / 3);
  } else {
    const gap = distance(tank, target.tank);
    score = -0.69 * Math.abs(gap - plan.range) - Math.max(0, 44 - gap) * 1.4;
  }
  if (plan.aim !== undefined) score -= Math.abs(shortestAngle(plan.aim - heading)) * (plan.point ? 5 : 17);
  if (!plan.control && map.links[cellAt(map, tank.x, tank.y)].length === 1) score -= 4;
  return score;
}

function coast(tank, rules, fraction = 1) {
  const topSpeed = tank.speed < 0 ? rules.reverseSpeed : rules.speed;
  return packAction({ move: fraction * tank.speed / topSpeed });
}

function driveScore(obs, plan, target, opponents, candidate, tracks, horizon) {
  const { self, rules } = obs;
  const sim = forkGame({ ...obs, bullets: [] });
  const nearHull = 2 * (rules.tankRadius + Math.max(rules.speed, rules.reverseSpeed) * rules.decisionTicks / rules.hz) + 2;
  const actions = sim.tanks.map(other => {
    if (other.id === self.id) return IDLE;
    if (other.alive && distance(self, other) < nearHull) return coast(other, rules);
    other.alive = false;
    return IDLE;
  });
  const tank = sim.tanks[self.id];
  const turning = candidate.input;
  const straight = packAction({ move: candidate.action.move });
  const radius = rules.tankRadius + rules.bulletRadius;
  const buffer = radius + 10;
  let peak = 0, accumulated = 0, firstHit = Infinity;
  let exposed = 0, worstExposure = 0, samples = 0;
  let heldFrames = 0, stayedInside = true;
  let before = { x: tank.x, y: tank.y };
  for (let frame = 1; frame <= horizon; frame++) {
    actions[self.id] = frame <= candidate.turnTicks ? turning : straight;
    step(sim, actions);
    if (plan.control) {
      if (distance(tank, plan.control.center) <= plan.control.center.radius) heldFrames++;
      else { heldFrames = 0; stayedInside = false; }
    }
    if (target && (frame === rules.decisionTicks || frame === horizon || frame % 12 === 0)) {
      const pressure = gunExposure(obs, opponents, tank);
      exposed += pressure;
      worstExposure = Math.max(worstExposure, pressure);
      samples++;
    }
    for (const { trace, offset } of tracks) {
      const tick = offset + frame, index = tick * 2;
      if (tick < trace.armed || tick > trace.frames) continue;
      if (Math.abs(trace.points[index] - tank.x) > buffer + 4 || Math.abs(trace.points[index + 1] - tank.y) > buffer + 4) continue;
      const squared = closestApproachSquared(before, tank, trace.points, index);
      if (squared >= buffer * buffer) continue;
      const clearance = Math.sqrt(squared);
      if (clearance < radius + 0.35) firstHit = Math.min(firstHit, frame);
      const risk = (buffer - clearance) * (1.45 - 0.6 * frame / horizon);
      peak = Math.max(peak, risk);
      accumulated += risk;
    }
    before.x = tank.x;
    before.y = tank.y;
  }
  const crash = Number.isFinite(firstHit) ? 230 + 5 * (horizon - firstHit) : 0;
  const pressure = 0.35 * worstExposure + 0.85 * exposed / Math.max(1, samples);
  const capture = 0.42 * heldFrames + (stayedInside ? Math.min(28, 0.12 * (plan.control?.held ?? 0)) : 0);
  return positionScore(obs, plan, target, tank) + capture - pressure - crash - 1.8 * peak - 0.13 * accumulated;
}

function shotResult(obs, candidate, speedFactor) {
  const { self, rules } = obs;
  const sim = forkGame({ ...obs, bullets: [] });
  if (speedFactor === null) {
    for (const tank of sim.tanks) if (tank.id !== self.id) tank.alive = false;
  }
  const actions = sim.tanks.map(tank => coast(tank, rules, speedFactor ?? 0));
  const straight = packAction({ move: candidate.action.move });
  const fire = packAction({ ...candidate.action, fire: true });
  let hits = 0, firstHit = 0, cursor = sim.eliminations.length;
  for (let tick = 1; tick <= SHOT_TICKS && !sim.outcome; tick++) {
    actions[self.id] = tick <= rules.decisionTicks ? fire
      : tick <= candidate.turnTicks ? candidate.input : straight;
    step(sim, actions);
    while (cursor < sim.eliminations.length) {
      const hit = sim.eliminations[cursor++];
      if (hit.owner !== self.id) continue;
      if (hit.target === self.id) return { hits, firstHit, selfHit: tick };
      hits++;
      firstHit ||= tick;
    }
    if (tick >= rules.decisionTicks && !sim.bullets.length) break;
  }
  return { hits, firstHit, selfHit: 0 };
}

function chooseAction(obs, plan, target, opponents, angles, tracks, horizon, activeShots) {
  const { self, rules } = obs;
  const candidates = new Map();
  function add(action, turnTicks = TURN_TICKS, aim = false) {
    const input = packAction(action);
    const candidate = candidates.get(input);
    if (candidate) candidate.aim ||= aim;
    else candidates.set(input, { action, input, turnTicks, aim });
  }
  add(plan.action, plan.turnTicks);
  for (const move of [0, -1, 1]) {
    for (const turn of STEERING) add({ move, turn });
  }

  const loaded = target && self.cooldown <= rules.decisionTicks
    && activeShots[self.id] + (self.shotsPerFire ?? 1) <= (self.maxShots ?? rules.maxShots);
  if (loaded) {
    const swing = rules.turnSpeed * Math.max(1, self.cooldown) / rules.hz;
    const available = angles.filter(({ angle }) => Math.abs(shortestAngle(angle - self.angle)) < swing + 0.19);
    const turns = new Set();
    for (const { angle } of available) {
      const turn = Math.round(clamp(shortestAngle(angle - self.angle) / swing, -1, 1) * 127) / 127;
      if ([...turns].some(value => Math.abs(value - turn) < 0.14)) continue;
      for (const move of [plan.action.move, 0, -1, 1]) add({ move, turn }, rules.decisionTicks, true);
      turns.add(turn);
      if (turns.size === 3) break;
    }
  }

  const ranked = [...candidates.values()];
  for (const candidate of ranked) {
    candidate.score = driveScore(obs, plan, target, opponents, candidate, tracks, horizon);
  }
  ranked.sort((a, b) => b.score - a.score);
  let best = ranked[0];
  let score = best.score;
  let fire = false;
  if (loaded) {
    for (const candidate of ranked.filter(option => option.aim).slice(0, 6)) {
      if (candidate.score + 41 <= score) break;
      const moving = shotResult(obs, candidate, 1);
      if (moving.selfHit) continue;
      const slowing = shotResult(obs, candidate, 0.25);
      if (slowing.selfHit || (!moving.hits && !slowing.hits)) continue;
      // Check all surviving pellets, even after one has hit an opponent.
      const returning = shotResult(obs, candidate, null).selfHit;
      if (returning && returning < 35) continue;
      const reward = (moving.hits ? 18 - moving.firstHit * 0.13 + 3 * (moving.hits - 1) : 0)
        + (slowing.hits ? 13 - slowing.firstHit * 0.09 + 2 * (slowing.hits - 1) : 0);
      const value = candidate.score + reward - (returning ? 7 : 0);
      if (value > score) {
        best = candidate;
        score = value;
        fire = true;
      }
    }
  }
  return { ...best.action, fire };
}

function clearanceAction(plan, tick) {
  if (tick < plan.turnEnd) return plan.turning;
  if (tick < plan.driveEnd) return plan.driving;
  return HOLD;
}

function planClearance(obs, memory) {
  const { settling, tick, self, rules } = obs;
  if (!obs.bullets.length) return HOLD;
  if (memory.clearance?.until === settling) return clearanceAction(memory.clearance, tick);

  // After the last elimination, no tank can alter the remaining projectile paths.
  // Keep a maneuver only if the engine confirms survival through the actual deadline.
  function tryPlan(turning, driving, turnTicks, driveTicks) {
    const plan = { turning, driving, turnEnd: tick + turnTicks, driveEnd: tick + driveTicks, until: settling };
    const sim = forkGame(obs);
    const actions = sim.tanks.map(() => IDLE);
    const turnInput = packAction(turning), driveInput = packAction(driving);
    while (!sim.outcome && sim.tick < plan.until && sim.tanks[self.id].alive) {
      actions[self.id] = sim.tick < plan.turnEnd ? turnInput : sim.tick < plan.driveEnd ? driveInput : IDLE;
      step(sim, actions);
    }
    if (!sim.tanks[self.id].alive) return null;
    memory.clearance = plan;
    return clearanceAction(plan, tick);
  }

  const parking = tryPlan(HOLD, HOLD, 0, 0);
  if (parking) return parking;
  for (const decisions of [1, 3, 6, 9, 13, 18]) {
    const duration = decisions * rules.decisionTicks;
    for (const move of [-1, 1]) {
      const driving = { move, turn: 0 };
      for (const turn of STEERING) {
        const bend = Math.min(duration, 6 * rules.decisionTicks);
        const action = tryPlan({ move, turn }, driving, bend, duration);
        if (action) return action;
      }
      for (const turn of [-1, 1]) {
        const pivot = 7 * rules.decisionTicks;
        const action = tryPlan({ move: 0, turn }, driving, pivot, pivot + duration);
        if (action) return action;
      }
    }
    if (tick + duration >= settling) break;
  }
  return null;
}

export default function decide(obs, memory) {
  if (!obs.enemies.length && obs.settling) {
    const clearance = planClearance(obs, memory);
    if (clearance) return clearance;
  }
  const activeShots = new Uint8Array(obs.tanks.length);
  for (const bullet of obs.bullets) activeShots[bullet.owner]++;
  const { target, opponents } = chooseOpponent(obs, memory, activeShots);
  const end = (obs.settling ?? obs.rules.tickLimit) - obs.tick;
  const horizon = Math.min(end, target ? 48 : 72);
  if (horizon <= 0) return HOLD;
  const tracks = nearbyTracks(obs, memory, horizon);
  // A surviving tank can still lose the round to any remaining shot, including its own.
  if (!target && !tracks.length) return HOLD;
  const angles = attackAngles(obs, opponents);
  const control = target ? captureGoal(obs, memory, opponents) : null;
  const plan = drivingPlan(obs, target, angles, control);
  return chooseAction(obs, plan, target, opponents, angles, tracks, horizon, activeShots);
}
