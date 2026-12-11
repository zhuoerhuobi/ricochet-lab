import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { RoomSummaryDto } from '@ricochet/shared';
import { BattleCanvas } from '../renderer/BattleCanvas';
import { TankPreviewCanvas } from '../renderer/TankPreviewCanvas';
import { FieldFeed, frameFromGame } from '../renderer/feed';
import { clockLabel, controlZoneStatus, slotLabel, TANK_COLORS } from '../renderer/palette';
import { flagships, type ExhibitionMessage } from '../lib/exhibition';
import { usePilot } from '../lib/pilot';
import { useHud, useLobbyRooms, useRoomStream } from '../lib/hooks';
import { Avatar, Icon, Modal, Notice, PageHeading, useTask, type IconName } from '../components/ui';
import { QuickPlay } from '../components/QuickPlay';

function TacticalFeed({ rooms }: { rooms: RoomSummaryDto[] }) {
  const [selected, setSelected] = useState(''),
    [expanded, setExpanded] = useState(() => !window.matchMedia('(max-width: 760px)').matches);
  const [local] = useState(() => new FieldFeed()),
    worker = useRef<Worker | null>(null),
    [error, setError] = useState('');
  const running = rooms.filter(r => r.status === 'running' && !r.locked),
    live = running.find(r => r.id === selected);
  const link = useRoomStream(expanded && live ? live.id : null, null);
  const feed = live ? link.feed : local,
    frame = useHud(feed),
    map = feed.map;
  useEffect(() => {
    const size = window.matchMedia('(max-width: 760px)'),
      change = (e: MediaQueryListEvent) => setExpanded(!e.matches);
    size.addEventListener('change', change);
    return () => size.removeEventListener('change', change);
  }, []);
  useEffect(() => {
    if (!expanded || live) return;
    let w: Worker | null = null;
    const stop = () => {
      w?.terminate();
      w = null;
      worker.current = null;
    };
    const toggle = () => {
      if (document.hidden) {
        stop();
        return;
      }
      if (w) return;
      local.roster = flagships;
      setError('');
      w = worker.current = new Worker(new URL('../lib/exhibition.worker.ts', import.meta.url), {
        type: 'module',
      });
      w.onmessage = (e: MessageEvent<ExhibitionMessage>) => {
        const msg = e.data;
        if (msg.type === 'stage') local.stage(msg.map);
        else local.push(frameFromGame(msg.state, msg.events));
      };
      w.onerror = () => setError('表演赛暂时中断，请换一局重试');
      w.postMessage('start');
    };
    toggle();
    document.addEventListener('visibilitychange', toggle);
    return () => {
      document.removeEventListener('visibilitychange', toggle);
      stop();
    };
  }, [expanded, live?.id, local]);
  return (
    <section className={'viewport panel' + (expanded ? '' : ' compact')}>
      <div className="viewport-title">
        <div>
          <div className="eyebrow">
            <span className="live-dot" />
            {live ? 'LIVE ROOM' : 'LIVE EXHIBITION'}
          </div>
          <h2>{live ? live.name : '旗舰 AI 表演赛'}</h2>
        </div>
        <div className="row">
          {running.length > 0 && (
            <select
              aria-label="切换观战来源"
              value={live?.id ?? ''}
              onChange={e => {
                setSelected(e.target.value);
                setExpanded(true);
              }}
            >
              <option value="">本地表演赛</option>
              {running.map(r => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          )}
          <button className="quiet mobile-toggle" onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起沙盘' : '展开沙盘'}
          </button>
          {expanded && !live && (
            <button
              className="quiet"
              onClick={() => {
                setError('');
                worker.current?.postMessage('start');
              }}
            >
              <Icon name="reset" size={13} />
              换一局
            </button>
          )}
          {expanded && live && (
            <Link className="quiet" to={'/rooms/' + live.id}>
              进入房间 ↗
            </Link>
          )}
        </div>
      </div>
      {expanded && (
        <>
          <div className="scope-meta">
            <span>
              <Icon name="target" size={14} />
              {live ? '公开房间 · 实时观战' : '表演赛 · 旗舰 AI 4车混战'}
            </span>
            <span>
              <Icon name="clock" size={13} />
              <b>{clockLabel(frame?.tick ?? 0, feed.rules.tickLimit, feed.rules.hz)}</b>
            </span>
          </div>
          <div className="viewport-field">
            <BattleCanvas feed={feed} muted />
            {(!frame || error || (link.error && live)) && (
              <div className="field-message">{error || (live && link.error) || '正在接入沙盘…'}</div>
            )}
          </div>
          <div className="field-readout">
            <span>
              <Icon name="flag" size={13} />
              {map && frame
                ? controlZoneStatus(frame.zones, map.cols, feed.roster, !!frame.outcome)
                : '据点定位中'}
            </span>
            <code>{map ? map.cols + ' × ' + map.rows : '—'} GRID</code>
          </div>
          <div className="roster-strip">
            {feed.roster.map((p, i) => (
              <div key={i} data-dead={frame?.tanks[i]?.alive === false}>
                <i style={{ background: TANK_COLORS[i] }} />
                <span>{p.name}</span>
                <code>{slotLabel(i)}</code>
              </div>
            ))}
          </div>
          <div className="plate-foot">
            <span>FIELD MONITOR</span>
            <span>{map ? 'SEED ' + map.seed.toString(16).padStart(8, '0').toUpperCase() : 'SEED —'}</span>
          </div>
        </>
      )}
    </section>
  );
}
const modes: { to: string; title: string; subtitle: string; icon: IconName; code: string }[] = [
  { to: '/rooms', title: '联机大厅', subtitle: '创建房间 · 邀请好友', icon: 'rooms', code: '01' },
  { to: '/workshop', title: 'AI 战术工坊', subtitle: '零代码构筑 · 试跑复盘', icon: 'workshop', code: '02' },
  { to: '/lab', title: '竞技实验室', subtitle: '多车批跑 · 逐帧回放', icon: 'lab', code: '03' },
  { to: '/ranked', title: '天梯排位', subtitle: '季前测试 · 统计预览', icon: 'ranked', code: '04' },
];
export function LobbyPage() {
  const { rooms, state } = useLobbyRooms(),
    { pilot, selectedTank, allTanks, selectTank } = usePilot();
  const [quick, setQuick] = useState(false),
    [switching, setSwitching] = useState(false),
    task = useTask();
  const count = rooms.filter(r => r.status === 'running' || r.status === 'waiting').length;
  const tank = selectedTank;
  function previewColor(id?: string) {
    const flagship = flagships.findIndex(t => t.id === id);
    return flagship >= 0 ? flagship : Math.max(0, allTanks.findIndex(t => t.id === id)) % TANK_COLORS.length;
  }
  return (
    <main className="page lobby">
      <PageHeading kicker="OPERATIONS  /  01" title="作战大厅">
        <div className="connection">
          <Icon name="radar" size={15} />
          {state === 'online' ? '大厅已连接' : '正在连接大厅'}
        </div>
      </PageHeading>
      <div className="lobby-grid">
        <TacticalFeed rooms={rooms} />
        <aside className="command">
          <section className="panel loadout">
            <div className="card-heading">
              <span className="eyebrow">PILOT LOADOUT</span>
              <Link className="text-link" to="/workshop">
                打开工坊 <Icon name="diagonal" size={12} />
              </Link>
            </div>
            <div className="tank-card">
              <div className="blueprint">
                <div className="draft-cross">+</div>
                <TankPreviewCanvas color={previewColor(tank?.id)} label={tank?.name ?? '主战坦克'} />
                <code>TOP VIEW</code>
              </div>
              <div>
                <span className="muted small">当前主战坦克</span>
                <h2>{tank?.name ?? '车库连接中'}</h2>
                <span className="strategy-tag">
                  {tank?.isBuiltin ? '内置策略' : '自定义策略'} <code>v{tank?.versionNo ?? '—'}</code>
                </span>
                <button className="text-link" disabled={!tank} onClick={() => setSwitching(true)}>
                  切换坦克 <span>⇄</span>
                </button>
              </div>
            </div>
            <div className="pilot-line">
              <Avatar src={pilot?.avatar} name={pilot?.name ?? ''} size={21} />
              <span>{pilot?.name ?? '连接车手…'}</span>
              <span className="subtle-tag">车手</span>
            </div>
          </section>
          <button className="launch" onClick={() => setQuick(true)} disabled={!pilot}>
            <span className="launch-icon">
              <Icon name="bolt" size={27} />
            </span>
            <span>
              <b>快速开战</b>
              <small>QUICK PLAY</small>
            </span>
            <Icon name="arrow" size={23} />
          </button>
          <section className="mode-section">
            <div className="section-line">
              <h3>行动入口</h3>
              <span>GAME MODES</span>
            </div>
            <div className="mode-grid">
              {modes.map(m => (
                <Link to={m.to} key={m.to} className="mode-card">
                  <div className="card-heading">
                    <Icon name={m.icon} size={20} />
                    {m.to === '/rooms' ? (
                      <span className="count-badge">{count} 个房间</span>
                    ) : (
                      <code>{m.code}</code>
                    )}
                  </div>
                  <strong>{m.title}</strong>
                  <small>{m.subtitle}</small>
                </Link>
              ))}
            </div>
          </section>
          <div className="extension">
            <span>＋</span>
            <div>
              <b>模式扩展位</b>
              <small>道具乱斗 / 阵营对抗 · v2 插件引擎已就绪</small>
            </div>
          </div>
        </aside>
      </div>
      {quick && <QuickPlay close={() => setQuick(false)} />}
      {switching && (
        <Modal title="切换主战坦克" eyebrow="TANK GARAGE" close={() => setSwitching(false)}>
          <div className="tank-list">
            {allTanks.map(t => (
              <button
                key={t.id}
                aria-pressed={t.id === tank?.id}
                disabled={task.busy}
                onClick={() =>
                  void task.run(async () => {
                    await selectTank(t.id);
                    setSwitching(false);
                  })
                }
              >
                <TankPreviewCanvas color={previewColor(t.id)} label={t.name} />
                <span>
                  {t.name}
                  <small>
                    {t.isBuiltin ? '内置策略' : '自定义策略'} · v{t.versionNo}
                  </small>
                </span>
                {t.id === tank?.id && <b>已选</b>}
              </button>
            ))}
          </div>
          <Notice text={task.error} />
        </Modal>
      )}
    </main>
  );
}
