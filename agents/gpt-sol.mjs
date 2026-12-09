import {
  canSee, cellAt, centerOf, clamp, forkGame, IDLE, packAction,
  shortestAngle, step, wallHit,
} from 'ricochet-lab/bot';

export const name = 'GPT Sol';

const HOLD = { move: 0, turn: 0, fire: false };
const STEERING = [-1, -0.5, 0, 0.5, 1];
const TURN_TICKS = 22;
const SHOT_TICKS = 86;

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

function chooseOpponent(obs, memory) {
  const { self, map, rules, enemies } = obs;
  const here = cellAt(map, self.x, self.y);
  const opponents = enemies.map(tank => {
    const gap = distance(self, tank);
    const visible = canSee(map, self, tank, rules.bulletRadius);
    const lengths = distancesFrom(map, memory, cellAt(map, tank.x, tank.y));
    const facingUs = Math.abs(shortestAngle(angleTo(tank, self) - tank.angle));
    const cost = visible ? gap + 16 * Math.cos(facingUs) : 55 + map.cell * lengths[here];
    return { tank, visible, gap, lengths, cost: cost - (tank.id === memory.target ? 14 : 0) };
  });
  const target = opponents.reduce((best, foe) => !best || foe.cost < best.cost ? foe : best, null);
  memory.target = target?.tank.id;
  return { target, opponents };
}

