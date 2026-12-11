import { centerOf, CONTROL_DEFAULTS, radians, randomFrom, type ArenaMap } from '@ricochet/engine';
import type { GameEvent, LiveFrameDto, PhysicsRules } from '@ricochet/shared';
import {
  HIT_EFFECT_TICKS,
  TANK_COLORS as COLORS,
  TANK_PALETTES as palettes,
  WRECK_PALETTE as wreck,
} from './palette';
export const PAD = 22,
  TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
export type Chassis = Pick<
  LiveFrameDto['tanks'][number],
  'id' | 'level' | 'x' | 'y' | 'alive' | 'heading' | 'distance' | 'cooldown'
>;
type Hit = Extract<GameEvent, { type: 'hit' }>;
export type ImpactArt = {
  flare: HTMLCanvasElement;
  smoke: HTMLCanvasElement;
  impacts: WeakMap<Hit, ReturnType<typeof prepareImpact>>;
};
export function line(
  ctx: Ctx,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string | CanvasGradient,
  width = 1,
) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

export function polygon(ctx: Ctx, points: number[], color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(points[0]!, points[1]!);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i]!, points[i + 1]!);
  ctx.closePath();
  ctx.fill();
}

export function circle(ctx: Ctx, x: number, y: number, radius: number, color: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.fill();
}

export function buildFloor(ctx: Ctx, map: ArenaMap, rotated: boolean) {
  const { width: w, height: h, cell } = map;
  const rng = randomFrom(map.seed ^ 0x522cef);
  ctx.fillStyle = '#15201d';
  ctx.fillRect(-PAD, -PAD, w + 2 * PAD, h + 2 * PAD);
  ctx.fillStyle = '#23332f';
  ctx.fillRect(0, 0, w, h);
  for (let r = 0; r < map.rows; r++) {
    for (let c = 0; c < map.cols; c++) {
      const x = c * cell,
        y = r * cell;
      ctx.fillStyle = 'rgba(185,210,178,' + (0.013 + rng() * 0.035) + ')';
      ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
      for (let n = 0; n < 12; n++) {
        ctx.fillStyle = rng() > 0.48 ? '#42514a' : '#273830';
        ctx.fillRect(x + rng() * cell, y + rng() * cell, 0.8 + rng(), 0.7);
      }
      if ((r + c) % 3 === 0) {
        line(ctx, x + cell / 2 - 3, y + cell / 2, x + cell / 2 + 3, y + cell / 2, '#495c51', 0.8);
        line(ctx, x + cell / 2, y + cell / 2 - 3, x + cell / 2, y + cell / 2 + 3, '#495c51', 0.8);
      }
    }
  }
  for (let x = cell / 2; x < w; x += cell) line(ctx, x, 0, x, h, '#95ac9810', 0.6);
  for (let y = cell / 2; y < h; y += cell) line(ctx, 0, y, w, y, '#95ac9810', 0.6);
  const light = ctx.createRadialGradient(w * 0.35, h * 0.2, 10, w * 0.4, h * 0.4, w * 0.7);
  light.addColorStop(0, '#bbd8a909');
  light.addColorStop(0.6, '#16231e05');
  light.addColorStop(1, '#0e1b194d');
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, w, h);
  for (const id of map.spawns) {
    const p = centerOf(map, id);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(Math.PI / 4);
    ctx.strokeStyle = '#bcd2b62b';
    ctx.lineWidth = 1;
    ctx.setLineDash([7, 5]);
    ctx.strokeRect(-19, -19, 38, 38);
    ctx.restore();
  }
  // Two passes keep shadows underneath every wall at T-junctions.
  for (const wall of map.walls) {
    ctx.fillStyle = '#0c17166b';
    ctx.fillRect(wall.x1 + 2.5, wall.y1 + 4, wall.x2 - wall.x1 + 1.5, wall.y2 - wall.y1 + 1.5);
  }
  for (const wall of map.walls) {
    const { x1, y1, x2, y2, horizontal } = wall;
    ctx.fillStyle = '#21322d';
    ctx.fillRect(x1, y1 + 1, x2 - x1, y2 - y1 + 1.6);
    ctx.fillStyle = '#62756a';
    ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
    ctx.fillStyle = '#809283';
    ctx.fillRect(x1, y1, x2 - x1, 1.1);
    ctx.fillStyle = '#77897b';
    ctx.fillRect(x1, y1, 1, y2 - y1);
    ctx.fillStyle = '#53685d';
    ctx.fillRect(x1 + 1, y2 - 1.5, x2 - x1 - 1, 1.5);
    const start = horizontal ? x1 : y1,
      end = horizontal ? x2 : y2;
    for (let s = start + cell / 2; s < end - 3; s += cell / 2) {
      if (horizontal) {
        line(ctx, s, y1 + 1, s, y2 - 1, '#3e554b', 1);
        line(ctx, s + 1.2, y1 + 1, s + 1.2, y2 - 1, '#8b9986', 0.7);
      } else {
        line(ctx, x1 + 1, s, x2 - 1, s, '#3e554b', 1);
        line(ctx, x1 + 1, s + 1.2, x2 - 1, s + 1.2, '#8b9986', 0.7);
      }
    }
  }
  ctx.font = '7px monospace';
  ctx.fillStyle = '#879d8e';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  function gridLabel(text: string, x: number, y: number) {
    ctx.save();
    ctx.translate(x, y);
    if (rotated) ctx.rotate(-Math.PI / 2);
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }
  for (let c = 0; c < map.cols; c++) {
    const x = (c + 0.5) * cell;
    gridLabel(String.fromCharCode(65 + c), x, -11);
    line(ctx, x, h + 8, x, h + 11, '#60786a');
  }
  for (let r = 0; r < map.rows; r++) {
    const y = (r + 0.5) * cell;
    gridLabel(String(r + 1), -11, y);
    line(ctx, w + 8, y, w + 11, y, '#60786a');
  }
  for (const [x, y, sx, sy] of [
    [-8, -8, 1, 1],
    [w + 8, -8, -1, 1],
    [-8, h + 8, 1, -1],
    [w + 8, h + 8, -1, -1],
  ] as const) {
    line(ctx, x, y, x + sx * 11, y, '#aaa990', 1.4);
    line(ctx, x, y, x, y + sy * 11, '#aaa990', 1.4);
  }
}

