// Gemini Carbon — Control-point, triple-volley and multi-horizon FFA strategy
import {
  canSee,
  cellAt,
  centerOf,
  circleHit,
  clamp,
  forkGame,
  IDLE,
  packAction,
  primaryControlZone,
  reflectWall,
  shortestAngle,
  step,
  wallHit,
} from '@ricochet/engine/sdk';

export const name = 'Gemini Carbon';

const HEADINGS = 4096;
const TWO_PI = Math.PI * 2;
const SIN_TABLE = Float64Array.from(
  { length: HEADINGS },
  (_, i) => Math.round(Math.sin((i * TWO_PI) / HEADINGS) * 1e7) / 1e7
);
const cosH = h => SIN_TABLE[(h + 1024) & 4095];
const sinH = h => SIN_TABLE[h & 4095];
const snapPos = v => Math.round(v * 4096) / 4096;
const radiansFromH = h => (h * TWO_PI) / HEADINGS;
const angleToHeading = a => Math.round((a * HEADINGS) / TWO_PI) & 4095;
const headingDiff = (targetH, currH) => {
  const d = (targetH - currH) & 4095;
  return d >= 2048 ? d - 4096 : d;
};

// O(1) lookup table mapping desired per-tick headingDelta to exact quantized steering [-1, 1].
function buildTurnTable(turnStep) {
  const maxD = Math.ceil(turnStep) + 2;
  const table = new Float64Array(maxD * 2 + 1);
  for (let want = -maxD; want <= maxD; want++) {
    let bestAxis = 127;
    let bestErr = Infinity;
    for (let axis = 0; axis <= 254; axis++) {
      const steering = (axis - 127) / 127;
      const got = Math.round(steering * turnStep);
      const err = Math.abs(got - want) + Math.abs(steering * turnStep - want) * 0.01;
      if (err < bestErr) {
        bestErr = err;
        bestAxis = axis;
      }
    }
    table[want + maxD] = (bestAxis - 127) / 127;
  }
  return { table, maxD };
}

function exactTurn(turnLookup, wantDelta) {
  const clamped = clamp(Math.round(wantDelta), -turnLookup.maxD, turnLookup.maxD);
  return turnLookup.table[clamped + turnLookup.maxD];
}

// Precompute static maze topology, wall bins, all-pairs graph distances, dead-end depths, and courtyards.
function getTopology(map, rules, memory) {
  if (memory.topo && memory.topo.map === map) return memory.topo;

  const count = map.links.length;
  const centers = Array.from({ length: count }, (_, c) => centerOf(map, c));
  const degree = Int8Array.from({ length: count }, (_, c) => map.links[c].length);

  const pad = Math.max(24, (rules.tankRadius ?? 12) * 2.2);
  const half = map.cell / 2 + pad;
  const wallBins = centers.map(({ x, y }) =>
    map.walls.filter(
      w => w.x1 <= x + half && w.x2 >= x - half && w.y1 <= y + half && w.y2 >= y - half
    )
  );

  // Leaf peeling separates 1-way dead-end pockets (treeDepth > 0) from 2-core cycle backbone.
  const activeDeg = Int8Array.from(degree);
  const treeDepth = new Int8Array(count);
  const peelQueue = [];
  for (let c = 0; c < count; c++) {
    if (activeDeg[c] <= 1) {
      treeDepth[c] = 1;
      peelQueue.push(c);
    }
  }
  for (let i = 0; i < peelQueue.length; i++) {
    const u = peelQueue[i];
    for (const v of map.links[u]) {
      if (treeDepth[v] > 0) continue;
      activeDeg[v]--;
      if (activeDeg[v] <= 1) {
        treeDepth[v] = treeDepth[u] + 1;
        peelQueue.push(v);
      }
    }
  }

  // Detect 2x2 open courtyard rooms.
  const courtyardScore = new Float32Array(count);
  const hasLink = (a, b) => a >= 0 && b >= 0 && a < count && b < count && map.links[a].includes(b);
  for (let r = 0; r < map.rows - 1; r++) {
    for (let c = 0; c < map.cols - 1; c++) {
      const tl = r * map.cols + c;
      const tr = tl + 1;
      const bl = tl + map.cols;
      const br = bl + 1;
      if (hasLink(tl, tr) && hasLink(tl, bl) && hasLink(tr, br) && hasLink(bl, br)) {
        courtyardScore[tl] += 1;
        courtyardScore[tr] += 1;
        courtyardScore[bl] += 1;
        courtyardScore[br] += 1;
      }
    }
  }

  // All-pairs shortest cell distance.
  const dist = Array.from({ length: count }, () => new Int16Array(count).fill(-1));
  for (let src = 0; src < count; src++) {
    const d = dist[src];
    d[src] = 0;
    const q = [src];
    for (let i = 0; i < q.length; i++) {
      const u = q[i];
      const nextDist = d[u] + 1;
      for (const v of map.links[u]) {
        if (d[v] >= 0) continue;
        d[v] = nextDist;
        q.push(v);
      }
    }
  }

  const bRad = rules.bulletRadius ?? 2;
  const cellVis = Array.from({ length: count }, () => new Uint8Array(count));
  const visCount = new Int16Array(count);
  for (let a = 0; a < count; a++) {
    cellVis[a][a] = 1;
    for (let b = a + 1; b < count; b++) {
      if (canSee(map, centers[a], centers[b], bRad)) {
        cellVis[a][b] = 1;
        cellVis[b][a] = 1;
        visCount[a]++;
        visCount[b]++;
      }
    }
  }

  const turnStep = (rules.turnSpeed * HEADINGS) / (TWO_PI * rules.hz);
  const turnLookup = buildTurnTable(turnStep);

  const topo = {
    map,
    count,
    centers,
    degree,
    wallBins,
    treeDepth,
    courtyardScore,
    dist,
    cellVis,
    visCount,
    turnStep,
    turnLookup,
  };
  memory.topo = topo;
  return topo;
}

// Predict exact cell where Engine 5.0 placeControlPoint() will spawn the Level 2 point at 30.0s.
function predictNextControlCell(topo, tanks) {
  const aliveCells = [];
  for (let i = 0; i < tanks.length; i++) {
    if (tanks[i].alive) aliveCells.push(cellAt(topo.map, tanks[i].x, tanks[i].y));
  }
  if (!aliveCells.length) return 0;
  let bestCell = 0;
  let smallestSpread = Infinity;
  let shortestTrip = Infinity;
  for (let id = 0; id < topo.count; id++) {
    let near = Infinity;
    let far = 0;
    for (let k = 0; k < aliveCells.length; k++) {
      const d = topo.dist[aliveCells[k]][id];
      if (d < near) near = d;
      if (d > far) far = d;
    }
    const spread = far - near;
    if (spread < smallestSpread || (spread === smallestSpread && far < shortestTrip)) {
      bestCell = id;
      smallestSpread = spread;
      shortestTrip = far;
    }
  }
  return bestCell;
}

function resolveTankWalls(walls, state, radius) {
  const rSq = radius * radius;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const cx = Math.max(w.x1, Math.min(w.x2, state.x));
    const cy = Math.max(w.y1, Math.min(w.y2, state.y));
    const dx = state.x - cx;
    const dy = state.y - cy;
    const sq = dx * dx + dy * dy;
    if (sq >= rSq) continue;
    if (sq > 0) {
      const offset = (radius + 0.001) / Math.sqrt(sq) - 1;
      state.x += dx * offset;
      state.y += dy * offset;
    } else {
      const d0 = state.x - w.x1;
      const d1 = w.x2 - state.x;
      const d2 = state.y - w.y1;
      const d3 = w.y2 - state.y;
      const m = Math.min(d0, d1, d2, d3);
      if (m === d0) state.x = w.x1 - radius;
      else if (m === d1) state.x = w.x2 + radius;
      else if (m === d2) state.y = w.y1 - radius;
      else state.y = w.y2 + radius;
    }
  }
}

// Compute single-wall clearance and 2-wall 90-degree concave corner pinch penalty.
function evaluateWallGeometry(walls, x, y, radius) {
  let minH = 32;
  let minV = 32;
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const cx = Math.max(w.x1, Math.min(w.x2, x));
    const cy = Math.max(w.y1, Math.min(w.y2, y));
    const d = Math.hypot(x - cx, y - cy) - radius;
    if (w.horizontal) {
      if (d < minH) minH = d;
    } else if (d < minV) {
      minV = d;
    }
  }
  const minGap = Math.min(minH, minV);
  const pinch = minH < 11.5 && minV < 11.5 ? (11.5 - minH) * (11.5 - minV) : 0;
  return { minGap, pinch };
}

function stepTank(state, packed, topo, rules) {
  const thrust = ((packed & 255) - 127) / 127;
  const steering = (((packed >> 8) & 255) - 127) / 127;
  const hd = Math.round(steering * topo.turnStep);
  state.heading = (state.heading + hd) & 4095;
  const target = thrust * (thrust >= 0 ? rules.speed : rules.reverseSpeed);
  state.speed = target;
  state.x += (cosH(state.heading) * state.speed) / rules.hz;
  state.y += (sinH(state.heading) * state.speed) / rules.hz;
  const cell = cellAt(topo.map, state.x, state.y);
  resolveTankWalls(topo.wallBins[cell], state, rules.tankRadius);
  state.x = snapPos(state.x);
  state.y = snapPos(state.y);
  if (state.cooldown > 0) state.cooldown--;
}

// Pre-trace active bullets deterministically via forkGame (supports 90+ concurrent bullets in 5.0!).
function buildBulletField(obs, topo, horizon, cullFarInCombat = false) {
  const cellDanger = new Float32Array(topo.count);
  if (!obs.bullets.length || horizon <= 0) {
    return {
      horizon: 0,
      frames: [],
      nearFrames: [],
      maxNearTick: 0,
      cellDanger,
      hasBullets: false,
    };
  }

  const { self, enemies, map, rules } = obs;
  const maxSelfSpeed = Math.max(rules.speed, rules.reverseSpeed);
  const hitR = rules.tankRadius + rules.bulletRadius;
  const maxClosingPerTick = (maxSelfSpeed + rules.bulletSpeed) / rules.hz;

  const sim = forkGame(obs);
  for (let i = 0; i < sim.tanks.length; i++) sim.tanks[i].alive = false;
  sim.settling = null;
  sim.outcome = null;

  if (cullFarInCombat && sim.bullets.length > 6) {
    const maxSelfDist = maxClosingPerTick * horizon + hitR + 40;
    const maxSelfDistSq = maxSelfDist * maxSelfDist;
    let keep = 0;
    for (let i = 0; i < sim.bullets.length; i++) {
      const b = sim.bullets[i];
      const dSelfSq = (b.x - self.x) * (b.x - self.x) + (b.y - self.y) * (b.y - self.y);
      let retain = dSelfSq <= maxSelfDistSq;
      if (!retain) {
        for (let ei = 0; ei < Math.min(2, enemies.length); ei++) {
          const e = enemies[ei];
          const dESq = (b.x - e.x) * (b.x - e.x) + (b.y - e.y) * (b.y - e.y);
          if (dESq <= 215 * 215) {
            retain = true;
            break;
          }
        }
      }
      if (retain) {
        sim.bullets[keep++] = b;
      } else {
        cellDanger[cellAt(map, b.x, b.y)] += 1.5;
        cellDanger[cellAt(map, b.x + b.vx * 0.25, b.y + b.vy * 0.25)] += 1.0;
      }
    }
    sim.bullets.length = keep;
  }

  if (!sim.bullets.length) {
    return {
      horizon: 0,
      frames: [],
      nearFrames: [],
      maxNearTick: 0,
      cellDanger,
      hasBullets: false,
    };
  }

  const cap = Math.max(32, sim.bullets.length + 8);
  const prevX = new Float64Array(cap);
  const prevY = new Float64Array(cap);
  const prevArmed = new Uint8Array(cap);
  const prevBounces = new Int16Array(cap);
  const prevAge = new Int16Array(cap);
  const prevIds = new Int32Array(cap);

  const idleActions = sim.tanks.map(() => IDLE);
  const frames = new Array(horizon + 1);
  const nearFrames = new Array(horizon + 1);
  frames[0] = [];
  nearFrames[0] = [];
  let maxNearTick = 0;

  for (let t = 1; t <= horizon; t++) {
    const nBefore = sim.bullets.length;
    for (let i = 0; i < nBefore; i++) {
      const b = sim.bullets[i];
      prevIds[i] = b.id;
      prevX[i] = b.x;
      prevY[i] = b.y;
      prevArmed[i] = b.armed ? 1 : 0;
      prevBounces[i] = b.bounces;
      prevAge[i] = b.age;
    }

    step(sim, idleActions);

    const list = [];
    const nearList = [];
    const weight = 1 / (1 + 0.035 * t);
    const maxReach = (maxSelfSpeed * t) / rules.hz + hitR + 30;
    const maxReachSq = maxReach * maxReach;
    let pIdx = 0;

    for (let i = 0; i < sim.bullets.length; i++) {
      const b = sim.bullets[i];
      while (pIdx < nBefore && prevIds[pIdx] !== b.id) pIdx++;
      if (pIdx >= nBefore) break;

      const bounced = b.bounces > prevBounces[pIdx];
      const lethalToSelf = b.owner !== self.id || prevArmed[pIdx] === 1 || bounced;
      const entry = {
        id: b.id,
        owner: b.owner,
        x0: prevX[pIdx],
        y0: prevY[pIdx],
        x1: b.x,
        y1: b.y,
        dx: b.x - prevX[pIdx],
        dy: b.y - prevY[pIdx],
        vx: b.vx,
        vy: b.vy,
        bounced,
        age0: prevAge[pIdx],
        lethalToSelf,
      };
      list.push(entry);

      if (lethalToSelf) {
        cellDanger[cellAt(map, b.x, b.y)] += weight;
        const dSq = (b.x - self.x) * (b.x - self.x) + (b.y - self.y) * (b.y - self.y);
        if (dSq <= maxReachSq) {
          nearList.push(entry);
          maxNearTick = t;
        }
      }
    }

    frames[t] = list;
    nearFrames[t] = nearList;
    if (!sim.bullets.length) {
      for (let rest = t + 1; rest <= horizon; rest++) {
        frames[rest] = [];
        nearFrames[rest] = [];
      }
      break;
    }
  }

  return { horizon, frames, nearFrames, maxNearTick, cellDanger, hasBullets: true };
}

