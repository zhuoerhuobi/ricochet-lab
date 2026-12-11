import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { DEFAULT_MODE_ID } from '@ricochet/shared';
import { api } from '../lib/api';
import { useResource } from '../lib/match-data';
import { lobbySocket } from '../lib/ws';
import { Avatar, Icon } from '../components/ui';
import { Chips, LoadState } from '../components/workbench-ui';
import { QuickPlay } from '../components/QuickPlay';

export function RankedPage() {
  const [mode, setMode] = useState<string>(DEFAULT_MODE_ID),
    [quick, setQuick] = useState(false);
  const modes = useResource('modes', api.modes);
  const ranked = useResource(mode, () => api.ranked(mode)),
    { reload } = ranked;
  useEffect(() => {
    const client = lobbySocket(() => {}, {
      state(s) {
        if (s === 'online') reload();
      },
      match(m) {
        if (m.modeId === mode && m.status === 'complete') reload();
      },
    });
    const timer = window.setInterval(reload, 15000);
    return () => {
      client.close();
      clearInterval(timer);
    };
  }, [mode, reload]);
  const preview = ranked.data;
  const rows = preview?.rows ?? [];
  return (
    <main className="page stack">
      <header className="secondary-head">
        <h1>排行榜</h1>
        <span className="acid-badge">季前赛</span>
      </header>
      <div className="actions">
        <Chips value={mode} choose={setMode} choices={(modes.data ?? []).map((m) => [m.id, m.name])} />
        <button className="quiet" disabled>
          道具赛 · 敬请期待
        </button>
      </div>
      {modes.error && <LoadState error={modes.error} retry={modes.reload} />}
      {!preview ? (
        <LoadState error={ranked.error} retry={reload} />
      ) : rows.length ? (
        <>
          <div className="podium">
            {rows.slice(0, 3).map((r) => (
              <Link key={r.tankId} to={'/challenge/' + encodeURIComponent(r.tankId)}>
                <b className="rank-number">#{r.rank}</b>
                <Avatar src={r.avatar} name={r.name} size={40} />
                <strong>{r.name}</strong>
                <b className="win-rate">{(r.winRate * 100).toFixed(1)}%</b>
                <small>
                  {r.wins}胜 {r.losses}负
                </small>
              </Link>
            ))}
          </div>
          <div>
            {rows.slice(3).map((r) => (
              <Link className="standing-row" key={r.tankId} to={'/challenge/' + encodeURIComponent(r.tankId)}>
                <code>#{String(r.rank).padStart(2, '0')}</code>
                <Avatar src={r.avatar} name={r.name} />
                <strong>{r.name}</strong>
                <b>{(r.winRate * 100).toFixed(1)}%</b>
                <small>
                  {r.wins}胜 {r.draws}平 {r.losses}负
                </small>
                <span>挑战 →</span>
              </Link>
            ))}
          </div>
        </>
      ) : (
        <div className="rank-empty">
          <Icon name="ranked" size={36} />
          <h2>暂无战绩</h2>
          <button className="primary" onClick={() => setQuick(true)}>
            快速开战
          </button>
        </div>
      )}
      {quick && <QuickPlay close={() => setQuick(false)} />}
    </main>
  );
}