function upgradedTurret(ctx: Ctx, tank: Chassis, p: typeof wreck, recoil: number, spread: number) {
  const triple = tank.level === 3;
  // Box magazines sit over the rear tracks. The heavy turret has three distinct bores.
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(1, side);
    polygon(ctx, [-14, 5, -10, 4, 5, 5, 10, 8, 6, 11, -11, 11, -14, 9], '#192821');
    polygon(ctx, [-12, 6, -8, 5, 5, 6, 8, 8, 5, 9.8, -11, 9.8], p.shade);
    line(ctx, -10, 6, 4, 6, p.rim, 1.2);
    for (const x of [-10, -7, -4]) line(ctx, x, 7, x + 0.6, 9, '#e5be76', 1.35);
    if (triple) {
      polygon(ctx, [2, 6, 10, 6, 12, 8, 6, 10], p.paint);
      line(ctx, 3, 7.2, 8, 7.2, '#ffe3a1', 1.25);
      ctx.rotate(spread);
      ctx.fillStyle = '#1b2824';
      ctx.fillRect(2, 1.4, 17 - recoil, 3.4);
      ctx.fillStyle = p.rim;
      ctx.fillRect(5, 1.9, 11 - recoil, 1.1);
      ctx.fillStyle = '#aa9672';
      ctx.fillRect(16 - recoil, 1.5, 3.4, 3);
    }
    ctx.restore();
  }
  polygon(ctx, [-8, -4, -3, -7.5, 5, -6.4, 10, -3, 10, 3, 5, 6.4, -3, 7.5, -8, 4], '#16221f');
  polygon(ctx, [-6, -3, -2, -6, 5, -5, 8, -2.5, 8, 2.5, 5, 5, -2, 6, -6, 3], p.paint);
  polygon(ctx, [-5, -3, -2, -5, 4, -4.5, 6, -2.5, -1, -2.2], p.light);
  ctx.fillStyle = '#1f302b';
  ctx.fillRect(4, -2.5, 17 - recoil, 5);
  ctx.fillStyle = p.rim;
  ctx.fillRect(6, -1.7, 13 - recoil, 1.6);
  ctx.fillStyle = triple ? '#e1c694' : p.light;
  ctx.fillRect(17.5 - recoil, -2.6, 4.2, 5.2);
  ctx.fillStyle = '#24332f';
  ctx.fillRect(20.4 - recoil, -1.5, 1.4, 3);
  line(ctx, -3.6, -0.6, 0.5, -0.6, triple ? '#ffe5a2' : '#c8fae7', 2);
}

