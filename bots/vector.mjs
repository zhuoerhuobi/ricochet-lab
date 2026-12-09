import { canSee, clamp, evade, face, incoming, pursue } from './navigation.mjs';
import { wallHit } from '../engine/geometry.mjs';

export const name = 'Vector';

// Look for a single-wall bank when a corridor hides the opponent.
function bankPoint({ self, enemy, map, rules }) {
  let best = 300, point = null;
  for (const wall of map.walls) {
    const horizontal = wall.horizontal;
    const a = horizontal ? self.y : self.x, b = horizontal ? enemy.y : enemy.x;
    const lo = horizontal ? wall.y1 : wall.x1, hi = horizontal ? wall.y2 : wall.x2;
    const plane = a < lo ? lo - rules.bulletRadius : hi + rules.bulletRadius;
    if ((a - plane) * (b - plane) <= 0) continue;
    const mirror = horizontal ? { x: enemy.x, y: 2 * plane - b } : { x: 2 * plane - b, y: enemy.y };
    const dx = mirror.x - self.x, dy = mirror.y - self.y;
    const t = (plane - a) / (horizontal ? dy : dx);
    if (!(t > 0.04 && t < 0.96)) continue;
    const x = self.x + t * dx, y = self.y + t * dy;
    if (horizontal ? x < wall.x1 + 4 || x > wall.x2 - 4 : y < wall.y1 + 4 || y > wall.y2 - 4) continue;
    const distance = Math.hypot(dx, dy);
    if (distance >= best) continue;
    const first = wallHit(map.walls, self.x, self.y, dx, dy, rules.bulletRadius);
    if (!first || Math.abs(first.t - t) > 0.0001) continue;
    const exit = { x: x + first.nx * 0.05, y: y + first.ny * 0.05 };
    if (!canSee(map, exit, enemy, rules.bulletRadius)) continue;
    best = distance;
    point = { x, y };
  }
  return point;
}

export default function decide(obs, memory) {
  const { self, enemy, map } = obs;
  const threat = incoming(obs);
  if (threat) return evade(obs, threat);
  if (!enemy) return { move: 0, turn: 0, fire: false };
  const distance = Math.hypot(enemy.x - self.x, enemy.y - self.y);
  if (canSee(map, self, enemy)) {
    const aim = face(self, enemy);
    return {
      turn: aim.turn, move: Math.abs(aim.difference) > 0.7 ? 0 : clamp((distance - 110) / 85, -0.62, 0.85),
      fire: Math.abs(aim.difference) < Math.atan2(9, distance) + 0.022,
    };
  }
  if (obs.tick % 12 === 0 || memory.bank === undefined) {
    memory.bank = distance < 260 ? bankPoint(obs) : null;
  }
  if (memory.bank) {
    const aim = face(self, memory.bank);
    return { turn: aim.turn, move: 0, fire: Math.abs(aim.difference) < 0.027 };
  }
  return pursue(obs, memory);
}
