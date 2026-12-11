import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Replay } from '@ricochet/engine';
import { BattleCanvas } from '../renderer/BattleCanvas';
import { reasonLabel, slotLabel, TANK_COLORS, type Roster } from '../renderer/palette';
import { audio } from '../audio/sound';
import { usePreference } from '../lib/hooks';
import { storage } from '../lib/storage';
import { leadIn, markers, timeLabel } from '../lib/timeline';
import { Icon } from './ui';
import { Chips } from './workbench-ui';

const levels = ['', 'Ⅰ', 'Ⅱ', 'Ⅲ'];
export function ReplayPlayer({
  replay,
  roster = replay.record.bots,
  compact = false,
  active = true,
}: {
  replay: Replay;
  roster?: Roster;
  compact?: boolean;
  active?: boolean;
}) {
  const { hz, ticks } = replay.record;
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
    setPlaying((p) => !p);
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
  const [tab, setTab] = useState('events');
  const stage = (
    <section className={compact ? 'film compact' : 'film'}>
      <div className="film-field">
        <BattleCanvas
          fitPortrait
          replay={replay}
          roster={roster}
          muted={silent || !playing}
          label={compact ? '试跑回放沙盘' : '逐帧回放沙盘'}
        />
      </div>
      <div className="transport">
        <button className="icon-btn" onClick={toggle} aria-label={playing ? '暂停' : '播放'}>
          {playing ? 'Ⅱ' : '▶'}
        </button>
        <div className="scrub-track">
          <input
            type="range"
            aria-label="回放进度"
            min={0}
            max={ticks}
            step={1}
            value={tick}
            onChange={(e) => seek(Number(e.target.value))}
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
              <button className="icon-btn" aria-label="重置" onClick={() => seek(0)}>
                <Icon name="reset" size={14} />
              </button>
            </>
          )}
          <div className="tabs speeds" aria-label="播放速度">
            {[1, 2, 4].map((s) => (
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
        <code className="clock-readout">{timeLabel(tick, hz)}</code>
      </div>
    </section>
  );
  if (compact) return stage;
  return (
    <>
      <div className="theater-grid">
        {stage}
        <aside className="panel instrument event-log">
          <Chips
            choices={[
              ['events', '关键瞬间'],
              ['stats', '本局数据'],
            ]}
            value={tab}
            choose={setTab}
          />
          {tab === 'events' ? (
            <>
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
            </>
          ) : (
            replay.game.tanks.map((t) => (
              <div className="telemetry" key={t.id}>
                <strong>
                  <i className="seat-dot" style={{ background: TANK_COLORS[t.id] }} /> {roster[t.id]?.name}
                </strong>
                <small>
                  Lv.{t.level} · {t.alive ? '存活' : '已出局'}
                </small>
                <span>
                  击毁 {t.stats.kills}　射击 {t.stats.shots}　反弹 {t.stats.bounces}　升级 {t.stats.upgrades}
                </span>
              </div>
            ))
          )}
        </aside>
      </div>
    </>
  );
}
