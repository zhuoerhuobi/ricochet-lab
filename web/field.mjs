import { centerOf, randomFrom } from '../engine/maze.mjs';
import { HZ, radians, RULES } from '../engine/game.mjs';

export const COLORS = ['#ff955e', '#79dac4', '#d5aff7', '#f3d77a', '#81bcfb', '#f894b3'];
export const slotLabel = id => String.fromCharCode(65 + id);
export const HIT_EFFECT_TICKS = 32;
const palettes = [
  { light: '#ffcc96', paint: '#e1824e', shade: '#9f4f2d', rim: '#ffc593' },
  { light: '#beffdc', paint: '#66b9a6', shade: '#376e65', rim: '#a4f3d9' },
  { light: '#f1ddff', paint: '#b28bd6', shade: '#654688', rim: '#e3c6fb' },
  { light: '#fff0b0', paint: '#cdb456', shade: '#7b6b32', rim: '#ffe18c' },
  { light: '#c4e4ff', paint: '#679ed5', shade: '#3b5e89', rim: '#a8d4ff' },
  { light: '#ffd5e5', paint: '#d67398', shade: '#884260', rim: '#ffaac9' },
];
const PAD = 22, TAU = Math.PI * 2;

function nameWithin(ctx, name, maxWidth) {
  if (ctx.measureText(name).width <= maxWidth) return name;
  const letters = Array.from(name);
  while (letters.length && ctx.measureText(letters.join('') + '…').width > maxWidth) letters.pop();
  return letters.join('') + '…';
}

function drawNameplate(ctx, label, x, y, size, font, color, slot) {
  const height = size + 4;
  ctx.beginPath(); ctx.roundRect(x, y, label.width, height, 4);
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

function tankArt(ctx, tank, fraction) {
  const interpolation = tank.alive ? fraction : 0;
  const x = tank.x - tank.vx * interpolation / HZ, y = tank.y - tank.vy * interpolation / HZ;
  const color = COLORS[tank.id], p = palettes[tank.id];
  ctx.save(); ctx.translate(x, y);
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
      ctx.fillStyle = '#849087'; ctx.fillRect(d, ty + 0.6, 1.8, 3.7);
    }
    line(ctx, -10, ty, 10.5, ty, p.shade, 1);
  }
  polygon(ctx, [-11,-7, 5.8,-7, 11,-4.2, 11,4.2, 5.8,7, -11,7], tank.alive ? p.paint : '#575f50');
  polygon(ctx, [-10,-6, 5.5,-6, 9,-4.4, -8,-4.4], p.light);
  ctx.fillStyle = '#314038'; ctx.fillRect(-8.5, -3, 3.2, 6);
  line(ctx, -7.2, -2, -7.2, 2, '#879286', 0.7);
  circle(ctx, 0, 0.6, 6.4, '#35443a');
  circle(ctx, 0, -0.5, 5.8, tank.alive ? p.rim : '#747a66');
  circle(ctx, 0.6, 0, 4.6, p.paint);
  const recoil = Math.max(0, (tank.cooldown - RULES.cooldownTicks + 5) / 5) * 2;
  ctx.fillStyle = '#24372f'; ctx.fillRect(3, -2.1, 14 - recoil, 4.2);
  ctx.fillStyle = p.light; ctx.fillRect(4, -1.8, 11.5 - recoil, 1.7);
  ctx.fillStyle = p.shade; ctx.fillRect(14 - recoil, -2.5, 4, 5);
  line(ctx, 15.5 - recoil, -1.7, 17 - recoil, -1.7, p.rim, 1);
  circle(ctx, -1.8, -1.9, 1.2, '#f6f4cb');
  ctx.restore();
}

function projectile(ctx, b, fraction) {
  const x = b.x - b.vx * fraction / HZ, y = b.y - b.vy * fraction / HZ;
  const tx = x - b.vx * 0.043, ty = y - b.vy * 0.043;
  const color = COLORS[b.owner], glow = ctx.createLinearGradient(tx, ty, x, y);
  glow.addColorStop(0, color + '00'); glow.addColorStop(1, color + 'cc');
  line(ctx, tx, ty, x, y, glow, 3.3);
  circle(ctx, x, y, 5, color + '39'); circle(ctx, x, y, 2.8, color); circle(ctx, x, y, 1.3, '#fff8d8');
}

