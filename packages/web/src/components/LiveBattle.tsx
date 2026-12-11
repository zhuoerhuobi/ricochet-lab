import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { GameOutcome, MatchReportV2, RoomDetailDto } from '@ricochet/shared';
import { audio } from '../audio/sound';
import { useKeyboardControls } from '../controls/useKeyboardControls';
import { TouchControls } from '../controls/TouchControls';
import { api, messageOf } from '../lib/api';
import { useHud, usePreference, type useRoomStream } from '../lib/hooks';
import { storage, type RoomKeys } from '../lib/storage';
import { BattleCanvas } from '../renderer/BattleCanvas';
import { clockLabel, gridAddress, reasonLabel, slotLabel, TANK_COLORS } from '../renderer/palette';
import { Icon, Modal, Notice, useTask } from './ui';

function Settings({ close }: { close: () => void }) {
  const muted = usePreference('audioMuted'),
    bgm = usePreference('bgmEnabled'),
    shake = usePreference('screenShake'),
    mode = usePreference('touchControlMode');
  return (
    <Modal title="战斗设置" close={close}>
      <div className="settings">
        {(
          [
            ['audioMuted', '战场声音', !muted],
            ['bgmEnabled', '背景音乐', bgm],
            ['screenShake', '击毁时轻微震屏', shake],
          ] as const
        ).map(([k, n, value]) => (
          <label key={k}>
            {n}
            <input
              type="checkbox"
              checked={value}
              onChange={e => {
                storage.prefer(k, k === 'audioMuted' ? !e.target.checked : e.target.checked);
                if (k === 'audioMuted' && e.target.checked) void audio.unlock();
              }}
            />
          </label>
        ))}
        <fieldset>
          <legend>触屏操控</legend>
          <div className="segmented">
            {(['joystick', 'dpad'] as const).map(k => (
              <button key={k} aria-pressed={k === mode} onClick={() => storage.prefer('touchControlMode', k)}>
                {k === 'joystick' ? '虚拟摇杆' : '经典方向键'}
              </button>
            ))}
          </div>
        </fieldset>
      </div>
    </Modal>
  );
}
function Result({
  room,
  keys,
  matchId,
  outcome,
  hz,
}: {
  room: RoomDetailDto;
  keys: RoomKeys;
  matchId: string;
  outcome: GameOutcome;
  hz: number;
}) {
  const navigate = useNavigate();
  const [report, setReport] = useState<MatchReportV2 | null>(null),
    [error, setError] = useState(''),
    task = useTask();
  useEffect(() => {
    let active = true;
    setReport(null);
    setError('');
    api
      .report(matchId)
      .then(r => {
        if (active) setReport(r);
      })
      .catch(e => {
        if (active) setError(messageOf(e));
      });
    return () => {
      active = false;
    };
  }, [matchId]);
  const round = report?.rounds[0],
    name = (i: number) => report?.bots[i]?.name ?? room.seats[i]?.name ?? slotLabel(i);
  return (
    <Modal
      title={outcome.winner === null ? '平局' : name(outcome.winner) + ' 获胜'}
      close={() => navigate('/rooms')}
    >
      <section className="battle-result">
        <small className="subtle-tag">
          {reasonLabel(outcome.reason)} · {(outcome.tick / hz).toFixed(1)}s
        </small>
        {round ? (
          <ul className="score-rows">
            {round.stats.map((s, i) => (
              <li key={i}>
                <i style={{ background: TANK_COLORS[i] }} />
                <strong>{name(i)}</strong>
                <small>击毁 {s.kills}</small>
                <small>升级 {s.upgrades}</small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">{error || '正在读取战报…'}</p>
        )}
        <div className="actions">
          {keys.host && (
            <button
              className="primary"
              disabled={task.busy}
              onClick={() => void task.run(() => api.roomAction(room.id, 'rematch', keys.host!))}
            >
              再来一局
            </button>
          )}
          <Link className="secondary" to={'/replay/' + matchId}>
            回放
          </Link>
          <Link className="secondary" to={'/workshop?review=' + matchId}>
            AI 复盘
          </Link>
          <Link className="quiet" to="/">
            大厅
          </Link>
        </div>
        <Notice text={task.error} />
      </section>
    </Modal>
  );
}
export function LiveBattle({
  room,
  keys,
  stream,
}: {
  room: RoomDetailDto;
  keys: RoomKeys;
  stream: ReturnType<typeof useRoomStream>;
}) {
  const { feed, client, done, state } = stream,
    frame = useHud(feed),
    mode = usePreference('touchControlMode');
  const [settings, setSettings] = useState(false),
    [fsError, setFsError] = useState(''),
    container = useRef<HTMLElement>(null);
  const seat = room.seats.find(s => s.id === keys.seatId),
    tank = frame?.tanks.find(t => t.id === seat?.side);
  const driving =
    room.status === 'running' &&
    seat?.kind === 'human' &&
    !!tank?.alive &&
    !frame?.outcome &&
    state === 'online';
  const fullscreen = useCallback(() => {
    const op = document.fullscreenElement
      ? document.exitFullscreen()
      : container.current?.requestFullscreen?.();
    if (op) void op.catch(() => setFsError('浏览器未允许系统全屏，沙盘已占满当前窗口。'));
    else setFsError('沙盘已占满当前窗口。');
  }, []);
  const touch = useKeyboardControls(
    driving && !settings,
    action => {
      if (room.status === 'running' && !feed.frame?.outcome && seat?.kind === 'human')
        client.current?.sendInput(action);
    },
    fullscreen,
    !settings,
  );
  const occupied = frame?.bullets.filter(b => b.owner === tank?.id).length ?? 0;
  const ammoMax = tank?.maxShots ?? 0,
    ammoReady = Math.max(0, ammoMax - occupied);
  const zone = frame?.zones.find(z => z.kind === 'control_point') ?? frame?.zones[0];
  return (
    <main className="battle-live" ref={container}>
      <header className="combat-hud">
        <Link className="icon-btn" to="/rooms" aria-label="返回联机大厅">
          ←
        </Link>
        <div className="combat-readout">
          <b>{clockLabel(frame?.tick ?? done?.outcome.tick ?? 0, feed.rules.tickLimit, feed.rules.hz)}</b>
          {seat?.kind === 'human' && tank && (
            <span className="ammo-pips" role="img" aria-label={`弹药 ${ammoReady}/${ammoMax}`}>
              {Array.from({ length: ammoMax }, (_, i) => (
                <i key={i} data-ready={i < ammoReady} />
              ))}
            </span>
          )}
          {zone && feed.map && (
            <span className="zone-pill" title={zone.contested ? '争夺中' : '据点'}>
              <Icon name="flag" size={13} />
              {gridAddress(zone.cell, feed.map.cols)}
              <progress
                max={zone.targetTicks}
                value={zone.heldTicks}
                style={{ accentColor: zone.contested ? '#ffaa60' : TANK_COLORS[zone.occupant ?? -1] }}
              />
            </span>
          )}
          {state !== 'online' && <small>{state === 'reconnecting' ? '重连中' : '连接中'}</small>}
        </div>
        <div className="hud-tools">
          <button className="icon-btn" aria-label="战斗设置" onClick={() => setSettings(true)}>
            <Icon name="settings" />
          </button>
          <button className="icon-btn fullscreen" aria-label="全屏" onClick={fullscreen}>
            <Icon name="expand" />
          </button>
        </div>
      </header>
      <div className="battle-stage">
        <BattleCanvas feed={feed} fitPortrait />
        {!frame && !done && <div className="field-message">正在同步战场…</div>}
        <p className="combat-help">{driving ? 'WASD 移动 · Space 开火 · F 全屏' : '观战中'}</p>
      </div>
      {driving && !settings && (
        <TouchControls mode={mode} ammoReady={ammoReady} ammoMax={ammoMax} onChange={touch} />
      )}
      <Notice text={fsError || stream.error} />
      {settings && <Settings close={() => setSettings(false)} />}
      {done && (
        <Result room={room} keys={keys} matchId={done.matchId} outcome={done.outcome} hz={feed.rules.hz} />
      )}
    </main>
  );
}
