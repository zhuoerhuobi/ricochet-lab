export default function decide({ self, enemy, zones }) {
  if (!enemy) return {};
  const zone = zones[0];
  const target = zone && self.level <= zone.level ? zone : enemy;
  function bearing(point) {
    const angle = Math.atan2(point.y - self.y, point.x - self.x) - self.angle;
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  }
  const turn = bearing(target);
  return { turn: turn * 2, move: Math.abs(turn) < 0.8 ? 0.7 : 0.2, fire: Math.abs(bearing(enemy)) < 0.12 };
}
