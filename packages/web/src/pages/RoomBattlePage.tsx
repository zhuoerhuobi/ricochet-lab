import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { RoomDetailDto } from '@ricochet/shared';
import { Hangar } from '../components/Hangar';
import { LiveBattle } from '../components/LiveBattle';
import { Icon, Notice, PageHeading, useTask } from '../components/ui';
import { api, messageOf } from '../lib/api';
import { useRoomStream } from '../lib/hooks';
import { storage } from '../lib/storage';

function RoomEntry({ id }: { id: string }) {
  const [initial, setInitial] = useState<RoomDetailDto | null>(null),
    [error, setError] = useState(''),
    [password, setPassword] = useState('');
  const [keys, setKeys] = useState(() => storage.room(id)),
    refreshKeys = useCallback(() => setKeys(storage.room(id)), [id]);
  const token = keys.seat ?? keys.host ?? keys.spectator,
    gated = initial?.locked && !token;
  const stream = useRoomStream(initial && !gated ? id : null, token),
    task = useTask();
  useEffect(() => {
    let active = true;
    api
      .room(id)
      .then(room => {
        if (active) setInitial(room);
      })
      .catch(e => {
        if (active) setError(messageOf(e));
      });
    return () => {
      active = false;
    };
  }, [id]);
  useEffect(() => {
    if (stream.denied === 4403 && token && stream.deniedToken === token) {
      if (token === keys.seat) storage.setRoom(id, { seat: null, seatId: null });
      else if (token === keys.host) storage.setRoom(id, { host: null });
      else storage.setRoom(id, { spectator: null });
      refreshKeys();
    }
  }, [stream.denied, stream.deniedToken, id, token, keys.seat, keys.host, refreshKeys]);
  useEffect(() => {
    if (
      keys.seatId &&
      stream.room &&
      stream.roomToken === keys.seat &&
      !stream.room.seats.some(s => s.id === keys.seatId)
    ) {
      storage.setRoom(id, { seat: null, seatId: null });
      refreshKeys();
    }
  }, [stream.room, stream.roomToken, id, keys.seat, keys.seatId, refreshKeys]);
  const room = stream.room ?? initial;
  if (error || stream.denied === 4404 || room?.status === 'closed')
    return (
      <main className="page empty">
        <Icon name="rooms" size={32} />
        <h1>{error ? '无法进入房间' : '房间已关闭或不存在'}</h1>
        <Notice text={error} />
        <Link className="secondary" to="/rooms">
          返回联机大厅
        </Link>
      </main>
    );
  if (gated)
    return (
      <main className="page gate">
        <PageHeading kicker="PRIVATE ROOM" title="房间需要密码" />
        <form
          className="panel"
          onSubmit={e => {
            e.preventDefault();
            void task.run(async () => {
              const joined = await api.join(id, { kind: 'spectator', password });
              storage.remember(joined);
              refreshKeys();
            });
          }}
        >
          <h2>{initial?.name}</h2>
          <label>
            房间密码
            <input
              autoFocus
              required
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
            />
          </label>
          <Notice text={task.error} />
          <button className="primary" disabled={task.busy}>
            <Icon name="lock" />
            验证并进入
          </button>
          <Link className="quiet" to="/rooms">
            返回联机大厅
          </Link>
        </form>
      </main>
    );
  if (!room)
    return (
      <main className="page empty" role="status">
        正在连接房间…
      </main>
    );
  if (room.status === 'running' || room.status === 'complete')
    return <LiveBattle room={room} keys={keys} stream={stream} />;
  return (
    <>
      <Hangar room={room} keys={keys} password={password} refreshKeys={refreshKeys} />
      <div className="page connection-note">
        <Notice text={stream.error} />
        {stream.state === 'reconnecting' && '连接中断，正在重新同步机库…'}
      </div>
    </>
  );
}
export function RoomBattlePage() {
  const { id = '' } = useParams();
  return <RoomEntry key={id} id={id} />;
}