function routePoint({ self, map, rules }, { tank, lengths }) {
  const here = cellAt(map, self.x, self.y);
  const clearance = rules.tankRadius + 0.6;
  let point = centerOf(map, here), cell = here;
  // Keep the farthest clear center on the route, so open junctions allow a diagonal cut.
  for (let look = 0; look < 3 && lengths[cell] > 0; look++) {
    const next = map.links[cell].reduce((best, neighbor) => {
      if (lengths[neighbor] >= lengths[cell]) return best;
      if (best === null || lengths[neighbor] < lengths[best]) return neighbor;
      return map.links[neighbor].length > map.links[best].length ? neighbor : best;
    }, null);
    const center = centerOf(map, next);
    if (!canSee(map, self, center, clearance)) break;
    point = center;
    cell = next;
  }
  return cell === here && lengths[here] === 0 && canSee(map, self, tank, clearance) ? tank : point;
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
    angles.push({ angle, cost: time + yaw * 0.18 + (bank ? 0.19 : 0) });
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

function drivingPlan(obs, target, angles) {
  const { self, map, rules, enemies } = obs;
  if (!target) return { action: HOLD, turnTicks: TURN_TICKS };
  if (target.visible && target.gap < 175) {
    const range = map.cell * (enemies.length > 1 ? 1.34 : 1.17);
    const aim = angles[0]?.angle ?? angleTo(self, target.tank);
    const yaw = shortestAngle(aim - self.angle);
    const radial = Math.cos(angleTo(self, target.tank) - self.angle);
    const move = clamp((target.gap - range) / 47, -1, 1) * radial;
    return { action: { move, turn: clamp(yaw * 3.8, -1, 1) }, range, aim, turnTicks: 14 };
  }
  const point = routePoint(obs, target);
  let yaw = shortestAngle(angleTo(self, point) - self.angle);
  const direction = Math.abs(yaw) > Math.PI / 2 ? -1 : 1;
  if (direction < 0) yaw = shortestAngle(yaw + Math.PI);
  const speed = clamp(distance(self, point) / 30, 0, 1) * Math.max(0, Math.cos(yaw));
  const turn = clamp(yaw * 3.8, -1, 1);
  const turnTicks = Math.max(rules.decisionTicks, Math.round(Math.abs(yaw / (turn || 1)) * rules.hz / rules.turnSpeed));
  return { action: { move: direction * speed, turn }, point, aim: angles[0]?.angle, turnTicks };
}

function positionScore(obs, plan, target, opponents, tank) {
  const { self, map } = obs;
  if (!target) return -0.16 * distance(self, tank);
  const heading = tank.heading * (Math.PI / 2048);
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
  if (map.links[cellAt(map, tank.x, tank.y)].length === 1) score -= 4;
  for (const foe of opponents) {
    if (!foe.visible || foe.gap > 164) continue;
    const enemy = foe.tank;
    const dx = tank.x - enemy.x, dy = tank.y - enemy.y;
    const front = dx * Math.cos(enemy.angle) + dy * Math.sin(enemy.angle);
    const side = Math.abs(dy * Math.cos(enemy.angle) - dx * Math.sin(enemy.angle));
    if (front > 18 && front < 150) score -= Math.max(0, 23 - side) * 0.52;
  }
  return score;
}

function driveScore(obs, plan, target, opponents, candidate, tracks, horizon) {
  const { self, rules } = obs;
  const sim = forkGame({ ...obs, bullets: [] });
  for (const tank of sim.tanks) if (tank.id !== self.id) tank.alive = false;
  const tank = sim.tanks[self.id];
  const turning = candidate.input;
  const straight = packAction({ move: candidate.action.move });
  const actions = sim.tanks.map(() => IDLE);
  const radius = rules.tankRadius + rules.bulletRadius;
  const buffer = radius + 10;
  let peak = 0, accumulated = 0, firstHit = Infinity;
  let before = { x: tank.x, y: tank.y };
  for (let frame = 1; frame <= horizon; frame++) {
    actions[self.id] = frame <= candidate.turnTicks ? turning : straight;
    step(sim, actions);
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
  return positionScore(obs, plan, target, opponents, tank) - crash - 1.8 * peak - 0.13 * accumulated;
}

function shotResult(obs, candidate, speedFactor, noEnemies = false) {
  const { self, rules } = obs;
  const sim = forkGame({ ...obs, bullets: [] });
  if (noEnemies) {
    for (const tank of sim.tanks) if (tank.id !== self.id) tank.alive = false;
  }
  const actions = sim.tanks.map(tank => packAction({ move: speedFactor * tank.speed
    / (tank.speed < 0 ? rules.reverseSpeed : rules.speed) }));
  const straight = packAction({ move: candidate.action.move });
  const fire = packAction({ ...candidate.action, fire: true });
  for (let tick = 1; tick <= SHOT_TICKS; tick++) {
    actions[self.id] = tick <= rules.decisionTicks ? fire
      : tick <= candidate.turnTicks ? candidate.input : straight;
    step(sim, actions);
    const hit = sim.events.find(event => event.type === 'hit' && event.owner === self.id);
    if (hit) return hit.target === self.id ? -tick : tick;
    if (tick >= rules.decisionTicks && !sim.bullets.length) break;
  }
  return 0;
}

function chooseAction(obs, plan, target, opponents, angles, tracks, horizon) {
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
    && obs.bullets.filter(bullet => bullet.owner === self.id).length < rules.maxShots;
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
      if (candidate.score + 31 <= score) break;
      const moving = shotResult(obs, candidate, 1);
      if (moving < 0) continue;
      const slowing = shotResult(obs, candidate, 0.25);
      if (slowing < 0 || (!moving && !slowing)) continue;
      // Audit the return path even when both opponent forecasts predict a hit.
      const returning = shotResult(obs, candidate, 0, true);
      if (returning < 0 && -returning < 35) continue;
      const reward = (moving ? 18 - moving * 0.13 : 0) + (slowing ? 13 - slowing * 0.09 : 0);
      const value = candidate.score + reward - (returning < 0 ? 5 : 0);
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
  if (memory.clearance?.until === settling.until) return clearanceAction(memory.clearance, tick);

  // After the last elimination, no tank can alter the remaining projectile paths.
  // Keep a maneuver only if the engine confirms survival through the actual deadline.
  function tryPlan(turning, driving, turnTicks, driveTicks) {
    const plan = { turning, driving, turnEnd: tick + turnTicks, driveEnd: tick + driveTicks, until: settling.until };
    const sim = forkGame(obs);
    const actions = sim.tanks.map(() => IDLE);
    const turnInput = packAction(turning), driveInput = packAction(driving);
    while (sim.tick < plan.until && sim.tanks[self.id].alive) {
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
    if (tick + duration >= settling.until) break;
  }
  return null;
}

export default function decide(obs, memory) {
  if (!obs.enemies.length && obs.settling) {
    const clearance = planClearance(obs, memory);
    if (clearance) return clearance;
  }
  const { target, opponents } = chooseOpponent(obs, memory);
  const end = (obs.settling?.until ?? obs.rules.tickLimit) - obs.tick;
  const horizon = Math.min(end, target ? 48 : 72);
  if (horizon <= 0) return HOLD;
  const tracks = nearbyTracks(obs, memory, horizon);
  // A surviving tank can still lose the round to any remaining shot, including its own.
  if (!target && !tracks.length) return HOLD;
  const angles = attackAngles(obs, opponents);
  const plan = drivingPlan(obs, target, angles);
  return chooseAction(obs, plan, target, opponents, angles, tracks, horizon);
}
