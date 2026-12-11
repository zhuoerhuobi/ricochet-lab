import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { ModeInfoDto } from '@ricochet/shared';
import { api, messageOf } from '../lib/api';
import { storage } from '../lib/storage';
import { useLobbyRooms } from '../lib/hooks';
import { Icon, Modal, Notice, PageHeading, modeName, useTask } from '../components/ui';

function CreateRoomModal({ close }: { close: () => void }) {
  const [modes, setModes] = useState<ModeInfoDto[]>([]),
    [mode, setMode] = useState(''),
    [loadError, setLoadError] = useState('');
  const [name, setName] = useState(''),
    [capacity, setCapacity] = useState(4),
    [password, setPassword] = useState(''),
    [seed, setSeed] = useState('');
  const task = useTask(),
    navigate = useNavigate();
  useEffect(() => {
    let alive = true;
    api
      .modes()
      .then(ms => {
        if (alive) {
          setModes(ms);
          setMode(ms[0]?.id ?? '');
        }
      })
      .catch(e => {
        if (alive) setLoadError(messageOf(e));
      });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <Modal title="创建房间" eyebrow="ROOM SETUP" close={close}>
      <form
        onSubmit={e => {
          e.preventDefault();
          void task.run(async () => {
            const result = await api.createRoom({
              name: name.trim() || undefined,
              modeId: mode,
              capacity,
              password: password || undefined,
              seed: seed === '' ? undefined : Number(seed),
            });
            storage.remember(result);
            navigate('/rooms/' + result.room.id);
          });
        }}
      >
        <label>
          房间名称
          <input
            autoFocus
            placeholder="自由对战"
            value={name}
            maxLength={64}
            onChange={e => setName(e.target.value)}
          />
        </label>
        <div className="form-pair">
          <label>
            比赛模式
            <select required value={mode} onChange={e => setMode(e.target.value)}>
              {modes.map(m => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            席位数
            <select value={capacity} onChange={e => setCapacity(Number(e.target.value))}>
              {[2, 3, 4, 5, 6].map(n => (
                <option key={n} value={n}>
                  {n} 席
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          房间密码 <small>可选</small>
          <input
            type="password"
            autoComplete="new-password"
            placeholder="留空即为公开房间"
            value={password}
            onChange={e => setPassword(e.target.value)}
          />
        </label>
        <label>
          地图种子 <small>可选</small>
          <input
            type="number"
            min={0}
            max={4294967295}
            step={1}
            placeholder="随机生成"
            value={seed}
            onChange={e => setSeed(e.target.value)}
          />
        </label>
        <Notice text={loadError || task.error} />
        <button className="primary" disabled={task.busy || !mode}>
          <Icon name="plus" />
          创建并进入
        </button>
      </form>
    </Modal>
  );
}
export const statusText = {
  waiting: '待开战',
  running: '对战中',
  complete: '已结束',
  failed: '中断',
  closed: '已关闭',
};
export function RoomsPage() {
  const { rooms, state } = useLobbyRooms(),
    [filter, setFilter] = useState('all'),
    [create, setCreate] = useState(false);
  const visible = rooms.filter(r => filter === 'all' || r.status === filter);
  return (
    <main className="page">
      <PageHeading kicker="MULTIPLAYER  /  02" title="联机大厅">
        <button className="primary" onClick={() => setCreate(true)}>
          <Icon name="plus" />
          创建房间
        </button>
      </PageHeading>
      <section className="panel directory">
        <div className="directory-bar">
          <div className="tabs">
            {[
              ['all', '全部'],
              ['waiting', '待开战'],
              ['running', '对战中'],
            ].map(([id, n]) => (
              <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id!)}>
                {n}
              </button>
            ))}
          </div>
          <small className="eyebrow">
            {state === 'online' ? 'LIVE' : 'SYNC'} / {String(visible.length).padStart(2, '0')}
          </small>
        </div>
        {visible.length ? (
          <div className="room-list">
            {visible.map(r => (
              <article key={r.id} className="room-card">
                <div className="card-heading">
                  <span className={'room-status ' + r.status}>
                    <i />
                    {statusText[r.status]}
                  </span>
                  {r.locked && (
                    <span title="密码房">
                      <Icon name="lock" size={16} />
                    </span>
                  )}
                </div>
                <h2>{r.name}</h2>
                <span className="subtle-tag">{modeName(r.modeId)}</span>
                <div className="occupancy">
                  <div>
                    {Array.from({ length: r.capacity }, (_, i) => (
                      <i key={i} data-filled={i < r.occupied} />
                    ))}
                  </div>
                  <code>
                    {r.occupied}/{r.capacity}
                  </code>
                </div>
                <Link className="secondary" to={'/rooms/' + r.id}>
                  进入房间 <Icon name="arrow" size={15} />
                </Link>
              </article>
            ))}
          </div>
        ) : (
          <div className="empty">
            <Icon name="rooms" size={34} />
            <h2>{state === 'online' ? '暂无符合条件的房间' : '正在同步房间'}</h2>
            <p>创建一个房间，邀请好友或加入 AI 陪练。</p>
            <button className="secondary" onClick={() => setCreate(true)}>
              创建房间
            </button>
          </div>
        )}
      </section>
      {create && <CreateRoomModal close={() => setCreate(false)} />}
    </main>
  );
}
