import { canSee, clamp, face, pursue } from '@ricochet/engine/sdk';

export const name = 'Gemini Carbon';

// Close the distance and lead a moving target.
export default function decide(observation, memory) {
  const { self, enemy, map, rules } = observation;
  if (!enemy) return { move: 0, turn: 0, fire: false };
  if (!canSee(map, self, enemy)) return pursue(observation, memory);
  const distance = Math.hypot(enemy.x - self.x, enemy.y - self.y);
  const lead = Math.min(0.34, distance / rules.bulletSpeed);
  const predicted = { x: enemy.x + enemy.vx * lead, y: enemy.y + enemy.vy * lead };
  const aim = face(self, canSee(map, self, predicted) ? predicted : enemy);
  return {
    move: Math.abs(aim.difference) > 0.9 ? 0.15 : clamp((distance - 62) / 52, -0.55, 1),
    turn: aim.turn, fire: Math.abs(aim.difference) < Math.atan2(10, distance) + 0.026,
  };
}