function segmentThreatDistSq(b, px0, py0, px1, py1) {
  const tx = b.age0 > 0 ? px1 - px0 : 0;
  const ty = b.age0 > 0 ? py1 - py0 : 0;
  const ox = b.x0 - (px1 - tx);
  const oy = b.y0 - (py1 - ty);
  const rdx = b.dx - tx;
  const rdy = b.dy - ty;
  const lenSq = rdx * rdx + rdy * rdy;
  const u = lenSq > 1e-12 ? clamp(-(ox * rdx + oy * rdy) / lenSq, 0, 1) : 0;
  const cx = ox + rdx * u;
  const cy = oy + rdy * u;
  let dSq = cx * cx + cy * cy;
  if (b.bounced) {
    const endSq = (b.x1 - px1) * (b.x1 - px1) + (b.y1 - py1) * (b.y1 - py1);
    if (endSq < dSq) dSq = endSq;
  }
  return dSq;
}

function driveAlongAngle(currAngle, targetAngle, speedScale = 1) {
  const fwdDiff = shortestAngle(targetAngle - currAngle);
  const revDiff = shortestAngle(targetAngle + Math.PI - currAngle);
  if (Math.abs(fwdDiff) <= Math.abs(revDiff) + 0.12) {
    const move = clamp((1.15 - Math.abs(fwdDiff) * 0.7) * speedScale, 0.2, 1);
    return { move, turn: clamp(fwdDiff * 4.4, -1, 1) };
  }
  const move = -clamp((1.15 - Math.abs(revDiff) * 0.7) * speedScale, 0.2, 1);
  return { move, turn: clamp(revDiff * 4.4, -1, 1) };
}

// Dedicated 3-Second Post-Win Settling Solver (enemies === [], pure deterministic bullet survival).
function solveSettling(obs, topo, bulletField) {
  const { self, map, rules } = obs;
  if (!bulletField.hasBullets) return { move: 0, turn: 0, fire: false };

  const H = bulletField.horizon;
  const hitR = rules.tankRadius + rules.bulletRadius;
  const safeHitR = hitR + 1.25;
  const safeHitRSq = safeHitR * safeHitR;
  const trueHitRSq = (hitR + 0.15) * (hitR + 0.15);
  const nearR = hitR + 24;
  const nearRSq = nearR * nearR;
  const bCount = obs.bullets.length;

  const myCell = cellAt(map, self.x, self.y);
  let bestHaven = myCell;
  let bestHavenScore = -Infinity;
  for (let c = 0; c < topo.count; c++) {
    const gd = topo.dist[myCell][c];
    if (gd < 0 || gd > 5) continue;
    const sc =
      -bulletField.cellDanger[c] * 110 +
      topo.courtyardScore[c] * 34 +
      Math.min(3, topo.degree[c]) * 18 -
      topo.treeDepth[c] * 45 -
      gd * 6;
    if (sc > bestHavenScore) {
      bestHavenScore = sc;
      bestHaven = c;
    }
  }
  const havenCenter = topo.centers[bestHaven];

  const turnGrid = [-1, -0.7, -0.4, -0.15, 0, 0.15, 0.4, 0.7, 1];
  const initialActions = [{ move: 0, turn: 0 }];
  for (const tr of turnGrid) {
    initialActions.push({ move: 1, turn: tr });
    initialActions.push({ move: -1, turn: tr });
  }
  initialActions.push(
    { move: 0.45, turn: -1 },
    { move: 0.45, turn: 1 },
    { move: -0.45, turn: -1 },
    { move: -0.45, turn: 1 }
  );
  const navAngle = Math.atan2(havenCenter.y - self.y, havenCenter.x - self.x);
  initialActions.push(driveAlongAngle(self.angle, navAngle, 1));

  function rolloutSegment(node, packed, tStart, tEnd) {
    const st = {
      x: node.x,
      y: node.y,
      heading: node.heading,
      speed: node.speed,
      cooldown: node.cooldown,
    };
    let hitTick = node.hitTick;
    let paddedHitTick = node.paddedHitTick;
    let minClearance = node.minClearance;
    let dangerPenalty = node.dangerPenalty;

    for (let t = tStart + 1; t <= tEnd && t <= H; t++) {
      const px0 = st.x;
      const py0 = st.y;
      stepTank(st, packed, topo, rules);
      const list = bulletField.nearFrames[t];
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        const dSq = segmentThreatDistSq(b, px0, py0, st.x, st.y);
        if (dSq <= safeHitRSq) {
          if (paddedHitTick === Infinity) paddedHitTick = t;
          if (dSq <= trueHitRSq && hitTick === Infinity) hitTick = t;
        }
        if (dSq < nearRSq) {
          const clr = Math.sqrt(dSq) - hitR;
          const timeW = t <= 40 ? 1.0 : t <= 100 ? 0.75 : 0.5;
          if (clr < minClearance) minClearance = clr;
          const pen = Math.max(0, 24 - clr);
          dangerPenalty += pen * pen * 1.6 * timeW;
        }
      }
    }

    const c = cellAt(map, st.x, st.y);
    const wg = evaluateWallGeometry(topo.wallBins[c], st.x, st.y, rules.tankRadius);
    const posBonus =
      topo.courtyardScore[c] * 45 +
      Math.min(3, topo.degree[c]) * 20 -
      topo.treeDepth[c] * 45 -
      bulletField.cellDanger[c] * 55 -
      topo.dist[c][bestHaven] * 14 +
      Math.min(7, wg.minGap) * 7 -
      wg.pinch * (0.8 + Math.min(8, bCount) * 0.35);

    const survivalScore =
      (hitTick === Infinity ? 2e7 : hitTick * 40000) +
      (paddedHitTick === Infinity ? 5e6 : paddedHitTick * 8000) +
      Math.min(28, minClearance) * 650 -
      dangerPenalty +
      posBonus;

    return {
      firstAction: node.firstAction,
      firstPacked: node.firstPacked,
      stage2Packed: node.stage2Packed ?? packed,
      x: st.x,
      y: st.y,
      heading: st.heading,
      speed: st.speed,
      cooldown: st.cooldown,
      hitTick,
      paddedHitTick,
      minClearance,
      dangerPenalty,
      score: survivalScore,
    };
  }

  const baseNode = {
    x: self.x,
    y: self.y,
    heading: self.heading,
    speed: self.speed,
    cooldown: self.cooldown,
    hitTick: Infinity,
    paddedHitTick: Infinity,
    minClearance: 40,
    dangerPenalty: 0,
  };

  const packedConts = [
    packAction({ move: 1, turn: 0 }),
    packAction({ move: -1, turn: 0 }),
    packAction({ move: 1, turn: -0.9 }),
    packAction({ move: 1, turn: 0.9 }),
    packAction({ move: -1, turn: -0.9 }),
    packAction({ move: -1, turn: 0.9 }),
    packAction({ move: 0, turn: 0 }),
  ];

  let beam = [];
  const t1 = Math.min(4, H);
  const t2 = Math.min(28, H);
  for (const act of initialActions) {
    const p1 = packAction(act);
    const n1 = rolloutSegment(
      { ...baseNode, firstAction: act, firstPacked: p1, stage2Packed: p1 },
      p1,
      0,
      t1
    );
    if (H <= 4) {
      beam.push(n1);
      continue;
    }
    for (let k = 0; k < packedConts.length; k++) {
      beam.push(rolloutSegment({ ...n1, stage2Packed: packedConts[k] }, packedConts[k], t1, t2));
    }
    beam.push(rolloutSegment({ ...n1, stage2Packed: p1 }, p1, t1, t2));
  }

  beam.sort((a, b) => b.score - a.score);
  beam = beam.slice(0, 16);

  const t3 = Math.min(84, H);
  if (H > t2) {
    const nextBeam = [];
    for (const node of beam) {
      const ang = radiansFromH(node.heading);
      const pHaven = packAction(
        driveAlongAngle(ang, Math.atan2(havenCenter.y - node.y, havenCenter.x - node.x), 1)
      );
      nextBeam.push(rolloutSegment(node, pHaven, t2, t3));
      for (let k = 0; k < packedConts.length; k++) {
        nextBeam.push(rolloutSegment(node, packedConts[k], t2, t3));
      }
    }
    nextBeam.sort((a, b) => b.score - a.score);
    beam = nextBeam.slice(0, 12);
  }

  if (H > t3) {
    const finalBeam = [];
    for (const node of beam) {
      const ang = radiansFromH(node.heading);
      const toHaven = packAction(
        driveAlongAngle(ang, Math.atan2(havenCenter.y - node.y, havenCenter.x - node.x), 1)
      );
      finalBeam.push(rolloutSegment(node, toHaven, t3, H));
      finalBeam.push(rolloutSegment(node, packedConts[0], t3, H));
      finalBeam.push(rolloutSegment(node, packedConts[1], t3, H));
      finalBeam.push(rolloutSegment(node, packedConts[6], t3, H));
    }
    finalBeam.sort((a, b) => b.score - a.score);
    beam = finalBeam;
  }

  const seen = new Set();
  const verifyHorizon = Math.min(H, 28);
  let bestVerified = beam[0].firstAction;
  let bestScore = -Infinity;

  for (const cand of beam) {
    if (seen.has(cand.firstPacked)) continue;
    seen.add(cand.firstPacked);
    if (seen.size > 4) break;

    const sim = forkGame(obs);
    const acts = sim.tanks.map(() => IDLE);
    let diedAt = Infinity;
    for (let t = 1; t <= verifyHorizon && !sim.outcome; t++) {
      acts[self.id] = t <= 4 ? cand.firstPacked : cand.stage2Packed;
      step(sim, acts);
      if (!sim.tanks[self.id].alive) {
        diedAt = t;
        break;
      }
    }
    const verifiedBonus = diedAt === Infinity ? 0 : -1.5e7 + diedAt * 20000;
    const total = cand.score + verifiedBonus;
    if (total > bestScore) {
      bestScore = total;
      bestVerified = cand.firstAction;
    }
  }

  return { move: bestVerified.move, turn: bestVerified.turn, fire: false };
}

