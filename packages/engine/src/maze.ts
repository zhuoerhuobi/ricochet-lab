import type { DeepReadonly, MazeMap, MazeStyle, WallRect } from '@ricochet/shared';
import { freezeData } from './data.js';
import { wallHit } from './geometry.js';

export const CELL = 64;
const WALL_HALF = 3.5;
export const MAZE_STYLES = Object.freeze(['crossroads', 'courtyard', 'symmetric'] as const);
export type ArenaMap = DeepReadonly<MazeMap>;

export function randomFrom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = Math.imul(state ^ (state >>> 15), 1 | state);
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}
export function mazeStyle(seed: number): MazeStyle {
  return MAZE_STYLES[Math.floor(randomFrom(seed ^ 0xbb67ae85)() * MAZE_STYLES.length)]!;
}
export function mazeDimensions(seed: number, players: number): [number, number] {
  const large = seed >= 0x80000000;
  return players === 2 ? (large ? [9, 7] : [7, 5]) : players > 4 || large ? [13, 8] : [9, 7];
}
export function centerOf(map: Pick<MazeMap, 'cols' | 'cell'>, id: number) {
  return { x: ((id % map.cols) + 0.5) * map.cell, y: (Math.floor(id / map.cols) + 0.5) * map.cell };
}
export function cellAt(map: Pick<MazeMap, 'cols' | 'rows' | 'cell'>, x: number, y: number) {
  const col = Math.max(0, Math.min(map.cols - 1, Math.floor(x / map.cell)));
  const row = Math.max(0, Math.min(map.rows - 1, Math.floor(y / map.cell)));
  return row * map.cols + col;
}

export function createMaze(seed: number, players = 2, [cols, rows] = mazeDimensions(seed, players), style = mazeStyle(seed)): ArenaMap {
  const random = randomFrom(seed);
  const count = cols * rows;
  const parent = Array.from({ length: count }, (_, i) => i);
  const links = Array.from({ length: count }, (): number[] => []);
  const edges: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    if (i % cols < cols - 1) edges.push([i, i + 1]);
    if (i + cols < count) edges.push([i, i + cols]);
  }
  for (let i = edges.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [edges[i], edges[j]] = [edges[j]!, edges[i]!];
  }
  function root(i: number) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  }
  function connect(a: number, b: number) {
    parent[root(a)] = root(b);
    links[a]!.push(b);
    links[b]!.push(a);
  }
  const mirror = (cell: number) => count - 1 - cell;
  if (style === 'crossroads') {
    const x = Math.floor(cols / 2), y = Math.floor(rows / 2);
    for (let c = 1; c < cols - 2; c++) connect(y * cols + c, y * cols + c + 1);
    for (let r = 1; r < rows - 2; r++) connect(r * cols + x, (r + 1) * cols + x);
  }
  if (style === 'courtyard') {
    const x = Math.floor(random() * 2), y = Math.floor(random() * 2);
    const courtWidth = cols >= 9 ? 3 : 2;
    for (const [left, top] of [[x, y], [cols - courtWidth - x, rows - 2 - y]] as const) {
      for (let c = left; c < left + courtWidth; c++) {
        const cell = top * cols + c;
        connect(cell, cell + cols);
        if (c < left + courtWidth - 1) {
          connect(cell, cell + 1);
          connect(cell + cols, cell + cols + 1);
        }
      }
    }
  }
  const extraOpening = style === 'courtyard' ? 0.18 : style === 'crossroads' ? 0.22 : 0.30;
  for (const [a, b] of edges) {
    if (links[a]!.includes(b)) continue;
    if (root(a) === root(b) && random() >= extraOpening) continue;
    connect(a, b);
    if (style === 'symmetric' && !links[mirror(a)]!.includes(mirror(b))) connect(mirror(a), mirror(b));
  }

  const walls: WallRect[] = [];
  function scan(lines: number, cells: number, closed: (line: number, i: number) => boolean, horizontal: boolean) {
    for (let line = 0; line <= lines; line++) {
      let start = -1;
      for (let i = 0; i <= cells; i++) {
        if (i < cells && closed(line, i)) {
          if (start === -1) start = i;
        } else if (start !== -1) {
          const fixed = line * CELL, from = start * CELL, to = i * CELL;
          const x1 = horizontal ? from : fixed, x2 = horizontal ? to : fixed;
          const y1 = horizontal ? fixed : from, y2 = horizontal ? fixed : to;
          walls.push({ x1: x1 - WALL_HALF, y1: y1 - WALL_HALF, x2: x2 + WALL_HALF, y2: y2 + WALL_HALF, horizontal });
          start = -1;
        }
      }
    }
  }
  scan(rows, cols, (y, x) => y === 0 || y === rows || !links[y * cols + x]!.includes((y - 1) * cols + x), true);
  scan(cols, rows, (x, y) => x === 0 || x === cols || !links[y * cols + x]!.includes(y * cols + x - 1), false);

  function distancesFrom(cell: number) {
    const distance = new Array<number>(count).fill(-1), queue = [cell];
    distance[cell] = 0;
    for (let k = 0; k < queue.length; k++) {
      const from = queue[k]!;
      for (const next of links[from]!) {
        if (distance[next] !== -1) continue;
        distance[next] = distance[from]! + 1;
        queue.push(next);
      }
    }
    return distance;
  }

  const candidates = links.map((_, cell) => cell).filter(cell => links[cell]!.length >= 2);
  const center = (cell: number) => centerOf({ cols, cell: CELL }, cell);
  function sheltered(a: number, b: number) {
    const p = center(a), q = center(b);
    return Boolean(wallHit(walls, p.x, p.y, q.x - p.x, q.y - p.y));
  }
  let spawns: number[];
  if (style === 'symmetric' && players === 2) {
    const opposite = candidates.filter(cell => cell < mirror(cell));
    const covered = opposite.filter(cell => sheltered(cell, mirror(cell)));
    const choices = covered.length ? covered : opposite;
    const awayFromMiddle = choices.filter(cell => {
      const p = center(cell), q = center(mirror(cell));
      return Math.abs(p.x - q.x) + Math.abs(p.y - q.y) >= CELL * Math.min(cols, rows);
    });
    const pool = awayFromMiddle.length ? awayFromMiddle : choices;
    const start = pool[Math.floor(random() * pool.length)]!;
    spawns = [start, mirror(start)];
  } else {
    spawns = [candidates[Math.floor(random() * candidates.length)]!];
    const nearest = distancesFrom(spawns[0]!);
    while (spawns.length < players) {
      let best = -Infinity, options: number[] = [];
      for (const cell of candidates) {
        if (nearest[cell] === 0) continue;
        const cover = spawns.reduce((sum, start) => sum + Number(sheltered(start, cell)), 0);
        const score = nearest[cell]! + cover * 4;
        if (score > best) { best = score; options = []; }
        if (score === best) options.push(cell);
      }
      const chosen = options[Math.floor(random() * options.length)]!;
      spawns.push(chosen);
      distancesFrom(chosen).forEach((d, i) => { nearest[i] = Math.min(nearest[i]!, d); });
    }
  }
  return freezeData({ seed, style, cols, rows, cell: CELL, width: cols * CELL, height: rows * CELL, walls, links, spawns });
}
