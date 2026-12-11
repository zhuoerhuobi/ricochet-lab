import { fingerprint, type GameState } from '@ricochet/engine';
import type { ReplayRoundV2 } from '@ricochet/shared';

export function roundRecord(game: GameState, rotation: number, inputs: number[][]): ReplayRoundV2 {
  return {
    version: '2.0', modeId: game.mode.id, modeConfig: { ...game.modeConfig }, roundIndex: 0, seed: game.map.seed, rotation,
    mapStyle: game.map.style, bots: game.tanks.map(t => ({ id: String(t.id), name: 'Seat ' + t.id, avatar: null, kind: 'bot' })),
    ticks: game.tick, hz: game.rules.hz, digest: fingerprint(game), outcome: { ...game.outcome! },
    eliminations: [...game.eliminations], stats: game.tanks.map(t => ({ ...t.stats, level: t.level, alive: t.alive })), inputs,
  };
}
