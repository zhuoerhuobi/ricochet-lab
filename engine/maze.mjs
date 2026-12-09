export const CELL = 64;
export const COLS = 12;
export const ROWS = 7;
const WALL_HALF = 3.5;

export function randomFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let n = Math.imul(state ^ (state >>> 15), 1 | state);
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

export function pairSeed(seed, pair) {
  // An odd multiplier permutes the 32-bit seed space. Both legs use the same value.
  return (seed + Math.imul(pair, 0x9e3779b1)) >>> 0;
}

export function createMaze(seed, players = 2, [cols, rows] = [COLS, ROWS]) {
  const random = randomFrom(seed);
  const count = cols * rows;
  const parent = Array.from({ length: count }, (_, i) => i);
  const links = Array.from({ length: count }, () => []);
  const edges = [];
  for (let i = 0; i < count; i++) {
    if (i % cols < cols - 1) edges.push([i, i + 1]);
    if (i + cols < count) edges.push([i, i + cols]);
  }
  for (let i = edges.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [edges[i], edges[j]] = [edges[j], edges[i]];
  }
  function root(i) {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  }
  for (const [a, b] of edges) {
    const first = root(a), second = root(b);
    if (first === second && random() >= 0.30) continue;
    parent[first] = second;
    links[a].push(b);
    links[b].push(a);
  }

  // Merge adjoining runs. Rendering, path planning and collision use the same walls.
  const walls = [];
  function scan(lines, cells, closed, horizontal) {
    for (let line = 0; line <= lines; line++) {
      let start = -1;
      for (let i = 0; i <= cells; i++) {
        if (i < cells && closed(line, i)) {
          if (start === -1) start = i;
        } else if (start !== -1) {
          const fixed = line * CELL, from = start * CELL, to = i * CELL;
          const x1 = horizontal ? from : fixed, x2 = horizontal ? to : fixed;
          const y1 = horizontal ? fixed : from, y2 = horizontal ? fixed : to;
          walls.push(Object.freeze({
            x1: x1 - WALL_HALF, y1: y1 - WALL_HALF,
            x2: x2 + WALL_HALF, y2: y2 + WALL_HALF, horizontal,
          }));
          start = -1;
        }
      }
    }
  }
  scan(rows, cols, (y, x) => y === 0 || y === rows || !links[y * cols + x].includes((y - 1) * cols + x), true);
  scan(cols, rows, (x, y) => x === 0 || x === cols || !links[y * cols + x].includes(y * cols + x - 1), false);

  // Pick a distant second start by corridor distance.
  const start = Math.floor(random() * count);
  function distancesFrom(cell) {
    const distance = Array(count).fill(-1), queue = [cell];
    distance[cell] = 0;
    for (let k = 0; k < queue.length; k++) {
      for (const next of links[queue[k]]) {
        if (distance[next] !== -1) continue;
        distance[next] = distance[queue[k]] + 1;
        queue.push(next);
      }
    }
    return { distance, queue };
  }
  const { distance, queue } = distancesFrom(start);
  const far = queue.filter(id => distance[id] >= distance[queue.at(-1)] - 1);
  const end = far[Math.floor(random() * far.length)];
  const spawns = [start, end];
  if (players > 2) {
    const nearest = distancesFrom(end).distance.map((value, cell) => Math.min(value, distance[cell]));
    while (spawns.length < players) {
      const farthest = Math.max(...nearest);
      const candidates = queue.filter(cell => nearest[cell] === farthest);
      const cell = candidates[Math.floor(random() * candidates.length)];
      spawns.push(cell);
      distancesFrom(cell).distance.forEach((value, id) => { nearest[id] = Math.min(nearest[id], value); });
    }
  }
  return Object.freeze({
    seed, cols, rows, cell: CELL, width: cols * CELL, height: rows * CELL,
    links: Object.freeze(links.map(row => Object.freeze(row))),
    walls: Object.freeze(walls), spawns: Object.freeze(spawns),
  });
}

export function centerOf(map, id) {
  return { x: ((id % map.cols) + 0.5) * map.cell, y: (Math.floor(id / map.cols) + 0.5) * map.cell };
}

export function cellAt(map, x, y) {
  const col = Math.max(0, Math.min(map.cols - 1, Math.floor(x / map.cell)));
  const row = Math.max(0, Math.min(map.rows - 1, Math.floor(y / map.cell)));
  return row * map.cols + col;
}
