import type { DeepReadonly, GameEvent, GameOutcome } from '@ricochet/shared';

export function timeLabel(tick: number, hz: number) {
  const tenths = Math.floor((Math.max(0, tick) * 10) / hz);
  return (
    [Math.floor(tenths / 600), Math.floor(tenths / 10) % 60].map(n => String(n).padStart(2, '0')).join(':') +
    '.' +
    (tenths % 10)
  );
}
export function roundNumber(raw: string | null, count: number) {
  const n = raw && /^\d+$/.test(raw) ? Number(raw) : 1;
  return Math.max(1, Math.min(count, n));
}
export const leadIn = (tick: number) => Math.max(0, tick - 90);
export const markers = (events: DeepReadonly<GameEvent[]>) =>
  events.filter(e => e.type === 'hit' || e.type === 'upgrade' || e.type === 'zone_change');
export const roundResult = (winner: GameOutcome['winner'], side: number) =>
  winner === null ? '平' : winner === side ? '胜' : '负';
