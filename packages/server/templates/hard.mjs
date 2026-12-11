export default function decide({ self, enemy, rules, bullets }) {
  if (!enemy) return {};
  const dx = enemy.x - self.x, dy = enemy.y - self.y;
  const flight = Math.hypot(dx, dy) / rules.bulletSpeed;
  const angle = Math.atan2(dy + enemy.vy * flight, dx + enemy.vx * flight) - self.angle;
  const turn = Math.atan2(Math.sin(angle), Math.cos(angle));
  const danger = bullets.some(b => b.owner !== self.id && Math.hypot(self.x - b.x, self.y - b.y) < 65);
  return { turn: danger ? 1 : turn * 2.5, move: danger ? -1 : 0.65, fire: Math.abs(turn) < 0.16 };
}
