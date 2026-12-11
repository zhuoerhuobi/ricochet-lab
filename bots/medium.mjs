import { canSee, clamp, face, pursue } from '@ricochet/engine/sdk';

export default function decide(obs, memory) {
  const { self, enemy, tick } = obs;
  if (!enemy) return {};
  if (tick < memory.nextLook) return { ...memory.drive, fire: false };
  memory.nextLook = tick + 12;
  const visible = canSee(obs.map, self, enemy, obs.rules.bulletRadius);
  let drive, fire = false;
  if (visible) {
    const gap = Math.hypot(enemy.x - self.x, enemy.y - self.y);
    const aim = face(self, enemy);
    drive = { turn: clamp(aim.difference / 0.6, -1, 1), move: clamp((gap - 80) / 50, -0.5, 0.75) * Math.cos(aim.difference) };
    fire = memory.seen === enemy.id && gap < 205 && Math.abs(aim.difference) < 0.1 && tick >= (memory.nextShot ?? 0);
  } else drive = pursue(obs, memory);
  memory.seen = visible ? enemy.id : null;
  memory.drive = { move: clamp(drive.move, -0.75, 0.75), turn: visible ? drive.turn : drive.turn * 0.7 };
  if (fire) memory.nextShot = tick + 54;
  return { ...memory.drive, fire };
}
