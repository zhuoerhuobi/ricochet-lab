import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/lib/api';
import { storage } from '../src/lib/storage';
import type { RoomDetailDto } from '@ricochet/shared';

const memory = () => {
  const entries = new Map<string, string>();
  return {
    getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => entries.set(k, v),
    removeItem: (k: string) => entries.delete(k),
  };
};
beforeEach(() => {
  vi.stubGlobal('localStorage', memory());
  vi.stubGlobal('sessionStorage', memory());
});
afterEach(() => vi.unstubAllGlobals());
const room: RoomDetailDto = {
  id: 'r',
  name: 'Arena',
  modeId: 'control-point-ffa',
  capacity: 2,
  createdAt: 'now',
  status: 'waiting',
  occupied: 0,
  locked: false,
  seed: 0,
  modeConfig: {},
  seats: [],
  matchId: null,
};
describe('browser session and REST credentials', () => {
  it('restores the host, driving seat and spectator independently per room', () => {
    storage.remember({ room, hostToken: 'host', seatId: 'A', seatToken: 'seat' });
    storage.remember({ room, seatId: null, seatToken: 'watch' });
    expect(storage.room('r')).toEqual({ host: 'host', seat: 'seat', seatId: 'A', spectator: 'watch' });
    storage.setRoom('r', { seat: null, seatId: null });
    expect(storage.room('r').host).toBe('host');
    expect(storage.room('other').spectator).toBeNull();
  });
  it('defaults to joystick and keeps music independent of mute', () => {
    expect(storage.preference('touchControlMode')).toBe('joystick');
    storage.prefer('touchControlMode', 'dpad');
    storage.prefer('bgmEnabled', true);
    storage.prefer('audioMuted', true);
    expect(storage.preference('touchControlMode')).toBe('dpad');
    expect(storage.preference('bgmEnabled')).toBe(true);
  });
  it('uses a pilot bearer by default and only the supplied host bearer for room actions', async () => {
    storage.savePilot('pilot');
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json(room)));
    vi.stubGlobal('fetch', fetch);
    await api.room('r');
    await api.roomAction('r', 'start', 'host');
    expect(fetch.mock.calls[0]![1].headers.get('Authorization')).toBe('Bearer pilot');
    expect(fetch.mock.calls[1]![1].headers.get('Authorization')).toBe('Bearer host');
    expect(storage.pilotToken()).toBe('pilot');
  });
  it('preserves status, code and server message on API errors', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: { code: 'FORBIDDEN', message: 'wrong seat' } }, { status: 403 }),
    );
    await expect(api.room('r')).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 403,
      code: 'FORBIDDEN',
      message: 'wrong seat',
    });
  });
});