// Detect if an existing bullet threatens enemy `e`, and predict `e`'s optimal fixed-barrel dodge vector.
function detectEnemyForcedDodgeDir(e, bullets, map, rules) {
  const hitR = rules.tankRadius + rules.bulletRadius;
  let soonest = 1.05;
  let threat = null;
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (b.owner === e.id && !b.armed) continue;
    const dx = e.x - b.x;
    const dy = e.y - b.y;
    const vSq = b.vx * b.vx + b.vy * b.vy;
    if (vSq < 1) continue;
    const t = (dx * b.vx + dy * b.vy) / vSq;
    if (t <= 0 || t >= soonest) continue;
    const miss = Math.hypot(dx - b.vx * t, dy - b.vy * t);
    if (miss > hitR + 18) continue;
    soonest = t;
    threat = b;
  }
  if (!threat) return null;

  const bLen = Math.max(1, Math.hypot(threat.vx, threat.vy));
  const nx1 = -threat.vy / bLen;
  const ny1 = threat.vx / bLen;
  const nx2 = -nx1;
  const ny2 = -ny1;

  const open1 = canSee(map, e, { x: e.x + nx1 * 32, y: e.y + ny1 * 32 }, rules.tankRadius);
  const open2 = canSee(map, e, { x: e.x + nx2 * 32, y: e.y + ny2 * 32 }, rules.tankRadius);

  if (open1 && !open2) return { x: nx1, y: ny1 };
  if (open2 && !open1) return { x: nx2, y: ny2 };

  const offsetSide = (e.x - threat.x) * nx1 + (e.y - threat.y) * ny1;
  const hx = Math.cos(e.angle);
  const hy = Math.sin(e.angle);
  const score1 = offsetSide * 0.4 + Math.abs(hx * nx1 + hy * ny1) * 6;
  const score2 = -offsetSide * 0.4 + Math.abs(hx * nx2 + hy * ny2) * 6;
  return score1 >= score2 ? { x: nx1, y: ny1 } : { x: nx2, y: ny2 };
}

// Precompute 4 future motion curves per enemy: [0.15v, 0.60v, 0.98v, Smart-Evade-Model] + existing bullet coverage.
function precomputeEnemyCurves(obs, topo, infos, bulletField, maxTicks = 120) {
  const { bullets, map, rules } = obs;
  const hitR = rules.tankRadius + rules.bulletRadius;
  const coverRSq = (hitR * 0.8) * (hitR * 0.8);
  const scales = [0.15, 0.6, 0.98];

  return infos.map(info => {
    const e = info.tank;
    const eSpd = Math.hypot(e.vx, e.vy);
    const dodgeDir = detectEnemyForcedDodgeDir(e, bullets, map, rules);

    let weights;
    if (dodgeDir) {
      weights = eSpd < 14 ? [0.34, 0.14, 0.12, 0.4] : [0.16, 0.22, 0.24, 0.38];
    } else {
      weights = eSpd < 14 ? [0.68, 0.2, 0.12, 0] : [0.26, 0.37, 0.37, 0];
    }

    const buildCurve = (stepVx, stepVy, moving) => {
      const xs = new Float32Array(maxTicks + 1);
      const ys = new Float32Array(maxTicks + 1);
      const uncovered = new Float32Array(maxTicks + 1);
      xs[0] = e.x;
      ys[0] = e.y;
      uncovered[0] = 1.0;

      const st = { x: e.x, y: e.y };
      for (let t = 1; t <= maxTicks; t++) {
        if (moving) {
          st.x += stepVx;
          st.y += stepVy;
          const c = cellAt(map, st.x, st.y);
          resolveTankWalls(topo.wallBins[c], st, rules.tankRadius);
        }
        xs[t] = st.x;
        ys[t] = st.y;
        uncovered[t] = 1.0;
      }

      if (bulletField.hasBullets) {
        const lim = Math.min(maxTicks, bulletField.horizon);
        for (let t = 1; t <= lim; t++) {
          const list = bulletField.frames[t];
          if (!list.length) continue;
          const px = xs[t];
          const py = ys[t];
          let hit = false;
          for (let bi = 0; bi < list.length; bi++) {
            const dx = list[bi].x1 - px;
            const dy = list[bi].y1 - py;
            if (dx * dx + dy * dy <= coverRSq) {
              hit = true;
              break;
            }
          }
          if (hit) {
            const lo = Math.max(1, t - 6);
            const hi = Math.min(maxTicks, t + 6);
            for (let k = lo; k <= hi; k++) uncovered[k] = 0.14;
          }
        }
      }
      return { xs, ys, uncovered };
    };

    const models = scales.map(sc =>
      buildCurve((e.vx * sc) / rules.hz, (e.vy * sc) / rules.hz, eSpd > 0.5)
    );
    if (dodgeDir) {
      const dSpd = (rules.speed * 0.78) / rules.hz;
      models.push(buildCurve(dodgeDir.x * dSpd, dodgeDir.y * dSpd, true));
    }

    return { weights, models, dodgeDir };
  });
}

// Engine 5.0 opponent analyzer: tracks individual tank levels, 5/15 magazines, 1/3 volleys, control-point capturers, and non-oscillating muzzle rays.
function analyzeEnemies(obs, topo, memory) {
  const { self, enemies, bullets, map, rules } = obs;
  const cp = primaryControlZone(obs);
  const myCell = cellAt(map, self.x, self.y);
  if (!memory.prevShots) memory.prevShots = new Int32Array(obs.tanks.length);

  const agesByOwner = Array.from({ length: obs.tanks.length }, () => []);
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    if (agesByOwner[b.owner]) agesByOwner[b.owner].push(b.age);
  }
  for (let i = 0; i < agesByOwner.length; i++) {
    if (agesByOwner[i].length > 1) agesByOwner[i].sort((a, b) => b - a);
  }

  const myLevel = self.level ?? 1;
  const myMaxShots = self.maxShots ?? rules.maxShots ?? 5;
  const myShotsPerFire = self.shotsPerFire ?? 1;
  const myActiveShots = agesByOwner[self.id]?.length ?? 0;
  const myFreeSlots = myMaxShots - myActiveShots;

  const virtualRays = [];
  const infos = enemies.map(e => {
    const eCell = cellAt(map, e.x, e.y);
    const euclidDist = Math.hypot(e.x - self.x, e.y - self.y);
    const graphDist = Math.max(0, topo.dist[myCell][eCell]);
    const hasLOS = canSee(map, self, e, rules.bulletRadius);

    const eLevel = e.level ?? 1;
    const eMaxShots = e.maxShots ?? 5;
    const eShotsPerFire = e.shotsPerFire ?? 1;
    const eAges = agesByOwner[e.id] ?? [];
    const activeShots = eAges.length;
    const needExpire = activeShots + eShotsPerFire - eMaxShots;
    const jammedTicks =
      needExpire > 0 && eAges[needExpire - 1] !== undefined
        ? Math.max(0, rules.bulletLifeTicks - eAges[needExpire - 1])
        : 0;
    const readyInTicks = Math.max(e.cooldown, jammedTicks);

    const angleToSelf = Math.atan2(self.y - e.y, self.x - e.x);
    const aimToSelf = Math.abs(shortestAngle(angleToSelf - e.angle));
    const justFired = e.stats.shots > memory.prevShots[e.id];
    const capturingCP =
      cp !== null && cp !== undefined && cp.occupant === e.id && eLevel <= cp.level;

    let isDistracted = false;
    let othersSeeingEnemy = 0;
    let fightingAnotherEnemy = false;
    if (enemies.length >= 2) {
      for (const other of enemies) {
        if (other.id === e.id) continue;
        const oCell = cellAt(map, other.x, other.y);
        if (topo.cellVis[eCell][oCell]) {
          othersSeeingEnemy++;
          fightingAnotherEnemy = true;
        } else if (topo.dist[eCell][oCell] <= 2) {
          fightingAnotherEnemy = true;
        }
        const angToOther = Math.atan2(other.y - e.y, other.x - e.x);
        if (Math.abs(shortestAngle(angToOther - e.angle)) < 0.55 && aimToSelf > 0.9) {
          isDistracted = true;
        }
      }
    }

    // Pure velocity-independent barrel ray (NO self.vx lead ray -> zero +80/-80 oscillation paralysis!).
    if (hasLOS && euclidDist > 68 && readyInTicks <= 10 && aimToSelf < 0.42) {
      const fireTick = Math.max(1, readyInTicks);
      const urgency = 0.55 / (1 + 0.1 * fireTick + aimToSelf * 2.0);
      const bx = Math.cos(e.angle);
      const by = Math.sin(e.angle);
      virtualRays.push({
        ox: e.x + bx * rules.muzzleDistance,
        oy: e.y + by * rules.muzzleDistance,
        vx: bx * rules.bulletSpeed,
        vy: by * rules.bulletSpeed,
        fireTick,
        weight: urgency * (eShotsPerFire === 3 ? 1.25 : 1.0),
      });
    }

    const cpDenyBonus = capturingCP ? 115 + cp.heldTicks * 0.65 + (cp.level === 2 ? 45 : 0) : 0;
    let targetPriority =
      200 -
      graphDist * 30 -
      euclidDist * 0.24 +
      (hasLOS ? 140 : 0) +
      (euclidDist < 85 && hasLOS ? 120 : 0) +
      (jammedTicks >= 24 ? 75 : eMaxShots - activeShots <= eShotsPerFire ? 24 : 0) +
      (isDistracted ? 56 : 0) +
      cpDenyBonus +
      Math.min(3, topo.treeDepth[eCell]) * 28 -
      (enemies.length >= 2 ? othersSeeingEnemy * 22 : 0) +
      (memory.targetId === e.id ? 22 : 0);

    if (hasLOS && readyInTicks <= 12 && aimToSelf < 0.5) targetPriority += 90;

    return {
      tank: e,
      id: e.id,
      level: eLevel,
      maxShots: eMaxShots,
      shotsPerFire: eShotsPerFire,
      cell: eCell,
      euclidDist,
      graphDist,
      hasLOS,
      activeShots,
      jammedTicks,
      readyInTicks,
      aimToSelf,
      justFired,
      isDistracted,
      fightingAnotherEnemy,
      capturingCP,
      trappedDepth: topo.treeDepth[eCell],
      priorityWeight: 1 + clamp((targetPriority - 80) / 260, -0.25, 0.9),
      targetPriority,
    };
  });

  for (const t of obs.tanks) memory.prevShots[t.id] = t.stats.shots;
  infos.sort((a, b) => b.targetPriority - a.targetPriority);
  memory.targetId = infos[0].id;

  return {
    infos,
    primary: infos[0],
    myLevel,
    myMaxShots,
    myShotsPerFire,
    myActiveShots,
    myFreeSlots,
    virtualRays,
  };
}

function quickRayIntersectsEnemy(angle, selfPos, localWalls, infos, enemyCurves, rules, maxBounceAllowed) {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const bRad = rules.bulletRadius;
  const hitR = rules.tankRadius + bRad + 3.5;
  let muzzle = rules.muzzleDistance;
  const barrier = wallHit(localWalls, selfPos.x, selfPos.y, dx * muzzle, dy * muzzle, bRad);
  if (barrier) muzzle = Math.max(0, muzzle * barrier.t - 0.01);

  let x = selfPos.x + dx * muzzle;
  let y = selfPos.y + dy * muzzle;
  let vx = dx * rules.bulletSpeed;
  let vy = dy * rules.bulletSpeed;
  let remDist = 285;
  let traveled = 0;

  for (let bounce = 0; bounce <= maxBounceAllowed && remDist > 4; bounce++) {
    const segDx = (vx / rules.bulletSpeed) * remDist;
    const segDy = (vy / rules.bulletSpeed) * remDist;
    const w = wallHit(localWalls, x, y, segDx, segDy, bRad);
    const frac = w ? w.t : 1;
    const sx = segDx * frac;
    const sy = segDy * frac;
    const segLen = remDist * frac;

    if (bounce === 0 && w && w.joint && segLen < 95) return false;

    const approxTicks = clamp(
      Math.round(((traveled + segLen * 0.5) / rules.bulletSpeed) * rules.hz),
      1,
      120
    );
    const tEnd = clamp(Math.round(((traveled + segLen) / rules.bulletSpeed) * rules.hz), 1, 120);
    const midX = x + sx * 0.5;
    const midY = y + sy * 0.5;
    const maxShift = (rules.speed * approxTicks) / rules.hz + hitR + segLen * 0.5 + 14;

    for (let ei = 0; ei < infos.length; ei++) {
      const e = infos[ei].tank;
      if (Math.abs(e.x - midX) > maxShift || Math.abs(e.y - midY) > maxShift) continue;
      const models = enemyCurves[ei].models;
      for (let m = 0; m < models.length; m++) {
        const mod = models[m];
        if (circleHit(x, y, sx, sy, mod.xs[approxTicks], mod.ys[approxTicks], hitR) <= 1) return true;
        if (circleHit(x, y, sx, sy, mod.xs[tEnd], mod.ys[tEnd], hitR) <= 1) return true;
      }
      if (circleHit(x, y, sx, sy, e.x, e.y, hitR) <= 1) return true;
    }

    if (!w) break;
    x += sx + w.nx * 0.002;
    y += sy + w.ny * 0.002;
    const ref = reflectWall(vx, vy, w);
    vx = ref.vx;
    vy = ref.vy;
    traveled += segLen;
    remDist -= segLen;
  }
  return false;
}

