import { describe, expect, it } from 'vitest';
import { CELL, MAZE_STYLES, cellAt, centerOf, createMaze, mazeDimensions, mazeStyle, randomFrom } from '@ricochet/engine';

describe('seeded maze', () => {
  it('reproduces the 5.0 PRNG sequence, layout and spawns', () => {
    const random = randomFrom(0);
    expect([random(), random(), random()].map(v => v * 2 ** 32)).toEqual([1144304738, 1416247, 958946056]);
    for (const [seed, style, spawns] of [
      [0, 'crossroads', [30, 28]], [1, 'symmetric', [1, 33]], [0xffffffff, 'courtyard', [2, 60]],
    ] as const) {
      expect(mazeStyle(seed)).toBe(style);
      const map = createMaze(seed);
      expect(map).toEqual(createMaze(seed));
      expect(map.style).toBe(style);
      expect(map.spawns).toEqual(spawns);
      expect(Object.isFrozen(map.links[0])).toBe(true);
    }
  });
  it.each([2, 3, 4, 5, 6])('builds connected small and large layouts for %i players in every style', players => {
    for (const seed of [0x7fffffff, 0x80000000]) {
      const large = seed >= 0x80000000;
      const size = players === 2 ? (large ? [9, 7] : [7, 5]) : large || players > 4 ? [13, 8] : [9, 7];
      expect(mazeDimensions(seed, players)).toEqual(size);
      for (const style of MAZE_STYLES) {
        const map = createMaze(seed, players, undefined, style);
        expect([map.cols, map.rows, map.cell]).toEqual([...size, CELL]);
        expect(map.spawns).toHaveLength(players);
        expect(new Set(map.spawns).size).toBe(players);
        const reachable = new Set([map.spawns[0]!]);
        for (const cell of reachable) for (const adjacent of map.links[cell]!) reachable.add(adjacent);
        expect(reachable.size).toBe(map.cols * map.rows);
        for (const spawn of map.spawns) {
          expect(reachable.has(spawn)).toBe(true);
          const { x, y } = centerOf(map, spawn);
          expect(cellAt(map, x, y)).toBe(spawn);
        }
        if (style === 'symmetric') {
          const flip = (i: number) => map.links.length - 1 - i;
          for (const [i, row] of map.links.entries()) for (const j of row) expect(map.links[flip(i)]).toContain(flip(j));
        }
      }
    }
  });
  it('clamps lookup coordinates at the map boundary', () => {
    const map = createMaze(3);
    expect(cellAt(map, -1, -1)).toBe(0);
    expect(cellAt(map, map.width, map.height)).toBe(map.rows * map.cols - 1);
  });
});
