import { centerOf, randomFrom } from '../engine/maze.mjs';
import { HZ, radians } from '../engine/game.mjs';

export const COLORS = ['#ff955e', '#79dac4', '#d5aff7', '#f3d77a', '#81bcfb', '#f894b3'];
export const slotLabel = id => String.fromCharCode(65 + id);
export const HIT_EFFECT_TICKS = 42;
const palettes = [
  { light: '#ffcc96', paint: '#e1824e', shade: '#9f4f2d', rim: '#ffc593' },
  { light: '#beffdc', paint: '#66b9a6', shade: '#376e65', rim: '#a4f3d9' },
  { light: '#f1ddff', paint: '#b28bd6', shade: '#654688', rim: '#e3c6fb' },
  { light: '#fff0b0', paint: '#cdb456', shade: '#7b6b32', rim: '#ffe18c' },
  { light: '#c4e4ff', paint: '#679ed5', shade: '#3b5e89', rim: '#a8d4ff' },
  { light: '#ffd5e5', paint: '#d67398', shade: '#884260', rim: '#ffaac9' },
];
const wreck = { light: '#626457', paint: '#42473b', shade: '#292f29', rim: '#555b4c' };
const PAD = 22, TAU = Math.PI * 2;

function nameWithin(ctx, name, maxWidth) {
  if (ctx.measureText(name).width <= maxWidth) return name;
  const letters = Array.from(name);
  while (letters.length && ctx.measureText(letters.join('') + '…').width > maxWidth) letters.pop();
  return letters.join('') + '…';
}

function drawNameplate(ctx, label, x, y, size, font, color, slot, level, width) {
  const height = size + 4;
  ctx.beginPath(); ctx.roundRect(x, y, width, height, 4);
  ctx.fillStyle = '#10201ded'; ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = color + '85'; ctx.stroke();

  const left = x + 2, top = y + 2;
  const image = label.image;
  if (image?.naturalWidth) {
    const edge = Math.min(image.naturalWidth, image.naturalHeight);
    ctx.save();
    ctx.beginPath(); ctx.roundRect(left, top, size, size, 2);
    ctx.clip();
    ctx.fillStyle = '#fff'; ctx.fillRect(left, top, size, size);
    ctx.drawImage(image, (image.naturalWidth - edge) / 2, (image.naturalHeight - edge) / 2, edge, edge, left, top, size, size);
    ctx.restore();
  } else {
    ctx.fillStyle = color + '35'; ctx.fillRect(left, top, size, size);
    ctx.font = 'bold ' + Math.max(7, size - 4) + 'px monospace';
    ctx.textAlign = 'center'; ctx.fillStyle = color;
    ctx.fillText(slot, left + size / 2, y + height / 2);
  }
  ctx.font = font; ctx.textAlign = 'left'; ctx.fillStyle = '#f1f4ed';
  ctx.fillText(label.text, left + size + 4, y + height / 2);
  if (level > 1) {
    ctx.fillStyle = level === 3 ? '#ffe29a' : '#a9f4e5';
    ctx.textAlign = 'center';
    ctx.fillText(level === 3 ? 'Ⅲ' : 'Ⅱ', x + label.width + size / 2 - 1, y + height / 2);
  }
}

function line(ctx, x1, y1, x2, y2, color, width = 1) {
  ctx.strokeStyle = color; ctx.lineWidth = width;
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
}

function polygon(ctx, points, color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.moveTo(points[0], points[1]);
  for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  ctx.closePath(); ctx.fill();
}

function circle(ctx, x, y, radius, color) {
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(x, y, radius, 0, TAU); ctx.fill();
}

export function controlStatus(game, bots) {
  const p = game.controlPoint;
  if (!p) return '';
  const address = slotLabel(p.cell % game.map.cols) + (Math.floor(p.cell / game.map.cols) + 1);
  let state = '待占领';
  if (game.settling || game.outcome) state = '争夺结束';
  else if (p.contested) state = '争夺中';
  else if (p.occupant !== null) {
    const pilot = bots[p.occupant].name;
    const seconds = (Math.floor(p.heldTicks * 10 / HZ) / 10).toFixed(1);
    state = game.tanks[p.occupant].level > p.level ? pilot + ' 驻守'
      : pilot + ' 占领 ' + seconds + ' / ' + (game.rules.captureTicks / HZ) + ' 秒';
  }
  return (p.level === 1 ? 'Ⅰ' : 'Ⅱ') + ' 级据点 · ' + address + ' · ' + state;
}

