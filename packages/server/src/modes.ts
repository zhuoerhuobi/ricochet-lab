import { randomInt } from 'node:crypto';
import { getMode, hasMode, listModes } from '@ricochet/engine';
import { DEFAULT_MODE_ID, type ModeInfoDto } from '@ricochet/shared';
import { ApiError } from './errors.js';

export const newSeed = () => randomInt(0x1_0000_0000);
export function modeId(id = DEFAULT_MODE_ID as string) {
  if (!hasMode(id)) throw new ApiError(400, 'UNKNOWN_MODE', 'Unknown mode: ' + id);
  return id;
}
export function modeOptions(id?: string, config?: Record<string, unknown>) {
  const mode = getMode(modeId(id));
  return { modeId: mode.id, modeConfig: { ...mode.defaultConfig, ...config } };
}
export function modes(): ModeInfoDto[] {
  return listModes().map(({ id, name, playerRange, defaultConfig }) => ({ id, name, playerRange, defaultConfig }));
}
