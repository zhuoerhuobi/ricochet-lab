import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { DEFAULT_MODE_ID } from '@ricochet/shared';
import { api } from '../lib/api';
import { useResource } from '../lib/match-data';
import { usePilot } from '../lib/pilot';
import { lobbySocket } from '../lib/ws';
import { Avatar, Icon, PageHeading } from '../components/ui';
import { LoadState, SectionTitle } from '../components/workbench-ui';
import { QuickPlay } from '../components/QuickPlay';

export function RankedPage() {
  const [mode, setMode] = useState<string>(DEFAULT_MODE_ID),
    [quick, setQuick] = useState(false);
  const { allTanks } = usePilot(),
    modes = useResource('modes', api.modes);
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
  const tankTypes = new Map(allTanks.map(t => [t.id, t.isBuiltin ? '内置' : '自定义']));
  return (
    <main className="page stack">
      <PageHeading kicker="RANKED PREVIEW  /  05" title="天梯排位" />
      <section className="panel season-banner">
        <div>
          <small className="eyebrow">
            <i />
            SEASON PREVIEW
          </small>
          <h2>{preview?.season.name ?? '赛季信息加载中'}</h2>
          <p>
            当前按已完成对局汇总战绩。SQLite 已预留赛季与人类 / AI 双榜，正式匹配与 Glicko-2 / ELO
            评分计划在下一版接入。
          </p>
        </div>
        <div className="season-stamp">
          <Icon name="ranked" size={34} />
          <span className="acid-badge">
            {preview?.season.status === 'active'
              ? '赛季进行中'
              : preview?.season.status === 'ended'
                ? '赛季已结束'
                : '即将开启正式排位'}
          </span>
        </div>
      </section>
      <div className="work-tabs" aria-label="排位模式">
        {(modes.data ?? []).map(m => (
          <button key={m.id} aria-pressed={mode === m.id} onClick={() => setMode(m.id)}>
            {m.name}
          </button>
        ))}
        <button disabled>道具乱斗 · 扩展预留</button>
        <button disabled>阵营对抗 · 扩展预留</button>
      </div>
      {modes.error && <LoadState error={modes.error} retry={modes.reload} />}
      <section className="panel instrument">
        <SectionTitle
          code="TANK STANDINGS"
          title="坦克战绩榜"
          aside={<code>{preview?.rows.length ?? '—'} 辆</code>}
        />
        {!preview ? (
          <LoadState error={ranked.error} retry={reload} />
        ) : !preview.rows.length ? (
          <div className="empty-ledger">
            <Icon name="flag" size={26} />
            <h3>本模式尚无完赛记录</h3>
            <p className="muted">完成第一场对战，参赛坦克就会出现在榜上。</p>
            <div className="actions">
              <button className="primary" onClick={() => setQuick(true)}>
                前往快速开战
              </button>
              <Link className="secondary" to="/lab">
                前往实验室跑评测
              </Link>
            </div>
          </div>
        ) : (
          <div className="table-scroll">
            <table className="standings">
              <thead>
                <tr>
                  {['排名', '坦克', '胜率', '胜 / 平 / 负', '总局数', '总击毁', '总升级'].map(h => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.map(r => (
                  <tr key={r.tankId}>
                    <td className={r.rank === 1 ? 'first-rank' : ''}>{String(r.rank).padStart(2, '0')}</td>
                    <th scope="row">
                      <Link className="tank-link" to={'/challenge/' + encodeURIComponent(r.tankId)}>
                        <Avatar src={r.avatar} name={r.name} size={30} />
                        {r.name}
                        {tankTypes.has(r.tankId) && <span className="subtle-tag">{tankTypes.get(r.tankId)}</span>}
                        <Icon name="diagonal" size={12} />
                      </Link>
                    </th>
                    <td>{(r.winRate * 100).toFixed(1)}%</td>
                    <td>
                      {r.wins} / {r.draws} / {r.losses}
                    </td>
                    <td>{r.gamesPlayed}</td>
                    <td>{r.kills}</td>
                    <td>{r.upgrades}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {quick && <QuickPlay close={() => setQuick(false)} />}
    </main>
  );
}