function controlPad(ctx, game) {
  const p = game.controlPoint, radius = game.rules.controlRadius;
  const accent = p.level === 1 ? '#83e6d6' : '#ffd486';
  const ring = p.contested ? '#ff9a6e' : COLORS[p.occupant] ?? accent;
  ctx.save(); ctx.translate(p.x, p.y);
  circle(ctx, 0, 1, radius, '#0d1a1ab8');
  circle(ctx, 0, 0, radius - 2, accent + '1c');
  ctx.lineWidth = 1.6; ctx.strokeStyle = ring;
  ctx.beginPath(); ctx.arc(0, 0, radius, 0, TAU); ctx.stroke();
  ctx.strokeStyle = accent + '70'; ctx.lineWidth = 0.8;
  ctx.beginPath(); ctx.arc(0, 0, radius - 4.5, 0, TAU); ctx.stroke();
  for (let i = 0; i < 4; i++) {
    ctx.rotate(TAU / 4);
    polygon(ctx, [-3, -radius + 1, 3, -radius + 1, 0, -radius + 6], accent);
  }
  polygon(ctx, [0,-12, 11,-5, 11,5, 0,12, -11,5, -11,-5], '#203634');
  const rows = p.level;
  for (let i = 0; i < rows; i++) {
    const y = (i - (rows - 1) / 2) * 6;
    polygon(ctx, [-7,y + 2, 0,y - 3, 7,y + 2, 7,y + 5, 0,y, -7,y + 5], accent);
  }
  if (p.heldTicks) {
    ctx.lineWidth = 3.8; ctx.strokeStyle = ring;
    ctx.beginPath(); ctx.arc(0, 0, radius - 2, -TAU / 4, TAU * (p.heldTicks / game.rules.captureTicks - 0.25));
    ctx.stroke();
  }
  ctx.restore();
}

