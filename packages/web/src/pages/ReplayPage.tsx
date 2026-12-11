import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Replay } from '@ricochet/engine';
import type { MatchReportV2 } from '@ricochet/shared';
import { api } from '../lib/api';
import { kindLabel, useResource } from '../lib/match-data';
import { usePilot } from '../lib/pilot';
import { roundNumber, roundResult } from '../lib/timeline';
import { reasonLabel, slotLabel, TANK_COLORS } from '../renderer/palette';
import { ReplayPlayer } from '../components/ReplayPlayer';
import { Icon, modeName, PageHeading } from '../components/ui';
import { dateLabel, LoadState, SectionTitle, useCopy } from '../components/workbench-ui';

function Picker() {
  const matches = useResource('matches', api.matches),
    ready = matches.data?.filter(m => m.status === 'complete');
  return (
    <section className="panel instrument">
      <SectionTitle code="REPLAY LIBRARY" title="选择已完成的比赛" />
      {ready ? (
        ready.length ? (
          <div className="replay-picker">
            {ready.map(m => (
              <Link key={m.id} to={'/replay/' + encodeURIComponent(m.id)}>
                <Icon name="eye" />
                <span>
                  {m.bots.map(b => b.name).join(' / ')}
                  <small>
                    {dateLabel(m.startedAt)} · {kindLabel[m.matchKind]} · {m.count} 局
                  </small>
                </span>
                <Icon name="arrow" />
              </Link>
            ))}
          </div>
        ) : (
          <p className="muted">
            暂无可播放的回放。
            <Link className="quiet" to="/lab">
              前往实验室跑评测 ↗
            </Link>
          </p>
        )
      ) : (
        <LoadState error={matches.error} retry={matches.reload} />
      )}
    </section>
  );
}
function Theater({ report }: { report: MatchReportV2 }) {
  const [params, setParams] = useSearchParams(),
    round = roundNumber(params.get('round'), report.count);
  const { myTanks, selectedTank } = usePilot();
  const defaultSide = report.bots.findIndex(
    b => b.id === selectedTank?.id && myTanks.some(t => t.id === b.id),
  );
  const [chosen, setChosen] = useState<number | null>(null),
    side =
      chosen ??
      (defaultSide >= 0
        ? defaultSide
        : Math.max(
            0,
            report.bots.findIndex(b => myTanks.some(t => t.id === b.id)),
          ));
  const [filter, setFilter] = useState(''),
    { copy, feedback } = useCopy();
  const key = report.id + '/' + round;
  const verified = useResource(key, async () => {
    const row = await api.replay(report.id, round),
      meta = report.rounds[round - 1];
    try {
      if (
        !meta ||
        row.digest !== meta.digest ||
        row.roundIndex !== round - 1 ||
        row.seed !== meta.seed ||
        row.modeId !== report.modeId
      )
        throw new Error('战报与回放索引不一致');
      return new Replay(row);
    } catch (e) {
      throw new Error('回放校验失败，已停止播放。' + (e instanceof Error ? e.message : String(e)));
    }
  });
  const shown = report.rounds.filter(r => !filter || roundResult(r.outcome.winner, side) === filter);
  return (
    <div className="stack">
      <div className="replay-head">
        <div>
          <span className="subtle-tag">{modeName(report.modeId)}</span>
          <strong>
            第 {round} / {report.count} 局
          </strong>
        </div>
        <div className="actions">
          <button
            className="secondary"
            disabled={!verified.data}
            onClick={() => verified.data && void copy(String(verified.data.record.seed))}
          >
            <Icon name="copy" size={14} />
            复制本场种子
          </button>
          <Link className="primary" to={'/workshop?review=' + encodeURIComponent(report.id)}>
            转入工坊 AI 复盘 <Icon name="arrow" size={15} />
          </Link>
        </div>
      </div>
      {verified.data ? (
        <ReplayPlayer key={key} replay={verified.data} />
      ) : (
        <div className="panel instrument">
          <LoadState error={verified.error} retry={verified.reload} />
        </div>
      )}
      {report.count > 1 && (
        <section className="panel instrument">
          <SectionTitle
            code="ROUND INDEX"
            title="逐局选片"
            aside={
              <code>
                {shown.length} / {report.count}
              </code>
            }
          />
          <div className="round-filters">
            <label className="form-field">
              筛选视角
              <select value={side} onChange={e => setChosen(+e.target.value)}>
                {report.bots.map((b, i) => (
                  <option key={i} value={i}>
                    {slotLabel(i)} · {b.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="tabs preset-chips">
              {[
                ['', '全部'],
                ['胜', '仅胜局'],
                ['负', '仅败局'],
                ['平', '平局'],
              ].map(([v, label]) => (
                <button key={label} aria-pressed={filter === v} onClick={() => setFilter(v!)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="round-strip">
            {shown.map(r => (
              <button
                className="round-chip"
                key={r.roundIndex}
                aria-pressed={round === r.roundIndex + 1}
                onClick={() =>
                  setParams(p => {
                    p.set('round', String(r.roundIndex + 1));
                    return p;
                  })
                }
              >
                <i
                  className="seat-dot"
                  style={{
                    background: r.outcome.winner === null ? 'var(--muted)' : TANK_COLORS[r.outcome.winner],
                  }}
                />
                #{r.roundIndex + 1} · {roundResult(r.outcome.winner, side)} · {reasonLabel(r.outcome.reason)}
              </button>
            ))}
            {!shown.length && <span className="muted">该视角没有符合条件的对局。</span>}
          </div>
        </section>
      )}
      {feedback}
    </div>
  );
}
export function ReplayPage() {
  const { matchId } = useParams(),
    report = useResource(matchId ?? null, () => api.report(matchId!));
  return (
    <main className="page">
      <PageHeading kicker="REPLAY THEATER  /  60 HZ" title="逐帧回放室">
        <Link className="secondary" to="/lab">
          返回实验室
        </Link>
      </PageHeading>
      {matchId ? (
        report.data ? (
          <Theater key={report.data.id} report={report.data} />
        ) : (
          <LoadState error={report.error} retry={report.reload} />
        )
      ) : (
        <Picker />
      )}
    </main>
  );
}
