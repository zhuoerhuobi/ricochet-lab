import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { MatchReportV2, TankDto } from '@ricochet/shared';
import { api } from '../lib/api';
import { buildReviewPrompt } from '../lib/coach';
import { useMatchJob, useResource, unfinished } from '../lib/match-data';
import { usePilot } from '../lib/pilot';
import { roundResult } from '../lib/timeline';
import { slotLabel } from '../renderer/palette';
import { Icon, Notice, useTask } from './ui';
import { Chips, opponents, LoadState, Progress, useCopy } from './workbench-ui';

function ReportCard({ report, tank, idea }: { report: MatchReportV2; tank?: TankDto; idea: string }) {
  const { myTanks } = usePilot();
  const preferred = report.bots.findIndex((b) => b.id === tank?.id);
  const owned = report.bots.findIndex((b) => myTanks.some((t) => t.id === b.id));
  const [chosen, setChosen] = useState<number | null>(null);
  const side = chosen ?? (preferred >= 0 ? preferred : Math.max(0, owned));
  const bot = report.bots[side]!,
    wins = report.summary.wins[side]!,
    draws = report.summary.draws;
  const rules = useResource(report.modeId, () => api.rules(report.modeId));
  const task = useTask(),
    { copy, feedback } = useCopy();
  return (
    <section className="stack report">
      <strong className="win-rate">{Math.round((100 * wins) / report.count)}%</strong>
      <div className="chips">
        {[wins + ' 胜', draws + ' 平', report.count - wins - draws + ' 负'].map((v) => (
          <span key={v}>{v}</span>
        ))}
      </div>
      <label className="form-field">
        复盘视角
        <select value={side} onChange={(e) => setChosen(Number(e.target.value))}>
          {report.bots.map((b, i) => (
            <option value={i} key={i}>
              {slotLabel(i)} · {b.name}
            </option>
          ))}
        </select>
      </label>
      <div className="round-strip" aria-label="逐局回放">
        {report.rounds.map((r) => (
          <Link
            className="round-chip"
            key={r.roundIndex}
            to={'/replay/' + encodeURIComponent(report.id) + '?round=' + (r.roundIndex + 1)}
          >
            #{r.roundIndex + 1} · {roundResult(r.outcome.winner, side)}
          </Link>
        ))}
      </div>
      <div>
        <button
          className="primary"
          disabled={!rules.data || task.busy}
          onClick={() =>
            void task.run(async () => {
              const mine = bot.kind === 'bot' && myTanks.some((t) => t.id === bot.id);
              const source = mine ? (await api.strategy(bot.id)).source : null;
              await copy(buildReviewPrompt(rules.data!, report, side, source, idea));
            })
          }
        >
          <Icon name="copy" size={16} />
          复制战报给 AI 复盘
        </button>
      </div>
      <Notice text={task.error || rules.error} />
      {feedback}
    </section>
  );
}
export function WorkshopTraining({
  tank,
  idea,
  matchId,
  setMatch,
  paste,
}: {
  tank?: TankDto;
  idea: string;
  matchId: string;
  setMatch: (id: string) => void;
  paste: () => void;
}) {
  const task = useTask();
  const [opponent, setOpponent] = useState('practice-easy'),
    [rounds, setRounds] = useState(100);
  const { job, error, retry } = useMatchJob(matchId),
    working = job && unfinished(job);
  const report = useResource(job?.status === 'complete' ? job.id : null, () => api.report(matchId));
  function launch(count: number) {
    if (tank)
      void task.run(async () =>
        setMatch(
          (
            await api.training({
              tanks: [tank.id, ...(opponent === 'all' ? opponents.map(([id]) => id) : [opponent])],
              rounds: count,
            })
          ).id,
        ),
      );
  }
  return (
    <div className="stack">
      {tank && (
        <section className="stack">
          <Chips choices={[...opponents, ['all', '全部']]} value={opponent} choose={setOpponent} />
          <Chips
            choices={[1, 20, 50, 100].map((n) => [n, n + ' 局'] as const)}
            value={rounds}
            choose={setRounds}
          />
          <button className="primary" disabled={task.busy || working} onClick={() => launch(rounds)}>
            开始训练
          </button>
          <Notice text={task.error} />
        </section>
      )}
      {matchId && (
        <>
          {job && job.status !== 'complete' && (
            <div className="panel instrument">
              <Progress job={job} />
              <Notice text={job.error ?? undefined} />
            </div>
          )}
          {(error || !job) && <LoadState error={error} retry={retry} />}
          {job?.status === 'complete' &&
            (report.data ? (
              <ReportCard key={report.data.id} report={report.data} tank={tank} idea={idea} />
            ) : (
              <LoadState error={report.error} retry={report.reload} />
            ))}
        </>
      )}
      {!matchId && !tank && <p className="muted">坦克上阵后即可开始训练。</p>}
      {report.data && (
        <button className="secondary" onClick={paste}>
          去粘贴新代码 →
        </button>
      )}
    </div>
  );
}
