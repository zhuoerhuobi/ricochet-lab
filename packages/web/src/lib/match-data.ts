import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { MatchSummaryDto } from '@ricochet/shared';
import { api, messageOf, type ListedMatch } from './api';
import { lobbySocket, type LinkState } from './ws';

export function useResource<T>(key: string | null, load: () => Promise<T>) {
  const loader = useRef(load);
  loader.current = load;
  const [revision, reload] = useReducer(n => n + 1, 0);
  const [result, set] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    let current = true;
    if (key !== null)
      void loader
        .current()
        .then(data => {
          if (current) set({ key, data });
        })
        .catch(e => {
          if (current) set({ key, error: messageOf(e) });
        });
    return () => {
      current = false;
    };
  }, [key, revision]);
  return { ...(result?.key === key ? result : {}), reload };
}

export const unfinished = (m: MatchSummaryDto) => m.status === 'queued' || m.status === 'running';
export const kindLabel = { training: '批量训练', room: '联机房', quick: '快速开战', ranked: '排位' };
export const statusLabel = { queued: '排队中', running: '进行中', complete: '已完成', failed: '失败' };

// Take a fresh snapshot on connection/reconnection. Merge events received during the GET
// so an older HTTP snapshot cannot put a finished job back into the running state.
export function useMatchList(pilotId?: string) {
  const [rows, setRows] = useState<ListedMatch[]>([]),
    [ready, setReady] = useState(false);
  const [error, setError] = useState(''),
    [link, setLink] = useState<LinkState>('connecting');
  const refresh = useRef<() => void>(() => {});
  const reload = useCallback(() => refresh.current(), []);
  useEffect(() => {
    let alive = true,
      pending = false,
      again = false,
      online = false;
    let rows = new Map<string, ListedMatch>(),
      changes = new Map<string, MatchSummaryDto>();
    setRows([]);
    setReady(false);
    setError('');
    const publish = () => setRows([...rows.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)));
    function merge(m: MatchSummaryDto) {
      rows.set(m.id, { ...m, owned: rows.get(m.id)?.owned ?? false });
    }
    async function load() {
      if (!alive) return;
      if (pending) {
        again = true;
        return;
      }
      pending = true;
      changes = new Map();
      try {
        const snapshot = await api.matches();
        if (!alive) return;
        rows = new Map(snapshot.map(m => [m.id, m]));
        for (const m of changes.values()) {
          const http = rows.get(m.id);
          if (!http || (unfinished(http) && http.done <= m.done)) merge(m);
        }
        publish();
        setReady(true);
        setError('');
      } catch (e) {
        if (alive) setError(messageOf(e));
      } finally {
        pending = false;
        if (again && alive) {
          again = false;
          void load();
        }
      }
    }
    refresh.current = () => void load();
    const socket = lobbySocket(() => {}, {
      state(s) {
        online = s === 'online';
        setLink(s);
        if (online) void load();
      },
      match(m) {
        const isNew = !rows.has(m.id);
        if (pending) changes.set(m.id, m);
        merge(m);
        publish();
        if (isNew) void load();
      },
    });
    void load();
    // The protocol broadcasts changes but not deletions. Reconcile those too.
    let pulses = 0;
    const timer = window.setInterval(() => {
      if (!online || ++pulses % 6 === 0) void load();
    }, 2000);
    return () => {
      alive = false;
      socket.close();
      clearInterval(timer);
      refresh.current = () => {};
    };
  }, [pilotId]);
  return { rows, ready, error, link, reload };
}

export function useMatchJob(id: string) {
  const [job, setJob] = useState<MatchSummaryDto>(),
    [error, setError] = useState('');
  const [revision, retry] = useReducer(n => n + 1, 0);
  useEffect(() => {
    setJob(undefined);
    setError('');
    if (!id) return;
    let alive = true,
      online = false,
      timer = 0,
      latest: MatchSummaryDto | undefined;
    function accept(m: MatchSummaryDto) {
      if (
        !alive ||
        m.id !== id ||
        (latest &&
          (!unfinished(latest) ||
            (unfinished(m) &&
              (m.done < latest.done || (latest.status === 'running' && m.status === 'queued')))))
      )
        return;
      latest = m;
      setJob(m);
      setError('');
      if (!unfinished(m)) {
        clearTimeout(timer);
        socket.close();
      }
    }
    const socket = lobbySocket(() => {}, {
      state(s) {
        online = s === 'online';
      },
      match: accept,
    });
    async function poll() {
      try {
        accept(await api.match(id));
      } catch (e) {
        if (alive && (!latest || unfinished(latest))) setError(messageOf(e));
        return;
      }
      if (alive && latest && unfinished(latest)) timer = window.setTimeout(poll, online ? 8000 : 1200);
    }
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
      socket.close();
    };
  }, [id, revision]);
  return { job: job?.id === id ? job : undefined, error, retry };
}
