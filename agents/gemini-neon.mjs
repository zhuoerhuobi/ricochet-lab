import { cellAt, centerOf, circleHit, forkGame, IDLE, packAction, primaryControlZone, reflectWall, shortestAngle, step, wallHit } from '@ricochet/engine/sdk';

export const name = 'Gemini Neon';

const TWO_PI = Math.PI * 2;
const HEADINGS = 4096;
const SIN = Float64Array.from({ length: HEADINGS }, (_, i) => Math.round(Math.sin(i * TWO_PI / HEADINGS) * 1e7) / 1e7);
const cosH = h => SIN[(h + (HEADINGS >> 2)) & (HEADINGS - 1)];
const sinH = h => SIN[h & (HEADINGS - 1)];
const snapPos = v => Math.round(v * 4096) / 4096;
const SHOT_GRID = 2 ** 22;
const snapShot = v => Math.round(v * SHOT_GRID) / SHOT_GRID;
const CLEARANCE = 4 / SHOT_GRID;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function headingFromAngle(angle) {
  return Math.round(angle * HEADINGS / TWO_PI) & (HEADINGS - 1);
}

function headingDiff(fromH, toH) {
  let d = (toH - fromH) & (HEADINGS - 1);
  if (d >= (HEADINGS >> 1)) d -= HEADINGS;
  return d;
}

function quantizeAxis(v) {
  return Math.round(clamp(v, -1, 1) * 127) / 127;
}

function turnForDelta(deltaPerTick, turnStep) {
  return clamp(deltaPerTick / turnStep, -1, 1);
}

function headingDeltaForTurn(turn, turnStep) {
  return Math.round(quantizeAxis(turn) * turnStep);
}

function hasLOS(walls, x1, y1, x2, y2, radius) {
  return !wallHit(walls, x1, y1, x2 - x1, y2 - y1, radius);
}

function initMapData(map, rules) {
  const count = map.links.length;
  const pad = Math.max(rules.tankRadius * 2.2, 26);
  const bins = new Array(count);
  const centers = new Array(count);
  const deg = new Int8Array(count);
  for (let id = 0; id < count; id++) {
    const c = centerOf(map, id);
    centers[id] = c;
    deg[id] = map.links[id].length;
    const half = map.cell * 0.5 + pad;
    bins[id] = map.walls.filter(
      w => w.x1 <= c.x + half && w.x2 >= c.x - half && w.y1 <= c.y + half && w.y2 >= c.y - half
    );
  }
  return { count, bins, centers, deg };
}

function resolveWallsLocal(x, y, map, bins, radius) {
  const walls = bins[cellAt(map, x, y)];
  const r2 = radius * radius;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const cx = x < w.x1 ? w.x1 : x > w.x2 ? w.x2 : x;
    const cy = y < w.y1 ? w.y1 : y > w.y2 ? w.y2 : y;
    const dx = x - cx;
    const dy = y - cy;
    const sq = dx * dx + dy * dy;
    if (sq >= r2) continue;
    if (sq > 0) {
      const offset = (radius + 0.001) / Math.sqrt(sq) - 1;
      x += dx * offset;
      y += dy * offset;
    } else {
      const d0 = x - w.x1, d1 = w.x2 - x, d2 = y - w.y1, d3 = w.y2 - y;
      if (d0 <= d1 && d0 <= d2 && d0 <= d3) x = w.x1 - radius;
      else if (d1 <= d2 && d1 <= d3) x = w.x2 + radius;
      else if (d2 <= d3) y = w.y1 - radius;
      else y = w.y2 + radius;
    }
  }
  return { x: snapPos(x), y: snapPos(y) };
}

function wallClearanceAt(x, y, map, bins, tankRadius) {
  const walls = bins[cellAt(map, x, y)];
  let best = 30;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const cx = x < w.x1 ? w.x1 : x > w.x2 ? w.x2 : x;
    const cy = y < w.y1 ? w.y1 : y > w.y2 ? w.y2 : y;
    const d = Math.hypot(x - cx, y - cy) - tankRadius;
    if (d < best) best = d;
  }
  return best;
}

function stepTankOne(state, moveAxis, turnAxis, map, bins, rules, turnStep) {
  const thrust = quantizeAxis(moveAxis);
  const hd = headingDeltaForTurn(turnAxis, turnStep);
  const h = (state.heading + hd) & (HEADINGS - 1);
  const target = thrust * (thrust >= 0 ? rules.speed : rules.reverseSpeed);
  const speed = target;
  const nx = state.x + cosH(h) * speed / rules.hz;
  const ny = state.y + sinH(h) * speed / rules.hz;
  const pos = resolveWallsLocal(nx, ny, map, bins, rules.tankRadius);
  state.x = pos.x;
  state.y = pos.y;
  state.heading = h;
  state.speed = speed;
}

// Predict all active bullets into flat typed arrays.
// bState: 0=gone, 1=alive+unarmed(safe for owner only), 2=alive+armed(lethal to all)
function predictBullets(obs, md, horizon, exactTicks) {
  const { map, rules, self, bullets } = obs;
  const n = bullets.length;
  const stride = horizon + 1;
  const bx = new Float64Array(n * stride);
  const by = new Float64Array(n * stride);
  const bState = new Uint8Array(n * stride);
  const bOwner = new Int16Array(n);
  const bOwnBounced = new Uint8Array(n);
  const cellHeat = new Float64Array(md.count);
  const bulletR = rules.bulletRadius;
  const dt = 1 / rules.hz;
  const life = rules.bulletLifeTicks;
  const grace = rules.selfHitGraceTicks ?? 15;
  const maxB = rules.maxBounces;

  for (let i = 0; i < n; i++) {
    const b = bullets[i];
    bOwner[i] = b.owner;
    const isMine = b.owner === self.id;
    bOwnBounced[i] = (isMine && (b.bounces > 0 || b.armed)) ? 1 : 0;
    const base = i * stride;
    let x = b.x, y = b.y, vx = b.vx, vy = b.vy;
    let age = b.age, bounces = b.bounces, armed = b.armed;
    const ticksLeft = Math.min(horizon, Math.max(0, life - age));

    bx[base] = x;
    by[base] = y;
    bState[base] = armed ? 2 : 1;

    if (exactTicks) {
      let alive = ticksLeft > 0;
      for (let t = 1; t <= horizon; t++) {
        if (!alive) break;
        let rem = dt;
        for (let c = 0; rem > 1e-9 && c < 8; c++) {
          const dx = vx * rem, dy = vy * rem;
          const wall = wallHit(md.bins[cellAt(map, x, y)], x, y, dx, dy, bulletR);
          if (!wall) {
            x = snapShot(x + dx);
            y = snapShot(y + dy);
            break;
          }
          x = snapShot(x + dx * wall.t + wall.nx * CLEARANCE);
          y = snapShot(y + dy * wall.t + wall.ny * CLEARANCE);
          const ref = reflectWall(vx, vy, wall);
          vx = snapShot(ref.vx);
          vy = snapShot(ref.vy);
          armed = true;
          bounces++;
          if (maxB !== null && bounces > maxB) { alive = false; break; }
          rem *= 1 - wall.t;
        }
        age++;
        if (age >= grace) armed = true;
        if (age >= life) alive = false;
        if (alive) {
          bx[base + t] = x;
          by[base + t] = y;
          bState[base + t] = armed ? 2 : 1;
          if ((!isMine || armed) && (t & 3) === 0) {
            cellHeat[cellAt(map, x, y)] += 1 / (1 + t * 0.032);
          }
        }
      }
    } else {
      let curT = 0;
      let alive = ticksLeft > 0;
      let segCount = 0;
      while (alive && curT < ticksLeft && segCount < 14) {
        segCount++;
        const remTicks = ticksLeft - curT;
        const remSec = remTicks * dt;
        const dx = vx * remSec, dy = vy * remSec;
        const wall = wallHit(map.walls, x, y, dx, dy, bulletR);
        const segTicks = wall ? remTicks * wall.t : remTicks;
        const endT = Math.min(ticksLeft, curT + segTicks);
        const startTick = Math.floor(curT) + 1;
        const endTick = Math.floor(endT);

        for (let t = startTick; t <= endTick; t++) {
          const frac = (t - curT) * dt;
          const px = x + vx * frac;
          const py = y + vy * frac;
          bx[base + t] = px;
          by[base + t] = py;
          const armNow = armed || (age + t >= grace);
          bState[base + t] = armNow ? 2 : 1;
          if ((!isMine || armNow) && (t & 3) === 0) {
            cellHeat[cellAt(map, px, py)] += 1 / (1 + t * 0.032);
          }
        }

        if (!wall) break;
        x = snapShot(x + dx * wall.t + wall.nx * CLEARANCE);
        y = snapShot(y + dy * wall.t + wall.ny * CLEARANCE);
        const ref = reflectWall(vx, vy, wall);
        vx = snapShot(ref.vx);
        vy = snapShot(ref.vy);
        armed = true;
        bounces++;
        if (maxB !== null && bounces > maxB) { alive = false; break; }
        curT = endT;
        if (segTicks < 1e-4) curT += 0.01;
      }
    }
  }

  return { n, horizon, stride, bx, by, bState, bOwner, bOwnBounced, cellHeat };
}

function bfsFrom(map, startCell, count) {
  const dist = new Int16Array(count);
  dist.fill(-1);
  const queue = new Int16Array(count);
  let head = 0, tail = 0;
  dist[startCell] = 0;
  queue[tail++] = startCell;
  while (head < tail) {
    const u = queue[head++];
    const d1 = dist[u] + 1;
    const adj = map.links[u];
    for (let i = 0; i < adj.length; i++) {
      const v = adj[i];
      if (dist[v] === -1) {
        dist[v] = d1;
        queue[tail++] = v;
      }
    }
  }
  return dist;
}

function findWeightedPath(map, startCell, goalCell, cellCost, count) {
  if (startCell === goalCell) return [startCell];
  const dist = new Float64Array(count);
  dist.fill(Infinity);
  const prev = new Int16Array(count);
  prev.fill(-1);
  const used = new Uint8Array(count);
  dist[startCell] = 0;

  for (let iter = 0; iter < count; iter++) {
    let u = -1, best = Infinity;
    for (let i = 0; i < count; i++) {
      if (!used[i] && dist[i] < best) { best = dist[i]; u = i; }
    }
    if (u === -1 || u === goalCell) break;
    used[u] = 1;
    const adj = map.links[u];
    for (let i = 0; i < adj.length; i++) {
      const v = adj[i];
      if (used[v]) continue;
      const nd = best + 1 + cellCost[v];
      if (nd < dist[v]) {
        dist[v] = nd;
        prev[v] = u;
      }
    }
  }
  if (prev[goalCell] === -1) return [startCell];
  const path = [];
  for (let c = goalCell; c !== -1; c = prev[c]) path.push(c);
  path.reverse();
  return path;
}

// Exact replica of engine/control.mjs `placeControlPoint` cell selector (to pre-position before tick 1800!).
function predictNextControlCell(distSelf, distFromEnemy, count) {
  let cell = 0, smallestSpread = Infinity, shortestTrip = Infinity;
  const eLen = distFromEnemy.length;
  for (let id = 0; id < count; id++) {
    let near = distSelf[id], far = distSelf[id];
    if (near < 0) continue;
    for (let i = 0; i < eLen; i++) {
      const d = distFromEnemy[i][id];
      if (d < near) near = d;
      if (d > far) far = d;
    }
    const spread = far - near;
    if (spread < smallestSpread || (spread === smallestSpread && far < shortestTrip)) {
      cell = id; smallestSpread = spread; shortestTrip = far;
    }
  }
  return cell;
}

