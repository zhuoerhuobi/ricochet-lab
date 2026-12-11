import type { ActionInput, MatchReportV2, ObservationV2, ReplayRoundV2 } from '@ricochet/shared';

export interface BotHandle {
  readonly name: string;
  readonly sha256: string;
  packed(view: ObservationV2): number;
  dispose(): void;
}

interface Seat { id: string; name: string; avatar?: string | null }
export type RuntimeEntrant = Seat & (
  | { kind: 'human' }
  | { kind: 'bot'; runtime: 'quickjs'; source: string }
  | { kind: 'bot'; runtime: 'module'; modulePath: string }
);

export interface RoundOptions {
  entrants: readonly RuntimeEntrant[];
  /** Base match seed. Index zero uses this seed unchanged. */
  seed: number;
  roundIndex?: number;
  modeId?: string;
  modeConfig?: Record<string, unknown>;
}
/** Seat-indexed changes. Omitted seats keep their last input. */
export type HumanInputs = readonly (ActionInput | number | undefined)[];
export interface BatchMatchOptions extends Omit<RoundOptions, 'roundIndex'> {
  id: string;
  startedAt: string;
  rounds: number;
  jobs?: number;
  onProgress?: (completed: number, total: number) => void;
}
export interface BatchMatchResult { report: MatchReportV2; rounds: ReplayRoundV2[] }
export interface ValidationOptions {
  trial?: boolean; seed?: number; timeoutMs?: number; modeId?: string;
  opponent?: Extract<RuntimeEntrant, { kind: 'bot' }>;
}
export type StrategyValidationResult =
  | { ok: true; sha256: string; round?: ReplayRoundV2 }
  | { ok: false; error: string };
export type StrategyTrialResult = Extract<StrategyValidationResult, { ok: false }> | { ok: true; sha256: string; round: ReplayRoundV2 };
