import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import qrcode from 'qrcode-generator';
import type { RoomDetailDto } from '@ricochet/shared';
import { api } from '../lib/api';
import { usePilot } from '../lib/pilot';
import { storage, type RoomKeys } from '../lib/storage';
import { TANK_COLORS } from '../renderer/palette';
import { Avatar, Icon, Modal, Notice, useTask } from './ui';

function Invite({ close }: { close: () => void }) {
  const address = useRef<HTMLInputElement>(null);
  const url = location.origin + location.pathname,
    [copied, setCopied] = useState(false),
    task = useTask();
  const image = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    return qr.createDataURL(5, 18);
  }, [url]);
  return (
    <Modal title="邀请入场" close={close}>
      <div className="invite">
        <img src={image} alt="房间邀请二维码" />
        <p>扫描二维码或打开链接，加入当前房间。</p>
        <input
          ref={address}
          aria-label="房间邀请链接"
          readOnly
          value={url}
          onFocus={e => e.target.select()}
        />
        <button
          className="secondary"
          onClick={() =>
            void task.run(async () => {
              try {
                await navigator.clipboard.writeText(url);
              } catch {
                address.current?.focus();
                address.current?.select();
                if (!document.execCommand('copy')) throw new Error('链接已选中，请使用系统复制。');
              }
              setCopied(true);
            })
          }
        >
          <Icon name="copy" />
          {copied ? '已复制' : '复制邀请链接'}
        </button>
        <Notice text={task.error} />
      </div>
    </Modal>
  );
}
export function Hangar({
  room,
  keys,
  password,
  refreshKeys,
}: {
  room: RoomDetailDto;
  keys: RoomKeys;
  password: string;
  refreshKeys: () => void;
}) {
  const { pilot, allTanks, myTanks, selectedTank } = usePilot(),
    task = useTask(),
    tool = useTask(),
    navigate = useNavigate();
  const [modal, setModal] = useState<'' | 'seat' | 'invite' | 'ai' | 'own' | 'close'>(''),
    [auth, setAuth] = useState(password),
    [group, setGroup] = useState('practice');
  const mine = room.seats.find(s => s.id === keys.seatId),
    full = room.occupied >= room.capacity,
    isHost = !!keys.host,
    waiting = room.status === 'waiting';
  async function enter(kind: 'human' | 'spectator' | 'bot', tankId?: string) {
    // A guest's own bot needs their pilot bearer. Password admission and bot ownership are independent on the server.
    const roomGrant = keys.host ?? keys.spectator ?? undefined;
    const token = room.locked && !auth ? (kind === 'bot' ? (keys.host ?? undefined) : roomGrant) : undefined;
    const body =
      kind === 'human'
        ? { kind, name: pilot?.name, tankId: selectedTank?.id, password: auth }
        : kind === 'bot'
          ? { kind, tankId: tankId!, password: auth }
          : { kind, password: auth };
    const result = await api.join(room.id, body, token);
    storage.remember(result);
    refreshKeys();
    setModal('');
  }
  async function leave(id: string, own: boolean) {
    await api.leave(room.id, own ? keys.seat! : keys.host!, own ? undefined : id);
    if (id === keys.seatId) {
      storage.setRoom(room.id, { seat: null, seatId: null });
      refreshKeys();
    }
  }
  const candidates =
    group === 'practice'
      ? allTanks.filter(t => t.isBuiltin && t.difficulty)
      : group === 'flagship'
        ? allTanks.filter(t => t.isBuiltin && !t.difficulty)
        : allTanks.filter(t => !t.isBuiltin);
  return (
    <main className="page hangar">
      <header className="hangar-title">
        <Link className="icon-btn" to="/rooms" aria-label="返回联机大厅">
          ←
        </Link>
        <h1>{room.name}</h1>
        {room.locked && <Icon name="lock" size={16} />}
        <button className="secondary" onClick={() => setModal('invite')}>
          <Icon name="share" />
          邀请
        </button>
        {isHost && (
          <button className="icon-btn" aria-label="关闭房间" onClick={() => setModal('close')}>
            <Icon name="close" />
          </button>
        )}
      </header>
      <section>
        <div className="seats">
          {Array.from({ length: room.capacity }, (_, i) => {
            const s = room.seats[i];
            if (!s)
              return (
                <button
                  key={'vacant' + i}
                  className="seat vacant"
                  disabled={!waiting || task.busy || (!!mine && !isHost)}
                  onClick={() => setModal(mine && isHost ? 'ai' : 'seat')}
                >
                  <Icon name="plus" />
                  加入此席
                </button>
              );
            return (
              <div key={s.id} className="seat" style={{ borderLeft: '4px solid ' + TANK_COLORS[i] }}>
                <Avatar src={s.avatar} name={s.name} size={36} />
                <div>
                  <strong>{s.name}</strong>
                  <small>
                    {s.kind === 'human' ? '玩家' : 'AI'}
                    {s.id === keys.seatId ? ' · 你' : ''}
                  </small>
                </div>
                {isHost && waiting && (
                  <button
                    className="icon-btn"
                    title="移除席位"
                    aria-label={'移除 ' + s.name}
                    disabled={task.busy}
                    onClick={() => void task.run(() => leave(s.id, false))}
                  >
                    <Icon name="close" size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <div className="hangar-actions">
          {waiting && (
            <div className="actions">
              {!mine ? (
                <>
                  <button
                    className={isHost ? 'secondary' : 'primary'}
                    disabled={full || task.busy || !pilot}
                    onClick={() => void task.run(() => enter('human'))}
                  >
                    入座驾驶
                  </button>
                  {myTanks.length > 0 && (
                    <button
                      className="secondary"
                      disabled={full || task.busy}
                      onClick={() => setModal('own')}
                    >
                      派我的 AI
                    </button>
                  )}
                  <button
                    className="quiet"
                    disabled={task.busy || !!keys.spectator}
                    onClick={() => void task.run(() => enter('spectator'))}
                  >
                    {keys.spectator ? '已旁观' : '旁观'}
                  </button>
                </>
              ) : (
                <button
                  className="secondary"
                  disabled={task.busy}
                  onClick={() => void task.run(() => leave(mine.id, true))}
                >
                  离开席位
                </button>
              )}
            </div>
          )}
          {isHost && (
            <div>
              <div className="actions">
                {waiting ? (
                  <>
                    <button
                      className="primary"
                      disabled={room.occupied < 2 || task.busy}
                      onClick={() => void task.run(() => api.roomAction(room.id, 'start', keys.host!))}
                    >
                      <Icon name="bolt" />
                      {room.occupied < 2 ? '至少需 2 席' : '开始对战'}
                    </button>
                    <button className="secondary" disabled={full || task.busy} onClick={() => setModal('ai')}>
                      <Icon name="plus" />加 AI
                    </button>
                  </>
                ) : (
                  <button
                    className="primary"
                    disabled={task.busy}
                    onClick={() => void task.run(() => api.roomAction(room.id, 'rematch', keys.host!))}
                  >
                    重开机库
                  </button>
                )}
              </div>
            </div>
          )}
          <Notice text={task.error} />
        </div>
      </section>
      {modal === 'seat' && (
        <Modal title="加入此席" close={() => setModal('')}>
          <div className="actions">
            <button
              className="primary"
              disabled={task.busy || full || !pilot}
              onClick={() => void task.run(() => enter('human'))}
            >
              入座驾驶
            </button>
            {!!myTanks.length && (
              <button className="secondary" onClick={() => setModal('own')}>
                派我的 AI
              </button>
            )}
            {isHost && (
              <button className="secondary" onClick={() => setModal('ai')}>
                加 AI
              </button>
            )}
          </div>
          <Notice text={task.error} />
        </Modal>
      )}
      {modal === 'invite' && <Invite close={() => setModal('')} />}
      {(modal === 'ai' || modal === 'own') && (
        <Modal title={modal === 'ai' ? '加入 AI' : '派我的 AI'} close={() => setModal('')}>
          {modal === 'ai' ? (
            <div className="segmented">
              {[
                ['practice', '练习陪练'],
                ['flagship', '旗舰 AI'],
                ['custom', '自定义'],
              ].map(([k, n]) => (
                <button key={k} aria-pressed={group === k} onClick={() => setGroup(k!)}>
                  {n}
                </button>
              ))}
            </div>
          ) : (
            room.locked &&
            !isHost &&
            !password && (
              <label>
                房间密码
                <input type="password" value={auth} onChange={e => setAuth(e.target.value)} />
              </label>
            )
          )}
          <div className="tank-list">
            {(modal === 'ai' ? candidates : myTanks).map(t => (
              <button
                key={t.id}
                disabled={tool.busy}
                onClick={() =>
                  void tool.run(async () => {
                    if (modal === 'ai') {
                      await api.join(room.id, { kind: 'bot', tankId: t.id }, keys.host!);
                      setModal('');
                    } else await enter('bot', t.id);
                  })
                }
              >
                <Avatar src={t.avatar} name={t.name} size={32} />
                <span>
                  {t.name}
                  <small>策略 v{t.versionNo}</small>
                </span>
                <Icon name="plus" size={16} />
              </button>
            ))}
            {modal === 'ai' && !candidates.length && <p className="muted">暂无此类坦克</p>}
          </div>
          <Notice text={tool.error} />
        </Modal>
      )}
      {modal === 'close' && (
        <Modal title="关闭这个房间？" close={() => setModal('')}>
          <p className="muted">所有席位将释放，邀请链接随即失效。</p>
          <button
            className="secondary"
            disabled={tool.busy}
            onClick={() =>
              void tool.run(async () => {
                await api.roomAction(room.id, 'close', keys.host!);
                navigate('/rooms', { replace: true });
              })
            }
          >
            确认关闭
          </button>
          <Notice text={tool.error} />
        </Modal>
      )}
    </main>
  );
}