export function tankArt(
  ctx: Ctx,
  tank: Chassis,
  rules: Pick<PhysicsRules, 'tankRadius' | 'cooldownTicks'>,
  spread = CONTROL_DEFAULTS.volleySpread,
) {
  const { x, y } = tank;
  const color = COLORS[tank.id]!,
    p = tank.alive ? palettes[tank.id]! : wreck;
  ctx.save();
  ctx.translate(x, y);
  const size = rules.tankRadius / 12;
  ctx.scale(size, size);
  if (tank.alive) {
    const halo = ctx.createRadialGradient(0, 0, 9, 0, 0, 27);
    halo.addColorStop(0, color + '35');
    halo.addColorStop(1, color + '00');
    ctx.fillStyle = halo;
    ctx.fillRect(-28, -28, 56, 56);
  } else ctx.globalAlpha = 0.57;
  ctx.rotate(radians(tank.heading));
  ctx.fillStyle = '#0b1512a8';
  ctx.fillRect(-11, -8, 24, 20);
  const tread = Math.floor(tank.distance / 2) % 4;
  for (const side of [-1, 1]) {
    const ty = side < 0 ? -10 : 5;
    ctx.fillStyle = '#111c19';
    ctx.fillRect(-12, ty, 23.5, 5.3);
    for (let d = -11 + tread; d < 11; d += 4) {
      ctx.fillStyle = tank.alive ? '#849087' : '#53594c';
      ctx.fillRect(d, ty + 0.6, 1.8, 3.7);
    }
    line(ctx, -10, ty, 10.5, ty, p.shade, 1);
  }
  polygon(ctx, [-11, -7, 5.8, -7, 11, -4.2, 11, 4.2, 5.8, 7, -11, 7], p.paint);
  polygon(ctx, [-10, -6, 5.5, -6, 9, -4.4, -8, -4.4], p.light);
  ctx.fillStyle = '#314038';
  ctx.fillRect(-8.5, -3, 3.2, 6);
  line(ctx, -7.2, -2, -7.2, 2, '#879286', 0.7);
  const recoil = Math.max(0, (tank.cooldown - rules.cooldownTicks + 5) / 5) * 2;
  if (tank.level >= 2) {
    upgradedTurret(ctx, tank, p, recoil, spread);
    ctx.restore();
    return;
  }
  circle(ctx, 0, 0.6, 6.4, '#35443a');
  circle(ctx, 0, -0.5, 5.8, p.rim);
  circle(ctx, 0.6, 0, 4.6, p.paint);
  ctx.fillStyle = '#24372f';
  ctx.fillRect(3, -2.1, 14 - recoil, 4.2);
  ctx.fillStyle = p.light;
  ctx.fillRect(4, -1.8, 11.5 - recoil, 1.7);
  ctx.fillStyle = p.shade;
  ctx.fillRect(14 - recoil, -2.5, 4, 5);
  line(ctx, 15.5 - recoil, -1.7, 17 - recoil, -1.7, p.rim, 1);
  circle(ctx, -1.8, -1.9, 1.2, tank.alive ? '#f6f4cb' : '#333a2e');
  ctx.restore();
}

export function glowStamp(colors: [string, string, string]) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const ctx = canvas.getContext('2d')!;
  const glow = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
  glow.addColorStop(0, colors[0]);
  glow.addColorStop(0.38, colors[1]);
  glow.addColorStop(1, colors[2]);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 96, 96);
  return canvas;
}

export function prepareImpact(event: Hit) {
  const rng = randomFrom(Math.imul(event.tick, 8191) ^ (event.target * 127 + event.owner));
  const sparks = Array.from({ length: 15 }, (_, i) => {
    const forward = i < 11;
    const angle = (forward ? 0 : Math.PI) + (rng() - 0.5) * (forward ? 1.6 : 2.4);
    const reach = 23 + rng() * 39;
    return {
      dx: Math.cos(angle),
      dy: Math.sin(angle),
      reach,
      life: 9 + rng() * 14,
      chip: i % 4 === 0,
      hot: i % 3 === 0,
    };
  });
  return {
    angle: Math.atan2(event.vy, event.vx),
    sparks,
    smoke: Array.from({ length: 4 }, (_, i) => ({ x: 5 + rng() * 14, y: (i - 1.5) * (4 + rng() * 6) })),
  };
}

