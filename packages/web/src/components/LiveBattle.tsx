import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { GameOutcome, MatchReportV2, RoomDetailDto } from '@ricochet/shared';
import { audio } from '../audio/sound';
import { useKeyboardControls } from '../controls/useKeyboardControls';
import { TouchControls } from '../controls/TouchControls';
import { api, messageOf } from '../lib/api';
import { useHud, usePreference, type useRoomStream } from '../lib/hooks';
import { storage, type RoomKeys } from '../lib/storage';
import { BattleCanvas } from '../renderer/BattleCanvas';
import { clockLabel, controlZoneStatus, reasonLabel, slotLabel, TANK_COLORS } from '../renderer/palette';
import { Icon, modeName, Modal, Notice, useTask } from './ui';

function Settings({ close }: { close: () => void }) {
  const muted = usePreference('audioMuted'),
    bgm = usePreference('bgmEnabled'),
    shake = usePreference('screenShake'),
    mode = usePreference('touchControlMode');
  return (
    <Modal title="战斗设置" eyebrow="BATTLE SETTINGS" close={close}>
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
}: {
  room: RoomDetailDto;
  keys: RoomKeys;
  matchId: string;
  outcome: GameOutcome;
}) {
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
    <div className="result-wrap">
      <section className="result panel" aria-label="对局结果">
        <span className="eyebrow">
          <i /> AFTER ACTION REPORT
        </span>
        <h1>{outcome.winner === null ? '平局' : name(outcome.winner) + ' 获胜'}</h1>
        <p>
          {reasonLabel(outcome.reason)} · 第 {outcome.tick} 帧
        </p>
        {round ? (
          <>
            <div className="score-table">
              <table>
                <thead>
                  <tr>
                    <th>出战席位</th>
                    <th>击毁</th>
                    <th>开火</th>
                    <th>反弹</th>
                    <th>升级</th>
                  </tr>
                </thead>
                <tbody>
                  {round.stats.map((s, i) => (
                    <tr key={i}>
                      <th>
                        <i style={{ background: TANK_COLORS[i] }} />
                        {name(i)}
                      </th>
                      <td>{s.kills}</td>
                      <td>{s.shots}</td>
                      <td>{s.bounces}</td>
                      <td>{s.upgrades}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="eliminations">
              {round.eliminations.length ? (
                round.eliminations.map(e => (
                  <small key={e.tick + '-' + e.target}>
                    {(e.tick / 60).toFixed(1)}s · {name(e.owner)} → {name(e.target)} · {reasonLabel(e.reason)}
                  </small>
                ))
              ) : (
                <small>无坦克出局</small>
              )}
            </div>
          </>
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
            逐帧回放
          </Link>
          <Link className="secondary" to={'/workshop?review=' + matchId}>
            工坊复盘
          </Link>
          <Link className="quiet" to="/">
            返回大厅
          </Link>
        </div>
        <Notice text={task.error} />
      </section>
    </div>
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
  return (
    <main className="battle-live" ref={container}>
      <div className="battle-bar">
        <Link className="quiet" to="/rooms">
          ← 返回
        </Link>
        <h1>{room.name}</h1>
        <span className="subtle-tag">{modeName(room.modeId)}</span>
        <div className="battle-tools">
          <button className="icon-btn" aria-label="战斗设置" onClick={() => setSettings(true)}>
            <Icon name="settings" />
          </button>
          <button className="icon-btn" onClick={fullscreen} title="全屏 (F)" aria-label="全屏">
            <Icon name="expand" />
          </button>
        </div>
      </div>
      <div className="battle-hud">
        <b>
          <Icon name="clock" size={15} />
          {clockLabel(frame?.tick ?? done?.outcome.tick ?? 0, feed.rules.tickLimit, feed.rules.hz)}
        </b>
        <span>
          {seat ? slotLabel(seat.side) + ' · ' + seat.name : '旁观席'}{' '}
          {tank ? ' · 弹药 ' + Math.max(0, tank.maxShots - occupied) + '/' + tank.maxShots : ''}
        </span>
        <span>
          <Icon name="flag" size={14} />
          {feed.map && frame
            ? controlZoneStatus(frame.zones, feed.map.cols, room.seats, !!frame.outcome)
            : '—'}
        </span>
        <small className="eyebrow">
          {state === 'online' ? 'LIVE' : state === 'reconnecting' ? '重连中' : '连接中'}
        </small>
      </div>
      <div className="battle-stage">
        <BattleCanvas feed={feed} />
        {!frame && !done && <div className="field-message">正在同步战场…</div>}
      </div>
      <div className="control-rack">
        <p className="key-help">
          {seat?.kind === 'human' ? (
            <>
              <kbd>W A S D</kbd> / <kbd>↑ ↓ ← →</kbd> 驾驶　 <kbd>Space</kbd> 开火　
            </>
          ) : (
            <>
              <Icon name="eye" size={14} /> 观战中　
            </>
          )}
          <kbd>F</kbd> 全屏
        </p>
        {driving && !settings && <TouchControls mode={mode} onChange={touch} />}
      </div>
      <Notice text={fsError || stream.error} />
      {settings && <Settings close={() => setSettings(false)} />}
      {done && <Result room={room} keys={keys} matchId={done.matchId} outcome={done.outcome} />}
    </main>
  );
}
