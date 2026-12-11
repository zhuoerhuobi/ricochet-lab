import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import qrcode from 'qrcode-generator';
import type { RoomDetailDto } from '@ricochet/shared';
import { api } from '../lib/api';
import { usePilot } from '../lib/pilot';
import { storage, type RoomKeys } from '../lib/storage';
import { slotLabel, TANK_COLORS } from '../renderer/palette';
import { Avatar, Icon, Modal, modeName, Notice, PageHeading, useTask } from './ui';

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
    <Modal title="邀请入场" eyebrow="ROOM INVITATION" close={close}>
      <div className="invite">
        <img src={image} alt="房间邀请二维码" />
        <p>扫描二维码或打开链接，加入当前房间。</p>
        <input ref={address} aria-label="房间邀请链接" readOnly value={url} onFocus={e => e.target.select()} />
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
  const [modal, setModal] = useState<'' | 'invite' | 'ai' | 'own' | 'close'>(''),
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
      <Link className="backlink" to="/rooms">
        ← 联机大厅
      </Link>
      <PageHeading kicker="ROOM HANGAR" title={room.name}>
        <button className="secondary" onClick={() => setModal('invite')}>
          <Icon name="copy" />
          邀请 / 二维码
        </button>
      </PageHeading>
      <section className="panel hangar-body">
        <div className="card-heading">
          <div className="row">
            <span className="subtle-tag">{modeName(room.modeId)}</span>
            <span className="room-status waiting">
              <i />
              {room.status === 'failed' ? '对局中断' : '待开战'}
            </span>
            {room.locked && <Icon name="lock" size={14} />}
          </div>
          <code>
            {room.occupied} / {room.capacity} 席
          </code>
        </div>
        <div className="seats">
          {Array.from({ length: room.capacity }, (_, i) => {
            const s = room.seats[i];
            return (
              <div key={s?.id ?? 'empty' + i} className={'seat' + (s ? '' : ' vacant')}>
                <b className="seat-letter" style={{ color: TANK_COLORS[i] }}>
                  {slotLabel(i)}
                </b>
                {s ? (
                  <>
                    <Avatar src={s.avatar} name={s.name} size={36} />
                    <div>
                      <strong>{s.name}</strong>
                      <small>
                        {s.kind === 'human' ? '车手驾驶' : 'AI 策略'}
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
                  </>
                ) : (
                  <span>空闲席位</span>
                )}
              </div>
            );
          })}
        </div>
        {waiting && (
          <div className="actions">
            {!mine ? (
              <>
                <button
                  className="primary"
                  disabled={full || task.busy || !pilot}
                  onClick={() => void task.run(() => enter('human'))}
                >
                  入座驾驶
                </button>
                <button
                  className="secondary"
                  disabled={full || task.busy || !myTanks.length}
                  onClick={() => setModal('own')}
                >
                  派我的坦克
                </button>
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
          <div className="host-bar">
            <span className="eyebrow">HOST CONTROL</span>
            <div className="actions">
              {waiting ? (
                <>
                  <button
                    className="primary"
                    disabled={room.occupied < 2 || task.busy}
                    onClick={() => void task.run(() => api.roomAction(room.id, 'start', keys.host!))}
                  >
                    开始对战 <Icon name="arrow" />
                  </button>
                  <button className="secondary" disabled={full || task.busy} onClick={() => setModal('ai')}>
                    <Icon name="plus" />
                    加入 AI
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
              <button className="quiet" onClick={() => setModal('close')}>
                关闭房间
              </button>
            </div>
          </div>
        )}
        <Notice text={task.error} />
        <div className="plate-foot">
          <span>{isHost ? '房主控制台' : mine ? '席位已保留' : '旁观控制台'}</span>
          <span>SEED {room.seed}</span>
        </div>
      </section>
      {modal === 'invite' && <Invite close={() => setModal('')} />}
      {(modal === 'ai' || modal === 'own') && (
        <Modal
          title={modal === 'ai' ? '加入 AI' : '派我的坦克'}
          eyebrow="SELECT DRIVER"
          close={() => setModal('')}
        >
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
        <Modal title="关闭这个房间？" eyebrow="ROOM CONTROL" close={() => setModal('')}>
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
