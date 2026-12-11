import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { RoomSummaryDto } from '@ricochet/shared';
import { BattleCanvas } from '../renderer/BattleCanvas';
import { TankPreviewCanvas } from '../renderer/TankPreviewCanvas';
import { FieldFeed, frameFromGame } from '../renderer/feed';
import { clockLabel, TANK_COLORS } from '../renderer/palette';
import { flagships, type ExhibitionMessage } from '../lib/exhibition';
import { usePilot } from '../lib/pilot';
import { useHud, useLobbyRooms, useRoomStream } from '../lib/hooks';
import { Icon, Modal, Notice, useTask, type IconName } from '../components/ui';
import { QuickPlay } from '../components/QuickPlay';

function TacticalStage({ rooms }: { rooms: RoomSummaryDto[] }) {
  const [selected, setSelected] = useState('');
  const [local] = useState(() => new FieldFeed()),
    worker = useRef<Worker | null>(null),
    [error, setError] = useState('');
  const running = rooms.filter(r => r.status === 'running' && !r.locked),
    live = running.find(r => r.id === selected);
  const link = useRoomStream(live?.id ?? null, null);
  const feed = live ? link.feed : local,
    frame = useHud(feed);
  const liveId = live?.id;
  useEffect(() => {
    if (liveId) return;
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
  }, [liveId, local]);
  return (
    <section className="tactical-stage" aria-label="实时战场">
      <BattleCanvas feed={feed} muted fitPortrait />
      {(!frame || (live ? link.error : error)) && (
        <div className="field-message">{(live ? link.error : error) || '正在接入战场…'}</div>
      )}
      <div className="stage-pill stage-source">
        <i className="live-dot" />
        {running.length ? (
          <select aria-label="观战来源" value={liveId ?? ''} onChange={e => setSelected(e.target.value)}>
            <option value="">旗舰混战</option>
            {running.map(r => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        ) : (
          <strong>旗舰混战</strong>
        )}
        {live ? (
          <Link to={'/rooms/' + live.id}>观战 ↗</Link>
        ) : (
          <button
            aria-label="换一局"
            onClick={() => {
              setError('');
              worker.current?.postMessage('start');
            }}
          >
            <Icon name="reset" size={15} />
          </button>
        )}
      </div>
      <div className="stage-pill stage-roster">
        <b>{clockLabel(frame?.tick ?? 0, feed.rules.tickLimit, feed.rules.hz)}</b>
        {feed.roster.map((p, i) => (
          <span key={i} title={p.name} data-dead={frame?.tanks[i]?.alive === false}>
            <i style={{ background: TANK_COLORS[i] }} />
            <em>{p.name.replace(/^(GPT|Gemini) /, '')}</em>
          </span>
        ))}
      </div>
    </section>
  );
}
const modes: { to: string; title: string; icon: IconName }[] = [
  { to: '/rooms', title: '联机', icon: 'gamepad' },
  { to: '/workshop', title: '造 AI', icon: 'code' },
  { to: '/ranked', title: '排行', icon: 'ranked' },
  { to: '/lab', title: '实验室', icon: 'lab' },
];
export function LobbyPage() {
  const { rooms } = useLobbyRooms(),
    { pilot, selectedTank, allTanks, selectTank } = usePilot();
  const [quick, setQuick] = useState(false),
    [switching, setSwitching] = useState(false),
    task = useTask();
  const count = rooms.filter(r => r.status === 'running' || r.status === 'waiting').length;
  const tank = selectedTank;
  function previewColor(id?: string) {
    const flagship = flagships.findIndex(t => t.id === id);
    return flagship >= 0
      ? flagship
      : Math.max(
          0,
          allTanks.findIndex(t => t.id === id),
        ) % TANK_COLORS.length;
  }
  return (
    <main className="lobby-stage">
      <TacticalStage rooms={rooms} />
      <aside className="lobby-dock">
        <div className="equipped">
          <TankPreviewCanvas color={previewColor(tank?.id)} label={tank?.name} />
          <strong>{tank?.name ?? '车库连接中'}</strong>
          <code>v{tank?.versionNo ?? '—'}</code>
          <button className="secondary" disabled={!tank} onClick={() => setSwitching(true)}>
            换车
          </button>
        </div>
        <button className="primary quick-launch" onClick={() => setQuick(true)} disabled={!pilot}>
          <Icon name="bolt" />
          快速开战
        </button>
        <div className="entry-grid">
          {modes.map(m => (
            <Link key={m.to} to={m.to} className="secondary">
              <Icon name={m.icon} />
              {m.title}
              {m.to === '/rooms' && count > 0 && <b className="count-badge">{count}</b>}
            </Link>
          ))}
        </div>
      </aside>
      {quick && <QuickPlay close={() => setQuick(false)} />}
      {switching && (
        <Modal title="换车" close={() => setSwitching(false)}>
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
