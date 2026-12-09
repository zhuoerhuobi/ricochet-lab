import { cellAt, centerOf } from '../engine/maze.mjs';
import { shortestAngle, wallHit } from '../engine/geometry.mjs';

export const clamp = (v, low, high) => Math.max(low, Math.min(high, v));

export function canSee(map, from, to, radius = 3) {
  return !wallHit(map.walls, from.x, from.y, to.x - from.x, to.y - from.y, radius);
}

export function face(self, target) {
  const difference = shortestAngle(Math.atan2(target.y - self.y, target.x - self.x) - self.angle);
  return { turn: clamp(difference * 4.1, -1, 1), difference };
}

export function pursue({ map, self, enemy, rules }, memory) {
  const here = cellAt(map, self.x, self.y), goal = cellAt(map, enemy.x, enemy.y);
  if (memory.goal !== goal) {
    const distance = Array(map.links.length).fill(-1), queue = [goal];
    distance[goal] = 0;
    for (let i = 0; i < queue.length; i++) {
      for (const next of map.links[queue[i]]) {
        if (distance[next] >= 0) continue;
        distance[next] = distance[queue[i]] + 1;
        queue.push(next);
      }
    }
    memory.goal = goal; memory.distance = distance;
  }
  const next = map.links[here].reduce((best, n) => memory.distance[n] < memory.distance[best] ? n : best, here);
  let target = next === here ? enemy : centerOf(map, next);
  // Re-center before a blind right-angle turn to keep the chassis clear of corners.
  if (!canSee(map, self, target, (rules?.tankRadius ?? 12) + 0.1)) target = centerOf(map, here);
  const { turn, difference } = face(self, target);
  return { turn, move: clamp(1.1 - Math.abs(difference) * 0.85, 0.05, 1), fire: false };
}

export function incoming({ self, bullets }) {
  let soonest = 0.48, threat = null;
  for (const b of bullets) {
    if (b.owner === self.id && !b.armed) continue;
    const dx = self.x - b.x, dy = self.y - b.y;
    const t = (dx * b.vx + dy * b.vy) / (b.vx * b.vx + b.vy * b.vy);
    if (t <= 0 || t >= soonest || Math.hypot(dx - b.vx * t, dy - b.vy * t) > 19) continue;
    soonest = t;
    threat = b;
  }
  return threat;
}

export function evade({ map, self, rules }, bullet) {
  const side = Math.sign((self.x - bullet.x) * -bullet.vy + (self.y - bullet.y) * bullet.vx) || 1;
  const length = Math.hypot(bullet.vx, bullet.vy);
  let target = { x: self.x - side * bullet.vy / length * 38, y: self.y + side * bullet.vx / length * 38 };
  if (!canSee(map, self, target, rules?.tankRadius ?? 12)) target = { x: 2 * self.x - target.x, y: 2 * self.y - target.y };
  const aim = face(self, target);
  if (Math.abs(aim.difference) > Math.PI / 2) {
    return { turn: clamp(shortestAngle(aim.difference + Math.PI) * 4, -1, 1), move: -1, fire: false };
  }
  return { turn: aim.turn, move: 1, fire: false };
}
