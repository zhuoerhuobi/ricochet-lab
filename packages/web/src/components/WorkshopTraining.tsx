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
import {
  difficultyNames,
  LoadState,
  Metrics,
  Progress,
  SectionTitle,
  TankGroups,
  useCopy,
} from './workbench-ui';

function ReportCard({ report, tank, idea }: { report: MatchReportV2; tank?: TankDto; idea: string }) {
  const { myTanks } = usePilot();
  const preferred = report.bots.findIndex(b => b.id === tank?.id);
  const owned = report.bots.findIndex(b => myTanks.some(t => t.id === b.id));
  const [chosen, setChosen] = useState<number | null>(null);
  const side = chosen ?? (preferred >= 0 ? preferred : Math.max(0, owned));
  const bot = report.bots[side]!,
    totals = report.summary.totals[side]!,
    wins = report.summary.wins[side]!,
    draws = report.summary.draws;
  const rules = useResource(report.modeId, () => api.rules(report.modeId));
  const task = useTask(),
    { copy, feedback } = useCopy();
  return (
    <section className="panel instrument">
      <SectionTitle
        code="AFTER ACTION REPORT"
        title="训练战报"
        aside={<span className="acid-badge">{report.count} 局已完成</span>}
      />
      <label className="form-field">
        复盘视角
        <select value={side} onChange={e => setChosen(Number(e.target.value))}>
          {report.bots.map((b, i) => (
            <option value={i} key={i}>
              {slotLabel(i)} · {b.name}
            </option>
          ))}
        </select>
      </label>
      <Metrics
        entries={[
          ['胜率', ((100 * wins) / report.count).toFixed(1) + '%'],
          ['胜 / 平 / 负', [wins, draws, report.count - wins - draws].join(' / ')],
          ['击毁', totals.kills],
          ['自伤', totals.selfHits],
          ['升级', totals.upgrades],
        ]}
      />
      <div className="round-strip" aria-label="逐局回放">
        {report.rounds.map(r => (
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
              const mine = bot.kind === 'bot' && myTanks.some(t => t.id === bot.id);
              const source = mine ? (await api.strategy(bot.id)).source : null;
              await copy(buildReviewPrompt(rules.data!, report, side, source, idea));
            })
          }
        >
          <Icon name="copy" size={16} />
          复制战报给 AI 复盘
        </button>
      </div>
      <p className="muted small">
        附带所选座次的胜平负、出局原因及最多四局样例。自有 AI 坦克会附上当前装备源码。
      </p>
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
}: {
  tank?: TankDto;
  idea: string;
  matchId: string;
  setMatch: (id: string) => void;
}) {
  const { allTanks } = usePilot(),
    task = useTask();
  const [opponent, setOpponent] = useState('practice-easy'),
    [rounds, setRounds] = useState(100);
  const { job, error, retry } = useMatchJob(matchId),
    working = job && unfinished(job);
  const report = useResource(job?.status === 'complete' ? job.id : null, () => api.report(matchId));
  function launch(count: number) {
    if (tank)
      void task.run(async () =>
        setMatch((await api.training({ tanks: [tank.id, opponent], rounds: count })).id),
      );
  }
  return (
    <div className="stack">
      {tank && (
        <section className="panel instrument">
          <SectionTitle code="TRAINING RANGE" title="选择训练对手" />
          <div className="tabs preset-chips">
            {Object.entries(difficultyNames).map(([k, name]) => (
              <button
                key={k}
                aria-pressed={opponent === 'practice-' + k}
                onClick={() => setOpponent('practice-' + k)}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="form-pair">
            <label className="form-field">
              对手
              <select value={opponent} onChange={e => setOpponent(e.target.value)}>
                <TankGroups tanks={allTanks} />
              </select>
            </label>
            <label className="form-field">
              训练局数
              <select value={rounds} onChange={e => setRounds(Number(e.target.value))}>
                {[20, 50, 100].map(n => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="actions">
            <button className="secondary" disabled={task.busy || working} onClick={() => launch(1)}>
              挑战 1 局
            </button>
            <button className="primary" disabled={task.busy || working} onClick={() => launch(rounds)}>
              训练 {rounds} 局
            </button>
          </div>
          <Notice text={task.error} />
        </section>
      )}
      {matchId && (
        <>
          {job && (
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
      {!matchId && (
        <div className="panel instrument">
          <SectionTitle code="AFTER ACTION REPORT" title="尚无本次战报" />
          <p className="muted">完成一局挑战或一组训练后，就能逐局回看并复制给 AI 复盘。</p>
        </div>
      )}
    </div>
  );
}