function buildFloor(ctx, map) {
  const { width: w, height: h, cell } = map;
  const rng = randomFrom(map.seed ^ 0x522cef);
  ctx.fillStyle = '#15201d'; ctx.fillRect(-PAD, -PAD, w + 2 * PAD, h + 2 * PAD);
  ctx.fillStyle = '#23332f'; ctx.fillRect(0, 0, w, h);
  for (let r = 0; r < map.rows; r++) {
    for (let c = 0; c < map.cols; c++) {
      const x = c * cell, y = r * cell;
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
  const light = ctx.createRadialGradient(w * 0.35, h * 0.20, 10, w * 0.4, h * 0.4, w * 0.7);
  light.addColorStop(0, '#bbd8a909'); light.addColorStop(0.6, '#16231e05'); light.addColorStop(1, '#0e1b194d');
  ctx.fillStyle = light; ctx.fillRect(0, 0, w, h);
  for (const id of map.spawns) {
    const p = centerOf(map, id);
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(Math.PI / 4);
    ctx.strokeStyle = '#bcd2b62b'; ctx.lineWidth = 1; ctx.setLineDash([7, 5]); ctx.strokeRect(-19, -19, 38, 38);
    ctx.restore();
  }
  // Two passes keep shadows underneath every wall at T-junctions.
  for (const wall of map.walls) {
    ctx.fillStyle = '#0c17166b';
    ctx.fillRect(wall.x1 + 2.5, wall.y1 + 4, wall.x2 - wall.x1 + 1.5, wall.y2 - wall.y1 + 1.5);
  }
  for (const wall of map.walls) {
    const { x1, y1, x2, y2, horizontal } = wall;
    ctx.fillStyle = '#21322d'; ctx.fillRect(x1, y1 + 1, x2 - x1, y2 - y1 + 1.6);
    ctx.fillStyle = '#62756a'; ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
    ctx.fillStyle = '#809283'; ctx.fillRect(x1, y1, x2 - x1, 1.1);
    ctx.fillStyle = '#77897b'; ctx.fillRect(x1, y1, 1, y2 - y1);
    ctx.fillStyle = '#53685d'; ctx.fillRect(x1 + 1, y2 - 1.5, x2 - x1 - 1, 1.5);
    const start = horizontal ? x1 : y1, end = horizontal ? x2 : y2;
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
  ctx.font = '7px monospace'; ctx.fillStyle = '#879d8e'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let c = 0; c < map.cols; c++) {
    const x = (c + 0.5) * cell;
    ctx.fillText(String.fromCharCode(65 + c), x, -11);
    line(ctx, x, h + 8, x, h + 11, '#60786a');
  }
  for (let r = 0; r < map.rows; r++) {
    const y = (r + 0.5) * cell;
    ctx.fillText(String(r + 1), -11, y);
    line(ctx, w + 8, y, w + 11, y, '#60786a');
  }
  for (const [x, y, sx, sy] of [[-8,-8,1,1],[w+8,-8,-1,1],[-8,h+8,1,-1],[w+8,h+8,-1,-1]]) {
    line(ctx, x, y, x + sx * 11, y, '#aaa990', 1.4);
    line(ctx, x, y, x, y + sy * 11, '#aaa990', 1.4);
  }
}

function upgradedTurret(ctx, tank, p, recoil, spread) {
  const triple = tank.level === 3;
  // Box magazines sit over the rear tracks. The heavy turret has three distinct bores.
  for (const side of [-1, 1]) {
    ctx.save(); ctx.scale(1, side);
    polygon(ctx, [-14,5, -10,4, 5,5, 10,8, 6,11, -11,11, -14,9], '#192821');
    polygon(ctx, [-12,6, -8,5, 5,6, 8,8, 5,9.8, -11,9.8], p.shade);
    line(ctx, -10, 6, 4, 6, p.rim, 1.2);
    for (const x of [-10, -7, -4]) line(ctx, x, 7, x + 0.6, 9, '#e5be76', 1.35);
    if (triple) {
      polygon(ctx, [2,6, 10,6, 12,8, 6,10], p.paint);
      line(ctx, 3, 7.2, 8, 7.2, '#ffe3a1', 1.25);
      ctx.rotate(spread);
      ctx.fillStyle = '#1b2824'; ctx.fillRect(2, 1.4, 17 - recoil, 3.4);
      ctx.fillStyle = p.rim; ctx.fillRect(5, 1.9, 11 - recoil, 1.1);
      ctx.fillStyle = '#aa9672'; ctx.fillRect(16 - recoil, 1.5, 3.4, 3);
    }
    ctx.restore();
  }
  polygon(ctx, [-8,-4, -3,-7.5, 5,-6.4, 10,-3, 10,3, 5,6.4, -3,7.5, -8,4], '#16221f');
  polygon(ctx, [-6,-3, -2,-6, 5,-5, 8,-2.5, 8,2.5, 5,5, -2,6, -6,3], p.paint);
  polygon(ctx, [-5,-3, -2,-5, 4,-4.5, 6,-2.5, -1,-2.2], p.light);
  ctx.fillStyle = '#1f302b'; ctx.fillRect(4, -2.5, 17 - recoil, 5);
  ctx.fillStyle = p.rim; ctx.fillRect(6, -1.7, 13 - recoil, 1.6);
  ctx.fillStyle = triple ? '#e1c694' : p.light; ctx.fillRect(17.5 - recoil, -2.6, 4.2, 5.2);
  ctx.fillStyle = '#24332f'; ctx.fillRect(20.4 - recoil, -1.5, 1.4, 3);
  line(ctx, -3.6, -0.6, 0.5, -0.6, triple ? '#ffe5a2' : '#c8fae7', 2);
}

function tankArt(ctx, tank, fraction, rules) {
  const interpolation = tank.alive ? fraction : 0;
  const x = tank.x - tank.vx * interpolation / HZ, y = tank.y - tank.vy * interpolation / HZ;
  const color = COLORS[tank.id], p = tank.alive ? palettes[tank.id] : wreck;
  ctx.save(); ctx.translate(x, y);
  const size = rules.tankRadius / 12;
  ctx.scale(size, size);
  if (tank.alive) {
    const halo = ctx.createRadialGradient(0, 0, 9, 0, 0, 27);
    halo.addColorStop(0, color + '35'); halo.addColorStop(1, color + '00');
    ctx.fillStyle = halo; ctx.fillRect(-28, -28, 56, 56);
  } else ctx.globalAlpha = 0.57;
  ctx.rotate(radians(tank.heading - tank.headingDelta * interpolation));
  ctx.fillStyle = '#0b1512a8'; ctx.fillRect(-11, -8, 24, 20);
  const tread = Math.floor(tank.distance / 2) % 4;
  for (const side of [-1, 1]) {
    const ty = side < 0 ? -10 : 5;
    ctx.fillStyle = '#111c19'; ctx.fillRect(-12, ty, 23.5, 5.3);
    for (let d = -11 + tread; d < 11; d += 4) {
      ctx.fillStyle = tank.alive ? '#849087' : '#53594c'; ctx.fillRect(d, ty + 0.6, 1.8, 3.7);
    }
    line(ctx, -10, ty, 10.5, ty, p.shade, 1);
  }
  polygon(ctx, [-11,-7, 5.8,-7, 11,-4.2, 11,4.2, 5.8,7, -11,7], p.paint);
  polygon(ctx, [-10,-6, 5.5,-6, 9,-4.4, -8,-4.4], p.light);
  ctx.fillStyle = '#314038'; ctx.fillRect(-8.5, -3, 3.2, 6);
  line(ctx, -7.2, -2, -7.2, 2, '#879286', 0.7);
  const recoil = Math.max(0, (tank.cooldown - rules.cooldownTicks + 5) / 5) * 2;
  if (tank.level >= 2) {
    upgradedTurret(ctx, tank, p, recoil, rules.volleySpread);
    ctx.restore();
    return;
  }
  circle(ctx, 0, 0.6, 6.4, '#35443a');
  circle(ctx, 0, -0.5, 5.8, p.rim);
  circle(ctx, 0.6, 0, 4.6, p.paint);
  ctx.fillStyle = '#24372f'; ctx.fillRect(3, -2.1, 14 - recoil, 4.2);
  ctx.fillStyle = p.light; ctx.fillRect(4, -1.8, 11.5 - recoil, 1.7);
  ctx.fillStyle = p.shade; ctx.fillRect(14 - recoil, -2.5, 4, 5);
  line(ctx, 15.5 - recoil, -1.7, 17 - recoil, -1.7, p.rim, 1);
  circle(ctx, -1.8, -1.9, 1.2, tank.alive ? '#f6f4cb' : '#333a2e');
  ctx.restore();
}

function projectile(ctx, b, fraction, radius) {
  const x = b.x - b.vx * fraction / HZ, y = b.y - b.vy * fraction / HZ;
  const tx = x - b.vx * 0.043, ty = y - b.vy * 0.043;
  const color = COLORS[b.owner], glow = ctx.createLinearGradient(tx, ty, x, y);
  glow.addColorStop(0, color + '00'); glow.addColorStop(1, color + 'cc');
  line(ctx, tx, ty, x, y, glow, 3.3);
  circle(ctx, x, y, radius * 1.9, color + '39');
  circle(ctx, x, y, radius, color);
  circle(ctx, x, y, radius * 0.5, '#fff8d8');
}

function glowStamp(colors) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const ctx = canvas.getContext('2d');
  const glow = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
  glow.addColorStop(0, colors[0]);
  glow.addColorStop(0.38, colors[1]);
  glow.addColorStop(1, colors[2]);
  ctx.fillStyle = glow; ctx.fillRect(0, 0, 96, 96);
  return canvas;
}

function prepareImpact(event) {
  const rng = randomFrom(Math.imul(event.tick, 8191) ^ (event.target * 127 + event.owner));
  const sparks = Array.from({ length: 15 }, (_, i) => {
    const forward = i < 11;
    const angle = (forward ? 0 : Math.PI) + (rng() - 0.5) * (forward ? 1.6 : 2.4);
    const reach = 23 + rng() * 39;
    return {
      dx: Math.cos(angle), dy: Math.sin(angle), reach, life: 9 + rng() * 14,
      chip: i % 4 === 0, hot: i % 3 === 0,
    };
  });
  return {
    angle: Math.atan2(event.vy, event.vx), sparks,
    smoke: Array.from({ length: 4 }, (_, i) => ({ x: 5 + rng() * 14, y: (i - 1.5) * (4 + rng() * 6) })),
  };
}

function elimination(ctx, event, age, art) {
  const { angle, sparks, smoke } = art.impacts.get(event);
  ctx.save();
  ctx.translate(event.x, event.y); ctx.rotate(angle);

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
      ctx.drawImage(art.smoke, puff.x * drift - radius, puff.y * (0.3 + drift) - radius, radius * 2, radius * 2);
    }
  }
  for (const spark of sparks) {
    if (age >= spark.life) continue;
    const t = age / spark.life;
    const reach = 5 + spark.reach * (1 - (1 - t) ** 2);
    const x = spark.dx * reach, y = spark.dy * reach;
    const color = spark.hot ? '#fff4cb' : '#ffa655';
    ctx.globalAlpha = (1 - t) ** 1.4;
    if (spark.chip) {
      ctx.fillStyle = '#4e4032'; ctx.fillRect(x - 2.2, y - 1.7, 4.4, 3.4);
      ctx.fillStyle = color; ctx.fillRect(x - 2.2, y - 1.7, 4.4, 1.2);
    } else {
      const tail = Math.min(reach, 5 + 11 * (1 - t));
      line(ctx, x - spark.dx * tail, y - spark.dy * tail, x, y, color, spark.hot ? 1.8 : 1);
    }
  }
  ctx.restore();
}