function findOffensiveRays(obs, topo, enemyAnalysis, enemyCurves, localWalls, memory) {
  const { self, rules } = obs;
  const cp = primaryControlZone(obs);
  const { infos, myMaxShots, myShotsPerFire, myFreeSlots } = enemyAnalysis;
  if (myFreeSlots < myShotsPerFire) return null;

  // Tighter max range at Level 1 (5-shot mag) so we don't waste ammo at 200+ units; extended range at 15-shot mag!
  const upgradedMag = myMaxShots > 5;
  const maxRange = upgradedMag
    ? myFreeSlots >= 7
      ? 290
      : 195
    : myFreeSlots >= 4
      ? 215
      : myFreeSlots === 3
        ? 175
        : 145;
  const maxTickIdx = 120;
  const bRad = rules.bulletRadius;
  const hitR = rules.tankRadius + bRad;
  const lightScanOnly = self.cooldown >= 6 && (obs.tick & 4) !== 0;

  const candidateAngles = [];
  const pushAngle = a => candidateAngles.push(Math.atan2(Math.sin(a), Math.cos(a)));

  const topCount = Math.min(3, infos.length);
  for (let ei = 0; ei < topCount; ei++) {
    const info = infos[ei];
    const e = info.tank;
    if (info.euclidDist > maxRange + 55) continue;
    const estTick = clamp(
      Math.round(((info.euclidDist - rules.muzzleDistance) / rules.bulletSpeed) * rules.hz),
      1,
      maxTickIdx
    );
    const curves = enemyCurves[ei].models;
    for (let m = 0; m < curves.length; m++) {
      pushAngle(Math.atan2(curves[m].ys[estTick] - self.y, curves[m].xs[estTick] - self.x));
    }
    const baseAng = Math.atan2(e.y - self.y, e.x - self.x);
    pushAngle(baseAng);
    for (const lat of [13, 23]) {
      const perpX = -Math.sin(baseAng) * lat;
      const perpY = Math.cos(baseAng) * lat;
      pushAngle(Math.atan2(e.y + perpY - self.y, e.x + perpX - self.x));
      pushAngle(Math.atan2(e.y - perpY - self.y, e.x - perpX - self.x));
    }
  }

  // If an enemy is capturing the Control Point, include direct & bank rays aimed across the CP ring!
  if (!lightScanOnly) {
    const bankTop = Math.min(2, infos.length);
    for (let ei = 0; ei < bankTop; ei++) {
      const info = infos[ei];
      if (info.euclidDist > maxRange + 25) continue;
      const estTick = clamp(
        Math.round(((info.euclidDist * 1.25) / rules.bulletSpeed) * rules.hz),
        1,
        maxTickIdx
      );
      const models = enemyCurves[ei].models;
      const cMid = models[models.length === 4 ? 3 : 1];
      const targets = [info.tank, { x: cMid.xs[estTick], y: cMid.ys[estTick] }];
      if (info.capturingCP && cp) targets.push({ x: cp.x, y: cp.y });

      for (let wi = 0; wi < localWalls.length; wi++) {
        const wall = localWalls[wi];
        const horiz = wall.horizontal;
        const a = horiz ? self.y : self.x;
        const lo = horiz ? wall.y1 : wall.x1;
        const hi = horiz ? wall.y2 : wall.x2;
        const plane = a < lo ? lo - bRad : hi + bRad;
        for (let ti = 0; ti < targets.length; ti++) {
          const tgt = targets[ti];
          const b = horiz ? tgt.y : tgt.x;
          if ((a - plane) * (b - plane) <= 0) continue;
          const mx = horiz ? tgt.x : 2 * plane - b;
          const my = horiz ? 2 * plane - b : tgt.y;
          const dx = mx - self.x;
          const dy = my - self.y;
          const dist = Math.hypot(dx, dy);
          if (dist > maxRange || dist < 24) continue;
          const denom = horiz ? dy : dx;
          if (Math.abs(denom) < 1e-6) continue;
          const t = (plane - a) / denom;
          if (!(t > 0.05 && t < 0.95)) continue;
          const hx = self.x + t * dx;
          const hy = self.y + t * dy;
          if (horiz ? hx < wall.x1 + 3 || hx > wall.x2 - 3 : hy < wall.y1 + 3 || hy > wall.y2 - 3) {
            continue;
          }
          pushAngle(Math.atan2(dy, dx));
        }
      }
    }

    const phaseOffset = ((obs.tick >> 2) % 4) * (TWO_PI / 120);
    for (let i = 0; i < 30; i++) {
      pushAngle((i * TWO_PI) / 30 + phaseOffset);
    }
  }

  for (const delta of [-0.05, 0, 0.05]) {
    pushAngle(self.angle + delta);
  }
  if (typeof memory.lastBestAttackAngle === 'number') {
    for (const delta of [-0.06, -0.025, 0, 0.025, 0.06]) {
      pushAngle(memory.lastBestAttackAngle + delta);
    }
  }

  const maxBounceAllowed = upgradedMag
    ? myFreeSlots >= 6
      ? 2
      : 1
    : myFreeSlots >= 4
      ? 2
      : myFreeSlots === 3
        ? 1
        : 0;

  function evaluateRay(angle) {
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    let muzzle = rules.muzzleDistance;
    const barrier = wallHit(localWalls, self.x, self.y, dx * muzzle, dy * muzzle, bRad);
    if (barrier) muzzle = Math.max(0, muzzle * barrier.t - 0.01);

    let x = self.x + dx * muzzle;
    let y = self.y + dy * muzzle;
    let vx = dx * rules.bulletSpeed;
    let vy = dy * rules.bulletSpeed;
    let remDist = maxRange;
    let traveled = 0;
    let bestHit = null;

    for (let bounce = 0; bounce <= 2 && remDist > 4; bounce++) {
      const segDx = (vx / rules.bulletSpeed) * remDist;
      const segDy = (vy / rules.bulletSpeed) * remDist;
      const w = wallHit(localWalls, x, y, segDx, segDy, bRad);
      const frac = w ? w.t : 1;
      const sx = segDx * frac;
      const sy = segDy * frac;
      const segLen = remDist * frac;

      if (bounce === 0 && w && w.joint && segLen < 95) return null;

      if (bounce >= 1) {
        const ts = circleHit(x, y, sx, sy, self.x, self.y, hitR + 10.5);
        if (ts <= 1 && ((traveled + segLen * ts) / rules.bulletSpeed) * rules.hz < 85) return null;
        const tMidSec = Math.min(0.6, (traveled + segLen * 0.5) / rules.bulletSpeed);
        const mx = self.x + self.vx * tMidSec;
        const my = self.y + self.vy * tMidSec;
        const ts2 = circleHit(x, y, sx, sy, mx, my, hitR + 10.5);
        if (ts2 <= 1 && ((traveled + segLen * ts2) / rules.bulletSpeed) * rules.hz < 85) return null;
      }

      if (bounce <= maxBounceAllowed && segLen > 0.5) {
        const midX = x + sx * 0.5;
        const midY = y + sy * 0.5;
        const approxTicks = clamp(
          Math.round(((traveled + segLen * 0.5) / rules.bulletSpeed) * rules.hz),
          1,
          maxTickIdx
        );
        const maxShift = (rules.speed * approxTicks) / rules.hz + hitR + segLen * 0.5 + 8;

        for (let ei = 0; ei < infos.length; ei++) {
          const info = infos[ei];
          const e = info.tank;
          if (Math.abs(e.x - midX) > maxShift || Math.abs(e.y - midY) > maxShift) continue;

          const ec = enemyCurves[ei];
          const corridorTightBonus = topo.degree[info.cell] <= 2 ? 2.2 : 0;
          const effR = clamp(
            hitR - 0.052 * approxTicks - bounce * 1.15 + corridorTightBonus,
            5.2,
            hitR
          );

          let hitProbSum = 0;
          let earliestTick = Infinity;

          for (let m = 0; m < ec.models.length; m++) {
            const mod = ec.models[m];
            const th = circleHit(x, y, sx, sy, mod.xs[approxTicks], mod.ys[approxTicks], effR);
            if (th <= 1) {
              const hitDist = traveled + segLen * th;
              const hitTicks = clamp(
                Math.round((hitDist / rules.bulletSpeed) * rules.hz),
                1,
                maxTickIdx
              );
              const ex = mod.xs[hitTicks];
              const ey = mod.ys[hitTicks];
              const thExact = circleHit(x, y, sx, sy, ex, ey, effR);
              if (thExact <= 1) {
                const hitX = x + sx * thExact;
                const hitY = y + sy * thExact;
                const centerRatio = clamp(
                  1 - Math.hypot(hitX - ex, hitY - ey) / (effR + 4),
                  0.35,
                  1
                );
                hitProbSum += ec.weights[m] * mod.uncovered[hitTicks] * (0.65 + 0.35 * centerRatio);
                if (hitTicks < earliestTick) earliestTick = hitTicks;
              }
            }
          }

          if (hitProbSum > 0.08) {
            const bounceMult = bounce === 0 ? 1.0 : bounce === 1 ? 0.88 : 0.68;
            const blindCoverBonus = bounce >= 1 && !info.hasLOS ? 1.28 : 1.0;
            const closeKillBonus = earliestTick <= 24 ? 1.35 : earliestTick <= 42 ? 1.15 : 1.0;
            const timeDecay = Math.exp(-0.012 * earliestTick);
            const rawScore =
              105 *
              info.priorityWeight *
              hitProbSum *
              bounceMult *
              blindCoverBonus *
              closeKillBonus *
              timeDecay;

            const turnNeeded = Math.abs(shortestAngle(angle - self.angle));
            const turnTicks = turnNeeded / (rules.turnSpeed / rules.hz);
            const effectiveScore = rawScore - turnTicks * 1.35;

            if (!bestHit || effectiveScore > bestHit.effectiveScore) {
              bestHit = {
                angle,
                rawScore,
                effectiveScore,
                bounces: bounce,
                hitTick: earliestTick,
                targetId: info.id,
              };
            }
          }
        }
      }

      if (!w) break;
      x += sx + w.nx * 0.002;
      y += sy + w.ny * 0.002;
      const ref = reflectWall(vx, vy, w);
      vx = ref.vx;
      vy = ref.vy;
      traveled += segLen;
      remDist -= segLen;
    }

    return bestHit;
  }

  let best = null;
  for (let i = 0; i < candidateAngles.length; i++) {
    const res = evaluateRay(candidateAngles[i]);
    if (res && (!best || res.effectiveScore > best.effectiveScore)) {
      best = res;
    }
  }

  if (best && !lightScanOnly) {
    const base = best.angle;
    for (const fine of [-0.015, -0.006, 0.006, 0.015]) {
      const res = evaluateRay(base + fine);
      if (res && res.effectiveScore > best.effectiveScore) best = res;
    }
  }
  memory.lastBestAttackAngle = best ? best.angle : null;

  return best;
}

