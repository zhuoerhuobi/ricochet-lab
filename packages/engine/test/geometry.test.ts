import { describe, expect, it } from 'vitest';
import { circleHit, reflectWall, wallHit } from '@ricochet/engine/sdk';

const block = { x1: 10, y1: 10, x2: 20, y2: 20 };

describe('swept collisions', () => {
  it('hits a flat face at the disk contact time and preserves zero-radius sight lines', () => {
    expect(wallHit([block], 0, 15, 20, 0, 2)).toEqual({ t: 0.4, nx: -1, ny: 0, joint: false });
    expect(wallHit([block], 0, 15, 20, 0)).toEqual({ t: 0.5, nx: -1, ny: 0, joint: false });
    expect(wallHit([block], 0, 10, 20, 0)).toBeNull();
    expect(wallHit([block], 8, 15, -5, 0, 2)).toBeNull();
  });
  it('intersects the quarter circle and leaves an exactly tangent trajectory alone', () => {
    const hit = wallHit([block], 0, 0, 20, 20, 2)!;
    expect(hit.t).toBeCloseTo((10 - Math.SQRT2) / 20, 12);
    expect(hit.nx).toBeCloseTo(-Math.SQRT1_2, 12);
    expect(hit.ny).toBeCloseTo(-Math.SQRT1_2, 12);
    expect(hit.joint).toBe(false);
    expect(wallHit([block], 0, 8, 20, 0, 2)).toBeNull();
    expect(wallHit([block], 0, 0, 0, 0, 2)).toBeNull();
  });
  it('detects simultaneous blocking surfaces in either wall order', () => {
    const walls = [{ x1: 10, x2: 12, y1: -20, y2: 20 }, { x1: -20, x2: 20, y1: 10, y2: 12 }];
    const hit = wallHit(walls, 0, 0, 20, 20, 2)!;
    expect(hit).toEqual(wallHit([...walls].reverse(), 0, 0, 20, 20, 2));
    expect(hit.t).toBe(0.4);
    expect(hit.joint).toBe(true);
    expect(reflectWall(3, 6, hit)).toEqual({ vx: -3, vy: -6 });
  });
  it('reflects across an oblique normal without changing speed', () => {
    const flat = wallHit([block], 0, 15, 20, 0, 2)!;
    expect(reflectWall(3, 4, flat)).toEqual({ vx: -3, vy: 4 });
    const v = reflectWall(8, 1, { nx: -3, ny: -4, joint: false });
    expect(v.vx).toBeCloseTo(1.28, 12);
    expect(v.vy).toBeCloseTo(-7.96, 12);
    expect(Math.hypot(v.vx, v.vy)).toBeCloseTo(Math.hypot(8, 1), 12);
  });
  it('handles entry, overlap, tangency, rearward and out-of-interval circle sweeps', () => {
    expect(circleHit(0, 0, 10, 0, 5, 0, 2)).toBe(0.3);
    expect(circleHit(5, 0, 0, 0, 5, 0, 2)).toBe(0);
    expect(circleHit(0, 2, 10, 0, 5, 0, 2)).toBe(0.5);
    expect(circleHit(0, 0, -10, 0, 5, 0, 2)).toBe(Infinity);
    expect(circleHit(0, 0, 1, 0, 5, 0, 2)).toBe(Infinity);
    expect(circleHit(0, 0, 0, 0, 5, 0, 2)).toBe(Infinity);
  });
});