function burstChassis(ctx, event, age, art) {
  const time = age / HIT_EFFECT_TICKS;
  const scatter = 1 - (1 - time) ** 3;
  const x = event.tankX, y = event.tankY;
  const paint = palettes[event.target];
  ctx.save();
  ctx.translate(x, y);
  if (age < 6) {
    const radius = 15 + 2 * age;
    ctx.globalAlpha = 1 - age / 6;
    ctx.drawImage(art.flare, -radius, -radius, radius * 2, radius * 2);
  }
  ctx.globalAlpha = Math.min(1, age / 4) * (1 - time);
  for (const puff of art.impacts.get(event).smoke) {
    const radius = 7 + scatter * 12;
    // Puffs spread from the hull and fade independently of the projectile.
    ctx.drawImage(art.smoke, (puff.x - 12) * scatter - radius, puff.y * scatter - radius, radius * 2, radius * 2);
  }
  ctx.rotate(radians(event.heading));
  ctx.globalAlpha = Math.min(1, (1 - time) * 1.5);
  for (const [dx, dy, width, height, spin, color] of [
    [-17, -20, 12, 4, -1.9, '#18221d'], [14, 19, 13, 4, 2.1, '#202923'],
    [18, -9, 10, 6, 1.4, paint.paint], [-16, 11, 8, 6, -1.5, paint.shade],
    [22, 6, 10, 3, 2.9, paint.light],
  ]) {
    ctx.save();
    ctx.translate(dx * (0.24 + scatter), dy * (0.27 + scatter));
    ctx.rotate(spin * scatter);
    ctx.fillStyle = color; ctx.fillRect(-width / 2, -height / 2, width, height);
    ctx.fillStyle = '#a0a08a75'; ctx.fillRect(-width / 2, -height / 2, width, 1);
    ctx.restore();
  }
  ctx.restore();
}

