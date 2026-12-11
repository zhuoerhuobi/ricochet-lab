import type { GameOutcome, ZoneState } from '@ricochet/shared';

export const TANK_COLORS = ['#ff955e', '#79dac4', '#d5aff7', '#f3d77a', '#81bcfb', '#f894b3'];
export const slotLabel = (id: number) => String.fromCharCode(65 + id);
export const HIT_EFFECT_TICKS = 42;
export const TANK_PALETTES = [
  { light: '#ffcc96', paint: '#e1824e', shade: '#9f4f2d', rim: '#ffc593' },
  { light: '#beffdc', paint: '#66b9a6', shade: '#376e65', rim: '#a4f3d9' },
  { light: '#f1ddff', paint: '#b28bd6', shade: '#654688', rim: '#e3c6fb' },
  { light: '#fff0b0', paint: '#cdb456', shade: '#7b6b32', rim: '#ffe18c' },
  { light: '#c4e4ff', paint: '#679ed5', shade: '#3b5e89', rim: '#a8d4ff' },
  { light: '#ffd5e5', paint: '#d67398', shade: '#884260', rim: '#ffaac9' },
];
export const WRECK_PALETTE = { light: '#626457', paint: '#42473b', shade: '#292f29', rim: '#555b4c' };
export type Roster = readonly { name: string; avatar?: string | null }[];
export function reasonLabel(reason: GameOutcome['reason']) {
  return {
    direct: '直击击毁',
    ricochet: '反弹击毁',
    self: '自伤出局',
    mutual: '全员出局',
    timeout: '时间耗尽',
  }[reason];
}
export const gridAddress = (cell: number, cols: number) =>
  slotLabel(cell % cols) + (Math.floor(cell / cols) + 1);
export function controlZoneStatus(zones: readonly ZoneState[], cols: number, roster: Roster, ended = false) {
  const z = zones.find(item => item.kind === 'control_point') ?? zones[0];
  if (!z) return '无活动区域';
  const state = ended
    ? '争夺结束'
    : z.contested
      ? '争夺中'
      : z.occupant === null
        ? '待占领'
        : (roster[z.occupant]?.name ?? slotLabel(z.occupant)) +
          (z.heldTicks
            ? ' · ' + Math.floor((100 * z.heldTicks) / Math.max(1, z.targetTicks)) + '%'
            : ' 驻守');
  return (
    (z.kind === 'control_point' ? (z.level === 1 ? 'Ⅰ' : 'Ⅱ') + ' 级据点' : z.kind) +
    ' · ' +
    gridAddress(z.cell, cols) +
    ' · ' +
    state
  );
}
export function clockLabel(tick: number, limit: number, hz: number) {
  const seconds = Math.max(0, Math.ceil((limit - tick) / hz));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