export function elimination(ctx: Ctx, event: Hit, age: number, art: ImpactArt) {
  const { angle, sparks, smoke } = art.impacts.get(event)!;
  ctx.save();
  ctx.translate(event.x, event.y);
  ctx.rotate(angle);

  // A sharp contact frame, then a bloom, with the wreck anchored under both.
  if (age < 9) {
    const radius = 24 + 12 * (1 - (1 - age / 9) ** 2);
    ctx.globalAlpha = (1 - age / 9) ** 2;
    ctx.drawImage(art.flare, -radius, -radius, radius * 2, radius * 2);
  }
  if (age < 3.5) {
    ctx.globalAlpha = 1 - age / 3.5;
    polygon(ctx, [-18, 0, -3, -2, 2, -9, 6, -3, 24, 0, 6, 3, 2, 8, -3, 2], '#fff8dd');
    line(ctx, -24, 0, -8, 0, '#ffc16a', 2.1);
  }
  if (age > 2) {
    const drift = age / HIT_EFFECT_TICKS;
    const radius = 8 + 13 * drift;
    ctx.globalAlpha = Math.min(1, (age - 2) / 6) * (1 - drift) * 0.86;
    for (const puff of smoke) {
      ctx.drawImage(
        art.smoke,
        puff.x * drift - radius,
        puff.y * (0.3 + drift) - radius,
        radius * 2,
        radius * 2,
      );
    }
  }
  for (const spark of sparks) {
    if (age >= spark.life) continue;
    const t = age / spark.life;
    const reach = 5 + spark.reach * (1 - (1 - t) ** 2);
    const x = spark.dx * reach,
      y = spark.dy * reach;
    const color = spark.hot ? '#fff4cb' : '#ffa655';
    ctx.globalAlpha = (1 - t) ** 1.4;
    if (spark.chip) {
      ctx.fillStyle = '#4e4032';
      ctx.fillRect(x - 2.2, y - 1.7, 4.4, 3.4);
      ctx.fillStyle = color;
      ctx.fillRect(x - 2.2, y - 1.7, 4.4, 1.2);
    } else {
      const tail = Math.min(reach, 5 + 11 * (1 - t));
      line(ctx, x - spark.dx * tail, y - spark.dy * tail, x, y, color, spark.hot ? 1.8 : 1);
    }
  }
  ctx.restore();
}

export function burstChassis(ctx: Ctx, event: Hit, age: number, art: ImpactArt) {
  const time = age / HIT_EFFECT_TICKS;
  const scatter = 1 - (1 - time) ** 3;
  const x = event.tankX,
    y = event.tankY;
  const paint = palettes[event.target]!;
  ctx.save();
  ctx.translate(x, y);
  if (age < 6) {
    const radius = 15 + 2 * age;
    ctx.globalAlpha = 1 - age / 6;
    ctx.drawImage(art.flare, -radius, -radius, radius * 2, radius * 2);
  }
  ctx.globalAlpha = Math.min(1, age / 4) * (1 - time);
  for (const puff of art.impacts.get(event)!.smoke) {
    const radius = 7 + scatter * 12;
    // Puffs spread from the hull and fade independently of the projectile.
    ctx.drawImage(
      art.smoke,
      (puff.x - 12) * scatter - radius,
      puff.y * scatter - radius,
      radius * 2,
      radius * 2,
    );
  }
  ctx.rotate(radians(event.heading));
  ctx.globalAlpha = Math.min(1, (1 - time) * 1.5);
  for (const [dx, dy, width, height, spin, color] of [
    [-17, -20, 12, 4, -1.9, '#18221d'],
    [14, 19, 13, 4, 2.1, '#202923'],
    [18, -9, 10, 6, 1.4, paint.paint],
    [-16, 11, 8, 6, -1.5, paint.shade],
    [22, 6, 10, 3, 2.9, paint.light],
  ] as const) {
    ctx.save();
    ctx.translate(dx * (0.24 + scatter), dy * (0.27 + scatter));
    ctx.rotate(spin * scatter);
    ctx.fillStyle = color;
    ctx.fillRect(-width / 2, -height / 2, width, height);
    ctx.fillStyle = '#a0a08a75';
    ctx.fillRect(-width / 2, -height / 2, width, 1);
    ctx.restore();
  }
  ctx.restore();
}