function effects(ctx, replay, tick, art) {
  const events = replay.events;
  let lo = 0, hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].tick <= tick) lo = mid + 1;
    else hi = mid;
  }
  let impacted = 0;
  for (let i = lo - 1; i >= 0; i--) {
    const e = events[i], age = tick - e.tick;
    if (age >= HIT_EFFECT_TICKS) break;
    if (e.type === 'upgrade' && age < 28) {
      const progress = age / 28, reach = 11 + progress * 12;
      ctx.save(); ctx.translate(e.x, e.y); ctx.globalAlpha = 1 - progress;
      for (let side = 0; side < 4; side++) {
        ctx.rotate(TAU / 4);
        polygon(ctx, [-5,-reach, 0,-reach - 3, 5,-reach, 0,-reach + 0.5], e.level === 3 ? '#ffdb8f' : '#b6fff1');
      }
      ctx.restore();
      continue;
    }
    if (e.type === 'fire') {
      if (age > 3) continue;
      circle(ctx, e.x, e.y, 4 - age * 0.6, '#fff8c884');
      continue;
    }
    if (e.type !== 'hit') continue;
    const bit = 1 << e.target;
    if (!(impacted & bit)) {
      if (!art.impacts.has(e)) art.impacts.set(e, prepareImpact(e));
      if (replay.game.rules.settleTicks > 0) burstChassis(ctx, e, age, art);
      else elimination(ctx, e, age, art);
    }
    impacted |= bit;
  }
}

