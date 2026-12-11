import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Replay } from '@ricochet/engine';
import { BattleCanvas } from '../renderer/BattleCanvas';
import { reasonLabel, slotLabel, TANK_COLORS, type Roster } from '../renderer/palette';
import { audio } from '../audio/sound';
import { usePreference } from '../lib/hooks';
import { storage } from '../lib/storage';
import { leadIn, markers, timeLabel } from '../lib/timeline';
import { Icon } from './ui';
import { SectionTitle } from './workbench-ui';

const levels = ['', 'Ⅰ', 'Ⅱ', 'Ⅲ'];
export function ReplayPlayer({
  replay,
  roster = replay.record.bots,
  compact = false,
  active = true,
  aside,
}: {
  replay: Replay;
  roster?: Roster;
  compact?: boolean;
  active?: boolean;
  aside?: ReactNode;
}) {
  const { hz, ticks, digest } = replay.record;
  const [tick, setTick] = useState(replay.game.tick),
    [playing, setPlaying] = useState(compact);
  const [speed, setSpeed] = useState(1),
    masterMuted = usePreference('audioMuted');
  const silent = compact || masterMuted;
  const events = useMemo(() => markers(replay.events), [replay]);
  const seek = useCallback(
    (target: number) => {
      setPlaying(false);
      setTick(replay.seek(target).tick);
    },
    [replay],
  );
  const toggle = useCallback(() => {
    if (replay.game.tick === ticks) {
      replay.seek(0);
      setTick(0);
    }
    setPlaying(p => !p);
  }, [replay, ticks]);
  useEffect(() => {
    if (!active) setPlaying(false);
  }, [active]);
  useEffect(() => {
    if (!playing || !active) return;
    let raf = 0,
      previous: number | null = null,
      fraction = 0;
    const resetClock = () => {
      previous = null;
      fraction = 0;
    };
    function advance(now: number) {
      if (!document.hidden) {
        fraction += ((now - (previous ?? now)) * hz * speed) / 1000;
        const steps = Math.floor(fraction);
        fraction -= steps;
        for (let i = 0; i < steps && replay.game.tick < ticks; i++) {
          const state = replay.next();
          if (!silent) for (const e of state.events) audio.play(e, state.map.width);
        }
        if (steps) setTick(replay.game.tick);
        if (replay.game.tick >= ticks) {
          setPlaying(false);
          return;
        }
      }
      previous = now;
      raf = requestAnimationFrame(advance);
    }
    raf = requestAnimationFrame(advance);
    document.addEventListener('visibilitychange', resetClock);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', resetClock);
    };
  }, [active, playing, hz, ticks, replay, speed, silent]);
  useEffect(() => {
    if (compact || !active) return;
    function key(e: KeyboardEvent) {
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        (e.target instanceof HTMLElement &&
          (e.target.isContentEditable || e.target.closest('input:not([type=range]),textarea,select,dialog')))
      )
        return;
      if (e.code === 'Space') {
        if (
          e.target instanceof HTMLElement &&
          e.target.closest('button,a') &&
          !e.target.closest('.transport')
        )
          return;
        e.preventDefault();
        if (!e.repeat) toggle();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (e.target instanceof HTMLInputElement && e.target.type === 'range') return;
        e.preventDefault();
        seek(replay.game.tick + (e.key === 'ArrowLeft' ? -1 : 1));
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [active, compact, replay, seek, toggle]);
  const stage = (
    <section className="panel film">
      <div className="viewport-title">
        <div>
          <small className="eyebrow">{compact ? 'VISUAL TRIAL' : 'REPLAY MONITOR'}</small>
          <h2>{compact ? '试跑沙盘' : '战场回放'}</h2>
        </div>
        <span className="subtle-tag">{compact ? '静音预览' : 'SHA/DIGEST 已核验 · ' + digest}</span>
      </div>
      <div className="scope-meta">
        <span>{roster.map(t => t.name).join(' / ')}</span>
        <code>{hz} Hz</code>
      </div>
      <div className={compact ? 'film-field mini' : 'film-field'}>
        <BattleCanvas
          replay={replay}
          roster={roster}
          muted={silent || !playing}
          label={compact ? '试跑回放沙盘' : '逐帧回放沙盘'}
        />
      </div>
      <div className="transport">
        <div className="time-readout">
          <code>
            {timeLabel(tick, hz)} / {timeLabel(ticks, hz)}
          </code>
          <small>
            帧 <output>{tick}</output> / {ticks}
          </small>
        </div>
        <div className="scrub-track">
          <input
            type="range"
            aria-label="回放进度"
            min={0}
            max={ticks}
            step={1}
            value={tick}
            onChange={e => seek(Number(e.target.value))}
            aria-valuetext={timeLabel(tick, hz) + '，第 ' + tick + ' 帧'}
          />
          {!compact && (
            <div className="event-marks" aria-hidden="true">
              {events.map((e, i) => (
                <i key={i} className={'mark-' + e.type} style={{ left: (100 * e.tick) / ticks + '%' }} />
              ))}
            </div>
          )}
        </div>
        <div className="actions">
          <button className="primary" onClick={toggle} aria-label={playing ? '暂停' : '播放'}>
            {playing ? 'Ⅱ 暂停' : '▶ 播放'}
          </button>
          {!compact && (
            <>
              <button
                className="secondary"
                aria-label="后退一帧"
                disabled={!tick}
                onClick={() => seek(tick - 1)}
              >
                ←
              </button>
              <button
                className="secondary"
                aria-label="前进一帧"
                disabled={tick === ticks}
                onClick={() => seek(tick + 1)}
              >
                →
              </button>
              <button className="quiet" onClick={() => seek(0)}>
                <Icon name="reset" size={14} />
                重置
              </button>
            </>
          )}
          <div className="tabs speeds" aria-label="播放速度">
            {(compact ? [1, 2, 4] : [0.25, 0.5, 1, 2, 4]).map(s => (
              <button key={s} aria-pressed={speed === s} onClick={() => setSpeed(s)}>
                {s}×
              </button>
            ))}
          </div>
          {!compact && (
            <button
              className="icon-btn"
              aria-label={masterMuted ? '开启回放声音' : '静音回放'}
              aria-pressed={masterMuted}
              onClick={() => {
                storage.prefer('audioMuted', !masterMuted);
                if (masterMuted) void audio.unlock();
              }}
            >
              <Icon name={masterMuted ? 'muted' : 'sound'} />
            </button>
          )}
        </div>
      </div>
      {!compact && (
        <div className="plate-foot">
          <span>空格 播放 / 暂停　← → 单帧</span>
          <span>SEED {replay.record.seed}</span>
        </div>
      )}
    </section>
  );
  if (compact) return stage;
  return (
    <>
      <div className="theater-grid">
        {stage}
        <aside className="panel instrument event-log">
          <SectionTitle
            code="EVENT LOG"
            title="关键事件"
            aside={<code>{String(events.length).padStart(2, '0')}</code>}
          />
          <p className="muted small">选择事件，从发生前 1.5 秒看起。</p>
          <ol>
            {events.map((e, i) => (
              <li key={i}>
                <button onClick={() => seek(leadIn(e.tick))}>
                  <i className={'mark-' + e.type} />
                  <code>{timeLabel(e.tick, hz)}</code>
                  <span>
                    {e.type === 'hit'
                      ? slotLabel(e.owner) + ' → ' + slotLabel(e.target) + ' · ' + reasonLabel(e.reason)
                      : e.type === 'upgrade'
                        ? slotLabel(e.target) + ' 升至 ' + (levels[e.level] ?? e.level) + ' 级'
                        : '据点转移 · ' + (levels[e.level] ?? e.level) + ' 级'}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          {!events.length && <p className="muted">本局没有击毁、升级或据点变更。</p>}
          {aside}
        </aside>
      </div>
      <section className="panel instrument">
        <SectionTitle code="FRAME TELEMETRY" title="逐帧遥测" aside={<code>FRAME {tick}</code>} />
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {['座次 / 坦克', '等级', '状态', '击毁', '射击', '反弹', '自伤', '升级', '移动距离'].map(
                  h => (
                    <th key={h}>{h}</th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {replay.game.tanks.map(t => (
                <tr key={t.id}>
                  <th scope="row">
                    <i className="seat-dot" style={{ background: TANK_COLORS[t.id] }} />
                    {slotLabel(t.id)} · {roster[t.id]?.name}
                  </th>
                  <td>{levels[t.level] ?? t.level}</td>
                  <td>{t.alive ? '存活' : '已出局'}</td>
                  <td>{t.stats.kills}</td>
                  <td>{t.stats.shots}</td>
                  <td>{t.stats.bounces}</td>
                  <td>{t.stats.selfHits}</td>
                  <td>{t.stats.upgrades}</td>
                  <td>{t.stats.distance.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
