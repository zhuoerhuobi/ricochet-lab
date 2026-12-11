import { radians, type ArenaMap, type GameState, type Replay } from '@ricochet/engine';
import type { GameEvent, LiveFrameDto, ZoneState } from '@ricochet/shared';
import {
  buildFloor,
  burstChassis,
  circle,
  elimination,
  glowStamp,
  line,
  PAD,
  polygon,
  prepareImpact,
  tankArt,
  TAU,
  type ImpactArt,
} from './art';
import { FieldFeed, eventWindow, frameFromGame, lerp, lerpHeading, placeNameplates } from './feed';
import { HIT_EFFECT_TICKS, TANK_COLORS, slotLabel, type Roster } from './palette';

type Tank = LiveFrameDto['tanks'][number];
type Ctx = CanvasRenderingContext2D;
function ring(ctx: Ctx, x: number, y: number, r: number, color: string, width: number, amount = 1) {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.1, r), -Math.PI / 2, TAU * Math.min(1, amount) - Math.PI / 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}
function drawZone(c: Ctx, z: ZoneState, tick: number, rotated: boolean) {
  const accent = z.level < 2 ? '#83e6d6' : '#ffd486',
    r = z.radius;
  const color = z.contested ? '#ff9a6e' : (TANK_COLORS[z.occupant ?? -1] ?? accent);
  c.save();
  c.translate(z.x, z.y);
  circle(c, 0, 1, r, '#0d1a1ab8');
  circle(c, 0, 0, Math.max(1, r - 2), accent + '1c');
  ring(c, 0, 0, r, color, 1.6);
  ring(c, 0, 0, r - 4.5, accent + '70', 0.8);
  if (z.kind === 'control_point') {
    for (let i = 0; i < 4; i++) {
      c.rotate(TAU / 4);
      polygon(c, [-3, -r + 1, 3, -r + 1, 0, -r + 6], accent);
    }
    c.save();
    if (rotated) c.rotate(-Math.PI / 2);
    polygon(c, [0, -12, 11, -5, 11, 5, 0, 12, -11, 5, -11, -5], '#203634');
    const count = Math.min(3, Math.max(1, z.level));
    for (let i = 0; i < count; i++) {
      const y = (i - (count - 1) / 2) * 6;
      polygon(c, [-7, y + 2, 0, y - 3, 7, y + 2, 7, y + 5, 0, y, -7, y + 5], accent);
    }
    c.restore();
  } else {
    polygon(c, [0, -6, 6, 0, 0, 6, -6, 0], accent);
  }
  if (z.heldTicks)
    ring(c, 0, 0, r - 2, color, 3 + 0.45 * Math.sin(tick / 7), z.heldTicks / Math.max(1, z.targetTicks));
  c.restore();
}
function particles(ctx: Ctx, events: readonly GameEvent[], tick: number, art: ImpactArt) {
  for (const e of events) {
    const age = tick - e.tick;
    if (age < 0 || age >= HIT_EFFECT_TICKS) continue;
    ctx.save();
    if (e.type === 'hit') {
      if (!art.impacts.has(e)) art.impacts.set(e, prepareImpact(e));
      burstChassis(ctx, e, age, art);
      elimination(ctx, e, age, art);
    } else if (e.type === 'bounce' && age < 7) {
      ctx.translate(e.x, e.y);
      ctx.rotate(Math.atan2(e.ny, e.nx));
      ctx.globalAlpha = 0.75 * (1 - age / 7);
      for (const angle of [-0.58, 0.12, 0.74]) {
        const r = 2 + age * 0.85,
          x = Math.cos(angle),
          y = Math.sin(angle);
        line(ctx, x * r, y * r, x * (r + 2.5), y * (r + 2.5), '#f5db9b', 0.95);
      }
    } else if (e.type === 'fire' && age < 3) {
      circle(ctx, e.x, e.y, 4 - age * 0.65, '#fff8c8aa');
    } else if (e.type === 'upgrade' && age < 28) {
      ctx.translate(e.x, e.y);
      ctx.globalAlpha = 1 - age / 28;
      const r = 11 + age * 0.45;
      for (let i = 0; i < 4; i++) {
        ctx.rotate(TAU / 4);
        polygon(ctx, [-5, -r, 0, -r - 3, 5, -r, 0, -r + 0.5], e.level >= 3 ? '#ffdb8f' : '#b6fff1');
      }
    } else if (e.type === 'zone_change') {
      ctx.globalAlpha = (1 - age / HIT_EFFECT_TICKS) * 0.55;
      ring(ctx, e.x, e.y, 24 + age * 0.32, e.level < 2 ? '#83e6d6' : '#ffd486', 1.8);
    }
    ctx.restore();
  }
}
export class FieldRenderer {
  private ctx: Ctx;
  private floor = document.createElement('canvas');
  private art: ImpactArt = {
    impacts: new WeakMap(),
    flare: glowStamp(['#fff9d7', '#ff9236cf', '#f8742800']),
    smoke: glowStamp(['#212723b0', '#3c413881', '#45483c00']),
  };
  private avatars = new Map<string, HTMLImageElement>();
  private lastMap?: ArenaMap;
  private dirty = true;
  private dpr = 1;
  private scale = 1;
  private ox = 0;
  private oy = 0;
  private lastTick = -1;
  private treadLayer: { id: number; x: number; y: number; angle: number; tick: number }[] = [];
  private direct = new FieldFeed();
  private directGame?: GameState;
  private rotated = false;
  private fieldTransform(ctx: Ctx, dx = 0, dy = 0) {
    const s = this.scale;
    if (this.rotated) ctx.setTransform(0, s, -s, 0, this.ox + dx, this.oy + dy);
    else ctx.setTransform(s, 0, 0, s, this.ox + dx, this.oy + dy);
  }
  constructor(
    private canvas: HTMLCanvasElement,
    private fitPortrait = false,
  ) {
    this.ctx = canvas.getContext('2d', { alpha: false })!;
  }
  resize(width: number, height: number, dpr: number) {
    const ratio = Math.max(1, Math.min(dpr, 2)),
      w = Math.max(1, Math.round(width * ratio)),
      h = Math.max(1, Math.round(height * ratio));
    if (this.canvas.width === w && this.canvas.height === h && this.dpr === ratio) return;
    this.canvas.width = this.floor.width = w;
    this.canvas.height = this.floor.height = h;
    this.dpr = ratio;
    this.dirty = true;
  }
  drawGame(game: GameState, events: readonly GameEvent[], roster: Roster, shake = true) {
    const feed = this.direct;
    if (this.directGame !== game || (feed.frame && game.tick < feed.frame.tick)) {
      feed.stage(game.map, game.rules, game.modeConfig);
      this.directGame = game;
    }
    if (feed.frame?.tick !== game.tick) {
      feed.push(frameFromGame(game, []));
      const recent = eventWindow(events, game.tick);
      const since = feed.previous?.tick;
      feed.events = since === undefined ? recent : feed.events.concat(recent.filter(e => e.tick > since));
    }
    feed.roster = roster;
    this.drawLive(feed, 1, shake);
  }
  drawReplay(replay: Replay, roster: Roster = replay.record.bots, shake = true) {
    this.drawGame(replay.game, replay.events, roster, shake);
  }
  drawLive(feed: FieldFeed, fraction: number, shake = true) {
    const { map, rules, frame, previous, roster, events } = feed;
    if (!map || !frame) return;
    const ctx = this.ctx,
      { width: w, height: h } = this.canvas;
    if (map !== this.lastMap || frame.tick < this.lastTick) {
      this.treadLayer = [];
      this.lastTick = -1;
    }
    if (this.dirty || map !== this.lastMap) {
      this.floor.width = w;
      this.floor.height = h;
      this.rotated =
        this.fitPortrait && h > w && map.width > map.height && matchMedia('(orientation: portrait)').matches;
      const width = this.rotated ? map.height : map.width;
      const height = this.rotated ? map.width : map.height;
      const pad = this.rotated ? 17 : this.fitPortrait ? 3 : PAD;
      this.scale = Math.min(w / (width + 2 * pad), h / (height + 2 * pad));
      this.ox = (w - width * this.scale) / 2 + (this.rotated ? width * this.scale : 0);
      this.oy = (h - height * this.scale) / 2;
      const bg = this.floor.getContext('2d', { alpha: false })!;
      bg.fillStyle = '#141d1a';
      bg.fillRect(0, 0, w, h);
      this.fieldTransform(bg);
      buildFloor(bg, map, this.rotated);
      this.lastMap = map;
      this.dirty = false;
    }
    const f = Math.min(1, Math.max(0, fraction));
    const tick = lerp(previous?.tick ?? frame.tick, frame.tick, f);
    const tanks = frame.tanks.map(t => {
      const p = previous?.tanks.find(o => o.id === t.id);
      return p
        ? {
            ...t,
            x: lerp(p.x, t.x, f),
            y: lerp(p.y, t.y, f),
            heading: lerpHeading(p.heading, t.heading, f),
            distance: lerp(p.distance, t.distance, f),
            alive:
              f < 1 &&
              t.alive !== p.alive &&
              events.some(e => e.type === 'hit' && e.target === t.id && e.tick > tick)
                ? p.alive
                : t.alive,
          }
        : t;
    });
    const hit = shake
      ? events.findLast(e => e.type === 'hit' && e.tick <= tick && tick - e.tick < 10)
      : undefined;
    const trauma = hit ? 3 * this.dpr * (1 - (tick - hit.tick) / 10) ** 2 : 0;
    const dx = Math.sin(tick * 2.7) * trauma,
      dy = Math.cos(tick * 2.1) * trauma * 0.7;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#141d1a';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(this.floor, dx, dy);
    this.fieldTransform(ctx, dx, dy);
    this.tracks(tanks, tick);
    for (const z of frame.zones) drawZone(ctx, z, tick, this.rotated);
    for (const p of frame.pickups) {
      ring(ctx, p.x, p.y, p.radius, '#edce8f', 1);
      const r = Math.min(6, p.radius);
      polygon(ctx, [p.x, p.y - r, p.x + r, p.y, p.x, p.y + r, p.x - r, p.y], '#edce8f');
    }
    for (const t of tanks) {
      if (t.alive || !rules.settleTicks) tankArt(ctx, t, rules, feed.spread);
      if (t.alive && t.effects.length) ring(ctx, t.x, t.y, rules.tankRadius + 3, '#bceccb99', 1.2);
    }
    for (const b of frame.bullets) {
      const p = previous?.bullets.find(o => o.id === b.id);
      // Do not interpolate a straight chord through a wall after a ricochet.
      const x = p && p.bounces === b.bounces ? lerp(p.x, b.x, f) : b.x,
        y = p && p.bounces === b.bounces ? lerp(p.y, b.y, f) : b.y;
      const tx = x - b.vx * 0.043,
        ty = y - b.vy * 0.043,
        color = TANK_COLORS[b.owner]!;
      const trail = ctx.createLinearGradient(tx, ty, x, y);
      trail.addColorStop(0, color + '00');
      trail.addColorStop(1, color + 'cc');
      line(ctx, tx, ty, x, y, trail, 3.3);
      circle(ctx, x, y, rules.bulletRadius * 1.9, color + '39');
      circle(ctx, x, y, rules.bulletRadius, color);
      circle(ctx, x, y, rules.bulletRadius * 0.5, '#fff8d8');
    }
    particles(ctx, events, tick, this.art);
    this.labels(
      tanks.filter(t => t.alive),
      roster,
      dx,
      dy,
    );
  }
  private tracks(tanks: Tank[], tick: number) {
    const ctx = this.ctx;
    this.treadLayer = this.treadLayer.filter(p => tick - p.tick < 135 && p.tick <= tick);
    if (tick >= this.lastTick + 3 || this.lastTick < 0) {
      for (const t of tanks) {
        const last = this.treadLayer.findLast(p => p.id === t.id);
        if (t.alive && Math.hypot(t.vx, t.vy) > 2 && (!last || Math.hypot(t.x - last.x, t.y - last.y) >= 4)) {
          this.treadLayer.push({ id: t.id, x: t.x, y: t.y, angle: radians(t.heading), tick });
        }
      }
      this.lastTick = tick;
    }
    for (const p of this.treadLayer) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.globalAlpha = 0.24 * (1 - (tick - p.tick) / 135);
      ctx.fillStyle = '#111b18';
      ctx.fillRect(-2, -8, 3.6, 2.8);
      ctx.fillRect(-2, 5.2, 3.6, 2.8);
      ctx.restore();
    }
  }
  private labels(tanks: Tank[], roster: Roster, dx: number, dy: number) {
    const ctx = this.ctx,
      dpr = this.dpr,
      s = this.scale / dpr,
      w = this.canvas.width / dpr,
      h = this.canvas.height / dpr;
    const size = Math.min(15, Math.max(10, Math.round(12 * s))),
      height = size + 4;
    const font = '600 ' + Math.min(11, Math.max(8, Math.round(9 * s))) + 'px Barlow, system-ui, sans-serif';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const labels = tanks.map(t => {
      const person = roster[t.id],
        name = person?.name || slotLabel(t.id);
      let text = name;
      if (ctx.measureText(text).width > 79) {
        const chars = Array.from(text);
        do {
          chars.pop();
          text = chars.join('') + '…';
        } while (chars.length && ctx.measureText(text).width > 79);
      }
      const width = Math.ceil(ctx.measureText(text).width) + size + 9 + (t.level > 1 ? size : 0);
      return {
        x: (this.ox + dx) / dpr + (this.rotated ? -t.y : t.x) * s - width / 2,
        y: (this.oy + dy) / dpr + ((this.rotated ? t.x : t.y) - 16) * s - height,
        text,
        width,
        person,
        t,
      };
    });
    const boxes = placeNameplates(labels, w, h, height);
    labels.forEach(({ text, width, person, t }, i) => {
      const { x, y } = boxes[i]!,
        color = TANK_COLORS[t.id]!;
      ctx.beginPath();
      ctx.roundRect(x, y, width, height, 3);
      ctx.fillStyle = '#10201deb';
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = color + '90';
      ctx.stroke();
      const url = person?.avatar;
      if (url && !this.avatars.has(url)) {
        const img = new Image();
        img.src = url;
        this.avatars.set(url, img);
      }
      const img = url && this.avatars.get(url);
      ctx.fillStyle = color + '35';
      ctx.fillRect(x + 2, y + 2, size, size);
      if (img && img.naturalWidth) {
        const edge = Math.min(img.naturalWidth, img.naturalHeight);
        ctx.fillStyle = '#eceee5';
        ctx.fillRect(x + 2, y + 2, size, size);
        ctx.drawImage(
          img,
          (img.naturalWidth - edge) / 2,
          (img.naturalHeight - edge) / 2,
          edge,
          edge,
          x + 2,
          y + 2,
          size,
          size,
        );
      } else {
        ctx.fillStyle = color;
        ctx.textAlign = 'center';
        ctx.fillText(slotLabel(t.id), x + 2 + size / 2, y + height / 2);
      }
      ctx.fillStyle = '#f1f4ed';
      ctx.textAlign = 'left';
      ctx.fillText(text, x + size + 6, y + height / 2);
      if (t.level > 1) {
        ctx.fillStyle = t.level >= 3 ? '#ffe29a' : '#a9f4e5';
        ctx.fillText(t.level >= 3 ? 'Ⅲ' : 'Ⅱ', x + width - size, y + height / 2);
      }
    });
  }
  dispose() {
    this.avatars.clear();
    this.treadLayer = [];
    this.floor.width = this.floor.height = 0;
  }
}
