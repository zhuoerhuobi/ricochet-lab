import { Worker } from 'node:worker_threads';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LiveFrameDto, MatchReportV2, ReplayRoundV2, RoomWsServerEvent } from '@ricochet/shared';
import type { Work } from '../matches.js';

export interface Assignment { work: Work; lane?: number; lanes?: number }
export interface RoundMessage { type: 'round'; round: MatchReportV2['rounds'][number]; bots: ReplayRoundV2['bots'] }
export type RoomMessage = RoundMessage | { type: 'ready'; start: Extract<RoomWsServerEvent, { type: 'start' }>; frame: LiveFrameDto }
  | { type: 'frame'; frame: LiveFrameDto };
export type Control = { type: 'cancel' } | { type: 'input'; side: number; action: number };

export function spawnRunner(name: 'room' | 'training', assignment: Assignment) {
  const source = import.meta.url.endsWith('.ts');
  const url = new URL(source ? '../../dev-worker.mjs' : './' + name + '-worker.js', import.meta.url);
  return new Worker(url, { workerData: { ...assignment, name }, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 } });
}

// Workers write the large input timeline locally. Only the compact report metadata crosses the thread boundary.
export function saveReplay(work: Work, replay: ReplayRoundV2): RoundMessage {
  writeFileSync(join(work.stage, 'replays', (replay.roundIndex + 1) + '.json'), JSON.stringify(replay));
  const { version, modeId, modeConfig, bots, hz, inputs, ...round } = replay;
  return { type: 'round', round, bots };
}