// Predictive Enemy Dodge-Trap Simulator with heading/velocity commitment bias.
function predictEnemyDodge(e, pred, map, md, rules, turnStep, simTicks) {
  const hitR = rules.tankRadius + rules.bulletRadius + 0.5;
  const hitR2 = hitR * hitR;
  const horizon = Math.min(simTicks, pred.horizon);
  const n = pred.n;
  const stride = pred.stride;
  const bx = pred.bx, by = pred.by, bState = pred.bState, bOwner = pred.bOwner;

  const nearIdx = [];
  const checkRad2 = (hitR + rules.speed * (horizon / rules.hz) + 18) ** 2;
  for (let bi = 0; bi < n; bi++) {
    const base = bi * stride;
    let relevant = false;
    for (let t = 2; t <= horizon; t += 4) {
      const st = bState[base + t];
      if (st === 0 || (st === 1 && bOwner[bi] === e.id)) continue;
      const ddx = e.x - bx[base + t], ddy = e.y - by[base + t];
      if (ddx * ddx + ddy * ddy < checkRad2) { relevant = true; break; }
    }
    if (relevant) nearIdx.push(bi);
  }

  const nearCount = nearIdx.length;
  if (nearCount === 0) {
    return { pressured: false, stayDies: false, escapePts: [], surviveRatio: 1.0 };
  }

  const moves = [
    [0, 0], [1, 0], [-1, 0],
    [1, 1], [1, -1], [-1, 1], [-1, -1],
  ];
  const results = [];
  let stayDies = false;
  let straightDies = false;
  let survivors = 0;
  const curSpd = Math.hypot(e.vx, e.vy);

  for (let mi = 0; mi < moves.length; mi++) {
    const [m1, t1] = moves[mi];
    const st = { x: e.x, y: e.y, heading: e.heading, speed: e.speed };
    let hitT = Infinity;
    let minC = Infinity;
    for (let t = 1; t <= horizon; t++) {
      stepTankOne(st, m1, t <= 16 ? t1 : 0, map, md.bins, rules, turnStep);
      if (t <= 24 || (t & 1) === 0) {
        for (let k = 0; k < nearCount; k++) {
          const bi = nearIdx[k];
          const idx = bi * stride + t;
          const bst = bState[idx];
          if (bst === 0 || (bst === 1 && bOwner[bi] === e.id)) continue;
          const d2 = (st.x - bx[idx]) ** 2 + (st.y - by[idx]) ** 2;
          if (d2 <= hitR2) {
            hitT = t;
            minC = -1;
            break;
          } else {
            const c = Math.sqrt(d2) - hitR;
            if (c < minC) minC = c;
          }
        }
        if (hitT < Infinity) break;
      }
    }
    const survived = hitT === Infinity;
    if (mi === 0 && !survived) stayDies = true;
    if ((mi === 1 && e.speed >= 0 && !survived) || (mi === 2 && e.speed < 0 && !survived)) straightDies = true;
    if (survived) {
      survivors++;
      const wc = wallClearanceAt(st.x, st.y, map, md.bins, rules.tankRadius);
      let commitBonus = 0;
      if (curSpd > 20) {
        const dx = st.x - e.x, dy = st.y - e.y;
        const dn = Math.hypot(dx, dy);
        if (dn > 4) commitBonus = ((dx * e.vx + dy * e.vy) / (dn * curSpd)) * 18;
      }
      results.push({ x: st.x, y: st.y, score: Math.min(minC, 18) * 3 + Math.min(wc, 10) + commitBonus });
    }
  }

  results.sort((a, b) => b.score - a.score);
  const pressured = stayDies || straightDies || survivors <= 4;
  return {
    pressured,
    stayDies,
    surviveRatio: survivors / moves.length,
    escapePts: results.slice(0, 2),
  };
}

// Trace a single bullet ray from (sx, sy) at heading h, verifying enemy hit & strict self-safety.
function traceSingleRay(obs, sx, sy, heading, maxDist, maxBounces, selfFutureX, selfFutureY, selfFutureLen, overrideTarget = null) {
  const { map, rules, enemies } = obs;
  const dx = cosH(heading), dy = sinH(heading);
  const bulletR = rules.bulletRadius;
  const hitR = rules.tankRadius + bulletR;
  const bSpeed = rules.bulletSpeed;
  const hz = rules.hz;
  const grace = rules.selfHitGraceTicks ?? 15;

  let muzzle = rules.muzzleDistance;
  const barrier = wallHit(map.walls, sx, sy, dx * muzzle, dy * muzzle, bulletR);
  let clampedMuzzle = false;
  if (barrier) {
    muzzle = Math.max(0, muzzle * barrier.t - 0.01);
    clampedMuzzle = true;
  }
  let x = sx + dx * muzzle;
  let y = sy + dy * muzzle;
  let vx = dx * bSpeed;
  let vy = dy * bSpeed;
  let armed = false;
  let bounces = 0;
  let traveled = 0;
  let elapsedTicks = 0;
  let firstWallDist = Infinity;

  let hitEnemy = null;
  let hitEnemyTick = Infinity;
  let hitEnemyBounces = 0;
  let selfDangerTick = Infinity;
  let selfDangerAfterHit = Infinity;

  // Instant tick-0 muzzle overlap
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const d = Math.hypot(x - e.x, y - e.y);
    if (d <= hitR - 0.2) {
      return {
        hitEnemy: e, hitTick: 0, bounces: 0, firstWallDist: muzzle,
        selfDangerTick: Infinity, selfDangerAfterHit: Infinity, clampedMuzzle,
      };
    }
  }

  const maxSegs = maxBounces + 2;
  for (let seg = 0; seg < maxSegs && traveled < maxDist; seg++) {
    const remDist = maxDist - traveled;
    const remSec = remDist / bSpeed;
    const sdx = vx * remSec, sdy = vy * remSec;
    const wall = wallHit(map.walls, x, y, sdx, sdy, bulletR);
    const segT = wall ? wall.t : 1;
    const segDx = sdx * segT, segDy = sdy * segT;
    const segDist = remDist * segT;
    const segTicks = segDist / (bSpeed / hz);
    if (seg === 0 && wall) firstWallDist = muzzle + segDist;

    if (!hitEnemy && overrideTarget && bounces <= maxBounces) {
      const effR = hitR - (bounces === 0 ? 0.8 : 1.8);
      const t = circleHit(x, y, segDx, segDy, overrideTarget.x, overrideTarget.y, effR);
      if (t < 1) {
        hitEnemy = overrideTarget.enemy;
        hitEnemyTick = elapsedTicks + segTicks * t;
        hitEnemyBounces = bounces;
      }
    }

    if (!hitEnemy && bounces <= maxBounces) {
      let bestT = Infinity, bestE = null;
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        const approxT = elapsedTicks / hz + Math.hypot(e.x - x, e.y - y) / bSpeed;
        const leadScale = clamp(1 - approxT * 0.42, 0.22, 0.90);
        const ex = e.x + e.vx * Math.min(approxT, 0.58) * leadScale;
        const ey = e.y + e.vy * Math.min(approxT, 0.58) * leadScale;
        const validLead = !wallHit(map.walls, e.x, e.y, ex - e.x, ey - e.y, rules.tankRadius);
        const tx = validLead ? ex : e.x;
        const ty = validLead ? ey : e.y;
        const effR = hitR - (bounces === 0 ? 0.5 : bounces === 1 ? 1.5 : 2.3);
        const t = circleHit(x, y, segDx, segDy, tx, ty, effR);
        if (t < bestT) { bestT = t; bestE = e; }
      }
      if (bestE) {
        hitEnemy = bestE;
        hitEnemyTick = elapsedTicks + segTicks * bestT;
        hitEnemyBounces = bounces;
      }
    }

    const startTick = Math.max(1, Math.ceil(elapsedTicks));
    const endTick = Math.min(selfFutureLen - 1, Math.floor(elapsedTicks + segTicks));
    for (let t = startTick; t <= endTick; t++) {
      if (!armed && t < grace) continue;
      const frac = segTicks > 1e-6 ? (t - elapsedTicks) / segTicks : 0;
      const px = x + segDx * frac;
      const py = y + segDy * frac;
      const ds = Math.hypot(px - selfFutureX[t], py - selfFutureY[t]);
      if (ds < hitR + 7.2) {
        if (t < hitEnemyTick) {
          if (t < selfDangerTick) selfDangerTick = t;
        } else {
          if (t < selfDangerAfterHit) selfDangerAfterHit = t;
        }
      }
    }

    if (!wall) break;
    x = snapShot(x + segDx + wall.nx * CLEARANCE);
    y = snapShot(y + segDy + wall.ny * CLEARANCE);
    const ref = reflectWall(vx, vy, wall);
    vx = snapShot(ref.vx);
    vy = snapShot(ref.vy);
    armed = true;
    bounces++;
    traveled += segDist;
    elapsedTicks += segTicks;
    if (segDist < 1e-3) break;
  }

  return {
    hitEnemy, hitTick: hitEnemyTick, bounces: hitEnemyBounces, firstWallDist,
    selfDangerTick, selfDangerAfterHit, clampedMuzzle,
  };
}

// Engine 5.0 Volley-Aware Shot Tracer:
// When shotsPerFire === 3 (Level 3), simulates ALL THREE rays (center, -spreadH, +spreadH) for BOTH hit quality & strict self-safety!
function traceShot(obs, sx, sy, heading, maxDist, maxBounces, selfFutureX, selfFutureY, selfFutureLen, overrideTarget, shotsPerFire, spreadH) {
  const r0 = traceSingleRay(obs, sx, sy, heading, maxDist, maxBounces, selfFutureX, selfFutureY, selfFutureLen, overrideTarget);
  if (shotsPerFire !== 3) return { ...r0, spreadClean: false };

  // Also trace both +/- 7 deg side rays so we NEVER self-kill on a side-ray corner bounce!
  const sideDist = Math.min(maxDist, 240);
  const sideMaxB = Math.min(maxBounces, 1);
  const rL = traceSingleRay(obs, sx, sy, (heading - spreadH) & (HEADINGS - 1), sideDist, sideMaxB, selfFutureX, selfFutureY, selfFutureLen, overrideTarget);
  const rR = traceSingleRay(obs, sx, sy, (heading + spreadH) & (HEADINGS - 1), sideDist, sideMaxB, selfFutureX, selfFutureY, selfFutureLen, overrideTarget);

  const minSelfDanger = Math.min(r0.selfDangerTick, rL.selfDangerTick, rR.selfDangerTick);
  const minSelfAfter = Math.min(r0.selfDangerAfterHit, rL.selfDangerAfterHit, rR.selfDangerAfterHit);
  // Any ray clamped deeply against a wall right in front of us (without instant tick-0 kill) is dangerous!
  const unsafeClamp =
    (r0.clampedMuzzle && r0.hitTick > 2) ||
    (rL.clampedMuzzle && rL.hitTick > 2 && rL.firstWallDist < 17) ||
    (rR.clampedMuzzle && rR.hitTick > 2 && rR.firstWallDist < 17);

  // Pick fastest enemy hit among the 3 rays (preferring center ray on near ties)
  let best = r0;
  if (!best.hitEnemy || (rL.hitEnemy && rL.hitTick + 3 < best.hitTick)) best = rL;
  if (!best.hitEnemy || (rR.hitEnemy && rR.hitTick + 3 < best.hitTick)) best = rR;

  // Clean wide-net bonus when center hits and both side rays travel clear >= 38u to trap lateral dodges!
  const spreadClean = Boolean(r0.hitEnemy && rL.firstWallDist >= 38 && rR.firstWallDist >= 38);

  return {
    hitEnemy: best.hitEnemy,
    hitTick: best.hitTick,
    bounces: best.bounces,
    selfDangerTick: minSelfDanger,
    selfDangerAfterHit: minSelfAfter,
    clampedMuzzle: unsafeClamp,
    spreadClean,
  };
}

