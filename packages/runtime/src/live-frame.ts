import type { GameEvent, GameState } from '@ricochet/engine';
import type { LiveFrameDto } from '@ricochet/shared';

export function extractLiveFrame(game: GameState, events: readonly GameEvent[] = game.events): LiveFrameDto {
  const tanks = game.tanks.map(t => ({
    id: t.id, team: t.team, x: t.x, y: t.y, vx: t.vx, vy: t.vy, heading: t.heading, headingDelta: t.headingDelta,
    cooldown: t.cooldown, alive: t.alive, level: t.level, maxShots: t.maxShots, shotsPerFire: t.shotsPerFire,
    distance: t.stats.distance, effects: t.effects,
  }));
  // The engine reuses the event array and mutates bullets/zones on the very next tick.
  return structuredClone({ tick: game.tick, tanks, bullets: game.bullets, zones: game.zones, pickups: game.pickups,
    settling: game.settling, outcome: game.outcome, events: [...events] });
}