export class Field {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.layer = document.createElement('canvas');
    this.impactArt = {
      flare: glowStamp(['#fff9d7', '#ff9236cf', '#f8742800']),
      smoke: glowStamp(['#212723b0', '#3c413881', '#45483c00']),
      impacts: new Map(),
    };
    this.labels = [];
    this.resize = new ResizeObserver(([entry]) => {
      this.rect = entry.contentRect;
      if (this.replay) this.draw(this.replay);
    });
    this.resize.observe(canvas);
  }

  setRoster(bots, human = -1) {
    this.labels = bots.map((bot, seat) => {
      const label = { name: seat === human ? '你 · ' + bot.name : bot.name };
      if (bot.avatar) {
        const image = new Image();
        image.addEventListener('load', () => {
          if (this.replay) this.draw(this.replay);
        }, { once: true });
        image.src = bot.avatar;
        label.image = image;
      }
      return label;
    });
    this.font = null;
  }

  drawNameplates(tanks, fraction, dpr, width) {
    const ctx = this.ctx, scale = this.scale / dpr;
    const size = Math.max(10, Math.min(15, Math.round(12 * scale)));
    const font = '600 ' + Math.max(8, Math.min(11, Math.round(9 * scale))) + 'px system-ui, sans-serif';
    const maxText = Math.max(62, Math.min(88, Math.round(75 * scale)));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textBaseline = 'middle';
    if (font !== this.font || size !== this.avatarSize || maxText !== this.maxText) {
      ctx.font = font;
      for (const label of this.labels) {
        label.text = nameWithin(ctx, label.name, maxText);
        label.width = Math.ceil(ctx.measureText(label.text).width) + size + 10;
      }
      this.font = font; this.avatarSize = size; this.maxText = maxText;
    }
    const height = size + 4;
    const placed = [];
    for (const tank of tanks) {
      if (!tank.alive) continue;
      const label = this.labels[tank.id];
      const boxWidth = label.width + (tank.level >= 2 ? size + 1 : 0);
      const x = this.ox / dpr + (tank.x - tank.vx * fraction / HZ) * scale;
      const y = this.oy / dpr + (tank.y - tank.vy * fraction / HZ - 17) * scale - height;
      placed.push({ id: tank.id, level: tank.level, label, width: boxWidth, x: Math.max(2, Math.min(width - boxWidth - 2, x - boxWidth / 2)), y });
    }
    placed.sort((a, b) => b.y - a.y || a.id - b.id);
    for (let i = 0; i < placed.length; i++) {
      const box = placed[i];
      for (let j = 0; j < i; j++) {
        const other = placed[j];
        if (box.x < other.x + other.width + 2 && other.x < box.x + box.width + 2 && box.y + height > other.y) {
          box.y = other.y - height - 2;
        }
      }
      box.y = Math.max(2, box.y);
      drawNameplate(ctx, box.label, box.x, box.y, size, font, COLORS[box.id], slotLabel(box.id), box.level, box.width);
    }
  }

  draw(replay, fraction = 0, effectAge = replay.game.outcome ? 10 : 0) {
    if (this.replay !== replay) {
      this.impactArt.impacts = new Map(replay.events.filter(event => event.type === 'hit')
        .map(event => [event, prepareImpact(event)]));
    }
    this.replay = replay;
    const map = replay.game.map, canvas = this.canvas, ctx = this.ctx;
    const rect = this.rect ?? canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.round(rect.width * dpr)), height = Math.max(1, Math.round(rect.height * dpr));
    if (this.map !== map || width !== this.layer.width || height !== this.layer.height) {
      this.map = map;
      canvas.width = this.layer.width = width; canvas.height = this.layer.height = height;
      this.scale = Math.min(width / (map.width + PAD * 2), height / (map.height + PAD * 2));
      this.ox = (width - map.width * this.scale) / 2; this.oy = (height - map.height * this.scale) / 2;
      const bg = this.layer.getContext('2d', { alpha: false });
      bg.fillStyle = '#111a17'; bg.fillRect(0, 0, width, height);
      bg.setTransform(this.scale, 0, 0, this.scale, this.ox, this.oy);
      buildFloor(bg, map);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(this.layer, 0, 0);
    ctx.setTransform(this.scale, 0, 0, this.scale, this.ox, this.oy);
    if (replay.game.controlPoint) controlPad(ctx, replay.game);
    for (const tank of replay.game.tanks) {
      if (tank.alive || replay.game.rules.settleTicks === 0) tankArt(ctx, tank, fraction, replay.game.rules);
    }
    for (const shot of replay.game.bullets) projectile(ctx, shot, fraction, replay.game.rules.bulletRadius);
    effects(ctx, replay, replay.game.tick + effectAge, this.impactArt);
    this.drawNameplates(replay.game.tanks, fraction, dpr, width / dpr);
  }
}
