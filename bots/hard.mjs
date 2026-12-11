import { canSee, clamp, evade, face, incoming, primaryControlZone, pursue } from '@ricochet/engine/sdk';

export default function decide(obs, memory) {
  const { self, enemy, tick, rules } = obs;
  const controlPoint = primaryControlZone(obs);
  if (tick < memory.nextLook) return { ...memory.drive, fire: false };
  memory.nextLook = tick + 8;
  const danger = incoming(obs);
  let drive, fire = false;
  if (danger) drive = evade(obs, danger);
  else if (!enemy) drive = { move: 0, turn: 0 };
  else if (canSee(obs.map, self, enemy, rules.bulletRadius)) {
    const gap = Math.hypot(enemy.x - self.x, enemy.y - self.y);
    const lead = clamp((gap - rules.muzzleDistance) / rules.bulletSpeed, 0, 0.25);
    const ahead = { x: enemy.x + enemy.vx * lead, y: enemy.y + enemy.vy * lead };
    const aim = face(self, canSee(obs.map, self, ahead, rules.bulletRadius) ? ahead : enemy);
    drive = { turn: aim.turn, move: clamp((gap - 58) / 45, -0.7, 1) * Math.cos(aim.difference) };
    fire = gap < 230 && Math.abs(aim.difference) < 0.09 && tick >= (memory.nextShot ?? 0);
  } else if (controlPoint && self.level <= controlPoint.level) {
    drive = Math.hypot(self.x - controlPoint.x, self.y - controlPoint.y) <= controlPoint.radius
      ? { move: 0, turn: 0 } : pursue({ ...obs, enemy: controlPoint }, memory);
  } else drive = pursue(obs, memory);
  memory.drive = { move: drive.move, turn: drive.turn };
  if (fire) memory.nextShot = tick + 32;
  return { ...memory.drive, fire };
}