// Bit-exact forkGame verification supporting both 1-shot (Lv1/Lv2) and 3-shot triple-volley (Lv3)!
function verifyShotExact(obs, topo, moveTurnAction, selfPath, enemyAnalysis, enemyCurves, bulletField) {
  const { self, rules } = obs;
  const { infos, myMaxShots, myShotsPerFire, myFreeSlots } = enemyAnalysis;
  if (!infos.length || obs.settling) return { canFire: false, shotBonus: 0 };
  if (self.cooldown > 4 || myFreeSlots < myShotsPerFire) return { canFire: false, shotBonus: 0 };

  const firePacked = packAction({
    move: moveTurnAction.move,
    turn: moveTurnAction.turn,
    fire: true,
  });

  const sSim = forkGame(obs);
  sSim.bullets.length = 0;
  sSim.settling = null;
  sSim.outcome = null;
  for (let i = 0; i < sSim.tanks.length; i++) {
    if (i !== self.id) sSim.tanks[i].alive = false;
  }
  const acts = sSim.tanks.map(() => IDLE);
  acts[self.id] = firePacked;

  let fireTick = -1;
  for (let t = 1; t <= 4; t++) {
    step(sSim, acts);
    if (sSim.bullets.length > 0) {
      fireTick = t;
      break;
    }
  }
  if (fireTick === -1 || !sSim.bullets.length) return { canFire: false, shotBonus: 0 };

  const centerShot = sSim.bullets[0];
  const upgradedMag = myMaxShots > 5;
  const dupSpacing = upgradedMag ? 22 : 36;

  if (infos[0].euclidDist > 64 && bulletField.hasBullets) {
    const spAng = Math.atan2(centerShot.vy, centerShot.vx);
    const existFrame = bulletField.frames[Math.min(fireTick, bulletField.horizon)] ?? [];
    for (let i = 0; i < existFrame.length; i++) {
      const eb = existFrame[i];
      if (eb.owner !== self.id) continue;
      const dist = Math.hypot(eb.x1 - centerShot.x, eb.y1 - centerShot.y);
      const angDiff = Math.abs(shortestAngle(Math.atan2(eb.vy, eb.vx) - spAng));
      if (dist < dupSpacing && angDiff < 0.065) return { canFire: false, shotBonus: 0 };
    }
  }

  sSim.tanks[self.id].alive = false;
  acts[self.id] = IDLE;

  const hitR = rules.tankRadius + rules.bulletRadius;
  const maxTraceTicks = 116;
  const lastPathIdx = selfPath.length - 1;

  // Check ALL spawned volley bullets (1 at Lv1/Lv2, 3 at Lv3) on fireTick itself!
  const modelHit = infos.map(() => 0);
  let totalOffense = 0;
  let earliestEnemyHit = Infinity;
  let earliestBounces = 0;

  for (let bi = 0; bi < sSim.bullets.length; bi++) {
    const sb = sSim.bullets[bi];
    if (sb.armed) {
      const sp = selfPath[Math.min(fireTick, lastPathIdx)];
      if (Math.hypot(sb.x - sp.x, sb.y - sp.y) < hitR + 10.0) {
        return { canFire: false, shotBonus: 0 };
      }
    }
    for (let ei = 0; ei < infos.length; ei++) {
      const info = infos[ei];
      const e = info.tank;
      if (Math.hypot(sb.x - e.x, sb.y - e.y) <= hitR) {
        modelHit[ei] = 15;
        totalOffense += 125 * info.priorityWeight;
        earliestEnemyHit = fireTick;
        earliestBounces = sb.bounces;
      }
    }
  }

  const maxB = upgradedMag
    ? myFreeSlots >= 6
      ? 2
      : 1
    : myFreeSlots >= 4
      ? 2
      : myFreeSlots === 3
        ? 1
        : 0;

  const pIds = new Int32Array(4);
  const pXs = new Float64Array(4);
  const pYs = new Float64Array(4);
  const pArm = new Uint8Array(4);
  const pBnc = new Int16Array(4);

  for (let t = fireTick + 1; t <= maxTraceTicks && sSim.bullets.length > 0; t++) {
    const nb = sSim.bullets.length;
    for (let i = 0; i < nb; i++) {
      const b = sSim.bullets[i];
      pIds[i] = b.id;
      pXs[i] = b.x;
      pYs[i] = b.y;
      pArm[i] = b.armed ? 1 : 0;
      pBnc[i] = b.bounces;
    }

    step(sSim, acts);
    if (!sSim.bullets.length) break;

    const sp = selfPath[Math.min(t, lastPathIdx)];
    const spPrev = selfPath[Math.min(t - 1, lastPathIdx)];
    const safeMargin = t <= 36 ? 10.2 : t <= 76 ? 8.0 : 5.4;
    const safeR = hitR + safeMargin;
    let pIdx = 0;

    for (let bi = 0; bi < sSim.bullets.length; bi++) {
      const b = sSim.bullets[bi];
      while (pIdx < nb && pIds[pIdx] !== b.id) pIdx++;
      if (pIdx >= nb) break;

      const px = pXs[pIdx];
      const py = pYs[pIdx];
      const bounced = b.bounces > pBnc[pIdx];
      const armedDuring = pArm[pIdx] === 1 || bounced;

      // Strict self-ricochet veto across EVERY bullet in the volley (including +-7 deg side barrels!).
      if (armedDuring) {
        const rdx = b.x - px - (sp.x - spPrev.x);
        const rdy = b.y - py - (sp.y - spPrev.y);
        if (
          circleHit(px, py, rdx, rdy, spPrev.x, spPrev.y, safeR) <= 1 ||
          (b.x - sp.x) * (b.x - sp.x) + (b.y - sp.y) * (b.y - sp.y) < safeR * safeR
        ) {
          return { canFire: false, shotBonus: 0 };
        }
        if (t <= 40 && b.bounces >= 1) {
          const origin = selfPath[Math.min(fireTick, lastPathIdx)];
          const ox = origin.x - b.x;
          const oy = origin.y - b.y;
          if (ox * ox + oy * oy < 900 && ox * b.vx + oy * b.vy > 0) {
            return { canFire: false, shotBonus: 0 };
          }
        }
      }

      if (b.bounces <= maxB) {
        const segDx = b.x - px;
        const segDy = b.y - py;
        for (let ei = 0; ei < infos.length; ei++) {
          const ec = enemyCurves[ei];
          const allMask = (1 << ec.models.length) - 1;
          if (modelHit[ei] === allMask) continue;
          const info = infos[ei];

          const tightBonus = topo.degree[info.cell] <= 2 ? 2.0 : 0;
          const effR = clamp(hitR - 0.05 * t - b.bounces * 1.1 + tightBonus, 5.0, hitR);

          for (let m = 0; m < ec.models.length; m++) {
            if (modelHit[ei] & (1 << m)) continue;
            const mod = ec.models[m];
            const ex = mod.xs[t];
            const ey = mod.ys[t];
            if (Math.abs(ex - b.x) > effR + 4 || Math.abs(ey - b.y) > effR + 4) continue;
            if (circleHit(px, py, segDx, segDy, ex, ey, effR) <= 1) {
              modelHit[ei] |= 1 << m;
              const bounceMult = b.bounces === 0 ? 1.0 : b.bounces === 1 ? 0.88 : 0.68;
              const blindBonus = b.bounces >= 1 && !info.hasLOS ? 1.25 : 1.0;
              const closeBonus = t <= 26 ? 1.35 : t <= 44 ? 1.15 : 1.0;
              const decay = Math.exp(-0.011 * t);
              totalOffense +=
                110 *
                info.priorityWeight *
                ec.weights[m] *
                mod.uncovered[t] *
                bounceMult *
                blindBonus *
                closeBonus *
                decay;
              if (t < earliestEnemyHit) {
                earliestEnemyHit = t;
                earliestBounces = b.bounces;
              }
            }
          }
        }
      }
    }
  }

  if (earliestEnemyHit === Infinity) return { canFire: false, shotBonus: 0 };

  // Level- and range-calibrated ammo discipline (never jam long-range, never hesitate in close quarters!).
  let threshold;
  let maxAllowedHitTick;
  if (upgradedMag) {
    // 15-shot capacity (Level 2 or Level 3)
    if (myFreeSlots >= 9) {
      threshold = 15;
      maxAllowedHitTick = 115;
    } else if (myFreeSlots >= 6) {
      threshold = 18;
      maxAllowedHitTick = 92;
    } else if (myFreeSlots >= 2 * myShotsPerFire) {
      threshold = 21;
      maxAllowedHitTick = 64;
    } else {
      // Final volley / shot in 15-shot mag
      if (earliestBounces > 0) return { canFire: false, shotBonus: 0 };
      threshold = 18;
      maxAllowedHitTick = 42;
    }
  } else {
    // 5-shot capacity (Level 1)
    if (myFreeSlots >= 5) {
      threshold = 18;
      maxAllowedHitTick = 78; // ~156 units
    } else if (myFreeSlots === 4) {
      threshold = 20;
      maxAllowedHitTick = 68; // ~136 units
    } else if (myFreeSlots === 3) {
      threshold = 22;
      maxAllowedHitTick = 56; // ~112 units
    } else if (myFreeSlots === 2) {
      if (earliestBounces > 1) return { canFire: false, shotBonus: 0 };
      threshold = 22;
      maxAllowedHitTick = 45; // ~90 units
    } else {
      // Last bullet (myFreeSlots === 1): always fire decisively in close direct combat!
      if (earliestBounces > 0) return { canFire: false, shotBonus: 0 };
      threshold = 16;
      maxAllowedHitTick = 39; // ~78 units
    }
  }

  if (earliestEnemyHit > maxAllowedHitTick || totalOffense < threshold) {
    return { canFire: false, shotBonus: 0 };
  }

  const pointBlankUrgency = earliestEnemyHit <= 22 ? 420 : earliestEnemyHit <= 38 ? 200 : 0;
  return {
    canFire: true,
    shotBonus: 480 + pointBlankUrgency + totalOffense * 16,
  };
}

