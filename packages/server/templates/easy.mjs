// Start here: one decision returns steering, throttle and a fire button.
export default function decide(view) {
  if (!view.enemy) return {};
  const dx = view.enemy.x - view.self.x, dy = view.enemy.y - view.self.y;
  const angle = Math.atan2(dy, dx) - view.self.angle;
  const turn = Math.atan2(Math.sin(angle), Math.cos(angle));
  return { turn, move: 0.35, fire: Math.abs(turn) < 0.15 };
}
