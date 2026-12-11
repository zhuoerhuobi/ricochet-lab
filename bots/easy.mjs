import { canSee, clamp, face, pursue } from '@ricochet/engine/sdk';

export default function decide(obs, memory) {
  const { enemy, self, tick } = obs;
  if (!enemy) return {};
  if (tick < memory.nextLook) return { ...memory.drive, fire: false };
  memory.nextLook = tick + 24;
  const visible = canSee(obs.map, self, enemy, obs.rules.bulletRadius);
  const aim = face(self, enemy);
  const distance = Math.hypot(enemy.x - self.x, enemy.y - self.y);
  const drive = visible ? { turn: aim.difference / 1.2, move: distance > 95 ? 0.45 : 0 } : pursue(obs, memory);
  memory.drive = { move: clamp(drive.move, -0.45, 0.45), turn: clamp(visible ? drive.turn : drive.turn * 0.35, -0.55, 0.55) };
  // Give the player a full sighting interval before the first shot.
  const fire = visible && memory.seen === enemy.id && distance < 155 &&
    Math.abs(aim.difference) < 0.13 && tick >= (memory.nextShot ?? 0);
  memory.seen = visible ? enemy.id : null;
  if (fire) memory.nextShot = tick + 96;
  return { ...memory.drive, fire };
}