// Macro Tactical & Engine 5.0 Control-Point Planner.
function buildMacroPlan(obs, topo, enemyAnalysis, bulletField, bestAttack, memory) {
  const { self, map, rules } = obs;
  const cp = primaryControlZone(obs);
  const { infos, primary, myLevel, myShotsPerFire, myFreeSlots } = enemyAnalysis;
  const myCell = cellAt(map, self.x, self.y);
  const numEnemies = infos.length;

  const elimCount = obs.eliminations.length;
  if (memory.lastElimCount !== elimCount) {
    memory.lastElimCount = elimCount;
    memory.lastKillTick = obs.tick;
  }
  const noKillTicks = obs.tick - (memory.lastKillTick ?? 0);
  const tickLimit = rules.tickLimit ?? 3600;
  const clockUrgency = clamp((obs.tick - tickLimit * 0.45) / (tickLimit * 0.4), 0, 1);
  const stalemateUrgency =
    numEnemies === 1
      ? clamp((noKillTicks - 180) / 460, 0, 1)
      : clamp((noKillTicks - 380) / 560, 0, 0.92);
  const urgency = Math.max(clockUrgency, stalemateUrgency);

  const enemiesSeeingCell = new Int8Array(topo.count);
  const sandwichRisk = new Float32Array(topo.count);
  for (let c = 0; c < topo.count; c++) {
    let cnt = 0;
    let closeEnemies = 0;
    for (let i = 0; i < infos.length; i++) {
      const ec = infos[i].cell;
      if (topo.cellVis[c][ec]) cnt++;
      if (topo.dist[c][ec] <= 2) closeEnemies++;
    }
    enemiesSeeingCell[c] = cnt;
    if (numEnemies >= 2 && closeEnemies >= 2) {
      sandwichRisk[c] = (closeEnemies - 1) * 1.5;
    }
  }

  const visibleReadyEnemies = infos.filter(e => e.hasLOS && e.readyInTicks < 32).length;

  // Evaluate Engine 5.0 Control Point status.
  let canUpgradeAtCP = false;
  let activelyCapturing = false;
  let enemyCapturer = null;
  let prePositionCell = -1;
  const cpRadius = rules.controlRadius ?? 24;

  if (cp) {
    const changeTick = rules.controlChangeTick ?? 1800;
    const captureTicks = rules.captureTicks ?? 300;
    if (cp.occupant !== null && cp.occupant !== self.id) {
      enemyCapturer = infos.find(e => e.id === cp.occupant && e.level <= cp.level) ?? null;
    }

    if (myLevel <= cp.level) {
      const heldByMe = cp.occupant === self.id ? cp.heldTicks : 0;
      const needTicks = Math.max(1, captureTicks - heldByMe);
      const distToRing = Math.max(0, Math.hypot(cp.x - self.x, cp.y - self.y) - cpRadius + 2);
      const travelTicks =
        topo.dist[myCell][cp.cell] > 1
          ? topo.dist[myCell][cp.cell] * 46
          : (distToRing / rules.speed) * rules.hz;

      if (cp.level === 1) {
        const leftBeforeSwap = Math.max(0, changeTick - obs.tick);
        canUpgradeAtCP = travelTicks + needTicks <= leftBeforeSwap + 6;
      } else {
        const leftBeforeEnd = Math.max(0, tickLimit - obs.tick);
        canUpgradeAtCP = travelTicks + needTicks <= leftBeforeEnd;
      }
      if (
        canUpgradeAtCP &&
        Math.hypot(cp.x - self.x, cp.y - self.y) <= cpRadius + 5 &&
        !cp.contested
      ) {
        activelyCapturing = true;
      }
    }

    // Between 27.0s and 30.0s (when Lv1 CP can no longer upgrade us and nobody is capturing it), pre-position for Lv2 CP!
    if (
      cp.level === 1 &&
      !canUpgradeAtCP &&
      !enemyCapturer &&
      obs.tick >= changeTick - 190 &&
      obs.tick < changeTick
    ) {
      prePositionCell = predictNextControlCell(topo, obs.tanks);
    }
  }

  if (!memory.strafeSign) memory.strafeSign = 1;
  if (primary.justFired || (obs.tick - (memory.lastStrafeFlip ?? 0) > 48 && !bestAttack)) {
    memory.strafeSign = -memory.strafeSign;
    memory.lastStrafeFlip = obs.tick;
  }

  // CASE 0: Stay inside the Control Point ring while actively capturing (unless escaping a 2-enemy crossfire!).
  if (activelyCapturing && cp && visibleReadyEnemies <= 1) {
    const distFromCP = Math.hypot(cp.x - self.x, cp.y - self.y);
    return {
      mode: 'HOLD_CONTROL_POINT',
      waypoint: { x: cp.x, y: cp.y },
      moveAngle: Math.atan2(cp.y - self.y, cp.x - self.x),
      desiredSpeed: distFromCP > 13 ? 0.75 : 0.2,
      activelyCapturing: true,
      canUpgradeAtCP,
      urgency,
      enemiesSeeingCell,
      sandwichRisk,
    };
  }

  // CASE A: Crossfire escape in 3-6 tank FFA.
  if (numEnemies >= 2 && visibleReadyEnemies >= 2) {
    let bestEscape = myCell;
    let bestEscScore = -Infinity;
    const candidates = [myCell, ...map.links[myCell]];
    for (const c of candidates) {
      const sc =
        -enemiesSeeingCell[c] * 120 -
        sandwichRisk[c] * 45 -
        bulletField.cellDanger[c] * 60 -
        topo.treeDepth[c] * 35 +
        topo.courtyardScore[c] * 15;
      if (sc > bestEscScore) {
        bestEscScore = sc;
        bestEscape = c;
      }
    }
    if (bestEscape !== myCell) {
      const wp = topo.centers[bestEscape];
      return {
        mode: 'ESCAPE_CROSSFIRE',
        waypoint: wp,
        moveAngle: Math.atan2(wp.y - self.y, wp.x - self.x),
        desiredSpeed: 1.0,
        activelyCapturing: false,
        canUpgradeAtCP,
        urgency,
        enemiesSeeingCell,
        sandwichRisk,
      };
    }
  }

  // CASE B: If CP is nearby/uncontested and primary is NOT right in our face (< 96 units in LOS), go claim the upgrade!
  if (canUpgradeAtCP && cp && (!primary.hasLOS || primary.euclidDist >= 102)) {
    const enemiesAtCP = infos.filter(e => topo.dist[e.cell][cp.cell] <= 1).length;
    const myDistToCP = topo.dist[myCell][cp.cell];
    const minEnemyDistToCP = infos.reduce(
      (m, e) => Math.min(m, topo.dist[e.cell][cp.cell]),
      Infinity
    );
    const shouldGoCapture =
      cp.level === 2
        ? enemiesAtCP <= 1
        : enemiesAtCP === 0 || myDistToCP <= minEnemyDistToCP;

    if (shouldGoCapture) {
      if (myCell === cp.cell || canSee(map, self, cp, rules.tankRadius + 1.2)) {
        return {
          mode: 'CAPTURE_CP',
          waypoint: { x: cp.x, y: cp.y },
          moveAngle: Math.atan2(cp.y - self.y, cp.x - self.x),
          desiredSpeed: 1.0,
          activelyCapturing,
          canUpgradeAtCP,
          urgency,
          enemiesSeeingCell,
          sandwichRisk,
        };
      }
      // Route via tactical Dijkstra straight to cp.cell below!
    }
  }

  // CASE C: Direct Line-of-Sight Combat (Decisive Close/Medium Firefight & Oblique Kiting).
  if (primary.hasLOS) {
    let idealDist;
    const outOfAmmo = myFreeSlots < myShotsPerFire;
    const levelAdvantage = myLevel > primary.level;

    if (outOfAmmo && primary.jammedTicks < 18) {
      idealDist = 148;
    } else if (primary.jammedTicks >= 24) {
      idealDist = 56;
    } else if (myLevel === 3) {
      // Level 3 Triple-Shot dominates at 62-88 units!
      idealDist = numEnemies >= 2 ? 84 - 16 * urgency : 68 - 14 * urgency;
    } else if (numEnemies >= 2) {
      const baseFFA = primary.fightingAnotherEnemy ? 126 : 108;
      idealDist = Math.max(66, baseFFA - (levelAdvantage ? 18 : 0) - 36 * urgency);
    } else {
      const turnedAwayRush = primary.aimToSelf > 0.55 && !outOfAmmo ? 20 : 0;
      idealDist = Math.max(56, 98 - (levelAdvantage ? 14 : 0) - 34 * urgency - turnedAwayRush);
    }

    // Duck behind cover ONLY when completely out of ammo or cooling down against a superior Lv3 enemy at medium range.
    if (
      (outOfAmmo && primary.readyInTicks <= 18) ||
      (primary.shotsPerFire === 3 && myLevel < 3 && self.cooldown >= 5 && primary.euclidDist > 75)
    ) {
      let bestCover = -1;
      let bestCovDist = Infinity;
      for (const adj of map.links[myCell]) {
        if (
          !topo.cellVis[adj][primary.cell] &&
          enemiesSeeingCell[adj] === 0 &&
          topo.treeDepth[adj] <= 1
        ) {
          const cd = Math.hypot(topo.centers[adj].x - self.x, topo.centers[adj].y - self.y);
          if (cd < bestCovDist) {
            bestCovDist = cd;
            bestCover = adj;
          }
        }
      }
      if (bestCover >= 0 && bestCovDist < 74) {
        const wp = topo.centers[bestCover];
        return {
          mode: 'PEEK_COVER',
          waypoint: wp,
          moveAngle: Math.atan2(wp.y - self.y, wp.x - self.x),
          desiredSpeed: 1.0,
          activelyCapturing: false,
          canUpgradeAtCP,
          urgency,
          enemiesSeeingCell,
          sandwichRisk,
        };
      }
    }

    const d = Math.max(1, primary.euclidDist);
    const rx = (self.x - primary.tank.x) / d;
    const ry = (self.y - primary.tank.y) / d;
    let tx = -ry * memory.strafeSign;
    let ty = rx * memory.strafeSign;

    const probeDist = 26;
    const side1Open = canSee(
      map,
      self,
      { x: self.x + tx * probeDist, y: self.y + ty * probeDist },
      rules.tankRadius
    );
    if (!side1Open) {
      const side2Open = canSee(
        map,
        self,
        { x: self.x - tx * probeDist, y: self.y - ty * probeDist },
        rules.tankRadius
      );
      if (side2Open) {
        memory.strafeSign = -memory.strafeSign;
        tx = -tx;
        ty = -ty;
      }
    }

    const radialPull = clamp((idealDist - d) / 38, -1.15, 1.1);
    const tangentPull = Math.abs(radialPull) > 0.75 ? 0.55 : 0.82;
    const vx = rx * radialPull + tx * tangentPull;
    const vy = ry * radialPull + ty * tangentPull;
    const moveAngle = Math.atan2(vy, vx);
    const wp = {
      x: self.x + Math.cos(moveAngle) * 44,
      y: self.y + Math.sin(moveAngle) * 44,
    };

    return {
      mode: 'OBLIQUE_KITE',
      waypoint: wp,
      moveAngle,
      desiredSpeed: 1.0,
      idealDist,
      activelyCapturing: false,
      canUpgradeAtCP,
      urgency,
      enemiesSeeingCell,
      sandwichRisk,
    };
  }

  // CASE D: Tactical Dijkstra Navigation (toward CP capture, CP denial, Lv2 pre-position, or primary hunt!).
  const cost = new Float64Array(topo.count).fill(Infinity);
  const visited = new Uint8Array(topo.count);

  const wantCaptureGoal =
    canUpgradeAtCP &&
    cp &&
    (cp.level === 2
      ? infos.filter(e => topo.dist[e.cell][cp.cell] <= 1).length <= 1
      : infos.filter(e => topo.dist[e.cell][cp.cell] <= 1).length === 0 ||
        topo.dist[myCell][cp.cell] <=
          infos.reduce((m, e) => Math.min(m, topo.dist[e.cell][cp.cell]), Infinity));

  for (let c = 0; c < topo.count; c++) {
    let goalCost = Infinity;

    if (enemyCapturer && cp && (cp.heldTicks >= 40 || cp.level === 2)) {
      // Rush to contest or get direct firing line onto the enemy capturing CP!
      if (c === cp.cell) goalCost = 0;
      else if (topo.cellVis[c][cp.cell] === 1 && topo.dist[c][cp.cell] <= 2) goalCost = 0.25;
    } else if (wantCaptureGoal && cp) {
      if (c === cp.cell) goalCost = 0;
    } else if (prePositionCell >= 0 && urgency < 0.7) {
      if (c === prePositionCell) goalCost = 0;
      else if (topo.dist[c][prePositionCell] === 1) goalCost = 0.5;
    } else {
      const gd = topo.dist[c][primary.cell];
      const seesPrimary = topo.cellVis[c][primary.cell] === 1;
      if (primary.jammedTicks >= 24 || myLevel === 3 || urgency >= 0.42 || numEnemies === 1) {
        if (c === primary.cell) goalCost = 0.25;
        else if (seesPrimary && gd === 1) goalCost = 0;
        else if (gd === 1) goalCost = 0.35;
      } else {
        if (seesPrimary && gd >= 1 && gd <= 2 && enemiesSeeingCell[c] === 1) {
          goalCost = (gd - 1) * 0.35;
        } else if (gd === 1 && enemiesSeeingCell[c] <= 1) {
          goalCost = 0.55;
        } else if (c === primary.cell) {
          goalCost = 1.6;
        }
      }
    }

    if (goalCost < Infinity) {
      cost[c] =
        goalCost +
        bulletField.cellDanger[c] * 2.5 +
        Math.max(0, enemiesSeeingCell[c] - 1) * 3.6 +
        sandwichRisk[c] * 1.3 +
        (c !== cp?.cell ? topo.treeDepth[c] * 0.9 : 0);
    }
  }

  for (let iter = 0; iter < topo.count; iter++) {
    let u = -1;
    let bestC = Infinity;
    for (let i = 0; i < topo.count; i++) {
      if (!visited[i] && cost[i] < bestC) {
        bestC = cost[i];
        u = i;
      }
    }
    if (u === -1) break;
    visited[u] = 1;
    for (const v of topo.map.links[u]) {
      if (visited[v]) continue;
      const stepPenalty =
        1.0 +
        bulletField.cellDanger[v] * 2.5 +
        Math.max(0, enemiesSeeingCell[v] - 1) * 3.4 +
        sandwichRisk[v] * 1.15 +
        (topo.treeDepth[v] > 0 && v !== primary.cell && v !== cp?.cell ? 1.1 : 0);
      const cand = cost[u] + stepPenalty;
      if (cand < cost[v]) cost[v] = cand;
    }
  }

  const path = [myCell];
  let cur = myCell;
  for (let stepIdx = 0; stepIdx < 3; stepIdx++) {
    let bestNext = cur;
    let bestVal = cost[cur];
    for (const nxt of map.links[cur]) {
      if (cost[nxt] < bestVal - 1e-6) {
        bestVal = cost[nxt];
        bestNext = nxt;
      }
    }
    if (bestNext === cur) break;
    path.push(bestNext);
    cur = bestNext;
  }

  let wp;
  if (path.length === 1) {
    wp = wantCaptureGoal && cp ? { x: cp.x, y: cp.y } : primary.tank;
  } else {
    wp = topo.centers[path[1]];
    const clearRadius = rules.tankRadius + 1.4;
    for (let k = path.length - 1; k >= 1; k--) {
      const pt =
        wantCaptureGoal && cp && path[k] === cp.cell ? { x: cp.x, y: cp.y } : topo.centers[path[k]];
      if (canSee(map, self, pt, clearRadius)) {
        wp = pt;
        break;
      }
    }
  }
  if (!canSee(map, self, wp, rules.tankRadius + 0.2)) {
    wp = topo.centers[myCell];
  }

  return {
    mode: 'NAVIGATE',
    waypoint: wp,
    moveAngle: Math.atan2(wp.y - self.y, wp.x - self.x),
    desiredSpeed: 1.0,
    path,
    activelyCapturing: false,
    canUpgradeAtCP,
    urgency,
    enemiesSeeingCell,
    sandwichRisk,
  };
}

