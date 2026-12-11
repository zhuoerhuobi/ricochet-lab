import type { CreatedRoomDto, JoinedRoomDto } from '@ricochet/shared';

export type Preferences = {
  audioMuted: boolean;
  bgmEnabled: boolean;
  screenShake: boolean;
  touchControlMode: 'joystick' | 'dpad';
};
export type RoomKeys = {
  host: string | null;
  seat: string | null;
  seatId: string | null;
  spectator: string | null;
};
export const defaults: Preferences = {
  audioMuted: false,
  bgmEnabled: false,
  screenShake: true,
  touchControlMode: 'joystick',
};
const listeners = new Set<() => void>();
export const onPreference = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export const storage = {
  pilotToken: () => localStorage.getItem('pilotToken'),
  savePilot: (token: string) => localStorage.setItem('pilotToken', token),
  room(id: string): RoomKeys {
    const get = (key: string) => sessionStorage.getItem('room:' + id + ':' + key);
    return { host: get('host'), seat: get('seat'), seatId: get('seatId'), spectator: get('spectator') };
  },
  setRoom(id: string, patch: Partial<RoomKeys>) {
    for (const [key, value] of Object.entries(patch)) {
      const name = 'room:' + id + ':' + key;
      if (value == null) sessionStorage.removeItem(name);
      else sessionStorage.setItem(name, value);
    }
  },
  remember(result: CreatedRoomDto | JoinedRoomDto | (CreatedRoomDto & JoinedRoomDto)) {
    const patch: Partial<RoomKeys> = {};
    if ('hostToken' in result) patch.host = result.hostToken;
    if ('seatToken' in result) {
      if (result.seatId) Object.assign(patch, { seat: result.seatToken, seatId: result.seatId });
      else patch.spectator = result.seatToken;
    }
    storage.setRoom(result.room.id, patch);
  },
  preference<K extends keyof Preferences>(key: K): Preferences[K] {
    const raw = localStorage.getItem(key);
    if (key === 'touchControlMode') return (raw === 'dpad' ? 'dpad' : 'joystick') as Preferences[K];
    return (raw === 'true' ? true : raw === 'false' ? false : defaults[key]) as Preferences[K];
  },
  prefer<K extends keyof Preferences>(key: K, value: Preferences[K]) {
    localStorage.setItem(key, String(value));
    listeners.forEach(fn => fn());
  },
};
