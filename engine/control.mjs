import { cellAt, centerOf } from './maze.mjs';

const distanceTables = new WeakMap();

export function loadoutForLevel(level, rules) {
  return { level, maxShots: level === 1 ? rules.maxShots : rules.upgradedMaxShots, shotsPerFire: level === 3 ? 3 : 1 };
}

function navigationDistances(map, start) {
  let table = distanceTables.get(map);
  if (!table) { table = new Map(); distanceTables.set(map, table); }
  if (table.has(start)) return table.get(start);
  const distance = new Int16Array(map.links.length).fill(-1), queue = [start];
  distance[start] = 0;
  for (let i = 0; i < queue.length; i++) {
    for (const next of map.links[queue[i]]) {
      if (distance[next] !== -1) continue;
      distance[next] = distance[queue[i]] + 1;
      queue.push(next);
    }
  }
  table.set(start, distance);
  return distance;
}

export function placeControlPoint(map, tanks, level) {
  const routes = tanks.filter(t => t.alive).map(t => navigationDistances(map, cellAt(map, t.x, t.y)));
  let cell = 0, smallestSpread = Infinity, shortestTrip = Infinity;
  for (let id = 0; id < map.links.length; id++) {
    let near = Infinity, far = 0;
    for (const route of routes) {
      near = Math.min(near, route[id]);
      far = Math.max(far, route[id]);
    }
    const spread = far - near;
    // Stable cell order resolves an exact tie independently of player seating.
    if (spread < smallestSpread || (spread === smallestSpread && far < shortestTrip)) {
      cell = id; smallestSpread = spread; shortestTrip = far;
    }
  }
  return { level, cell, ...centerOf(map, cell), occupant: null, contested: false, heldTicks: 0 };
}

export function advanceControl(game) {
  const { controlPoint: point, rules, tanks } = game;
  let occupant = null, contested = false;
  if (!game.settling) {
    const radiusSq = rules.controlRadius ** 2;
    for (const tank of tanks) {
      if (!tank.alive || (tank.x - point.x) ** 2 + (tank.y - point.y) ** 2 > radiusSq) continue;
      if (occupant) { contested = true; occupant = null; break; }
      occupant = tank;
    }
  }
  const id = occupant?.id ?? null;
  if (id !== point.occupant || !occupant || occupant.level > point.level) point.heldTicks = 0;
  point.occupant = id;
  point.contested = contested;
  if (occupant && occupant.level <= point.level) point.heldTicks++;
  if (point.heldTicks === rules.captureTicks) {
    Object.assign(occupant, loadoutForLevel(point.level + 1, rules));
    point.heldTicks = 0;
    game.events.push({ type: 'upgrade', target: id, level: occupant.level, x: occupant.x, y: occupant.y });
  }

  // Finish the elapsed frame at the old site. The new site's first frame starts at 30.0 s.
  if (game.tick === rules.controlChangeTick && tanks.some(t => t.alive)) {
    game.controlPoint = placeControlPoint(game.map, tanks, 2);
  }
}
