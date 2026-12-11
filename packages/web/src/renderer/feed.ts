import { BASE_RULES, CONTROL_DEFAULTS, HEADINGS, type ArenaMap, type GameState } from '@ricochet/engine';
import type { GameEvent, LiveFrameDto, PhysicsRules } from '@ricochet/shared';
import { HIT_EFFECT_TICKS, type Roster } from './palette';

export type GameView = Pick<
  GameState,
  'tanks' | 'bullets' | 'zones' | 'pickups' | 'tick' | 'outcome' | 'settling'
>;
export function frameFromGame(g: GameView, events: readonly GameEvent[]): LiveFrameDto {
  return {
    tick: g.tick,
    settling: g.settling,
    outcome: g.outcome,
    events: [...events],
    tanks: g.tanks.map(t => ({ ...t, effects: t.effects.map(e => ({ ...e })), distance: t.stats.distance })),
    bullets: g.bullets.map(b => ({ ...b })),
    zones: g.zones.map(z => ({ ...z })),
    pickups: g.pickups.map(p => ({ ...p })),
  };
}
export function eventWindow(events: readonly GameEvent[], tick: number) {
  let lo = 0,
    hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid]!.tick <= tick) lo = mid + 1;
    else hi = mid;
  }
  let begin = lo;
  while (begin && events[begin - 1]!.tick >= tick - HIT_EFFECT_TICKS - 4) begin--;
  return events.slice(begin, lo);
}
export class FieldFeed {
  map?: ArenaMap;
  rules: Readonly<PhysicsRules> = BASE_RULES;
  spread = CONTROL_DEFAULTS.volleySpread;
  roster: Roster = [];
  previous?: LiveFrameDto;
  frame?: LiveFrameDto;
  events: GameEvent[] = [];
  arrival = 0;
  readonly listeners = new Set<(events: readonly GameEvent[], width: number) => void>();
  readonly changes = new Set<() => void>();
  stage(map: ArenaMap, rules = BASE_RULES, modeConfig: Readonly<Record<string, unknown>> = {}) {
    this.map = map;
    this.rules = rules;
    this.previous = this.frame = undefined;
    this.events = [];
    this.spread =
      typeof modeConfig.volleySpread === 'number' ? modeConfig.volleySpread : CONTROL_DEFAULTS.volleySpread;
    this.changes.forEach(fn => fn());
  }
  push(frame: LiveFrameDto, at = performance.now()) {
    if (this.frame && frame.tick <= this.frame.tick) return;
    this.previous = this.frame && frame.tick - this.frame.tick <= 8 ? this.frame : undefined;
    this.frame = frame;
    this.arrival = at;
    this.events = this.events.filter(e => e.tick >= frame.tick - HIT_EFFECT_TICKS - 4).concat(frame.events);
    if (frame.events.length && this.map) for (const fn of this.listeners) fn(frame.events, this.map.width);
    this.changes.forEach(fn => fn());
  }
  fraction(now: number) {
    if (!this.previous || !this.frame) return 1;
    return Math.min(
      1,
      Math.max(0, ((now - this.arrival) * this.rules.hz) / (1000 * (this.frame.tick - this.previous.tick))),
    );
  }
}
export const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
export const lerpHeading = (a: number, b: number, f: number) =>
  a + (((b - a + HEADINGS * 1.5) % HEADINGS) - HEADINGS / 2) * f;

export interface PlateAnchor {
  x: number;
  y: number;
  width: number;
}
export function placeNameplates(anchors: PlateAnchor[], width: number, height: number, h: number) {
  const boxes: PlateAnchor[] = [];
  for (const a of anchors) {
    const left = (v: number) => Math.max(2, Math.min(width - a.width - 2, v));
    const top = (v: number) => Math.max(2, Math.min(height - h - 2, v));
    const x = left(a.x),
      y = top(a.y);
    const clear = (p: PlateAnchor) =>
      !boxes.some(
        b => p.x < b.x + b.width + 1 && b.x < p.x + p.width + 1 && p.y < b.y + h + 1 && b.y < p.y + h + 1,
      );
    const preferred = { x, y, width: a.width };
    if (clear(preferred)) {
      boxes.push(preferred);
      continue;
    }
    const candidates = [x, ...boxes.flatMap(b => [left(b.x - a.width - 2), left(b.x + b.width + 2)])].flatMap(
      cx =>
        [y, ...boxes.flatMap(b => [top(b.y - h - 2), top(b.y + h + 2)])].map(cy => ({
          x: cx,
          y: cy,
          width: a.width,
        })),
    );
    const distance = (p: PlateAnchor) => (p.x - x) ** 2 + (p.y - y) ** 2;
    candidates.sort((p, q) => distance(p) - distance(q));
    boxes.push(candidates.find(clear) ?? preferred);
  }
  return boxes;
}