export default function decide(obs, memory) {
  const { self, enemies, map, rules } = obs;
  const cp = primaryControlZone(obs);
  const topo = getTopology(map, rules, memory);
  const myCell = cellAt(map, self.x, self.y);

  // 1. Post-combat 3-second residual bullet settling (or no enemies alive).
  if (!enemies.length || !obs.enemy) {
    const remTicks = obs.settling ? Math.max(1, obs.settling - obs.tick) : rules.settleTicks ?? 180;
    const horizon = Math.min(184, remTicks + 4);
    const bulletField = buildBulletField(obs, topo, horizon, false);
    return solveSettling(obs, topo, bulletField);
  }

  // 2. Full 92-tick unpruned deterministic bullet field for reliable ricochet dodging!
  const combatHorizon = obs.bullets.length ? 92 : 0;
  const bulletField = buildBulletField(obs, topo, combatHorizon, true);
  const activeBulletCount = obs.bullets.length;

  // 3. Analyze opponents, levels, 5/15 magazines, control-point capturers, & precompute 4 enemy motion curves.
  const enemyAnalysis = analyzeEnemies(obs, topo, memory);
  const { infos, primary, myShotsPerFire, myFreeSlots, virtualRays } = enemyAnalysis;
  const enemyCurves = precomputeEnemyCurves(obs, topo, infos, bulletField, 120);

  const box = 318;
  const localWalls = map.walls.filter(
    w => w.x1 <= self.x + box && w.x2 >= self.x - box && w.y1 <= self.y + box && w.y2 >= self.y - box
  );

  // 4. Discover best offensive attack ray.
  const bestAttack = findOffensiveRays(obs, topo, enemyAnalysis, enemyCurves, localWalls, memory);

  // 5. Build macro tactical & Control-Point movement plan.
  const macro = buildMacroPlan(obs, topo, enemyAnalysis, bulletField, bestAttack, memory);

  if (memory.lastX !== undefined) {
    const moved = Math.hypot(self.x - memory.lastX, self.y - memory.lastY);
    if (Math.abs(memory.lastMove ?? 0) > 0.35 && moved < 0.8) {
      memory.stuckCount = (memory.stuckCount ?? 0) + 1;
    } else {
      memory.stuckCount = 0;
    }
  }
  memory.lastX = self.x;
  memory.lastY = self.y;

  // 6. Generate candidate 4-tick actions.
  const candidates = [];
  const addCand = (move, turn, tag = '') => {
    candidates.push({ move: clamp(move, -1, 1), turn: clamp(turn, -1, 1), tag });
  };

  addCand(0, 0, 'hold');
  for (const tr of [-1, -0.65, -0.3, 0, 0.3, 0.65, 1]) {
    addCand(1, tr, 'grid');
    addCand(-1, tr, 'grid');
  }
  addCand(0.45, -1, 'pivot');
  addCand(0.45, 1, 'pivot');
  addCand(-0.45, -1, 'pivot');
  addCand(-0.45, 1, 'pivot');

  if (macro.desiredSpeed > 0.05) {
    const fwdDiff = shortestAngle(macro.moveAngle - self.angle);
    const revDiff = shortestAngle(macro.moveAngle + Math.PI - self.angle);
    addCand(
      clamp(1.12 - Math.abs(fwdDiff) * 0.75, 0.15, 1) * macro.desiredSpeed,
      clamp(fwdDiff * 4.3, -1, 1),
      'navFwd'
    );
    addCand(
      -clamp(1.12 - Math.abs(revDiff) * 0.75, 0.15, 1) * macro.desiredSpeed,
      clamp(revDiff * 4.3, -1, 1),
      'navRev'
    );
  }

  let wantAimAngle = null;
  if (bestAttack && myFreeSlots >= myShotsPerFire) {
    wantAimAngle = bestAttack.angle;
  } else if (primary.hasLOS) {
    wantAimAngle = Math.atan2(primary.tank.y - self.y, primary.tank.x - self.x);
  } else if (macro.mode === 'NAVIGATE' && macro.path && macro.path.length >= 2) {
    const nextCell = macro.path[1];
    if (topo.cellVis[nextCell][primary.cell]) {
      const nc = topo.centers[nextCell];
      wantAimAngle = Math.atan2(primary.tank.y - nc.y, primary.tank.x - nc.x);
    }
  }

  if (wantAimAngle !== null) {
    const targetH = angleToHeading(wantAimAngle);
    const diffH = headingDiff(targetH, self.heading);
    const fireTickOffset = clamp(Math.max(1, self.cooldown), 1, 4);
    const perTickDelta = Math.round(diffH / fireTickOffset);
    const exactTurnVal = exactTurn(topo.turnLookup, perTickDelta);
    const slewTurnVal = exactTurn(topo.turnLookup, diffH);

    for (const mv of [0, -1, -0.55, 0.55, 1]) {
      addCand(mv, exactTurnVal, 'aimExact');
      if (Math.abs(slewTurnVal - exactTurnVal) > 1e-4) addCand(mv, slewTurnVal, 'aimSlew');
    }
  }

  // Dedicated in-ring positioning candidates when holding a Control Point!
  if (macro.activelyCapturing && cp) {
    const toCP = Math.atan2(cp.y - self.y, cp.x - self.x);
    const cpDrive = driveAlongAngle(self.angle, toCP, 0.65);
    addCand(cpDrive.move, cpDrive.turn, 'cpHold');
  }

  const uniqueCands = [];
  const seenPacked = new Set();
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const p = packAction(c);
    if (seenPacked.has(p)) continue;
    seenPacked.add(p);
    uniqueCands.push({ ...c, packed: p });
  }

  // 7. Full-horizon unpruned survival & tactical evaluation across all candidates.
  const hitR = rules.tankRadius + rules.bulletRadius;
  const safeHitRSq = (hitR + 1.15) * (hitR + 1.15);
  const trueHitRSq = (hitR + 0.12) * (hitR + 0.12);
  const dangerRSq = (hitR + 15) * (hitR + 15);

  const H = Math.max(24, Math.min(92, bulletField.maxNearTick + 4));
  const canAttemptFireNow = self.cooldown <= 4 && myFreeSlots >= myShotsPerFire;
  const pathHorizon = canAttemptFireNow ? Math.max(H, 80) : H;

  const navContPacked = packAction(
    macro.desiredSpeed > 0.05
      ? driveAlongAngle(self.angle, macro.moveAngle, macro.desiredSpeed)
      : { move: 0, turn: 0 }
  );
  const stdContinuations =
    bulletField.maxNearTick > 0
      ? [
          navContPacked,
          packAction({ move: 1, turn: 0 }),
          packAction({ move: -1, turn: 0 }),
          packAction({ move: 1, turn: -0.9 }),
          packAction({ move: 1, turn: 0.9 }),
          packAction({ move: -1, turn: -0.9 }),
          packAction({ move: -1, turn: 0.9 }),
          packAction({ move: 0, turn: 0 }),
        ]
      : [navContPacked, packAction({ move: 1, turn: 0 }), packAction({ move: -1, turn: 0 })];

  // Point-blank self-defense & close-quarters execution: NEVER leave barrel turned sideways when an enemy closes in!
  const closeEmergency =
    primary.hasLOS && primary.euclidDist < 88 && (myFreeSlots >= myShotsPerFire || self.cooldown <= 6);
  const shouldLineUpShot =
    closeEmergency ||
    (bestAttack !== null && myFreeSlots >= myShotsPerFire && bestAttack.rawScore >= 16);

  const pinchWeight = 1.1 + Math.min(10, activeBulletCount) * 0.48;
  const cpKeepRSq = cp ? ((rules.controlRadius ?? 24) - 1.2) ** 2 : 0;
  const cpRetentionValue =
    macro.activelyCapturing && cp
      ? 280 + Math.min(290, cp.heldTicks) * (cp.level === 2 ? 3.2 : 2.1)
      : 0;

  const scored = [];

  for (let ci = 0; ci < uniqueCands.length; ci++) {
    const cand = uniqueCands[ci];

    const st4 = {
      x: self.x,
      y: self.y,
      heading: self.heading,
      speed: self.speed,
      cooldown: self.cooldown,
    };
    const path4 = [{ x: self.x, y: self.y }, null, null, null, null];
    let p1HitTick = Infinity;
    let p1PadHitTick = Infinity;
    let p1Penalty = 0;
    let p1VirtualPen = 0;

    for (let t = 1; t <= 4; t++) {
      const px0 = st4.x;
      const py0 = st4.y;
      stepTank(st4, cand.packed, topo, rules);
      path4[t] = { x: st4.x, y: st4.y };

      if (t <= bulletField.maxNearTick) {
        const list = bulletField.nearFrames[t];
        for (let i = 0; i < list.length; i++) {
          const b = list[i];
          const dSq = segmentThreatDistSq(b, px0, py0, st4.x, st4.y);
          if (dSq <= safeHitRSq) {
            if (p1PadHitTick === Infinity) p1PadHitTick = t;
            if (dSq <= trueHitRSq && p1HitTick === Infinity) p1HitTick = t;
          }
          if (dSq < dangerRSq) {
            const gap = Math.max(0, hitR + 15 - Math.sqrt(dSq));
            p1Penalty += gap * gap * 14;
          }
        }
      }

      for (let vi = 0; vi < virtualRays.length; vi++) {
        const vr = virtualRays[vi];
        if (t < vr.fireTick) continue;
        const dt = (t - vr.fireTick + 1) / rules.hz;
        const bx = vr.ox + vr.vx * dt;
        const by = vr.oy + vr.vy * dt;
        const dSq = (bx - st4.x) * (bx - st4.x) + (by - st4.y) * (by - st4.y);
        const vrR = hitR + 6;
        if (dSq < vrR * vrR) {
          const pen = vrR - Math.sqrt(dSq);
          p1VirtualPen += pen * pen * 2.2 * vr.weight;
        }
      }
    }

    let bestContScore = -Infinity;
    let bestContPacked = stdContinuations[0];
    let bestHitTick = p1HitTick;

    for (let ki = 0; ki < stdContinuations.length; ki++) {
      const cPacked = stdContinuations[ki];
      const st = {
        x: st4.x,
        y: st4.y,
        heading: st4.heading,
        speed: st4.speed,
        cooldown: st4.cooldown,
      };
      let hitTick = p1HitTick;
      let padHitTick = p1PadHitTick;
      let bPen = p1Penalty;
      let vPen = p1VirtualPen;
      let pos20x = st.x;
      let pos20y = st.y;
      let steerPacked = cPacked;

      for (let t = 5; t <= H; t++) {
        const px0 = st.x;
        const py0 = st.y;
        if (t === 28 && macro.desiredSpeed > 0.05) {
          const curAng = radiansFromH(st.heading);
          steerPacked = packAction(
            driveAlongAngle(
              curAng,
              Math.atan2(macro.waypoint.y - st.y, macro.waypoint.x - st.x),
              macro.desiredSpeed
            )
          );
        }
        stepTank(st, steerPacked, topo, rules);
        if (t === 20) {
          pos20x = st.x;
          pos20y = st.y;
        }

        if (t <= bulletField.maxNearTick) {
          const list = bulletField.nearFrames[t];
          for (let i = 0; i < list.length; i++) {
            const b = list[i];
            const dSq = segmentThreatDistSq(b, px0, py0, st.x, st.y);
            if (dSq <= safeHitRSq) {
              if (padHitTick === Infinity) padHitTick = t;
              if (dSq <= trueHitRSq && hitTick === Infinity) hitTick = t;
            }
            if (dSq < dangerRSq) {
              const gap = Math.max(0, hitR + 15 - Math.sqrt(dSq));
              const w = t <= 32 ? 9.5 : t <= 64 ? 5.5 : 2.8;
              bPen += gap * gap * w;
            }
          }
        }

        if (t <= 22 && virtualRays.length) {
          for (let vi = 0; vi < virtualRays.length; vi++) {
            const vr = virtualRays[vi];
            if (t < vr.fireTick) continue;
            const dt = (t - vr.fireTick + 1) / rules.hz;
            const bx = vr.ox + vr.vx * dt;
            const by = vr.oy + vr.vy * dt;
            const dSq = (bx - st.x) * (bx - st.x) + (by - st.y) * (by - st.y);
            const vrR = hitR + 5.5;
            if (dSq < vrR * vrR) {
              const pen = vrR - Math.sqrt(dSq);
              vPen += pen * pen * 1.6 * vr.weight;
            }
          }
        }
      }

      const endCell = cellAt(map, pos20x, pos20y);
      const wg20 = evaluateWallGeometry(topo.wallBins[endCell], pos20x, pos20y, rules.tankRadius);
      const distToWp0 = Math.hypot(macro.waypoint.x - self.x, macro.waypoint.y - self.y);
      const distToWp1 = Math.hypot(macro.waypoint.x - pos20x, macro.waypoint.y - pos20y);
      const progress = (distToWp0 - distToWp1) * (macro.desiredSpeed > 0.05 ? 5.4 : 0.8);
      const crossfirePen =
        infos.length >= 2
          ? Math.max(0, macro.enemiesSeeingCell[endCell] - 1) * 155 + macro.sandwichRisk[endCell] * 42
          : 0;
      const deadEndPen =
        bulletField.hasBullets && endCell !== primary.cell && endCell !== cp?.cell
          ? topo.treeDepth[endCell] * 36
          : 0;
      const cornerPen20 = wg20.pinch * pinchWeight;

      let cpBonus20 = 0;
      if (cpRetentionValue > 0 && cp) {
        const dCp20Sq = (pos20x - cp.x) * (pos20x - cp.x) + (pos20y - cp.y) * (pos20y - cp.y);
        if (dCp20Sq <= cpKeepRSq) cpBonus20 = cpRetentionValue * 0.45;
      }

      let ramPen = 0;
      const ramLim = rules.tankRadius * 2.45;
      for (let ei = 0; ei < infos.length; ei++) {
        const ed = Math.hypot(pos20x - infos[ei].tank.x, pos20y - infos[ei].tank.y);
        if (ed < ramLim) {
          ramPen += (ramLim - ed) * (infos[ei].jammedTicks >= 24 ? 3 : 12);
        }
      }

      const contScore =
        (hitTick === Infinity ? 2e7 : hitTick * 35000) +
        (padHitTick === Infinity ? 4e6 : padHitTick * 6000) -
        bPen -
        Math.min(220, vPen) +
        progress +
        cpBonus20 -
        crossfirePen -
        deadEndPen -
        cornerPen20 -
        ramPen;

      if (contScore > bestContScore) {
        bestContScore = contScore;
        bestContPacked = cPacked;
        bestHitTick = hitTick;
      }
    }

    const c4 = cellAt(map, st4.x, st4.y);
    const wg4 = evaluateWallGeometry(topo.wallBins[c4], st4.x, st4.y, rules.tankRadius);
    const wallComfort = Math.min(4.5, wg4.minGap) * 14 - wg4.pinch * pinchWeight * 0.6;
    const angle4 = radiansFromH(st4.heading);

    // Control-point 4-tick retention bonus: never step out of the ring mid-capture unless dodging a real bullet!
    let cpBonus4 = 0;
    if (cpRetentionValue > 0 && cp) {
      const dCp4Sq = (st4.x - cp.x) * (st4.x - cp.x) + (st4.y - cp.y) * (st4.y - cp.y);
      if (dCp4Sq <= cpKeepRSq) cpBonus4 = cpRetentionValue * 0.55;
    }

    // High-priority close-quarters aiming so we ALWAYS turn to shoot a charger rather than oscillating!
    let aimScore = 0;
    const targetAim =
      bestAttack?.angle ??
      (primary.hasLOS ? Math.atan2(primary.tank.y - st4.y, primary.tank.x - st4.x) : wantAimAngle);

    if (shouldLineUpShot && targetAim !== null) {
      const err = Math.abs(shortestAngle(targetAim - angle4));
      const closeBoost = closeEmergency ? 240 + Math.max(0, 88 - primary.euclidDist) * 7.5 : 0;
      const aimWeight = (self.cooldown <= 6 ? 215 : 105) + closeBoost;
      aimScore += (Math.PI - err) * aimWeight;
    } else if (primary.hasLOS && self.cooldown >= 5 && primary.euclidDist > 80) {
      const toEnemy = Math.atan2(primary.tank.y - st4.y, primary.tank.x - st4.x);
      const offAxis = Math.abs(shortestAngle(angle4 - toEnemy));
      const obliqueErr = Math.min(Math.abs(offAxis - 0.72), Math.abs(offAxis - (Math.PI - 0.72)));
      aimScore += (1.2 - obliqueErr) * 65;
    } else if (wantAimAngle !== null) {
      const err = Math.abs(shortestAngle(wantAimAngle - angle4));
      aimScore += (Math.PI - err) * 52;
    }

    // Strong anti-oscillation momentum bonus (prevents +80 / -80 stutter!).
    let smoothBonus = 0;
    if (memory.lastMove !== undefined) {
      smoothBonus -= Math.abs(cand.move - memory.lastMove) * 20;
      if (cand.move * memory.lastMove < -0.1) smoothBonus -= 36;
    }
    if ((memory.stuckCount ?? 0) >= 3) {
      const center = topo.centers[myCell];
      const d0 = Math.hypot(center.x - self.x, center.y - self.y);
      const d1 = Math.hypot(center.x - st4.x, center.y - st4.y);
      smoothBonus += (d0 - d1) * 48;
    }

    const baseScore = bestContScore + wallComfort + cpBonus4 + aimScore + smoothBonus;
    scored.push({
      cand,
      st4,
      path4,
      bestContPacked,
      pathHorizon,
      baseScore,
      hitTick: bestHitTick,
      canFire: false,
      totalScore: baseScore,
    });
  }

  scored.sort((a, b) => b.baseScore - a.baseScore);

  function buildSelfPath(item) {
    const rec = new Array(item.pathHorizon + 1);
    for (let t = 0; t <= 4; t++) rec[t] = item.path4[t];
    const st = {
      x: item.st4.x,
      y: item.st4.y,
      heading: item.st4.heading,
      speed: item.st4.speed,
      cooldown: item.st4.cooldown,
    };
    let steerPacked = item.bestContPacked;
    for (let t = 5; t <= item.pathHorizon; t++) {
      if (t === 28 && macro.desiredSpeed > 0.05) {
        const curAng = radiansFromH(st.heading);
        steerPacked = packAction(
          driveAlongAngle(
            curAng,
            Math.atan2(macro.waypoint.y - st.y, macro.waypoint.x - st.x),
            macro.desiredSpeed
          )
        );
      }
      stepTank(st, steerPacked, topo, rules);
      rec[t] = { x: st.x, y: st.y };
    }
    return rec;
  }

  // 8. Fast ray prefilter (checking all 3 barrels at Lv3!) + bit-exact forkGame shot verification!
  if (canAttemptFireNow) {
    const fireOffset = clamp(Math.max(1, self.cooldown), 1, 4);
    const maxBPre = myFreeSlots >= 4 ? 2 : 1;
    const spread = rules.volleySpread ?? (7 * Math.PI) / 180;
    let exactChecks = 0;

    for (let i = 0; i < scored.length; i++) {
      const item = scored[i];
      if (item.hitTick < 40 && scored[0].hitTick > item.hitTick + 6) continue;
      if (scored[0].baseScore - item.baseScore > 3600) continue;

      const steering = (((item.cand.packed >> 8) & 255) - 127) / 127;
      const fireH = (self.heading + fireOffset * Math.round(steering * topo.turnStep)) & 4095;
      const fireAng = radiansFromH(fireH);
      const firePos = item.path4[fireOffset];

      let rayHits = quickRayIntersectsEnemy(
        fireAng,
        firePos,
        localWalls,
        infos,
        enemyCurves,
        rules,
        maxBPre
      );
      if (!rayHits && myShotsPerFire === 3) {
        rayHits =
          quickRayIntersectsEnemy(
            fireAng - spread,
            firePos,
            localWalls,
            infos,
            enemyCurves,
            rules,
            maxBPre
          ) ||
          quickRayIntersectsEnemy(
            fireAng + spread,
            firePos,
            localWalls,
            infos,
            enemyCurves,
            rules,
            maxBPre
          );
      }
      if (!rayHits) continue;

      const selfPath = buildSelfPath(item);
      const fireCheck = verifyShotExact(
        obs,
        topo,
        item.cand,
        selfPath,
        enemyAnalysis,
        enemyCurves,
        bulletField
      );
      exactChecks++;
      if (fireCheck.canFire) {
        item.canFire = true;
        item.totalScore = item.baseScore + fireCheck.shotBonus;
      }
      if (exactChecks >= 5) break;
    }
    scored.sort((a, b) => b.totalScore - a.totalScore);
  }

  // 9. Final multi-tank forkGame short-horizon safety verification using actual planned continuation!
  let chosen = scored[0];
  for (let i = 0; i < Math.min(3, scored.length); i++) {
    const item = scored[i];
    const sim = forkGame(obs);
    const acts = sim.tanks.map(tk => {
      if (!tk.alive || tk.id === self.id) return IDLE;
      const fwd =
        Math.cos(radiansFromH(tk.heading)) * tk.vx + Math.sin(radiansFromH(tk.heading)) * tk.vy;
      const mv = Math.abs(fwd) > 10 ? Math.sign(fwd) : 0;
      return packAction({ move: mv, turn: 0, fire: false });
    });
    const packedWithFire = packAction({
      move: item.cand.move,
      turn: item.cand.turn,
      fire: item.canFire,
    });
    const packedNoFire = packAction({
      move: item.cand.move,
      turn: item.cand.turn,
      fire: false,
    });

    let survivedWithFire = true;
    for (let t = 1; t <= 20 && !sim.outcome; t++) {
      acts[self.id] = t <= 4 ? packedWithFire : item.bestContPacked;
      step(sim, acts);
      if (!sim.tanks[self.id].alive) {
        survivedWithFire = false;
        break;
      }
    }
    if (survivedWithFire) {
      chosen = item;
      break;
    }
    if (item.canFire) {
      const sim2 = forkGame(obs);
      let survivedNoFire = true;
      for (let t = 1; t <= 20 && !sim2.outcome; t++) {
        acts[self.id] = t <= 4 ? packedNoFire : item.bestContPacked;
        step(sim2, acts);
        if (!sim2.tanks[self.id].alive) {
          survivedNoFire = false;
          break;
        }
      }
      if (survivedNoFire) {
        item.canFire = false;
        chosen = item;
        break;
      }
    }
  }

  memory.lastMove = chosen.cand.move;
  return {
    move: chosen.cand.move,
    turn: chosen.cand.turn,
    fire: chosen.canFire,
  };
}
