import {
  LobbyWsServerEvent,
  RoomWsServerEvent,
  type ActionInput,
  type MatchSummaryDto,
  type RoomSummaryDto,
} from '@ricochet/shared';

export type LinkState = 'connecting' | 'online' | 'reconnecting' | 'closed';
type Hooks = { state?(state: LinkState): void; denied?(code: number): void; error?(message: string): void };
function connect(path: string, receive: (value: unknown) => void, hooks: Hooks) {
  let socket: WebSocket | undefined,
    timer = 0,
    attempt = 0,
    disposed = false;
  function open() {
    hooks.state?.(attempt ? 'reconnecting' : 'connecting');
    socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + path);
    socket.onopen = () => {
      attempt = 0;
      hooks.state?.('online');
    };
    socket.onmessage = e => {
      try {
        receive(JSON.parse(e.data));
      } catch {
        hooks.error?.('无法读取服务器消息');
      }
    };
    socket.onclose = e => {
      if (disposed) return;
      if ([1000, 4403, 4404].includes(e.code)) {
        hooks.state?.('closed');
        if (e.code !== 1000) hooks.denied?.(e.code);
        return;
      }
      hooks.state?.('reconnecting');
      timer = window.setTimeout(open, Math.min(8000, 300 * 2 ** attempt++));
    };
  }
  open();
  return {
    send(value: unknown) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(value));
      return true;
    },
    close() {
      disposed = true;
      clearTimeout(timer);
      if (socket) {
        socket.onclose = socket.onmessage = null;
        // A still-opening socket can be closed cleanly once the handshake completes.
        if (socket.readyState === WebSocket.CONNECTING) {
          const s = socket;
          s.onopen = () => s.close();
        } else socket.close();
      }
    },
  };
}
export function lobbySocket(update: (rooms: RoomSummaryDto[]) => void, hooks: Hooks & { match?(m: MatchSummaryDto): void } = {}) {
  let rooms: RoomSummaryDto[] = [];
  return connect(
    '/ws/lobby',
    value => {
      const e = LobbyWsServerEvent.parse(value);
      if (e.type === 'rooms') rooms = e.rooms;
      else if (e.type === 'room_removed') rooms = rooms.filter(r => r.id !== e.roomId);
      else if (e.type === 'room_updated')
        rooms = [e.room, ...rooms.filter(r => r.id !== e.room.id)].sort((a, b) =>
          b.createdAt.localeCompare(a.createdAt),
        );
      else {
        if (e.type === 'match_updated') hooks.match?.(e.match);
        if (e.type === 'error') hooks.error?.(e.error.message);
        return;
      }
      update(rooms);
    },
    hooks,
  );
}
export function roomSocket(
  id: string,
  token: string | null,
  receive: (e: RoomWsServerEvent) => void,
  hooks: Hooks = {},
) {
  const socket = connect(
    '/ws/rooms/' + encodeURIComponent(id) + (token ? '?token=' + encodeURIComponent(token) : ''),
    value => receive(RoomWsServerEvent.parse(value)),
    hooks,
  );
  // A refreshed page must continue above the seat's last sequence on the server.
  const key = 'room:' + id + ':sequence';
  let sequence = Number(sessionStorage.getItem(key)) || 0;
  return {
    close: socket.close,
    sendStart: () => socket.send({ type: 'start' }),
    sendInput(action: ActionInput) {
      sequence = Math.max(sequence + 1, Date.now() * 1000);
      if (socket.send({ type: 'input', sequence, action })) sessionStorage.setItem(key, String(sequence));
    },
  };
}