function elimination(ctx, event, age) {
  const { x, y } = event;
  const time = age / HIT_EFFECT_TICKS;
  const expansion = 1 - (1 - time) ** 3;

  ctx.save();
  if (age < 10) {
    const radius = 21 + 32 * expansion;
    const flash = ctx.createRadialGradient(x, y, 1, x, y, radius);
    flash.addColorStop(0, '#fff4cef2');
    flash.addColorStop(0.27, '#ffab58b5');
    flash.addColorStop(1, '#ff792900');
    ctx.globalAlpha = (1 - age / 10) ** 2;
    circle(ctx, x, y, radius, flash);
  }
  ctx.globalAlpha = (1 - time) ** 1.6;
  ctx.strokeStyle = '#ffce8a';
  ctx.lineWidth = 2.6 - 1.7 * expansion;
  ctx.beginPath(); ctx.arc(x, y, 10 + 39 * expansion, 0, TAU); ctx.stroke();

  for (let n = 0; n < 17; n++) {
    const angle = n * 2.39996 + x * 0.13;
    const reach = 6 + expansion * (22 + ((n * 13) % 31));
    const tail = Math.max(2, reach - 8 * (1 - time));
    const dx = Math.cos(angle), dy = Math.sin(angle);
    line(ctx, x + dx * tail, y + dy * tail, x + dx * reach, y + dy * reach,
      n % 3 === 0 ? '#fff3bc' : '#fb913e', n % 3 === 0 ? 2.2 : 1.3);
  }
  ctx.restore();
}

function effects(ctx, replay, tick) {
  const events = replay.events;
  let lo = 0, hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].tick <= tick) lo = mid + 1;
    else hi = mid;
  }
  const impacted = new Set();
  for (let i = lo - 1; i >= 0; i--) {
    const e = events[i], age = tick - e.tick;
    if (age >= HIT_EFFECT_TICKS) break;
    if (e.type === 'fire') {
      if (age > 3) continue;
      circle(ctx, e.x, e.y, 4 - age * 0.6, '#fff8c884');
      continue;
    }
    if (e.type === 'hit') {
      if (!impacted.has(e.target)) elimination(ctx, e, age);
      impacted.add(e.target);
      continue;
    }
    if (age > 10) continue;
    const ratio = (age + 1) / 11;
    ctx.save(); ctx.globalAlpha = 1 - ratio * 0.88;
    for (let n = 0; n < 5; n++) {
      const a = n * 2.39996 + e.x * 0.13, radius = 6 * (0.35 + ratio * 2) * (0.7 + (n % 3) * 0.17);
      const dx = Math.cos(a), dy = Math.sin(a);
      line(ctx, e.x + dx * radius, e.y + dy * radius, e.x + dx * (radius + 3), e.y + dy * (radius + 3), '#ffdf9c', 1.1);
    }
    ctx.restore();
  }
}

export class Field {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.layer = document.createElement('canvas');
    this.labels = [];
    this.resize = new ResizeObserver(([entry]) => {
      this.rect = entry.contentRect;
      if (this.replay) this.draw(this.replay);
    });
    this.resize.observe(canvas);
  }

  setRoster(bots) {
    this.labels = bots.map(bot => {
      const label = { name: bot.name };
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
      const x = this.ox / dpr + (tank.x - tank.vx * fraction / HZ) * scale;
      const y = this.oy / dpr + (tank.y - tank.vy * fraction / HZ - 17) * scale - height;
      placed.push({ id: tank.id, label, x: Math.max(2, Math.min(width - label.width - 2, x - label.width / 2)), y });
    }
    placed.sort((a, b) => b.y - a.y || a.id - b.id);
    for (let i = 0; i < placed.length; i++) {
      const box = placed[i];
      for (let j = 0; j < i; j++) {
        const other = placed[j];
        if (box.x < other.x + other.label.width + 2 && other.x < box.x + box.label.width + 2 && box.y + height > other.y) {
          box.y = other.y - height - 2;
        }
      }
      box.y = Math.max(2, box.y);
      drawNameplate(ctx, box.label, box.x, box.y, size, font, COLORS[box.id], slotLabel(box.id));
    }
  }

  draw(replay, fraction = 0, effectAge = replay.game.outcome ? 10 : 0) {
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
    for (const tank of replay.game.tanks) tankArt(ctx, tank, fraction);
    for (const shot of replay.game.bullets) projectile(ctx, shot, fraction);
    effects(ctx, replay, replay.game.tick + effectAge);
    this.drawNameplates(replay.game.tanks, fraction, dpr, width / dpr);
  }
}
