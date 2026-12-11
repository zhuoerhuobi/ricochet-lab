import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BASE_RULES } from '@ricochet/engine';
import type { GameOutcome, LiveFrameDto, RoomDetailDto, RoomSummaryDto } from '@ricochet/shared';
import { FieldFeed } from '../renderer/feed';
import { onPreference, storage, type Preferences } from './storage';
import { lobbySocket, roomSocket, type LinkState } from './ws';

export function usePreference<K extends keyof Preferences>(key: K) {
  return useSyncExternalStore(onPreference, () => storage.preference(key));
}
export function useLobbyRooms() {
  const [rooms, setRooms] = useState<RoomSummaryDto[]>([]),
    [state, setState] = useState<LinkState>('connecting');
  useEffect(() => {
    const client = lobbySocket(setRooms, { state: setState });
    return client.close;
  }, []);
  return { rooms, state };
}
export function useHud(feed: FieldFeed) {
  const [frame, setFrame] = useState<LiveFrameDto>();
  useEffect(() => {
    let last = -Infinity;
    function update() {
      const now = performance.now();
      if (!feed.previous || feed.frame?.outcome || now - last >= 100) {
        setFrame(feed.frame);
        last = now;
      }
    }
    update();
    feed.changes.add(update);
    return () => {
      feed.changes.delete(update);
    };
  }, [feed]);
  return frame;
}
export function useRoomStream(id: string | null, token: string | null) {
  const [feed] = useState(() => new FieldFeed()),
    client = useRef<ReturnType<typeof roomSocket> | null>(null);
  const [room, setRoom] = useState<RoomDetailDto | null>(null),
    [state, setState] = useState<LinkState>('connecting');
  const [done, setDone] = useState<{ matchId: string; outcome: GameOutcome } | null>(null);
  const [error, setError] = useState(''),
    [denied, setDenied] = useState(0);
  const [roomToken, setRoomToken] = useState<string | null>(null),
    [deniedToken, setDeniedToken] = useState<string | null>(null);
  useEffect(() => {
    setRoom(null);
    setDone(null);
    setError('');
    setDenied(0);
    setState('connecting');
    feed.map = undefined;
    feed.frame = feed.previous = undefined;
    feed.events = [];
    if (!id) return;
    const c = (client.current = roomSocket(
      id,
      token,
      e => {
        if (e.type === 'room') {
          setRoom(e.room);
          setRoomToken(token);
          feed.roster = e.room.seats;
          if (e.room.status === 'waiting') {
            setDone(null);
            feed.map = undefined;
            feed.frame = feed.previous = undefined;
          }
        } else if (e.type === 'start') {
          feed.stage(e.map, BASE_RULES, e.modeConfig);
          setDone(null);
          setError('');
        } else if (e.type === 'frame') feed.push(e.frame);
        else if (e.type === 'done') setDone({ matchId: e.matchId, outcome: e.outcome });
        else setError(e.error.message);
      },
      {
        state: setState,
        denied: code => {
          setDeniedToken(token);
          setDenied(code);
        },
        error: setError,
      },
    ));
    return () => {
      c.close();
      client.current = null;
    };
  }, [id, token, feed]);
  return { client, feed, room, state, done, error, denied, roomToken, deniedToken };
}
