import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Replay } from '@ricochet/engine';
import type { MatchReportV2 } from '@ricochet/shared';
import { api } from '../lib/api';
import { kindLabel, useResource } from '../lib/match-data';
import { roundNumber } from '../lib/timeline';
import { ReplayPlayer } from '../components/ReplayPlayer';
import { Icon } from '../components/ui';
import { dateLabel, LoadState, useCopy } from '../components/workbench-ui';

function Picker() {
  const matches = useResource('matches', api.matches),
    ready = matches.data?.filter((m) => m.status === 'complete');
  return (
    <section className="panel instrument">
      <h1>比赛回放</h1>
      {ready ? (
        ready.length ? (
          <div className="replay-picker">
            {ready.map((m) => (
              <Link key={m.id} to={'/replay/' + encodeURIComponent(m.id)}>
                <Icon name="eye" />
                <span>
                  {m.bots.map((b) => b.name).join(' / ')}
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
  const { copy, feedback } = useCopy();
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
  return (
    <div className="stack">
      <div className="replay-head">
        <Link className="icon-btn" aria-label="返回实验室" to="/lab">
          ←
        </Link>
        <select
          aria-label="选择回放局数"
          value={round}
          onChange={(e) => setParams({ round: e.target.value })}
        >
          {report.rounds.map((r) => (
            <option key={r.roundIndex} value={r.roundIndex + 1}>
              第 {r.roundIndex + 1} / {report.count} 局
            </option>
          ))}
        </select>
        <div className="actions">
          <button
            aria-label="复制种子"
            className="icon-btn"
            disabled={!verified.data}
            onClick={() => verified.data && void copy(String(verified.data.record.seed))}
          >
            <Icon name="copy" size={14} />
          </button>
          <Link className="primary" to={'/workshop?review=' + encodeURIComponent(report.id)}>
            AI 复盘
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
      {feedback}
    </div>
  );
}
export function ReplayPage() {
  const { matchId } = useParams(),
    report = useResource(matchId ?? null, () => api.report(matchId!));
  return (
    <main className="page">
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