function predictEnemyPos(e, self, map, rules, leadMult = 1.0) {
  const dist = Math.hypot(e.x - self.x, e.y - self.y);
  let t = Math.max(0, (dist - rules.muzzleDistance) / rules.bulletSpeed);
  for (let k = 0; k < 2; k++) {
    const tEff = Math.min(0.65, t * leadMult);
    const px = e.x + e.vx * tEff;
    const py = e.y + e.vy * tEff;
    t = Math.max(0, (Math.hypot(px - self.x, py - self.y) - rules.muzzleDistance) / rules.bulletSpeed);
  }
  const damp = clamp(1 - t * 0.35, 0.3, 0.94) * leadMult;
  const dt = Math.min(0.6, t * damp);
  let dx = e.vx * dt, dy = e.vy * dt;
  const hit = wallHit(map.walls, e.x, e.y, dx, dy, rules.tankRadius + 0.5);
  if (hit) {
    dx *= Math.max(0, hit.t - 0.05);
    dy *= Math.max(0, hit.t - 0.05);
  }
  return { x: e.x + dx, y: e.y + dy, t };
}

function findCandidateShots(
  obs, md, myBullets, myShotsPerFire, spreadH, allowTwoBounce,
  selfFutureX, selfFutureY, selfFutureLen, enemyDodgeInfo, cpThreatId
) {
  const { self, enemies, map, rules } = obs;
  const walls = map.walls;
  const bR = rules.bulletRadius;
  const candidates = [];
  const seenHeadings = new Set();

  function consider(angle, maxB, maxDist, tag, bonusScore, overrideTarget = null) {
    const h = headingFromAngle(angle);
    if (seenHeadings.has(h)) return;
    seenHeadings.add(h);
    const res = traceShot(
      obs, self.x, self.y, h, maxDist, maxB,
      selfFutureX, selfFutureY, selfFutureLen, overrideTarget, myShotsPerFire, spreadH
    );
    if (!res.hitEnemy) return;
    if (res.selfDangerTick < 90) return;
    if (res.clampedMuzzle && res.hitTick > 2) return;
    if (res.selfDangerAfterHit < 42 && res.hitTick > 10) return;

    const e = res.hitEnemy;
    const dist = Math.hypot(e.x - self.x, e.y - self.y);
    const aimDiff = Math.abs(headingDiff(self.heading, h)) * TWO_PI / HEADINGS;
    const directLOS = hasLOS(walls, self.x, self.y, e.x, e.y, bR);
    const angEToSelf = Math.atan2(self.y - e.y, self.x - e.x);
    const enemyAimErr = Math.abs(shortestAngle(angEToSelf - e.angle));
    const ux = (e.x - self.x) / Math.max(1, dist), uy = (e.y - self.y) / Math.max(1, dist);
    const enemyClosing = -(e.vx * ux + e.vy * uy);
    const eWallClear = wallClearanceAt(e.x, e.y, map, md.bins, rules.tankRadius);
    const eDeg = md.deg[cellAt(map, e.x, e.y)];

    let score = 200 - res.hitTick * 1.75 - res.bounces * 24 - aimDiff * 36 + bonusScore;
    if (res.hitTick <= 3) score += 260;
    else if (res.hitTick <= 16) score += 120;
    else if (res.hitTick <= 28) score += 62;
    if (res.spreadClean && res.bounces === 0 && dist >= 38 && dist <= 150) score += 55; // Level-3 shotgun net!
    if (enemyClosing > 35 && res.bounces === 0 && dist < 135) score += 60;
    if (res.bounces > 0 && !directLOS) score += 30;
    if (enemyAimErr > 0.95) score += 32;
    if (eDeg === 1) score += 32;
    if (eWallClear < 4) score += 24;
    if (e.id === cpThreatId) score += 52; // Punish enemy capturing control point!
    if ((e.level ?? 1) === 3) score += 24; // High-value Level-3 threat!
    if (res.selfDangerAfterHit < 74) score -= (74 - res.selfDangerAfterHit) * 0.6;
    if (dist > 200 && !overrideTarget) score -= (dist - 200) * 0.4;

    candidates.push({
      heading: h,
      angle: h * TWO_PI / HEADINGS,
      aimDiff,
      score,
      tag,
      overrideTarget,
      enemyClosing,
      enemyAimErr,
      enemyCornered: eDeg === 1 || eWallClear < 4 || e.id === cpThreatId,
      ...res,
    });
  }

  // 0. Opportunistic sweep along current heading
  consider(self.angle, 2, 210, 'sweep', 10);

  // 1. Direct, Dodge-Trap, & Wall-Cut Pincer Shots
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const dist = Math.hypot(e.x - self.x, e.y - self.y);
    if (dist > 360) continue;
    const los = hasLOS(walls, self.x, self.y, e.x, e.y, bR);
    const dInfo = enemyDodgeInfo[i];

    // Dodge-Trap Checkmate Shot
    if (dInfo && dInfo.pressured && dInfo.escapePts.length > 0 && dist < 200) {
      for (let ei = 0; ei < dInfo.escapePts.length; ei++) {
        const ep = dInfo.escapePts[ei];
        const trapBonus = dInfo.stayDies ? (ei === 0 ? 105 : 74) : (ei === 0 ? 60 : 36);
        if (hasLOS(walls, self.x, self.y, ep.x, ep.y, bR)) {
          consider(
            Math.atan2(ep.y - self.y, ep.x - self.x),
            0, Math.min(300, dist + 80), 'dodge-trap', trapBonus,
            { x: ep.x, y: ep.y, enemy: e }
          );
        }
      }
    }

    if (los) {
      const predPos = predictEnemyPos(e, self, map, rules, 1.0);
      if (hasLOS(walls, self.x, self.y, predPos.x, predPos.y, bR)) {
        consider(Math.atan2(predPos.y - self.y, predPos.x - self.x), 0, Math.min(380, dist + 80), 'direct-lead', 16);
      }
      consider(Math.atan2(e.y - self.y, e.x - self.x), 0, Math.min(380, dist + 80), 'direct-raw', 10);

      if (dist >= 45 && dist <= 145) {
        const angC = Math.atan2(predPos.y - self.y, predPos.x - self.x);
        const offsetAng = Math.atan2(18, dist);
        const perpX = -Math.sin(angC), perpY = Math.cos(angC);
        const clearL = !wallHit(walls, e.x, e.y, perpX * 24, perpY * 24, rules.tankRadius);
        const clearR = !wallHit(walls, e.x, e.y, -perpX * 24, -perpY * 24, rules.tankRadius);
        if (clearL && !clearR) {
          consider(angC + offsetAng * 0.65, 0, dist + 60, 'wall-cut-L', 34, { x: e.x + perpX * 22, y: e.y + perpY * 22, enemy: e });
        } else if (clearR && !clearL) {
          consider(angC - offsetAng * 0.65, 0, dist + 60, 'wall-cut-R', 34, { x: e.x - perpX * 22, y: e.y - perpY * 22, enemy: e });
        } else if (dInfo && dInfo.pressured && dist < 125) {
          consider(angC + offsetAng, 0, dist + 60, 'bracket-L', 28, { x: e.x + perpX * 22, y: e.y + perpY * 22, enemy: e });
          consider(angC - offsetAng, 0, dist + 60, 'bracket-R', 28, { x: e.x - perpX * 22, y: e.y - perpY * 22, enemy: e });
        }
      }
    }
  }

  // 2. 1-Bounce Bank Shots
  const maxBank1 = myBullets >= 4 ? 165 : 235;
  for (let ei = 0; ei < enemies.length; ei++) {
    const e = enemies[ei];
    const eDist = Math.hypot(e.x - self.x, e.y - self.y);
    if (eDist > maxBank1) continue;
    const dInfo = enemyDodgeInfo[ei];
    const predPos = predictEnemyPos(e, self, map, rules, 0.55);
    const targets = [{ pt: predPos, ov: null, bonus: 10 }];
    if (Math.hypot(predPos.x - e.x, predPos.y - e.y) > 5) targets.push({ pt: e, ov: null, bonus: 4 });
    if (dInfo && dInfo.pressured && dInfo.escapePts.length > 0) {
      const ep = dInfo.escapePts[0];
      targets.push({ pt: ep, ov: { x: ep.x, y: ep.y, enemy: e }, bonus: 55 });
    }

    for (let ti = 0; ti < targets.length; ti++) {
      const { pt, ov, bonus } = targets[ti];
      for (let wi = 0; wi < walls.length; wi++) {
        const w = walls[wi];
        const horiz = w.horizontal;
        const a = horiz ? self.y : self.x;
        const b = horiz ? pt.y : pt.x;
        const lo = horiz ? w.y1 : w.x1;
        const hi = horiz ? w.y2 : w.x2;
        const plane = a < lo ? lo - bR : hi + bR;
        if ((a - plane) * (b - plane) <= 0) continue;
        const mx = horiz ? pt.x : 2 * plane - b;
        const my = horiz ? 2 * plane - b : pt.y;
        const dx = mx - self.x, dy = my - self.y;
        const pathLen = Math.hypot(dx, dy);
        if (pathLen >= maxBank1 || pathLen < 24) continue;
        const t = (plane - a) / (horiz ? dy : dx);
        if (!(t > 0.05 && t < 0.95)) continue;
        const hx = self.x + t * dx, hy = self.y + t * dy;
        if (horiz ? (hx < w.x1 + 2 || hx > w.x2 - 2) : (hy < w.y1 + 2 || hy > w.y2 - 2)) continue;
        consider(Math.atan2(dy, dx), 1, pathLen + 35, ov ? 'bank1-trap' : 'bank1', bonus, ov);
      }
    }
  }

  // 3. 2-Bounce Bank Shots (when bullet clutter is low)
  if (allowTwoBounce && myBullets <= 3) {
    const hasShort = candidates.some(c => c.hitTick < 50);
    if (!hasShort) {
      const maxBank2 = 215;
      for (let ei = 0; ei < Math.min(enemies.length, 2); ei++) {
        const e = enemies[ei];
        if (Math.hypot(e.x - self.x, e.y - self.y) > 180) continue;
        const nearSelf = [], nearE = [];
        for (let wi = 0; wi < walls.length; wi++) {
          const w = walls[wi];
          const cx = clamp(self.x, w.x1, w.x2), cy = clamp(self.y, w.y1, w.y2);
          if (Math.hypot(self.x - cx, self.y - cy) < 135) nearSelf.push(w);
          const ex = clamp(e.x, w.x1, w.x2), ey = clamp(e.y, w.y1, w.y2);
          if (Math.hypot(e.x - ex, e.y - ey) < 135) nearE.push(w);
        }
        for (let i1 = 0; i1 < nearSelf.length; i1++) {
          const w1 = nearSelf[i1];
          const h1 = w1.horizontal;
          const a1 = h1 ? self.y : self.x;
          const p1 = a1 < (h1 ? w1.y1 : w1.x1) ? (h1 ? w1.y1 : w1.x1) - bR : (h1 ? w1.y2 : w1.x2) + bR;
          for (let i2 = 0; i2 < nearE.length; i2++) {
            const w2 = nearE[i2];
            if (w1 === w2) continue;
            const h2 = w2.horizontal;
            const b2 = h2 ? e.y : e.x;
            const p2 = b2 < (h2 ? w2.y1 : w2.x1) ? (h2 ? w2.y1 : w2.x1) - bR : (h2 ? w2.y2 : w2.x2) + bR;
            const m2x = h2 ? e.x : 2 * p2 - e.x;
            const m2y = h2 ? 2 * p2 - e.y : e.y;
            const m1x = h1 ? m2x : 2 * p1 - m2x;
            const m1y = h1 ? 2 * p1 - m2y : m2y;
            const dx = m1x - self.x, dy = m1y - self.y;
            const len = Math.hypot(dx, dy);
            if (len > maxBank2 || len < 45) continue;
            const t1 = (p1 - a1) / (h1 ? dy : dx);
            if (!(t1 > 0.04 && t1 < 0.85)) continue;
            const ix = self.x + t1 * dx, iy = self.y + t1 * dy;
            if (h1 ? (ix < w1.x1 + 1 || ix > w1.x2 - 1) : (iy < w1.y1 + 1 || iy > w1.y2 - 1)) continue;
            consider(Math.atan2(dy, dx), 2, len + 25, 'bank2', 0);
          }
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

function isDuplicateShot(obs, heading, tag) {
  const { self, bullets, rules } = obs;
  const dx = cosH(heading), dy = sinH(heading);
  const isTrap = tag === 'dodge-trap' || tag === 'bank1-trap' || tag === 'wall-cut-L' || tag === 'wall-cut-R' || tag === 'bracket-L' || tag === 'bracket-R';
  const maxAge = isTrap ? 10 : 14;
  const minDot = isTrap ? 0.9978 : 0.996;
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (b.owner !== self.id || b.age > maxAge || b.bounces > 0) continue;
    const dot = (b.vx * dx + b.vy * dy) / rules.bulletSpeed;
    if (dot > minDot) return true;
  }
  return false;
}

function stepAndCheckRange(
  st, mv, tn, startT, endT, map, md, rules, turnStep,
  pred, nearBullets, muzzleThreats, selfId, hitR, killerEnemyId,
  trackCP = null
) {
  const stride = pred.stride;
  const bx = pred.bx, by = pred.by, bState = pred.bState, bOwner = pred.bOwner;
  const nbLen = nearBullets.length;
  const mtLen = muzzleThreats.length;
  const hitMargin = hitR + 0.9;
  const hitR2 = hitMargin * hitMargin;
  const warnR = hitR + 14;
  const warnR2 = warnR * warnR;
  const muzzleDangerR = hitR + 2.0;
  const muzzleDangerR2 = muzzleDangerR * muzzleDangerR;

  let hitTick = Infinity;
  let minClearance = Infinity;
  let dangerCost = 0;
  let muzzleDeathTick = Infinity;
  let phantomCost = 0;
  let midWallPen = 0;
  let maxCpDistSq = 0;

  for (let t = startT; t <= endT; t++) {
    const prevX = st.x, prevY = st.y;
    stepTankOne(st, mv, tn, map, md.bins, rules, turnStep);

    if (trackCP !== null) {
      const cpd2 = (st.x - trackCP.x) ** 2 + (st.y - trackCP.y) ** 2;
      if (cpd2 > maxCpDistSq) maxCpDistSq = cpd2;
    }

    // Mid-trajectory wall-scrape prevention (eliminates sliding flush along walls into bounced bullets!)
    if (t === 16 && nbLen > 0) {
      const wc = wallClearanceAt(st.x, st.y, map, md.bins, rules.tankRadius);
      if (wc < 3.5) midWallPen += (3.5 - wc) * 6.5;
    }

    const checkStep = t <= 48 || (t & 1) === 0;
    if (checkStep && t <= pred.horizon && nbLen > 0) {
      const urg = Math.exp(-t * 0.032);
      const midX = (prevX + st.x) * 0.5, midY = (prevY + st.y) * 0.5;
      for (let ni = 0; ni < nbLen; ni++) {
        const bi = nearBullets[ni];
        const idx = bi * stride + t;
        const bst = bState[idx];
        if (bst === 0 || (bst === 1 && bOwner[bi] === selfId)) continue;
        const bpx = bx[idx], bpy = by[idx];
        let d2 = (st.x - bpx) ** 2 + (st.y - bpy) ** 2;
        if (t <= 36 && d2 < (hitR + 6) * (hitR + 6)) {
          const mbx = (bx[idx - 1] + bpx) * 0.5, mby = (by[idx - 1] + bpy) * 0.5;
          const md2 = (midX - mbx) ** 2 + (midY - mby) ** 2;
          if (md2 < d2) d2 = md2;
        }
        if (d2 <= hitR2) {
          if (t < hitTick) hitTick = t;
          minClearance = Math.min(minClearance, Math.sqrt(d2) - hitR);
        } else if (d2 < warnR2) {
          const clear = Math.sqrt(d2) - hitR;
          if (clear < minClearance) minClearance = clear;
          const pen = 1 - clear / 14;
          dangerCost += pen * pen * urg * 190;
        }
      }
      if (hitTick <= 20) break;
    }

    if (mtLen > 0 && t <= 26) {
      for (let mi = 0; mi < mtLen; mi++) {
        const mt = muzzleThreats[mi];
        if (mt.enemyId === killerEnemyId) continue;
        if (t < mt.fireTick) continue;

        if (t <= mt.fireTick + 8 && mt.canInstantMuzzle) {
          const dtSec = t / rules.hz;
          const ex = mt.ex + mt.evx * dtSec;
          const ey = mt.ey + mt.evy * dtSec;
          const distToE = Math.hypot(st.x - ex, st.y - ey);
          if (distToE <= rules.muzzleDistance + hitR + 2.8) {
            const angEtoMe = Math.atan2(st.y - ey, st.x - ex);
            const maxTurned = 0.051 * t + 0.16 + mt.extraSpread;
            const err = Math.abs(shortestAngle(angEtoMe - mt.eAngle));
            if (err <= maxTurned) {
              const aimA = err <= 0.051 * t ? angEtoMe : mt.eAngle + Math.sign(shortestAngle(angEtoMe - mt.eAngle)) * 0.051 * t;
              const mx = ex + Math.cos(aimA) * rules.muzzleDistance;
              const my = ey + Math.sin(aimA) * rules.muzzleDistance;
              const md2 = (st.x - mx) ** 2 + (st.y - my) ** 2;
              if (md2 <= muzzleDangerR2) {
                if (t < muzzleDeathTick) muzzleDeathTick = t;
              } else if (md2 < (muzzleDangerR + 9) ** 2) {
                phantomCost += 360;
              }
            }
          }
        }

        if (mt.hasRay && (t <= 16 || (t & 1) === 0)) {
          const flight = (t - mt.fireTick) / rules.hz;
          const px = mt.rx + mt.rvx * flight;
          const py = mt.ry + mt.rvy * flight;
          const d = Math.hypot(st.x - px, st.y - py);
          if (d < hitR + 8) {
            const urgency = t <= 14 ? 2.2 : 0.9;
            phantomCost += mt.weight * urgency * (1 - Math.max(0, d - hitR) / 8) * 130;
          }
        }
      }
    }
  }

  return { hitTick, minClearance, dangerCost, muzzleDeathTick, phantomCost, midWallPen, maxCpDistSq };
}

// Verify a settling action schedule using the REAL engine (`forkGame` + `step`) all the way to round victory!
function verifySettleSchedule(obs, schedule) {
  const sim = forkGame(obs);
  const selfId = obs.self.id;
  const nTanks = sim.tanks.length;
  const acts = new Array(nTanks).fill(IDLE);
  const startTick = obs.tick;
  let si = 0;
  let guard = 0;

  while (!sim.outcome && guard++ < 260) {
    const rel = sim.tick - startTick;
    while (si + 1 < schedule.length && rel >= schedule[si][2]) si++;
    const seg = schedule[si];
    acts[selfId] = seg ? packAction({ move: seg[0], turn: seg[1], fire: false }) : IDLE;
    step(sim, acts);
    if (!sim.tanks[selfId].alive) return false;
  }
  return Boolean(sim.outcome && sim.outcome.winner === selfId);
}

// === MATHEMATICALLY-VERIFIED ZERO-DRIFT SETTLING SOLVER ===
function solveSettling(obs, memory, md, turnStep) {
  const { self, map, rules } = obs;
  const selfId = self.id;

  if (memory.settlePlan && memory.settleUntil === (obs.settling ?? -1)) {
    const rel = obs.tick - memory.settleStartTick;
    const plan = memory.settlePlan;
    for (let i = 0; i < plan.length; i++) {
      if (rel < plan[i][2]) {
        return { move: plan[i][0], turn: plan[i][1], fire: false };
      }
    }
    return { move: 0, turn: 0, fire: false };
  }

  const remTicks = obs.settling ? Math.max(4, obs.settling - obs.tick) : 180;
  const horizon = Math.min(184, remTicks + 2);

  const staySchedule = [[0, 0, remTicks + 4]];
  if (obs.bullets.length === 0 || verifySettleSchedule(obs, staySchedule)) {
    memory.settlePlan = staySchedule;
    memory.settleStartTick = obs.tick;
    memory.settleUntil = obs.settling ?? -1;
    return { move: 0, turn: 0, fire: false };
  }

  // Scale cleanly to Level-2/3 30-50 bullet storms while keeping `forkGame` verification 100% exact!
  const useExact = obs.bullets.length <= 24;
  const pred = predictBullets(obs, md, horizon, useExact);
  const hitR = rules.tankRadius + rules.bulletRadius;

  const firstActions = [
    [0, 0], [1, 0], [-1, 0],
    [1, 1], [1, -1], [-1, 1], [-1, -1],
    [1, 0.5], [1, -0.5], [-1, 0.5], [-1, -0.5],
    [0, 1], [0, -1],
  ];
  const blockActions = [
    [0, 0], [1, 0], [-1, 0],
    [1, 1], [1, -1], [-1, 1], [-1, -1],
  ];

  const stride = pred.stride;
  const bx = pred.bx, by = pred.by, bState = pred.bState, bOwner = pred.bOwner;
  const hitMargin = hitR + 0.9;
  const hitR2 = hitMargin * hitMargin;
  const warnR = hitR + 16;
  const warnR2 = warnR * warnR;

  function advanceBlock(node, mv, tn, startT, endT) {
    const st = { x: node.x, y: node.y, heading: node.heading, speed: node.speed };
    let hitTick = node.hitTick;
    let minClear = node.minClear;
    let penalty = node.penalty;

    for (let t = startT; t <= endT; t++) {
      const px = st.x, py = st.y;
      stepTankOne(st, mv, tn, map, md.bins, rules, turnStep);
      if (t <= pred.horizon) {
        const urg = Math.exp(-t * 0.015);
        const mx = (px + st.x) * 0.5, my = (py + st.y) * 0.5;
        for (let bi = 0; bi < pred.n; bi++) {
          const idx = bi * stride + t;
          const bst = bState[idx];
          if (bst === 0 || (bst === 1 && bOwner[bi] === selfId)) continue;
          let d2 = (st.x - bx[idx]) ** 2 + (st.y - by[idx]) ** 2;
          if (d2 < (hitR + 6) * (hitR + 6)) {
            const mbx = (bx[idx - 1] + bx[idx]) * 0.5, mby = (by[idx - 1] + by[idx]) * 0.5;
            const md2 = (mx - mbx) ** 2 + (my - mby) ** 2;
            if (md2 < d2) d2 = md2;
          }
          if (d2 <= hitR2) {
            if (t < hitTick) hitTick = t;
            minClear = Math.min(minClear, Math.sqrt(d2) - hitR);
          } else if (d2 < warnR2) {
            const c = Math.sqrt(d2) - hitR;
            if (c < minClear) minClear = c;
            const p = 1 - c / 16;
            penalty += p * p * urg * 65;
          }
        }
      }
    }

    const cell = cellAt(map, st.x, st.y);
    const wc = wallClearanceAt(st.x, st.y, map, md.bins, rules.tankRadius);
    const wallPen = wc < 5 ? (5 - wc) * 6 : 0;
    const cellPenalty = pred.cellHeat[cell] * 14 + (md.deg[cell] <= 1 ? 24 : 0) + wallPen;

    return {
      x: st.x, y: st.y, heading: st.heading, speed: st.speed,
      firstIdx: node.firstIdx,
      hitTick, minClear, penalty: penalty + cellPenalty * 0.2,
      sched: node.sched.concat([[mv, tn, endT]]),
    };
  }

  function scoreNode(node) {
    if (node.hitTick < Infinity) return -1e9 + node.hitTick * 1e4 + node.minClear * 10;
    const cell = cellAt(map, node.x, node.y);
    const wc = wallClearanceAt(node.x, node.y, map, md.bins, rules.tankRadius);
    const degBonus = md.deg[cell] >= 3 ? 30 : md.deg[cell] === 2 ? 12 : -55;
    const wallBonus = Math.min(wc, 10) * 3.5;
    return Math.min(node.minClear, 25) * 42 - node.penalty + degBonus + wallBonus - pred.cellHeat[cell] * 28;
  }

  const endTickAligned = Math.ceil(remTicks / 4) * 4;
  let beam = firstActions.map(([mv, tn], idx) =>
    advanceBlock(
      { x: self.x, y: self.y, heading: self.heading, speed: self.speed, firstIdx: idx, hitTick: Infinity, minClear: Infinity, penalty: 0, sched: [] },
      mv, tn, 1, Math.min(4, endTickAligned)
    )
  );

  let curT = 4;
  while (curT < endTickAligned) {
    const stepLen = curT < 52 ? 12 : 16;
    const nextT = Math.min(endTickAligned, curT + stepLen);
    const nextBeam = [];
    const anyAlive = beam.some(b => b.hitTick === Infinity);
    for (let i = 0; i < beam.length; i++) {
      const node = beam[i];
      if (anyAlive && node.hitTick < Infinity) continue;
      for (let j = 0; j < blockActions.length; j++) {
        const [mv, tn] = blockActions[j];
        nextBeam.push(advanceBlock(node, mv, tn, curT + 1, nextT));
      }
    }
    nextBeam.sort((a, b) => scoreNode(b) - scoreNode(a));
    const kept = [];
    const seenBuckets = new Set();
    for (let i = 0; i < nextBeam.length && kept.length < 18; i++) {
      const nd = nextBeam[i];
      const key = `${Math.round(nd.x / 10)},${Math.round(nd.y / 10)},${Math.round(nd.heading / 512)}`;
      if (seenBuckets.has(key) && kept.length >= 6) continue;
      seenBuckets.add(key);
      kept.push(nd);
    }
    beam = kept;
    curT = nextT;
  }

  beam.sort((a, b) => scoreNode(b) - scoreNode(a));

  for (let i = 0; i < Math.min(beam.length, 6); i++) {
    const cand = beam[i];
    if (verifySettleSchedule(obs, cand.sched)) {
      memory.settlePlan = cand.sched;
      memory.settleStartTick = obs.tick;
      memory.settleUntil = obs.settling ?? -1;
      const [mv, tn] = cand.sched[0];
      return { move: mv, turn: tn, fire: false };
    }
  }

  const [mv, tn] = firstActions[beam[0].firstIdx];
  return { move: mv, turn: tn, fire: false };
}

export default function decide(obs, memory) {
  const { self, enemies, map, rules } = obs;
  const turnStep = rules.turnSpeed * HEADINGS / (TWO_PI * rules.hz);

  if (!memory.md || memory.mapSeed !== map.seed) {
    memory.md = initMapData(map, rules);
    memory.mapSeed = map.seed;
    memory.lastFiredTick = -999;
    memory.lastTargetId = -1;
    memory.settlePlan = null;
    memory.settleUntil = -1;
  }
  const md = memory.md;

  // === MODE 1: SETTLING (3-second residual bullet survival) ===
  if (enemies.length === 0) {
    return solveSettling(obs, memory, md, turnStep);
  }
  if (memory.settlePlan) memory.settlePlan = null;

  // === ENGINE 5.0 PROGRESSION & RULE PARAMETERS ===
  const hitR = rules.tankRadius + rules.bulletRadius;
  const myCell = cellAt(map, self.x, self.y);
  const aliveCount = enemies.length + 1;
  const selfId = self.id;
  const myLevel = self.level ?? 1;
  const myMaxShots = self.maxShots ?? rules.maxShots;
  const myShotsPerFire = self.shotsPerFire ?? 1;
  const volleySpread = rules.volleySpread ?? (7 * Math.PI / 180);
  const spreadH = Math.round(volleySpread * HEADINGS / TWO_PI);
  const tickLimit = rules.tickLimit ?? 3600;
  const controlRadius = rules.controlRadius ?? 24;
  const captureTicks = rules.captureTicks ?? 300;
  const controlChangeTick = rules.controlChangeTick ?? 1800;
  const cp = primaryControlZone(obs);

  const enemyBulletCounts = new Map();
  let myBullets = 0;
  for (let i = 0; i < obs.bullets.length; i++) {
    const o = obs.bullets[i].owner;
    if (o === selfId) myBullets++;
    enemyBulletCounts.set(o, (enemyBulletCounts.get(o) || 0) + 1);
  }

  // === 1. PREDICT ALL ACTIVE BULLETS & MOVING-PATH THREAT FILTER ===
  const bLen = obs.bullets.length;
  const predHorizon = bLen <= 12 ? 120 : bLen <= 24 ? 96 : 78;
  const pred = predictBullets(obs, md, predHorizon, false);

  const nearBullets = [];
  let immediateThreat = false;
  const nearFilter2 = 165 * 165;
  const enemyThreatDist2 = (hitR + 22) ** 2;
  const ownThreatDist2 = (hitR + 30) ** 2;
  const selfVxTick = self.vx / rules.hz;
  const selfVyTick = self.vy / rules.hz;
  const checkHorizon = Math.min(76, pred.horizon);

  for (let bi = 0; bi < pred.n; bi++) {
    const base = bi * pred.stride;
    const thr2 = pred.bOwnBounced[bi] ? ownThreatDist2 : enemyThreatDist2;
    let isNear = false;
    for (let t = 1; t <= checkHorizon; t += 2) {
      const bst = pred.bState[base + t];
      if (bst === 0 || (bst === 1 && pred.bOwner[bi] === selfId)) continue;
      const bpx = pred.bx[base + t], bpy = pred.by[base + t];
      // Check BOTH static self position AND projected moving path (catches bullets we're driving straight into!)
      const ddx = self.x - bpx, ddy = self.y - bpy;
      const d2 = ddx * ddx + ddy * ddy;
      let minD2 = d2;
      if (t <= 36) {
        const px = self.x + selfVxTick * t - bpx;
        const py = self.y + selfVyTick * t - bpy;
        const pd2 = px * px + py * py;
        if (pd2 < minD2) minD2 = pd2;
      }
      if (minD2 < nearFilter2) {
        isNear = true;
        if (minD2 < thr2) {
          immediateThreat = true;
          break;
        }
      }
    }
    if (isNear) nearBullets.push(bi);
  }

  // Build Exact Enemy Muzzle-Disk & Short-Range Phantom Threats (including Level-3 3-ray cones!)
  const muzzleThreats = [];
  const enemyHasLOS = new Uint8Array(enemies.length);
  const enemyAimErrs = new Float64Array(enemies.length);
  const selfAimErrs = new Float64Array(enemies.length);
  let losEnemyCount = 0;

  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const dist = Math.hypot(e.x - self.x, e.y - self.y);
    const los = hasLOS(map.walls, e.x, e.y, self.x, self.y, rules.bulletRadius);
    enemyHasLOS[i] = los ? 1 : 0;
    if (los && dist < 240) losEnemyCount++;
    const angEToSelf = Math.atan2(self.y - e.y, self.x - e.x);
    const eErr = Math.abs(shortestAngle(angEToSelf - e.angle));
    const sErr = Math.abs(shortestAngle(Math.atan2(e.y - self.y, e.x - self.x) - self.angle));
    enemyAimErrs[i] = eErr;
    selfAimErrs[i] = sErr;

    // CRITICAL 5.0 FIX: check EACH enemy's OWN maxShots & shotsPerFire, NEVER obs.rules.maxShots!
    const eMax = e.maxShots ?? 5;
    const eSpf = e.shotsPerFire ?? 1;
    const eBullets = enemyBulletCounts.get(e.id) || 0;
    const eCanFire = (eBullets + eSpf <= eMax) && e.cooldown <= 7;

    if (los && eCanFire && dist < 205) {
      const fireTick = Math.max(1, e.cooldown);
      const canInstantMuzzle = dist < 82;
      const rayCone = eSpf === 3 ? 0.50 : 0.38;
      const hasRay = eErr < rayCone;
      if (canInstantMuzzle || hasRay) {
        const w = hasRay ? (1 - eErr / rayCone) * (dist < 85 ? 1.85 : dist < 145 ? 1.1 : 0.65) : 0;
        const pushRay = (ang, weightMult, withMuzzle) => {
          const ux = Math.cos(ang), uy = Math.sin(ang);
          muzzleThreats.push({
            enemyId: e.id,
            ex: e.x, ey: e.y, evx: e.vx, evy: e.vy, eAngle: e.angle,
            fireTick,
            canInstantMuzzle: withMuzzle && canInstantMuzzle,
            extraSpread: eSpf === 3 ? volleySpread : 0,
            hasRay,
            rx: e.x + ux * rules.muzzleDistance,
            ry: e.y + uy * rules.muzzleDistance,
            rvx: ux * rules.bulletSpeed,
            rvy: uy * rules.bulletSpeed,
            weight: w * weightMult,
          });
        };
        pushRay(e.angle, 1.0, true);
        if (eSpf === 3 && hasRay && dist < 175) {
          pushRay(e.angle - volleySpread, 0.85, false);
          pushRay(e.angle + volleySpread, 0.85, false);
        }
      }
    }
  }

  // === 2. CORRIDOR DISTANCES, CONTROL POINT ANALYSIS & TARGET SELECTION ===
  const distSelf = bfsFrom(map, myCell, md.count);
  const enemyCells = enemies.map(e => cellAt(map, e.x, e.y));
  const distFromEnemy = enemyCells.map(c => bfsFrom(map, c, md.count));

  // Analyze Engine 5.0 Control Point Strategic Regime!
  let cpCell = -1;
  let cpDistSelf = 99;
  let inCP = false;
  let wantUpgrade = false;
  let canFinishBeforeChange = false;
  let holdingOwnCap = false;
  let occEnemy = null;
  let occUpgrading = false;
  let cpThreatId = -1;
  let enemiesNearCP = 0;
  let minEnemyCPDist = 99;
  let seekCP = false;
  let prePositionLv2Cell = -1;

  if (cp) {
    cpCell = cp.cell;
    cpDistSelf = distSelf[cpCell] >= 0 ? distSelf[cpCell] : 20;
    const euclidCP = Math.hypot(self.x - cp.x, self.y - cp.y);
    inCP = euclidCP <= controlRadius;
    wantUpgrade = myLevel <= cp.level;
    const ticksToChange = cp.level === 1 ? (controlChangeTick - obs.tick) : Infinity;
    const myHeld = (cp.occupant === selfId && wantUpgrade) ? cp.heldTicks : 0;
    const estTicksNeeded = (captureTicks - myHeld) + (inCP ? 0 : cpDistSelf * 46);
    canFinishBeforeChange = (cp.level >= 2) || (estTicksNeeded + 18 < ticksToChange);
    holdingOwnCap = inCP && wantUpgrade && cp.occupant === selfId && canFinishBeforeChange;

    for (let i = 0; i < enemies.length; i++) {
      const d = distFromEnemy[i][cpCell];
      if (d >= 0 && d < minEnemyCPDist) minEnemyCPDist = d;
      if (d >= 0 && d <= 1) enemiesNearCP++;
      if (cp.occupant === enemies[i].id) occEnemy = enemies[i];
    }

    if (occEnemy && (occEnemy.level ?? 1) <= cp.level) {
      const eTicksLeft = captureTicks - cp.heldTicks;
      const eCanFinish = (cp.level >= 2) || (eTicksLeft < ticksToChange);
      if (eCanFinish && (cpDistSelf * 48 < eTicksLeft + 95 || cp.level === 2)) {
        occUpgrading = true;
        cpThreatId = occEnemy.id;
      }
    }

    // Pre-position for Level-2 Control Point spawn right before tick 1800!
    if (cp.level === 1 && !canFinishBeforeChange && !occUpgrading && obs.tick >= controlChangeTick - 150 && obs.tick < controlChangeTick) {
      prePositionLv2Cell = predictNextControlCell(distSelf, distFromEnemy, md.count);
    }
  }

  // Predict enemy dodge pressure for nearby enemies
  const enemyDodgeInfo = new Array(enemies.length).fill(null);
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const dist = Math.hypot(e.x - self.x, e.y - self.y);
    if (dist < 215 && pred.n > 0) {
      const flightTicks = clamp(Math.round((dist - rules.muzzleDistance) / (rules.bulletSpeed / rules.hz)) + 4, 14, 42);
      enemyDodgeInfo[i] = predictEnemyDodge(e, pred, map, md, rules, turnStep, flightTicks);
    }
  }

  let primaryIdx = 0;
  let bestTargetScore = -Infinity;
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i];
    const dEuclid = Math.hypot(e.x - self.x, e.y - self.y);
    const dCorr = distSelf[enemyCells[i]] >= 0 ? distSelf[enemyCells[i]] : 20;
    const los = enemyHasLOS[i] === 1;
    const dInfo = enemyDodgeInfo[i];
    const eMax = e.maxShots ?? 5;
    const eSpf = e.shotsPerFire ?? 1;
    const eDisarmed = (enemyBulletCounts.get(e.id) || 0) + eSpf > eMax;

    let sc = -dCorr * 22 - dEuclid * 0.09;
    if (los) sc += 52;
    if (los && enemyAimErrs[i] < 0.42 && dEuclid < 170) sc += 38;
    if (enemyAimErrs[i] > 0.95 && dCorr <= 3) sc += 36;
    if (dInfo && dInfo.pressured) sc += 52;
    if (md.deg[enemyCells[i]] === 1 && dCorr <= 4) sc += 30;
    if (eDisarmed && dCorr <= 3) sc += 40;
    if (e.id === memory.lastTargetId && dCorr <= 4) sc += 14;

    // Engine 5.0 Control Point target priority: interrupt enemy upgrading (especially to Level 3!)
    if (e.id === cpThreatId && cp) {
      const urg = (cp.level === 2 ? 135 : 78) + (cp.heldTicks / captureTicks) * (cp.level === 2 ? 120 : 65);
      sc += urg;
    }
    if ((e.level ?? 1) === 3 && dCorr <= 4) sc += 22;

    if (aliveCount >= 3 && obs.tick < 850 && !los && e.id !== cpThreatId) {
      let nearbyOthers = 0;
      for (let j = 0; j < enemies.length; j++) {
        if (j !== i && distFromEnemy[j][enemyCells[i]] <= 1) nearbyOthers++;
      }
      if (nearbyOthers >= 1) sc -= 10 * nearbyOthers;
    }
    if (sc > bestTargetScore) {
      bestTargetScore = sc;
      primaryIdx = i;
    }
  }

  const target = enemies[primaryIdx];
  memory.lastTargetId = target.id;
  const targetCell = enemyCells[primaryIdx];
  const targetLOS = enemyHasLOS[primaryIdx] === 1;
  const targetDist = Math.hypot(target.x - self.x, target.y - self.y);
  const targetDodge = enemyDodgeInfo[primaryIdx];
  const targetPressured = Boolean(targetDodge && targetDodge.pressured);
  const targetAimErr = enemyAimErrs[primaryIdx];
  const selfAimErr = selfAimErrs[primaryIdx];
  const targetMaxShots = target.maxShots ?? 5;
  const targetSpf = target.shotsPerFire ?? 1;
  const targetBullets = enemyBulletCounts.get(target.id) || 0;
  const targetDisarmed = targetBullets + targetSpf > targetMaxShots;

  const tUx = (target.x - self.x) / Math.max(1, targetDist);
  const tUy = (target.y - self.y) / Math.max(1, targetDist);
  const targetRushingUs = -(target.vx * tUx + target.vy * tUy);

  // Decide whether to actively navigate toward Control Point!
  if (cp && wantUpgrade && canFinishBeforeChange && !holdingOwnCap) {
    const busyFinishingClose = targetLOS && targetDist < 82 && (targetPressured || targetDisarmed || targetAimErr > 0.7);
    if (!busyFinishingClose) {
      if (cp.level === 2) {
        // Level 3 (triple-shot) is game-winning: prioritize claiming/contesting strongly!
        seekCP = true;
      } else if (cp.level === 1) {
        // Level 2 (15 ammo): claim cleanly when not jumping into a 3-way meatgrinder!
        if (enemiesNearCP === 0 || (enemiesNearCP === 1 && (cpDistSelf <= minEnemyCPDist + 2 || aliveCount === 2))) {
          seekCP = !targetLOS || targetDist > 96;
        } else if (occUpgrading) {
          seekCP = true;
        }
      }
    }
  } else if (cp && occUpgrading && !holdingOwnCap) {
    // Even if we're already upgraded (e.g. Lv2 denying Lv1, or Lv3 denying Lv2), deny opponent's upgrade!
    if (!targetLOS || target.id === cpThreatId || targetDist > 95) {
      seekCP = true;
    }
  }

  // === 3. SHOT PLANNING (LEVEL 1/2/3 VOLLEY-AWARE) & SMART AMMO DISCIPLINE ===
  const selfFutureLen = 92;
  const selfFutureX = new Float64Array(selfFutureLen);
  const selfFutureY = new Float64Array(selfFutureLen);
  {
    const st = { x: self.x, y: self.y, heading: self.heading, speed: self.speed };
    selfFutureX[0] = st.x;
    selfFutureY[0] = st.y;
    for (let t = 1; t < selfFutureLen; t++) {
      stepTankOne(st, t <= 8 ? clamp(self.speed / rules.speed, -1, 1) : 0, 0, map, md.bins, rules, turnStep);
      selfFutureX[t] = st.x;
      selfFutureY[t] = st.y;
    }
  }

  const remPulls = Math.floor((myMaxShots - myBullets) / myShotsPerFire);
  const canFireWindow = remPulls >= 1 && self.cooldown <= 4;
  const fireStep = Math.max(1, self.cooldown);
  const allowTwoBounce = (obs.tick % 8 === 0) && !immediateThreat;
  const shots = findCandidateShots(
    obs, md, myBullets, myShotsPerFire, spreadH, allowTwoBounce,
    selfFutureX, selfFutureY, selfFutureLen, enemyDodgeInfo, cpThreatId
  );

  // Unified Level-1 / Level-2 (15 ammo!) / Level-3 (triple-shot!) ammo discipline!
  // Uses remaining trigger pulls AND bullet clutter cap so Lv2/Lv3 dominate without flooding self-traps.
  let wantShot = null;
  const overtime = obs.tick > tickLimit * 0.62;
  const finalPush = obs.tick > tickLimit * 0.78;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (isDuplicateShot(obs, s.heading, s.tag)) continue;

    const isTrap = s.tag === 'dodge-trap' || s.tag === 'bank1-trap' || s.tag === 'wall-cut-L' || s.tag === 'wall-cut-R' || s.tag === 'bracket-L' || s.tag === 'bracket-R';
    const isInstant = s.hitTick <= 4;
    const isKillZone = s.hitTick <= 24;
    const isMidKill = s.hitTick <= 44;
    const isPunishRush = s.enemyClosing > 35 && s.bounces === 0 && s.hitTick <= 54;
    const isDistracted = s.enemyAimErr > 0.95 && s.hitTick <= 64;
    const isShortBank = s.bounces >= 1 && s.hitTick <= 62;
    const isSpreadNet = Boolean(s.spreadClean && s.bounces === 0 && s.hitTick <= 56);
    const isDenyCP = s.hitEnemy.id === cpThreatId && s.hitTick <= 68;

    let ok = false;
    if (isInstant || isPunishRush) {
      ok = true;
    } else if (myLevel >= 2 && myShotsPerFire === 1) {
      // LEVEL 2 (15 single shots): ruthless pincer barrage while capping idle long-range clutter!
      if (remPulls >= 10) ok = isKillZone || isTrap || isMidKill || isDistracted || isShortBank || isDenyCP || (s.enemyCornered && s.hitTick <= 76) || (s.score > 105 && s.hitTick <= 72);
      else if (remPulls >= 5) ok = isKillZone || (isTrap && s.hitTick <= 62) || (isMidKill && (s.enemyCornered || s.score > 95)) || isDistracted || isDenyCP || (isShortBank && s.score > 95);
      else if (remPulls >= 2) ok = isKillZone || (isTrap && s.hitTick <= 48) || (finalPush && isMidKill);
      else ok = s.hitTick <= 18 || (isTrap && s.hitTick <= 28);
    } else if (myShotsPerFire === 3) {
      // LEVEL 3 (15 max, 3/fire = 5 shotgun volleys): devastating net in kill/mid range, reserve last volley!
      if (remPulls >= 4) ok = isKillZone || isSpreadNet || isTrap || isMidKill || isDistracted || isDenyCP || (isShortBank && s.score > 100);
      else if (remPulls === 3) ok = isKillZone || isSpreadNet || (isTrap && s.hitTick <= 56) || isDenyCP || (isMidKill && s.score > 105);
      else if (remPulls === 2) ok = isKillZone || (isSpreadNet && s.hitTick <= 44) || (isTrap && s.hitTick <= 46) || (overtime && isMidKill);
      else ok = s.hitTick <= 20 || (isSpreadNet && s.hitTick <= 34) || (isTrap && s.hitTick <= 30);
    } else {
      // LEVEL 1 (5 single shots): proven 40%-win-rate Kill-Zone discipline!
      if (remPulls >= 5) ok = isKillZone || isTrap || isMidKill || isDistracted || isShortBank || isDenyCP || (s.enemyCornered && s.hitTick <= 70) || (s.score > 115 && s.hitTick <= 68);
      else if (remPulls === 4) ok = isKillZone || (isTrap && s.hitTick <= 58) || (isMidKill && (s.enemyCornered || s.score > 105)) || (isDistracted && s.hitTick <= 52) || isDenyCP || (isShortBank && s.score > 100);
      else if (remPulls === 3) ok = isKillZone || (isTrap && s.hitTick <= 48) || ((overtime || aliveCount === 2) && isMidKill && s.score > 108);
      else if (remPulls === 2) ok = (s.hitTick <= 22) || (isTrap && s.hitTick <= 36);
      else ok = (s.hitTick <= 15) || (isTrap && s.hitTick <= 24);
    }

    if (ok) {
      wantShot = s;
      break;
    }
  }

  // Exact snap-aim verification within THIS 4-tick window (checks ALL 3 rays for Level 3!)
  const snapFireActions = [];
  if (wantShot && canFireWindow) {
    const dh = headingDiff(self.heading, wantShot.heading);
    const maxReach = 33 * fireStep;
    if (Math.abs(dh) <= maxReach) {
      const snapTurn = turnForDelta(dh / fireStep, turnStep);
      const stCheck = { x: self.x, y: self.y, heading: self.heading, speed: self.speed };
      const moveChoices = [-1, 0, 1, -0.5, 0.5];
      for (let mi = 0; mi < moveChoices.length; mi++) {
        const mv = moveChoices[mi];
        stCheck.x = self.x; stCheck.y = self.y; stCheck.heading = self.heading; stCheck.speed = self.speed;
        for (let k = 0; k < fireStep; k++) stepTankOne(stCheck, mv, snapTurn, map, md.bins, rules, turnStep);
        const verify = traceShot(
          obs, stCheck.x, stCheck.y, stCheck.heading,
          Math.min(400, wantShot.hitTick * (rules.bulletSpeed / rules.hz) + 75),
          wantShot.bounces, selfFutureX, selfFutureY, selfFutureLen, wantShot.overrideTarget, myShotsPerFire, spreadH
        );
        if (verify.hitEnemy && verify.selfDangerTick >= 90 && (!verify.clampedMuzzle || verify.hitTick <= 2)) {
          if (verify.selfDangerAfterHit >= 42 || verify.hitTick <= 10) {
            snapFireActions.push({
              move: mv, turn: snapTurn, fire: true,
              shot: verify, score: wantShot.score, tag: wantShot.tag,
              instantKillId: verify.hitTick <= 1 && fireStep === 1 ? verify.hitEnemy.id : -1,
            });
          }
        }
      }
    }
  }

  // === 4. OBJECTIVE-AWARE NAVIGATION & RANGE CONTROL ===
  const cellCost = new Float64Array(md.count);
  for (let c = 0; c < md.count; c++) {
    let cost = Math.min(pred.cellHeat[c], 3.0) * 1.4;
    if (md.deg[c] <= 1 && c !== targetCell && c !== cpCell) cost += 2.2;
    if (aliveCount >= 3 && obs.tick < 900) {
      let closeEnemies = 0;
      for (let i = 0; i < enemies.length; i++) {
        if (distFromEnemy[i][c] <= 1) closeEnemies++;
      }
      if (closeEnemies >= 2 && c !== cpCell) cost += 3.2;
    }
    cellCost[c] = cost;
  }

  let goalCell = targetCell;
  if (holdingOwnCap && cpCell >= 0) {
    goalCell = cpCell;
  } else if (seekCP && cpCell >= 0) {
    goalCell = cpCell;
  } else if (prePositionLv2Cell >= 0 && !targetLOS) {
    goalCell = prePositionLv2Cell;
  } else if (Math.hypot(target.vx, target.vy) > 35 && !targetLOS) {
    const leadX = clamp(target.x + target.vx * 0.72, 8, map.width - 8);
    const leadY = clamp(target.y + target.vy * 0.72, 8, map.height - 8);
    const leadCell = cellAt(map, leadX, leadY);
    if (distFromEnemy[primaryIdx][leadCell] <= 2) goalCell = leadCell;
  } else if (aliveCount >= 3 && obs.tick < 500 && !targetLOS && !targetPressured && remPulls >= 3) {
    let nearbyOthers = 0;
    for (let j = 0; j < enemies.length; j++) {
      if (j !== primaryIdx && distFromEnemy[j][targetCell] <= 1) nearbyOthers++;
    }
    if (nearbyOthers >= 1) {
      let bestC = targetCell, bestS = -Infinity;
      for (let c = 0; c < md.count; c++) {
        if (distSelf[c] < 0 || distFromEnemy[primaryIdx][c] > 2) continue;
        let sc = -distSelf[c] * 2.5 - pred.cellHeat[c] * 8 + (md.deg[c] >= 3 ? 5 : md.deg[c] === 1 ? -15 : 0);
        for (let j = 0; j < enemies.length; j++) if (j !== primaryIdx && distFromEnemy[j][c] <= 1) sc -= 12;
        if (sc > bestS) { bestS = sc; bestC = c; }
      }
      goalCell = bestC;
    }
  }

  const path = findWeightedPath(map, myCell, goalCell, cellCost, md.count);

  let waypoint = md.centers[path[0]];
  const clearR = rules.tankRadius + 1.1;
  for (let i = Math.min(path.length - 1, 4); i >= 1; i--) {
    const pt = md.centers[path[i]];
    if (hasLOS(map.walls, self.x, self.y, pt.x, pt.y, clearR)) {
      waypoint = pt;
      break;
    }
  }
  if (path.length === 1) {
    if ((holdingOwnCap || seekCP) && cp) {
      waypoint = { x: cp.x, y: cp.y };
    } else if (targetLOS) {
      if (targetRushingUs < -15 && targetDist > 55) {
        const ix = clamp(target.x + target.vx * 0.3, 14, map.width - 14);
        const iy = clamp(target.y + target.vy * 0.3, 14, map.height - 14);
        waypoint = hasLOS(map.walls, self.x, self.y, ix, iy, clearR) ? { x: ix, y: iy } : { x: target.x, y: target.y };
      } else {
        waypoint = { x: target.x, y: target.y };
      }
    }
  } else if (!hasLOS(map.walls, self.x, self.y, waypoint.x, waypoint.y, clearR)) {
    const cHere = md.centers[myCell];
    waypoint = Math.hypot(self.x - cHere.x, self.y - cHere.y) < 5 ? md.centers[path[1]] : cHere;
  }

  function driveToward(pt, preferForward = false) {
    const ang = Math.atan2(pt.y - self.y, pt.x - self.x);
    const diffF = shortestAngle(ang - self.angle);
    const diffR = shortestAngle(ang + Math.PI - self.angle);
    const useReverse = !preferForward && Math.abs(diffR) + 0.22 < Math.abs(diffF);
    const diff = useReverse ? diffR : diffF;
    const dh = Math.round(diff * HEADINGS / TWO_PI);
    const tn = turnForDelta(dh / 4, turnStep);
    const spd = clamp(1.25 - Math.abs(diff) * 0.72, 0.2, 1);
    return { move: useReverse ? -spd : spd, turn: tn };
  }

  // === RANGE & HERDING CONTROL ===
  const enemyArmedFacing =
    targetLOS &&
    !targetDisarmed &&
    target.cooldown <= 6 &&
    targetAimErr < (targetSpf === 3 ? 0.50 : 0.42);

  const weDisarmed = remPulls < 1;

  let idealDist;
  if (weDisarmed) {
    idealDist = 115;
  } else if (targetDisarmed || targetAimErr > 0.70 || (targetPressured && targetAimErr > 0.30)) {
    idealDist = 32;
  } else if (enemyArmedFacing && targetRushingUs > 22) {
    idealDist = 84;
  } else if (enemyArmedFacing && targetRushingUs < -12) {
    idealDist = 47;
  } else if (enemyArmedFacing) {
    // Against Level-3 enemy in open space, keep slightly more respect unless we're also Level 3 or final push!
    if (targetSpf === 3 && myShotsPerFire < 3 && !finalPush) idealDist = 82;
    else idealDist = (aliveCount === 2 || overtime || myLevel > (target.level ?? 1)) ? 54 : 68;
  } else {
    idealDist = 44;
  }

  // === 5. CANDIDATE GENERATION + CONSISTENT-HORIZON MPC + CONTROL-POINT IN-CIRCLE WEAVING ===
  const evalHorizon = immediateThreat
    ? Math.min(72, pred.horizon)
    : (nearBullets.length > 0 ? Math.min(54, pred.horizon) : 36);

  const candMap = new Map();
  const candidates = [];

  function addCand(move, turn, fire, tag, prefBonus, instantKillId = -1) {
    const qm = Math.round(clamp(move, -1, 1) * 127);
    const qt = Math.round(clamp(turn, -1, 1) * 127);
    const key = `${qm},${qt},${fire ? 1 : 0}`;
    const existing = candMap.get(key);
    if (existing) {
      if (prefBonus > existing.prefBonus) {
        existing.prefBonus = prefBonus;
        existing.tag = tag;
        if (instantKillId !== -1) existing.instantKillId = instantKillId;
      }
      return;
    }
    const obj = { move: qm / 127, turn: qt / 127, fire, tag, prefBonus, instantKillId };
    candMap.set(key, obj);
    candidates.push(obj);
  }

  // A. Snap-fire actions
  for (let i = 0; i < snapFireActions.length; i++) {
    const sf = snapFireActions[i];
    let urgBonus = sf.shot.hitTick <= 3 ? 400 : 165 + sf.score * 0.45;
    if (sf.tag === 'dodge-trap' || sf.tag === 'bank1-trap') urgBonus += 75;
    if (sf.shot.spreadClean) urgBonus += 40;
    const desiredMv = holdingOwnCap ? 0 : (targetLOS ? clamp((targetDist - idealDist) / 38, -1, 1) : 0);
    const mvFit = 24 - Math.abs(sf.move - desiredMv) * 18;
    addCand(sf.move, sf.turn, true, 'snap-fire', urgBonus + mvFit, sf.instantKillId);
  }

  // B. Pre-aiming at best shot while managing range / holding CP
  if (wantShot) {
    const dh = headingDiff(self.heading, wantShot.heading);
    const aimTurn = turnForDelta(dh / 4, turnStep);
    const baseBonus = 82 + wantShot.score * 0.2;
    if (holdingOwnCap) {
      addCand(0, aimTurn, false, 'cp-aim-hold', baseBonus + 24);
      addCand(0.5, aimTurn, false, 'cp-aim-fwd', baseBonus + 12);
      addCand(-0.5, aimTurn, false, 'cp-aim-back', baseBonus + 12);
    } else if (targetLOS && wantShot.hitEnemy.id === target.id) {
      const pressMv = clamp((targetDist - idealDist) / 38, -1.0, 1.0);
      addCand(pressMv, aimTurn, false, 'aim-range', baseBonus + 18);
      addCand(-1.0, aimTurn, false, 'aim-backpedal', baseBonus + (enemyArmedFacing && targetRushingUs > 15 && targetDist < 95 ? 28 : -6));
      addCand(1.0, aimTurn, false, 'aim-rush', baseBonus + (idealDist <= 54 && targetDist > idealDist ? 22 : -8));
      addCand(0, aimTurn, false, 'aim-hold', baseBonus - 4);
    } else {
      addCand(0, aimTurn, false, 'bank-aim', baseBonus + 8);
      addCand(-0.5, aimTurn, false, 'bank-aim-back', baseBonus);
    }
  } else if (targetLOS && !weDisarmed) {
    const angT = Math.atan2(target.y - self.y, target.x - self.x);
    const dh = headingDiff(self.heading, headingFromAngle(angT));
    const aimTurn = turnForDelta(dh / 4, turnStep);
    if (holdingOwnCap) {
      addCand(0, aimTurn, false, 'cp-track', 84);
    } else {
      const pressMv = clamp((targetDist - idealDist) / 38, -1.0, 1.0);
      addCand(pressMv, aimTurn, false, 'track-close', 78);
      addCand(1.0, aimTurn, false, 'track-rush', targetDist > idealDist + 10 ? 74 : 30);
      addCand(-1.0, aimTurn, false, 'track-back', enemyArmedFacing && targetRushingUs > 15 && targetDist < 95 ? 82 : 35);
    }
  }

  // C. Navigation (or Control Point drive / in-circle centering)
  const corrDistTarget = distSelf[targetCell] >= 0 ? distSelf[targetCell] : 10;
  const nav = driveToward(waypoint, !weDisarmed && !seekCP && (corrDistTarget <= 2 || targetDist < 150));
  const navBonus = holdingOwnCap ? 55 : (seekCP ? (cp && cp.level === 2 ? 125 : 98) : (targetLOS ? 40 : 88));
  addCand(nav.move, nav.turn, false, 'nav', navBonus);

  // If holding Control Point, add explicit gentle re-center + stationary spin-aim options inside the 24u circle!
  if (holdingOwnCap && cp) {
    const distFromCenter = Math.hypot(self.x - cp.x, self.y - cp.y);
    if (distFromCenter > 9) {
      const recenter = driveToward({ x: cp.x, y: cp.y }, false);
      addCand(recenter.move * 0.7, recenter.turn, false, 'cp-recenter', 76);
    }
    // Pre-aim toward nearest enemy doorway while holding circle!
    const angThreat = Math.atan2(target.y - self.y, target.x - self.x);
    const dhT = headingDiff(self.heading, headingFromAngle(angThreat));
    addCand(0, turnForDelta(dhT / 4, turnStep), false, 'cp-guard', 72);
  }

  // D. Tactical strafe / corner-break
  if (targetLOS) {
    const angToT = Math.atan2(target.y - self.y, target.x - self.x);
    const perp1 = { x: self.x - Math.sin(angToT) * 44, y: self.y + Math.cos(angToT) * 44 };
    const perp2 = { x: self.x + Math.sin(angToT) * 44, y: self.y - Math.cos(angToT) * 44 };
    const s1 = driveToward(perp1, false);
    const s2 = driveToward(perp2, false);
    const jukeBonus = (enemyArmedFacing && selfAimErr > targetAimErr + 0.14 && targetDist < 115) ? 95 : 24;
    addCand(s1.move, s1.turn, false, 'strafe1', jukeBonus);
    addCand(s2.move, s2.turn, false, 'strafe2', jukeBonus);
  }

  // E. Core Evasion Primitives
  if (immediateThreat || nearBullets.length > 0 || muzzleThreats.length > 0 || targetLOS || holdingOwnCap) {
    const grid = [
      [0, 0], [1, 0], [-1, 0],
      [1, 1], [1, -1], [-1, 1], [-1, -1],
      [1, 0.5], [1, -0.5], [-1, 0.5], [-1, -0.5],
      [0, 1], [0, -1],
    ];
    for (let i = 0; i < grid.length; i++) {
      addCand(grid[i][0], grid[i][1], false, 'evade', 0);
    }
  }

  const turnFollowUps = [
    [1, 1, 16, 1, 0],
    [1, -1, 16, 1, 0],
    [-1, 1, 16, -1, 0],
    [-1, -1, 16, -1, 0],
  ];

  const primaryFollowUps = immediateThreat
    ? [
      [0, 0, 16, 0, 0],
      [1, 0, 16, 1, 0],
      [-1, 0, 16, -1, 0],
      ...turnFollowUps,
    ]
    : [
      null,
      [0, 0, 16, 0, 0],
      [-1, 0, 16, -1, 0],
    ];

  const deepFollowUps = [
    [1, 1, 28, 1, 0],
    [1, -1, 28, 1, 0],
    [-1, 1, 28, -1, 0],
    [-1, -1, 28, -1, 0],
  ];

  const curDistWp = Math.hypot(self.x - waypoint.x, self.y - waypoint.y);
  const curDistErr = Math.abs(targetDist - idealDist);
  const trackCP = holdingOwnCap ? cp : null;
  const keepCapR2 = (controlRadius - 0.6) ** 2;
  const capHoldBonus = holdingOwnCap && cp
    ? (cp.level === 2 ? 260 : 170) + (cp.heldTicks / captureTicks) * (cp.level === 2 ? 260 : 170)
    : 0;

  let bestChoice = null;
  let bestTotalScore = -Infinity;
  let globalBestHitTick = 0;
  const evalRecords = [];

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];

    const st4 = { x: self.x, y: self.y, heading: self.heading, speed: self.speed };
    const p1 = stepAndCheckRange(
      st4, c.move, c.turn, 1, 4, map, md, rules, turnStep,
      pred, nearBullets, muzzleThreats, selfId, hitR, c.instantKillId, trackCP
    );

    let bestRollScore = -Infinity;
    let bestEndX = st4.x, bestEndY = st4.y;
    let bestHitTick = p1.hitTick;
    let bestMuzzleDeath = p1.muzzleDeathTick;
    let bestMinClear = p1.minClearance;
    let bestStayedInCP = trackCP !== null && p1.maxCpDistSq <= keepCapR2;

    const evalCont = (m2, t2, p2End, m3, t3) => {
      if (p1.hitTick < Infinity) {
        const rs = -1e7 + p1.hitTick * 1e4 + p1.minClearance * 20;
        if (rs > bestRollScore) {
          bestRollScore = rs; bestHitTick = p1.hitTick; bestMuzzleDeath = p1.muzzleDeathTick;
          bestEndX = st4.x; bestEndY = st4.y; bestMinClear = p1.minClearance;
          bestStayedInCP = false;
        }
        return;
      }
      const st = { x: st4.x, y: st4.y, heading: st4.heading, speed: st4.speed };
      const r2 = stepAndCheckRange(
        st, m2, t2, 5, Math.min(p2End, evalHorizon), map, md, rules, turnStep,
        pred, nearBullets, muzzleThreats, selfId, hitR, c.instantKillId, trackCP
      );
      let hitT = Math.min(p1.hitTick, r2.hitTick);
      let muzT = Math.min(p1.muzzleDeathTick, r2.muzzleDeathTick);
      let minC = Math.min(p1.minClearance, r2.minClearance);
      let dCost = p1.dangerCost + r2.dangerCost + r2.midWallPen;
      let phCost = p1.phantomCost + r2.phantomCost;
      let maxCp2 = Math.max(p1.maxCpDistSq, r2.maxCpDistSq);

      if (hitT === Infinity && evalHorizon > p2End) {
        const r3 = stepAndCheckRange(
          st, m3, t3, p2End + 1, evalHorizon, map, md, rules, turnStep,
          pred, nearBullets, muzzleThreats, selfId, hitR, c.instantKillId, null
        );
        if (r3.hitTick < hitT) hitT = r3.hitTick;
        if (r3.muzzleDeathTick < muzT) muzT = r3.muzzleDeathTick;
        if (r3.minClearance < minC) minC = r3.minClearance;
        dCost += r3.dangerCost + r3.midWallPen;
        phCost += r3.phantomCost;
      }

      let rs;
      const inCircle4 = trackCP !== null && p1.maxCpDistSq <= keepCapR2;
      const inCircle16 = trackCP !== null && maxCp2 <= keepCapR2;

      if (hitT < Infinity) {
        rs = -1e7 + hitT * 1e4 + minC * 20;
      } else if (muzT < Infinity) {
        rs = -8e5 + muzT * 5e3 - dCost;
      } else {
        const endCell = cellAt(map, st.x, st.y);
        const wc = wallClearanceAt(st.x, st.y, map, md.bins, rules.tankRadius);
        const wallScore = wc < 4.5 ? -(4.5 - wc) * (immediateThreat ? 9.5 : 4.5) : Math.min(wc, 10) * 0.65;
        const clearBonus = Math.min(minC, 7.5) * (immediateThreat ? 14 : 4);
        const degScore = md.deg[endCell] >= 3 ? 10 : md.deg[endCell] === 2 ? 2 : -26;
        const heatScore = -Math.min(pred.cellHeat[endCell], 4) * (immediateThreat ? 14 : 6);
        const cpKeep = inCircle16 ? capHoldBonus : (inCircle4 ? capHoldBonus * 0.65 : 0);
        rs = clearBonus - dCost - phCost + degScore + heatScore + wallScore + cpKeep;
      }

      if (rs > bestRollScore) {
        bestRollScore = rs;
        bestEndX = st.x;
        bestEndY = st.y;
        bestHitTick = hitT;
        bestMuzzleDeath = muzT;
        bestMinClear = minC;
        bestStayedInCP = inCircle4;
      }
    };

    for (let fi = 0; fi < primaryFollowUps.length; fi++) {
      const f = primaryFollowUps[fi];
      if (f === null) evalCont(c.move, c.turn, 12, c.move, 0);
      else evalCont(f[0], f[1], f[2], f[3], f[4]);
    }

    // Consistent-horizon expansion if primary continuations hit or graze!
    if (bestHitTick < Infinity || bestMuzzleDeath < Infinity || bestMinClear < 4.5) {
      if (!immediateThreat) {
        for (let fi = 0; fi < turnFollowUps.length; fi++) {
          const f = turnFollowUps[fi];
          evalCont(f[0], f[1], f[2], f[3], f[4]);
        }
      }
      if (immediateThreat && (bestHitTick < Infinity || bestMuzzleDeath < Infinity || bestMinClear < 5)) {
        for (let fi = 0; fi < deepFollowUps.length; fi++) {
          const f = deepFollowUps[fi];
          evalCont(f[0], f[1], f[2], f[3], f[4]);
        }
      }
    }

    let tactScore = c.prefBonus;
    const progressWeight = immediateThreat ? 0.65 : 1.15;
    if (holdingOwnCap && cp) {
      // Gently bias toward circle center while staying safely inside so we have room in every direction to weave!
      const endCpDist = Math.hypot(bestEndX - cp.x, bestEndY - cp.y);
      if (bestStayedInCP) tactScore += clamp(18 - endCpDist, -15, 18) * 1.2;
    } else if (seekCP || !targetLOS) {
      const endDistWp = Math.hypot(bestEndX - waypoint.x, bestEndY - waypoint.y);
      tactScore += clamp(curDistWp - endDistWp, -45, 45) * (seekCP ? progressWeight * 1.25 : progressWeight);
    } else {
      const endDistT = Math.hypot(bestEndX - target.x, bestEndY - target.y);
      const endErr = Math.abs(endDistT - idealDist);
      tactScore += clamp(curDistErr - endErr, -45, 45) * progressWeight;
    }

    // Anti-Crossfire Cover Bonus in 3+ player FFA (when not holding a high-progress CP)
    if (losEnemyCount >= 2 && bestHitTick === Infinity && !holdingOwnCap) {
      let endLos = 0;
      for (let ei = 0; ei < enemies.length; ei++) {
        const e = enemies[ei];
        if (Math.hypot(e.x - bestEndX, e.y - bestEndY) < 240 && hasLOS(map.walls, bestEndX, bestEndY, e.x, e.y, rules.bulletRadius)) {
          endLos++;
        }
      }
      if (endLos < losEnemyCount) tactScore += (losEnemyCount - endLos) * 38;
    }

    if (c.fire && (bestHitTick < Infinity || bestMuzzleDeath < Infinity)) tactScore -= 5000;

    const aliveRoll = bestHitTick === Infinity && bestMuzzleDeath === Infinity;
    const totalScore = bestRollScore + (aliveRoll ? tactScore : 0);

    if (bestHitTick > globalBestHitTick) globalBestHitTick = bestHitTick;
    evalRecords.push({ c, st4, p1, bestHitTick, totalScore });

    if (totalScore > bestTotalScore) {
      bestTotalScore = totalScore;
      bestChoice = c;
    }
  }

  // === EMERGENCY DENSE-STORM 2-TURN S-CURVE RESCUE ===
  // Only triggers in ultra-dense bullet storms (e.g. Level-2/3 crossfire) when ALL 1-turn evasions get hit!
  if (globalBestHitTick < Infinity && nearBullets.length >= 3 && evalRecords.length > 0) {
    evalRecords.sort((a, b) => b.bestHitTick - a.bestHitTick);
    const rescueMoves = [[0, 0], [1, 0], [-1, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    let bestRescueScore = -1e7 + globalBestHitTick * 1e4;

    for (let ri = 0; ri < Math.min(5, evalRecords.length); ri++) {
      const rec = evalRecords[ri];
      if (rec.p1.hitTick < Infinity) continue;
      for (let a1 = 0; a1 < rescueMoves.length; a1++) {
        const [m2, t2] = rescueMoves[a1];
        const st16 = { x: rec.st4.x, y: rec.st4.y, heading: rec.st4.heading, speed: rec.st4.speed };
        const r2 = stepAndCheckRange(
          st16, m2, t2, 5, Math.min(16, evalHorizon), map, md, rules, turnStep,
          pred, nearBullets, muzzleThreats, selfId, hitR, -1, null
        );
        if (r2.hitTick < Infinity) continue;
        for (let a2 = 0; a2 < rescueMoves.length; a2++) {
          const [m3, t3] = rescueMoves[a2];
          const stEnd = { x: st16.x, y: st16.y, heading: st16.heading, speed: st16.speed };
          const r3 = stepAndCheckRange(
            stEnd, m3, t3, 17, Math.min(34, evalHorizon), map, md, rules, turnStep,
            pred, nearBullets, muzzleThreats, selfId, hitR, -1, null
          );
          let hitT = r3.hitTick;
          let minC = Math.min(rec.p1.minClearance, r2.minClearance, r3.minClearance);
          if (hitT === Infinity && evalHorizon > 34) {
            const r4 = stepAndCheckRange(
              stEnd, m3, 0, 35, evalHorizon, map, md, rules, turnStep,
              pred, nearBullets, muzzleThreats, selfId, hitR, -1, null
            );
            hitT = r4.hitTick;
            if (r4.minClearance < minC) minC = r4.minClearance;
          }
          const sc = hitT < Infinity ? (-1e7 + hitT * 1e4 + minC * 20) : (1000 + Math.min(minC, 15) * 20);
          if (sc > bestRescueScore) {
            bestRescueScore = sc;
            bestChoice = { move: rec.c.move, turn: rec.c.turn, fire: false };
          }
        }
      }
    }
  }

  if (bestChoice && bestChoice.fire) {
    memory.lastFiredTick = obs.tick;
  }

  return bestChoice
    ? { move: bestChoice.move, turn: bestChoice.turn, fire: bestChoice.fire }
    : { move: 0, turn: 0, fire: false };
}
