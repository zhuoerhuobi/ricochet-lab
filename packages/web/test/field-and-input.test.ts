import { describe, expect, it } from 'vitest';
import { createGame, HEADINGS, packAction, step } from '@ricochet/engine';
import type { GameEvent } from '@ricochet/shared';
import { joystickVector } from '../src/controls/joystick';
import { FieldFeed, eventWindow, frameFromGame, lerpHeading, placeNameplates } from '../src/renderer/feed';
import { clockLabel, controlZoneStatus, gridAddress } from '../src/renderer/palette';

describe('analog tank controls', () => {
  it('holds neutral through the radial deadzone', () => {
    expect(joystickVector(0, 0, 50)).toEqual({ move: 0, turn: 0 });
    expect(joystickVector(5, 5, 50)).toEqual({ move: 0, turn: 0 });
  });
  it('maps forward, reverse and clockwise steering and clamps a captured pointer outside the pad', () => {
    expect(joystickVector(0, -200, 50)).toEqual({ move: 1, turn: 0 });
    expect(joystickVector(0, 50, 50)).toEqual({ move: -1, turn: 0 });
    expect(joystickVector(100, 0, 50)).toEqual({ move: 0, turn: 1 });
  });
  it('preserves diagonal direction with continuous throttle beyond the deadzone', () => {
    const a = joystickVector(-26, -26, 50),
      b = joystickVector(-50, -50, 50);
    expect(a.move).toBeGreaterThan(0);
    expect(a.turn).toBe(-a.move);
    expect(a.move).toBeLessThan(b.move);
    expect(b.move).toBeCloseTo(Math.SQRT1_2, 2);
  });
});
describe('field and replay timeline', () => {
  it('uses letter/number coordinates and zone-specific capture targets', () => {
    const game = createGame({ seed: 21 }),
      z = { ...game.zones[0]!, cell: 10, occupant: 0, heldTicks: 30, targetTicks: 120 };
    expect(gridAddress(10, 7)).toBe('D2');
    expect(controlZoneStatus([z], 7, [{ name: 'Astra' }])).toContain('D2 · Astra · 25%');
    expect(clockLabel(1, 3600, 60)).toBe('1:00');
    expect(clockLabel(4000, 3600, 60)).toBe('0:00');
  });
  it('places six collocated plates inside both top corners without overlap', () => {
    for (const x of [-50, 290]) {
      const h = 17,
        boxes = placeNameplates(
          Array.from({ length: 6 }, () => ({ x, y: -19, width: 70 })),
          300,
          160,
          h,
        );
      for (const [i, b] of boxes.entries()) {
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(300);
        expect(b.y).toBeGreaterThanOrEqual(0);
        expect(b.y + h).toBeLessThanOrEqual(160);
        expect(
          boxes
            .slice(0, i)
            .some(a => b.x < a.x + a.width && a.x < b.x + b.width && b.y < a.y + h && a.y < b.y + h),
        ).toBe(false);
      }
    }
  });
  it('interpolates a real two-tick interval and rotates over the shortest heading arc', () => {
    const game = createGame({ seed: 1 }),
      feed = new FieldFeed();
    feed.stage(game.map);
    const first = frameFromGame(game, []);
    feed.push(first, 0);
    step(game, [packAction({ move: 1 })]);
    step(game, [packAction({ move: 1 })]);
    feed.push(frameFromGame(game, game.events), 100);
    expect(feed.previous).toBe(first);
    expect(feed.fraction(100 + 1000 / 60)).toBeCloseTo(0.5);
    expect(feed.fraction(180)).toBe(1);
    expect(lerpHeading(HEADINGS - 2, 2, 0.5)).toBe(HEADINGS);
  });
  it('keeps direct-state frames independent of subsequent simulation ticks', () => {
    const game = createGame({ seed: 2 }),
      f = frameFromGame(game, []);
    game.tanks[0]!.x += 30;
    game.zones[0]!.heldTicks = 99;
    expect(f.tanks[0]!.x).not.toBe(game.tanks[0]!.x);
    expect(f.zones[0]!.heldTicks).toBe(0);
  });
  it('drops duplicate frames and resets interpolation and effects on a new map', () => {
    const g = createGame({ seed: 3 }),
      f = frameFromGame(g, []),
      feed = new FieldFeed();
    feed.stage(g.map);
    feed.push(f, 12);
    feed.push(f, 18);
    expect(feed.arrival).toBe(12);
    feed.stage(g.map);
    expect(feed.frame).toBeUndefined();
    expect(feed.events).toEqual([]);
  });
  it('limits effects to the replay cursor and its recent history after a seek', () => {
    const events: GameEvent[] = [1, 68, 95, 101].map(tick => ({
      type: 'zone_change',
      tick,
      zoneId: 'z',
      level: 1,
      cell: 0,
      x: 0,
      y: 0,
    }));
    expect(eventWindow(events, 100).map(e => e.tick)).toEqual([68, 95]);
    expect(eventWindow(events, 2).map(e => e.tick)).toEqual([1]);
  });
});
